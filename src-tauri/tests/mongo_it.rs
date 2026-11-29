//! Live MongoDB tests. Skipped unless `REDBV_MONGO_URL` is set, e.g.
//! `REDBV_MONGO_URL=mongodb://root:redev@localhost:27017/?authSource=admin cargo test --test mongo_it`

use mongodb::bson::doc;
use mongodb::Client;
use re_dbviewer_lib::db::ConnectionConfig;
use re_dbviewer_lib::db::mongo::{self, ExplainRequest, FindRequest, IndexSpec, ShellRequest};
use serde_json::json;

async fn client() -> Option<Client> {
    let url = std::env::var("REDBV_MONGO_URL").ok()?;
    Some(Client::with_uri_str(url).await.expect("connect"))
}

fn scratch_db() -> String {
    format!("redbv_it_{}", std::process::id())
}

/// Rebuilds the saved-form fields from the URL so `connect()` and `build_uri()` are exercised.
#[tokio::test]
async fn connect_from_form_fields() {
    let Ok(url) = std::env::var("REDBV_MONGO_URL") else {
        return;
    };
    let opts = mongodb::options::ClientOptions::parse(&url).await.unwrap();
    let host = opts.hosts[0].to_string();
    let (h, p) = host.rsplit_once(':').unwrap();
    let cred = opts.credential.clone().unwrap_or_default();
    let cfg = ConnectionConfig {
        host: Some(h.into()),
        port: p.parse().ok(),
        user: cred.username.clone(),
        password: cred.password.clone(),
        auth_source: cred.source.clone(),
        direct_connection: true,
        ..Default::default()
    };
    let conn = mongo::connect(&cfg).await.unwrap();
    assert_eq!(conn.default_db, "test");
    assert!(mongo::test(&cfg).await.unwrap().starts_with("ok (MongoDB "));
    let bad = ConnectionConfig {
        password: Some("definitely-wrong".into()),
        user: Some("root".into()),
        ..cfg
    };
    assert!(mongo::connect(&bad).await.is_err());
}

#[tokio::test]
async fn mongo_end_to_end() {
    let Some(c) = client().await else {
        eprintln!("REDBV_MONGO_URL not set; skipping");
        return;
    };
    let db = scratch_db();
    mongo::ping(&c).await.unwrap();

    mongo::create_collection(&c, &db, "people", None).await.unwrap();
    let ins = mongo::insert(
        &c,
        &db,
        "people",
        vec![
            json!({ "name": "Ada", "age": 36, "tags": ["math"], "at": { "$date": "2026-01-02T00:00:00Z" } }),
            json!({ "name": "Alan", "age": 41, "address": { "city": "Manchester" } }),
            json!({ "name": "Grace", "age": 85 }),
        ],
    )
    .await
    .unwrap();
    assert_eq!(ins["insertedCount"], 3);

    let dbs = mongo::list_databases(&c, &db).await.unwrap();
    assert!(dbs.iter().any(|d| d.name == db));
    let colls = mongo::list_collections(&c, &db).await.unwrap();
    assert_eq!(colls.len(), 1);
    assert_eq!(colls[0].estimated_count, Some(3));

    let found = mongo::find(
        &c,
        FindRequest {
            db: db.clone(),
            coll: "people".into(),
            filter: Some(json!({ "age": { "$gt": 40 } })),
            projection: Some(json!({ "name": 1, "_id": 0 })),
            sort: Some(json!({ "age": -1 })),
            limit: Some(10),
            ..Default::default()
        },
        "redbv:test",
    )
    .await
    .unwrap();
    assert_eq!(found.total, Some(2));
    assert_eq!(found.docs, vec![json!({ "name": "Grace" }), json!({ "name": "Alan" })]);

    // replace by _id, then delete
    let all = mongo::find(
        &c,
        FindRequest { db: db.clone(), coll: "people".into(), sort: Some(json!({ "age": 1 })), ..Default::default() },
        "t",
    )
    .await
    .unwrap();
    let mut ada = all.docs[0].clone();
    assert!(ada["_id"]["$oid"].is_string());
    assert!(ada["at"]["$date"].is_string());
    ada["age"] = json!(37);
    let upd = mongo::replace_by_id(&c, &db, "people", ada.clone()).await.unwrap();
    assert_eq!(upd["modifiedCount"], 1);
    let del = mongo::delete_by_ids(&c, &db, "people", vec![ada["_id"].clone()]).await.unwrap();
    assert_eq!(del["deletedCount"], 1);
    assert_eq!(mongo::count(&c, &db, "people", None).await.unwrap(), 2);

    // aggregate + console
    let agg = mongo::aggregate(
        &c,
        &db,
        "people",
        mongo::json_to_pipeline(&json!([{ "$group": { "_id": null, "n": { "$sum": 1 } } }])).unwrap(),
        None,
        Some(5_000),
        "t",
    )
    .await
    .unwrap();
    assert_eq!(agg.docs[0]["n"], 2);
    let shell = mongo::run_shell(
        &c,
        ShellRequest {
            db: db.clone(),
            op: "updateMany".into(),
            coll: Some("people".into()),
            args: vec![json!({}), json!({ "$set": { "seen": true } })],
            ..Default::default()
        },
        "t",
    )
    .await
    .unwrap();
    assert_eq!(shell.summary.unwrap()["modifiedCount"], 2);

    // indexes
    let name = mongo::create_index(
        &c,
        &db,
        "people",
        IndexSpec { keys: json!({ "name": 1 }), unique: true, ..Default::default() },
    )
    .await
    .unwrap();
    assert_eq!(name, "name_1");
    let idx = mongo::list_indexes(&c, &db, "people").await.unwrap();
    assert!(idx.iter().any(|i| i["name"] == "name_1" && i["unique"] == true));
    mongo::drop_index(&c, &db, "people", "name_1").await.unwrap();
    assert!(mongo::drop_index(&c, &db, "people", "_id_").await.is_err());

    // schema, explain, validator
    let schema = mongo::sample_schema(&c, &db, "people", 100).await.unwrap();
    let fields = schema["fields"].as_array().unwrap();
    assert!(fields.iter().any(|f| f["path"] == "address.city"));
    let plan = mongo::explain(
        &c,
        ExplainRequest {
            db: db.clone(),
            coll: "people".into(),
            kind: "find".into(),
            filter: Some(json!({ "age": 41 })),
            projection: None,
            sort: None,
            pipeline: None,
        },
    )
    .await
    .unwrap();
    assert!(plan["executionStats"]["totalDocsExamined"].is_number());
    mongo::set_validator(
        &c,
        &db,
        "people",
        json!({ "$jsonSchema": { "required": ["name"] } }),
        "moderate",
        "warn",
    )
    .await
    .unwrap();
    let v = mongo::get_validator(&c, &db, "people").await.unwrap();
    assert_eq!(v["validationLevel"], "moderate");

    // export / import round-trip into a new collection
    let nd = mongo::export(&c, &db, "people", None, None, "ndjson").await.unwrap();
    let docs = mongo::parse_import(&nd, "ndjson").unwrap();
    assert_eq!(mongo::import(&c, &db, "copy", docs, false).await.unwrap(), 2);
    let csv = mongo::export(&c, &db, "copy", None, Some(json!({ "age": 1 })), "csv").await.unwrap();
    assert!(csv.lines().next().unwrap().contains("name"));

    // search, rename, stats
    let hits = mongo::search(&c, &db, "manche").await.unwrap();
    assert!(hits.iter().any(|h| h.coll == "people"));
    mongo::rename_collection(&c, &db, "copy", "copy2").await.unwrap();
    let stats = mongo::coll_stats(&c, &db, "copy2").await.unwrap();
    assert!(stats.get("size").is_some() || stats.get("count").is_some());

    mongo::run_command(&c, &db, doc! { "dropDatabase": 1 }).await.unwrap();
}

// ---------- plan 12: GridFS + change streams ----------

use re_dbviewer_lib::db::{mongo_gridfs, mongo_watch};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn gridfs_round_trip_and_cancel() {
    let Some(c) = client().await else {
        eprintln!("REDBV_MONGO_URL not set; skipping");
        return;
    };
    let db = format!("redbv_it_gfs_{}", std::process::id());
    let bucket = "itbucket";
    let dir = std::env::temp_dir().join(format!("redbv_gfs_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let src = dir.join("src.bin");
    let data: Vec<u8> = (0..3 * 1024 * 1024u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(&src, &data).unwrap();

    let progress = Arc::new(Mutex::new(Vec::new()));
    let p2 = progress.clone();
    let tok = CancellationToken::new();
    let id = mongo_gridfs::upload(&c, &db, bucket, src.to_str().unwrap(), Some("it file.bin"), Some("application/octet-stream"), &tok,
        move |p| p2.lock().unwrap().push(p.done))
        .await.unwrap();
    {
        let p = progress.lock().unwrap();
        assert_eq!(*p.last().unwrap(), data.len() as u64);
    }
    let (files, total) = mongo_gridfs::list(&c, &db, bucket, Some("IT.FILE"), 0, 100).await.unwrap();
    assert_eq!((files.len(), total), (0, 0)); // '.' is escaped, so no match
    let (files, total) = mongo_gridfs::list(&c, &db, bucket, Some("IT FILE"), 0, 100).await.unwrap();
    assert_eq!(total, 1);
    assert_eq!(files[0].length, data.len() as u64);
    assert_eq!(files[0].content_type.as_deref(), Some("application/octet-stream"));

    let dst = dir.join("dst.bin");
    let n = mongo_gridfs::download(&c, &db, bucket, &id, dst.to_str().unwrap(), &CancellationToken::new(), |_| {}).await.unwrap();
    assert_eq!(n, data.len() as u64);
    assert_eq!(std::fs::read(&dst).unwrap(), data);

    // cancelled download removes the partial file
    let dst2 = dir.join("dst2.bin");
    let t = CancellationToken::new();
    t.cancel();
    assert!(mongo_gridfs::download(&c, &db, bucket, &id, dst2.to_str().unwrap(), &t, |_| {}).await.is_err());
    assert!(!dst2.exists());

    // cancelled upload leaves no chunks
    let t = CancellationToken::new();
    t.cancel();
    let e = mongo_gridfs::upload(&c, &db, bucket, src.to_str().unwrap(), None, None, &t, |_| {}).await.unwrap_err();
    assert_eq!(e, "cancelled");
    let chunks = c.database(&db).collection::<mongodb::bson::Document>("itbucket.chunks");
    assert_eq!(chunks.count_documents(doc! {}).await.unwrap(), (data.len() as u64).div_ceil(255 * 1024));

    // relative / directory paths rejected
    assert!(mongo_gridfs::upload(&c, &db, bucket, "rel.bin", None, None, &CancellationToken::new(), |_| {}).await.is_err());
    assert!(mongo_gridfs::upload(&c, &db, bucket, dir.to_str().unwrap(), None, None, &CancellationToken::new(), |_| {}).await.is_err());
    assert!(mongo_gridfs::download(&c, &db, bucket, &id, dir.to_str().unwrap(), &CancellationToken::new(), |_| {}).await.is_err());

    mongo_gridfs::rename(&c, &db, bucket, &id, "renamed.bin").await.unwrap();
    let (files, _) = mongo_gridfs::list(&c, &db, bucket, None, 0, 10).await.unwrap();
    assert_eq!(files[0].filename, "renamed.bin");
    mongo_gridfs::delete(&c, &db, bucket, &id).await.unwrap();
    assert_eq!(chunks.count_documents(doc! {}).await.unwrap(), 0);
    assert_eq!(mongo_gridfs::list(&c, &db, bucket, None, 0, 10).await.unwrap().1, 0);

    c.database(&db).drop().await.unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn change_stream_events_or_standalone_message() {
    let Ok(url) = std::env::var("REDBV_MONGO_RS_URL").or_else(|_| std::env::var("REDBV_MONGO_URL")) else {
        eprintln!("no mongo url; skipping");
        return;
    };
    let c = Client::with_uri_str(url).await.unwrap();
    let db = format!("redbv_it_watch_{}", std::process::id());
    let events = Arc::new(Mutex::new(Vec::<mongo_watch::WatchEvent>::new()));
    let (e2, c2) = (events.clone(), c.clone());
    let req = mongo_watch::WatchRequest {
        watch_id: format!("it-{}", std::process::id()),
        db: db.clone(),
        coll: Some("w".into()),
        pipeline: None,
        full_document: true,
        max_batch: None,
    };
    let wid = req.watch_id.clone();
    let h = tokio::spawn(async move { mongo_watch::run(&c2, req, move |e| e2.lock().unwrap().push(e)).await });
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    let w = c.database(&db).collection::<mongodb::bson::Document>("w");
    let _ = w.insert_one(doc! { "_id": 1, "a": 1 }).await;
    let _ = w.update_one(doc! { "_id": 1 }, doc! { "$set": { "a": 2 } }).await;
    let _ = w.delete_one(doc! { "_id": 1 }).await;
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    let t = std::time::Instant::now();
    mongo_watch::stop(&wid);
    h.await.unwrap().unwrap();
    assert!(t.elapsed() < std::time::Duration::from_secs(1));
    let _ = c.database(&db).drop().await;
    let evs = events.lock().unwrap().clone();
    if let Some(mongo_watch::WatchEvent::Error { message }) = evs.iter().find(|e| matches!(e, mongo_watch::WatchEvent::Error { .. })) {
        assert_eq!(message, mongo_watch::NEED_REPLICA_SET);
        eprintln!("standalone server: change stream test skipped (got the fixed replica-set message)");
        return;
    }
    let ops: Vec<String> = evs.iter().filter_map(|e| match e {
        mongo_watch::WatchEvent::Batch { events } => Some(events.iter().map(|d| d["operationType"].as_str().unwrap().to_string()).collect::<Vec<_>>()),
        _ => None,
    }).flatten().collect();
    assert_eq!(ops, ["insert", "update", "delete"]);
    assert!(matches!(evs.last(), Some(mongo_watch::WatchEvent::Ended { reason }) if reason == "stopped"));
}

#[tokio::test]
async fn create_capped_and_timeseries() {
    let Some(c) = client().await else { return };
    let db = format!("redbv_it_cc_{}", std::process::id());
    use mongo::CreateCollectionOptions as O;
    mongo::create_collection(&c, &db, "cap", Some(&O::Capped { size_bytes: 8192, max_docs: Some(10) })).await.unwrap();
    mongo::create_collection(&c, &db, "ts", Some(&O::Timeseries { time_field: "t".into(), meta_field: Some("m".into()), granularity: Some("minutes".into()), expire_after_seconds: Some(3600) })).await.unwrap();
    let st = c.database(&db).run_command(doc! { "collStats": "cap" }).await.unwrap();
    assert_eq!(st.get_bool("capped").unwrap(), true);
    assert!(mongo::create_collection(&c, &db, "bad", Some(&O::Capped { size_bytes: 10, max_docs: None })).await.is_err());
    assert!(mongo::create_collection(&c, &db, "bad", Some(&O::Timeseries { time_field: "$t".into(), meta_field: None, granularity: None, expire_after_seconds: None })).await.is_err());
    c.database(&db).drop().await.unwrap();
}

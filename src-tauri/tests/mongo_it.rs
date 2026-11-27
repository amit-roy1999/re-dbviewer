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

    mongo::create_collection(&c, &db, "people").await.unwrap();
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

//! Live Redis tests. Skipped unless `REDBV_REDIS_URL` is set, e.g.
//! `REDBV_REDIS_URL=redis://127.0.0.1:6379/0 cargo test --test redis_it`

use std::sync::atomic::{AtomicBool, Ordering};

use re_dbviewer_lib::db::redis::{self, BulkAction, JobEvent, MemberOp};
use re_dbviewer_lib::db::{ConnectionConfig, OpKind};

fn config_from_env() -> Option<ConnectionConfig> {
    let url = std::env::var("REDBV_REDIS_URL").ok()?;
    let tls = url.starts_with("rediss://");
    let rest = url.split_once("://")?.1.split('#').next()?;
    let (auth, hostpart) = match rest.rsplit_once('@') {
        Some((a, h)) => (Some(a), h),
        None => (None, rest),
    };
    let (hostport, db) = hostpart.split_once('/').unwrap_or((hostpart, "0"));
    let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, "6379"));
    let (user, password) = match auth {
        Some(a) => match a.split_once(':') {
            Some((u, p)) => (nonempty(u), nonempty(p)),
            None => (nonempty(a), None),
        },
        None => (None, None),
    };
    Some(ConnectionConfig {
        host: Some(host.to_string()),
        port: port.parse().ok(),
        user,
        password,
        db_index: db.parse().ok(),
        ssl_mode: tls.then(|| "require".into()),
        ..Default::default()
    })
}

fn nonempty(s: &str) -> Option<String> {
    let s = s.trim();
    if s.is_empty() { None } else { Some(s.to_string()) }
}

#[tokio::test]
async fn set_scan_get_del() {
    let Some(cfg) = config_from_env() else {
        eprintln!("REDBV_REDIS_URL not set; skipping");
        return;
    };
    let mut conn = redis::connect(&cfg).await.expect("connect");
    let summary = redis::test(&cfg).await.expect("test");
    assert!(summary.starts_with("ok (Redis "), "{summary}");

    let key = format!("redbv:it:{}", std::process::id());
    redis::set_string(&mut conn.conn, &key, "ada").await.unwrap();
    let view = redis::key_view(&mut conn.conn, &key).await.unwrap();
    assert_eq!(view.kind, "string");
    assert_eq!(view.text, "ada");
    assert!(view.editable);

    // SCAN may return empty pages with a non-zero cursor on a populated db: follow the cursor.
    let mut cursor = "0".to_string();
    let mut found = false;
    loop {
        let page = redis::scan(&mut conn.conn, &cursor, &key, 200, false).await.unwrap();
        found |= page.keys.iter().any(|k| k == &key);
        cursor = page.cursor;
        if found || cursor == "0" {
            break;
        }
    }
    assert!(found, "key not found by SCAN");

    let (op, args) = redis::prepare(&format!("GET {key}")).unwrap();
    assert_eq!(op, OpKind::Read);
    assert_eq!(redis::exec(&mut conn.conn, &args).await.unwrap(), "ada");

    assert_eq!(redis::del(&mut conn.conn, &key).await.unwrap(), 1);
    let gone = redis::key_view(&mut conn.conn, &key).await.unwrap();
    assert_eq!(gone.kind, "none");
}

async fn run(c: &mut redis::RedisConn, args: &[&str]) {
    let mut cmd = ::redis::cmd(args[0]);
    for a in &args[1..] {
        cmd.arg(*a);
    }
    let _: ::redis::Value = cmd.query_async(&mut c.conn).await.unwrap();
}

async fn page_all(c: &mut redis::RedisConn, key: &str, kind: &str, pattern: Option<&str>) -> Vec<redis::Member> {
    let (mut cur, mut all) = ("0".to_string(), vec![]);
    for _ in 0..1000 {
        let p = redis::members(&mut c.conn, key, kind, &cur, 10, pattern).await.unwrap();
        all.extend(p.items);
        cur = p.cursor;
        if cur == "0" {
            break;
        }
    }
    all
}

#[tokio::test]
async fn editors_ttl_rename_groups() {
    let Some(cfg) = config_from_env() else { return };
    let mut c = redis::connect(&cfg).await.unwrap();
    let p = format!("redbv:it:ed:{}", std::process::id());
    let (h, l, s, z, x) = (format!("{p}:h"), format!("{p}:l"), format!("{p}:s"), format!("{p}:z"), format!("{p}:x"));
    let w = |op: &str| serde_json::from_str::<MemberOp>(op).unwrap();
    for i in 0..25 {
        redis::member_write(&mut c.conn, &h, &w(&format!(r#"{{"op":"hashSet","field":"f{i:02}","value":"v{i}"}}"#)), false).await.unwrap();
        redis::member_write(&mut c.conn, &s, &w(&format!(r#"{{"op":"setAdd","members":["m{i:02}"]}}"#)), false).await.unwrap();
        redis::member_write(&mut c.conn, &z, &w(&format!(r#"{{"op":"zAdd","member":"z{i:02}","score":{i}}}"#)), false).await.unwrap();
        redis::member_write(&mut c.conn, &l, &w(&format!(r#"{{"op":"listPush","head":false,"values":["l{i:02}"]}}"#)), false).await.unwrap();
        redis::member_write(&mut c.conn, &x, &w(&format!(r#"{{"op":"xAdd","fields":[["k","{i}"]]}}"#)), false).await.unwrap();
    }
    // create refuses an existing key
    assert!(redis::member_write(&mut c.conn, &h, &w(r#"{"op":"hashSet","field":"a","value":"b"}"#), true).await.is_err());

    let hm = page_all(&mut c, &h, "hash", None).await;
    let mut f: Vec<_> = hm.iter().map(|m| m.field.clone().unwrap()).collect();
    f.sort();
    f.dedup();
    assert_eq!(f.len(), 25);
    assert_eq!(page_all(&mut c, &h, "hash", Some("f0*")).await.len(), 10);
    assert_eq!(page_all(&mut c, &s, "set", None).await.iter().map(|m| &m.value).collect::<std::collections::HashSet<_>>().len(), 25);
    let zm = page_all(&mut c, &z, "zset", None).await;
    assert_eq!(zm.len(), 25);
    assert_eq!(zm[3].score, Some(3.0));
    assert!(!redis::members(&mut c.conn, &z, "zset", "0", 10, Some("z0*")).await.unwrap().ordered);
    let lm = page_all(&mut c, &l, "list", None).await;
    assert_eq!((lm.len(), lm[24].index, lm[24].value.as_str()), (25, Some(24), "l24"));
    let xm = page_all(&mut c, &x, "stream", None).await;
    assert_eq!(xm.len(), 25);
    assert_eq!(xm[0].fields.as_ref().unwrap()[0], ("k".to_string(), "0".to_string()));

    // edits round-trip
    redis::member_write(&mut c.conn, &h, &w(r#"{"op":"hashSet","field":"f00","value":"NEW"}"#), false).await.unwrap();
    redis::member_write(&mut c.conn, &l, &w(r#"{"op":"listSet","index":0,"value":"X"}"#), false).await.unwrap();
    assert_eq!(redis::member_write(&mut c.conn, &s, &w(r#"{"op":"setRem","members":["m00"]}"#), false).await.unwrap(), 1);
    assert_eq!(redis::member_write(&mut c.conn, &z, &w(r#"{"op":"zRem","members":["z00","z01"]}"#), false).await.unwrap(), 2);
    assert_eq!(redis::member_write(&mut c.conn, &h, &w(r#"{"op":"hashDel","fields":["f01"]}"#), false).await.unwrap(), 1);
    assert_eq!(redis::member_write(&mut c.conn, &l, &w(r#"{"op":"listRem","value":"X","count":0}"#), false).await.unwrap(), 1);
    assert_eq!(redis::member_write(&mut c.conn, &x, &w(&format!(r#"{{"op":"xDel","ids":["{}"]}}"#, xm[0].id.clone().unwrap())), false).await.unwrap(), 1);
    assert_eq!(redis::key_meta(&mut c.conn, &h).await.unwrap().len, 24);
    assert!(redis::member_write(&mut c.conn, &h, &w(r#"{"op":"hashDel","fields":[]}"#), false).await.is_err());

    // ttl / persist
    assert!(redis::expire(&mut c.conn, &h, Some(60_000)).await.unwrap());
    let m = redis::key_meta(&mut c.conn, &h).await.unwrap();
    assert!(m.ttl_ms > 0 && m.ttl_ms <= 60_000 && m.kind == "hash");
    assert!(redis::expire(&mut c.conn, &h, None).await.unwrap());
    assert_eq!(redis::key_meta(&mut c.conn, &h).await.unwrap().ttl_ms, -1);
    assert!(redis::expire(&mut c.conn, &h, Some(0)).await.is_err());

    // rename refuses existing target
    assert_eq!(redis::rename(&mut c.conn, &h, &s).await.unwrap_err(), "target key exists");
    let h2 = format!("{p}:h2");
    redis::rename(&mut c.conn, &h, &h2).await.unwrap();
    assert_eq!(redis::key_meta(&mut c.conn, &h).await.unwrap().kind, "none");

    // stream groups
    run(&mut c, &["XGROUP", "CREATE", &x, "g1", "0"]).await;
    run(&mut c, &["XREADGROUP", "GROUP", "g1", "alice", "COUNT", "2", "STREAMS", &x, ">"]).await;
    let g = redis::stream_groups(&mut c.conn, &x).await.unwrap();
    assert_eq!(g.len(), 1);
    assert_eq!((g[0].name.as_str(), g[0].consumers, g[0].pending), ("g1", 1, 2));
    assert_eq!(g[0].consumer_list[0].name, "alice");
    assert_eq!(g[0].consumer_list[0].pending, 2);

    // typed scan
    let page = redis::scan(&mut c.conn, "0", &format!("{p}:*"), 1000, true).await;
    let page = page.unwrap();
    assert_eq!(page.types.as_ref().map(|t| t.len()), Some(page.keys.len()));

    // info / slowlog allowlist
    assert!(redis::info_raw(&mut c.conn, Some("server")).await.unwrap().contains("redis_version"));
    assert!(redis::info_raw(&mut c.conn, Some("bogus")).await.is_err());
    assert!(redis::slowlog(&mut c.conn, 5).await.is_ok());
    assert!(redis::slowlog(&mut c.conn, 0).await.is_err());

    for k in [&h2, &l, &s, &z, &x] {
        run(&mut c, &["UNLINK", k]).await;
    }
}

#[tokio::test]
async fn bulk_memory_monitor_cancel() {
    let Some(cfg) = config_from_env() else { return };
    let mut c = redis::connect(&cfg).await.unwrap();
    let p = format!("redbv:it:bk:{}", std::process::id());
    for i in 0..5 {
        run(&mut c, &["SET", &format!("{p}:{i}"), "abc"]).await;
    }
    let pat = format!("{p}:*");
    let no = AtomicBool::new(false);
    let mut events = Vec::new();
    let mut emit = |e: JobEvent| {
        events.push(e);
        true
    };

    let mem = redis::memory_scan(&mut c.conn, &pat, ":", None, &no, &mut emit).await.unwrap();
    assert_eq!(mem.scanned, 5);
    assert!(mem.top_keys.iter().all(|k| k.bytes > 0) && mem.top_prefixes[0].prefix == "redbv");
    assert!(!mem.truncated);
    assert!(matches!(events.last(), Some(JobEvent::Progress { scanned, total }) if scanned == total));

    let mut emit = |_e: JobEvent| true;
    let r = redis::bulk(&mut c.conn, &pat, BulkAction::Count, None, None, &no, &mut emit).await.unwrap();
    assert_eq!((r.matched, r.affected), (5, 0));
    assert!(redis::bulk(&mut c.conn, "  ", BulkAction::Delete, None, None, &no, &mut emit).await.is_err());
    assert!(redis::bulk(&mut c.conn, &pat, BulkAction::Expire, None, None, &no, &mut emit).await.is_err());
    let r = redis::bulk(&mut c.conn, &pat, BulkAction::Expire, Some(60_000), None, &no, &mut emit).await.unwrap();
    assert_eq!(r.affected, 5);
    let r = redis::bulk(&mut c.conn, &pat, BulkAction::Persist, None, None, &no, &mut emit).await.unwrap();
    assert_eq!(r.affected, 5);

    // cancelled before start: stops immediately, touches nothing
    let yes = AtomicBool::new(true);
    let r = redis::bulk(&mut c.conn, &pat, BulkAction::Delete, None, None, &yes, &mut emit).await.unwrap();
    assert!(r.cancelled && r.affected == 0);
    let m = redis::memory_scan(&mut c.conn, &pat, ":", None, &yes, &mut emit).await.unwrap();
    assert!(m.truncated && m.scanned == 0);

    let r = redis::bulk(&mut c.conn, &pat, BulkAction::Delete, None, None, &no, &mut emit).await.unwrap();
    assert_eq!((r.matched, r.affected), (5, 5));
    let r = redis::bulk(&mut c.conn, &pat, BulkAction::Count, None, None, &no, &mut emit).await.unwrap();
    assert_eq!(r.matched, 0);

    // monitor: PINGs from another connection
    let client = c.client.clone();
    let mut other = redis::connect(&cfg).await.unwrap();
    let pinger = tokio::spawn(async move {
        for _ in 0..40 {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            let _ = redis::ping(&mut other.conn).await;
        }
    });
    let mut lines = 0usize;
    let mut emit = |e: JobEvent| {
        if let JobEvent::Monitor { lines: l } = e {
            lines += l.len();
        }
        true
    };
    let r = redis::monitor(&client, 3, 30, &no, &mut emit).await.unwrap();
    assert_eq!(r.reason, "maxLines");
    assert!(r.lines.len() >= 1 && lines >= 1);
    // cancel flag ends it too
    let flag = std::sync::Arc::new(AtomicBool::new(false));
    let f2 = flag.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        f2.store(true, Ordering::Relaxed);
    });
    let mut emit = |_e: JobEvent| true;
    let r = redis::monitor(&client, 10_000, 30, &flag, &mut emit).await.unwrap();
    assert_eq!(r.reason, "cancelled");
    pinger.abort();
}

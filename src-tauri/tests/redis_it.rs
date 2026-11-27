//! Live Redis tests. Skipped unless `REDBV_REDIS_URL` is set, e.g.
//! `REDBV_REDIS_URL=redis://127.0.0.1:6379/0 cargo test --test redis_it`

use re_dbviewer_lib::db::redis;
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
        let page = redis::scan(&mut conn.conn, &cursor, &key).await.unwrap();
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

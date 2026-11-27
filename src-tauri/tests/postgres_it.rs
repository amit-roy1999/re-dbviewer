//! Live PostgreSQL value-fidelity tests. Skipped unless `REDBV_PG_URL` is set, e.g.
//! `REDBV_PG_URL=postgresql://postgres:redev@127.0.0.1:5432/app_demo cargo test --test postgres_it`
//! Plain `#[test]` (not tokio): the session layer uses its own runtime via `block_on`.

use re_dbviewer_lib::db::{ConnectionConfig, QueryResult, SavedConnection, SessionState};
use serde_json::{json, Value};

/// Parses `postgresql://user:pass@host:port/db` into a session. None when the env var is unset.
fn session() -> Option<SessionState> {
    let url = std::env::var("REDBV_PG_URL").ok()?;
    let rest = url.split_once("://").map_or(url.as_str(), |(_, r)| r);
    let (auth, hostdb) = rest.rsplit_once('@').unwrap_or(("", rest));
    let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
    let (hostport, db) = hostdb.split_once('/').unwrap_or((hostdb, ""));
    let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, "5432"));
    let s = SessionState::new();
    s.open(SavedConnection {
        id: "pg_it".into(),
        name: "pg_it".into(),
        engine: "postgres".into(),
        is_favorite: false,
        accent_color: "#2563eb".into(),
        config: ConnectionConfig {
            host: Some(host.into()),
            port: port.parse().ok(),
            user: Some(user.into()),
            password: Some(pass.into()),
            database: Some(db.split('?').next().unwrap_or("").into()),
            ..Default::default()
        },
        permissions: Default::default(),
    })
    .expect("connect");
    Some(s)
}

fn one(s: &SessionState, sql: &str) -> std::collections::HashMap<String, Value> {
    let QueryResult { columns, rows, .. } = s.run_sql_on(Some("pg_it"), sql).expect(sql);
    assert_eq!(rows.len(), 1, "{sql}");
    columns.into_iter().zip(rows.into_iter().next().unwrap()).collect()
}

#[test]
fn postgres_value_fidelity() {
    let Some(s) = session() else {
        eprintln!("REDBV_PG_URL not set; skipping");
        return;
    };

    let r = one(
        &s,
        "SELECT 1.5::numeric AS n, now() AS ts, gen_random_uuid() AS u, current_date AS d, \
         '12:34:56'::time AS t, 'a'::text AS s, 7::int4 AS i4, 7::int2 AS i2, NULL::int AS nul",
    );
    assert_eq!(r["n"], json!("1.5"));
    let ts = r["ts"].as_str().expect("ts is a string");
    assert!(chrono::DateTime::parse_from_rfc3339(ts).is_ok(), "ts not RFC3339: {ts}");
    assert_eq!(r["u"].as_str().expect("uuid string").len(), 36);
    let d = r["d"].as_str().unwrap();
    let b = d.as_bytes();
    assert!(d.len() == 10 && b[4] == b'-' && b[7] == b'-', "date: {d}");
    assert_eq!(r["t"], json!("12:34:56"));
    assert_eq!(r["s"], json!("a"));
    assert_eq!(r["i4"], json!(7));
    assert_eq!(r["i2"], json!(7));
    assert!(r["nul"].is_null());

    // Seeded table (skip gracefully if the seeder has not been run).
    if let Ok(q) = s.run_sql_on(
        Some("pg_it"),
        "SELECT balance, birth_date, created_at, uuid, prefs FROM users ORDER BY id LIMIT 1",
    ) {
        if let Some(row) = q.rows.first() {
            // birth_date (idx 1) and prefs (idx 4) may legitimately be NULL.
            for i in [0usize, 2, 3] {
                assert!(!row[i].is_null(), "users.{} is NULL", q.columns[i]);
            }
        }
    }

    // bytea: `<blob 3 bytes>` before plan task 8, `\x0102ff` after.
    let r = one(&s, "SELECT '\\x0102ff'::bytea AS b");
    let b = r["b"].as_str().unwrap();
    assert!(b == "<blob 3 bytes>" || b == "\\x0102ff", "bytea: {b}");

    let r = one(
        &s,
        "SELECT 12.50::numeric(10,2) AS a, 0.0012::numeric AS b, (-3.14)::numeric AS c, 'NaN'::numeric AS d",
    );
    assert_eq!(r["a"], json!("12.50"));
    assert_eq!(r["b"], json!("0.0012"));
    assert_eq!(r["c"], json!("-3.14"));
    assert_eq!(r["d"], json!("NaN"));

    let r = one(&s, "SELECT '192.168.1.1/24'::inet AS i, interval '3 days 04:05:06' AS iv");
    for k in ["i", "iv"] {
        let v = r[k].as_str().unwrap_or_else(|| panic!("{k} not a string: {:?}", r[k]));
        assert!(!v.is_empty() && !v.starts_with('<'), "{k}: {v}");
    }
}

//! Live streaming tests. Skipped unless `REDBV_PG_URL` / `REDBV_MYSQL_URL` are set, e.g.
//! `REDBV_PG_URL=postgresql://postgres:redev@127.0.0.1:5432/app_demo REDBV_MYSQL_URL=mysql://root:redev@127.0.0.1:3306/app_demo cargo test --test stream_it`

use re_dbviewer_lib::db::stream::{Limits, StreamEvent};
use re_dbviewer_lib::db::{ConnectionConfig, SavedConnection, SessionState};

fn session(engine: &str, var: &str, def_port: &str) -> Option<SessionState> {
    let url = std::env::var(var).ok()?;
    let rest = url.split_once("://").map_or(url.as_str(), |(_, r)| r);
    let (auth, hostdb) = rest.rsplit_once('@').unwrap_or(("", rest));
    let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
    let (hostport, db) = hostdb.split_once('/').unwrap_or((hostdb, ""));
    let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, def_port));
    let s = SessionState::new();
    s.open(SavedConnection {
        id: "it".into(),
        name: "it".into(),
        engine: engine.into(),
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

fn check(s: &SessionState, sid: &str, sql: &str) {
    let mut cols = vec![];
    let mut rows = 0usize;
    let sum = s
        .run_sql_stream_on(Some("it"), sql, sid, Limits::clamped(250, 64 << 20, 100), |e| {
            match e {
                StreamEvent::Columns { columns } => cols = columns,
                StreamEvent::Rows { rows: r, .. } => rows += r.len(),
            }
            Ok(())
        })
        .expect(sql);
    assert_eq!(cols.len(), 2);
    assert_eq!((sum.rows, sum.truncated, sum.cancelled, sum.error), (250, true, false, None));
    assert_eq!(rows, 250);
    // connection must still be usable after the cap-stop
    let q = s.run_sql_on(Some("it"), "SELECT 1").expect("reuse");
    assert_eq!(q.rows.len(), 1);
    // non-result statement path
    let small = s
        .run_sql_stream_on(Some("it"), "SELECT 1 AS a, 2 AS b", &format!("{sid}-b"), Limits::clamped(10, 1 << 20, 100), |_| Ok(()))
        .unwrap();
    assert_eq!((small.rows, small.truncated), (1, false));
}

#[test]
fn postgres_cap_stop() {
    let Some(s) = session("postgres", "REDBV_PG_URL", "5432") else { return };
    check(&s, "pg-stream-1", "SELECT g AS a, md5(g::text) AS b FROM generate_series(1, 1000000) g");
}

#[test]
fn mysql_cap_stop() {
    let Some(s) = session("mysql", "REDBV_MYSQL_URL", "3306") else { return };
    check(
        &s,
        "my-stream-1",
        "SELECT c1.ordinal_position AS a, MD5(c2.column_name) AS b FROM information_schema.columns c1, information_schema.columns c2",
    );
}

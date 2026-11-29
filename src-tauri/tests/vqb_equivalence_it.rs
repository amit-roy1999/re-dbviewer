//! Visual query builder live equivalence. Runs every generated case from `fixtures/vqb_cases.json`
//! (written by `src/lib/vqb/__tests__/liveCases.test.ts`) under select-only permissions.
//! Skipped per engine unless its env var is set (SQLite always runs):
//! `REDBV_PG_URL=postgresql://postgres:redev@127.0.0.1:5432/app_demo REDBV_MYSQL_URL=mysql://root:redev@127.0.0.1:3306/app_demo REDBV_CLICKHOUSE_URL=http://default:redev@127.0.0.1:8123/app_demo cargo test --test vqb_equivalence_it`

use re_dbviewer_lib::db::{ConnectionConfig, Permissions, SavedConnection, SessionState};
use serde_json::Value;
use std::collections::BTreeMap;

const ID: &str = "vqb_it";

fn open(engine: &str, cfg: ConnectionConfig) -> SessionState {
    let s = SessionState::new();
    s.open(SavedConnection {
        id: ID.into(),
        name: ID.into(),
        engine: engine.into(),
        is_favorite: false,
        accent_color: "#2563eb".into(),
        config: cfg,
        permissions: Permissions { allow_select: true, allow_insert: false, allow_update: false, allow_delete: false, allow_ddl: false },
    })
    .expect("connect");
    s
}

fn url_session(engine: &str, var: &str, def_port: &str) -> Option<SessionState> {
    let url = std::env::var(var).ok()?;
    let rest = url.split_once("://").map_or(url.as_str(), |(_, r)| r);
    let (auth, hostdb) = rest.rsplit_once('@').unwrap_or(("", rest));
    let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
    let (hostport, db) = hostdb.split_once('/').unwrap_or((hostdb, ""));
    let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, def_port));
    Some(open(engine, ConnectionConfig {
        host: Some(host.into()),
        port: port.parse().ok(),
        user: Some(user.into()),
        password: Some(pass.into()),
        database: Some(db.split('?').next().unwrap_or("").into()),
        ..Default::default()
    }))
}

/// Sorted row set as strings, so strategies can be compared regardless of order.
fn run(s: &SessionState, sql: &str) -> Result<Vec<String>, String> {
    let mut rows: Vec<String> = s.run_sql_on(Some(ID), sql)?.rows.iter().map(|r| Value::Array(r.clone()).to_string()).collect();
    rows.sort();
    Ok(rows)
}

fn scalar(s: &SessionState, sql: &str) -> Result<Value, String> {
    s.run_sql_on(Some(ID), sql)?.rows.first().and_then(|r| r.first()).cloned().ok_or_else(|| "no row".into())
}

fn is_true(v: &Value) -> bool {
    matches!(v, Value::Bool(true)) || v.as_i64() == Some(1) || v.as_str().is_some_and(|x| x == "1" || x == "t" || x == "true")
}

fn run_engine(engine: &str, s: &SessionState) {
    let fx: Value = serde_json::from_str(include_str!("fixtures/vqb_cases.json")).unwrap();
    let mine = |v: &&Value| v["engine"] == engine;
    let mut fails: Vec<String> = vec![];
    let mut results: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut n = 0;
    for c in fx["cases"].as_array().unwrap().iter().filter(mine) {
        let (id, sql) = (c["id"].as_str().unwrap(), c["sql"].as_str().unwrap());
        n += 1;
        match run(s, sql) {
            Err(e) => fails.push(format!("{id}: execution failed: {e}\n{sql}")),
            Ok(rows) => {
                if let Some(m) = c["minRows"].as_u64() {
                    if (rows.len() as u64) < m { fails.push(format!("{id}: {} rows < min {m}", rows.len())); }
                }
                if let Some(m) = c["rows"].as_u64() {
                    if rows.len() as u64 != m { fails.push(format!("{id}: {} rows != expected {m}\n{sql}", rows.len())); }
                }
                if let Some(q) = c["countSql"].as_str() {
                    let want = scalar(s, q).map(|v| v.as_i64().or_else(|| v.as_str().and_then(|x| x.parse().ok())).unwrap_or(-1)).unwrap_or(-2);
                    if rows.len() as i64 != want { fails.push(format!("{id}: {} rows != {q} = {want}", rows.len())); }
                }
                println!("{id}: {} rows", rows.len());
                groups.entry(c["group"].as_str().unwrap().into()).or_default().push(id.into());
                results.insert(id.into(), rows);
            }
        }
    }
    for (g, ids) in &groups {
        for w in ids.windows(2) {
            if results[&w[0]] != results[&w[1]] { fails.push(format!("group {g}: {} differs from {}", w[0], w[1])); }
        }
    }
    for c in fx["complements"].as_array().unwrap().iter().filter(mine) {
        let (h, d, t) = (c["has"].as_str().unwrap(), c["doesnt"].as_str().unwrap(), c["total"].as_str().unwrap());
        let (Some(h), Some(d), Some(t)) = (results.get(h), results.get(d), results.get(t)) else { continue };
        let mut u: Vec<String> = h.iter().chain(d).cloned().collect();
        u.sort();
        if &u != t { fails.push(format!("complement {}: has({}) + doesnt({}) != total({})", c["has"], h.len(), d.len(), t.len())); }
    }
    for c in fx["scalarTrue"].as_array().unwrap().iter().filter(mine) {
        let sql = c["sql"].as_str().unwrap();
        match scalar(s, sql) {
            Ok(v) if is_true(&v) => {}
            other => fails.push(format!("scalarTrue {sql}: {other:?}")),
        }
    }
    assert!(n > 0, "no cases for {engine}");
    assert!(fails.is_empty(), "{engine}: {} failure(s)\n{}", fails.len(), fails.join("\n"));
}

#[test]
fn postgres() {
    if let Some(s) = url_session("postgres", "REDBV_PG_URL", "5432") { run_engine("postgres", &s); }
}

#[test]
fn mysql() {
    if let Some(s) = url_session("mysql", "REDBV_MYSQL_URL", "3306") { run_engine("mysql", &s); }
}

#[test]
fn clickhouse() {
    if let Some(s) = url_session("clickhouse", "REDBV_CLICKHOUSE_URL", "8123") { run_engine("clickhouse", &s); }
}

#[test]
fn sqlite() {
    let path = std::env::temp_dir().join(format!("vqb_it_{}.sqlite", std::process::id()));
    let _ = std::fs::remove_file(&path);
    rusqlite::Connection::open(&path).unwrap().execute_batch(
        "CREATE TABLE posts(id INTEGER PRIMARY KEY); INSERT INTO posts VALUES (1),(2),(3);
         CREATE TABLE videos(id INTEGER PRIMARY KEY); INSERT INTO videos VALUES (1),(2),(3);
         CREATE TABLE tags(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO tags VALUES (1,'a'),(2,'b');
         CREATE TABLE taggables(tag_id INT, taggable_id INT, taggable_type TEXT);
         INSERT INTO taggables VALUES (1,1,'App\\Models\\Post'),(2,2,'App\\Models\\Post'),(1,3,'App\\Models\\Video'),(2,1,'App\\Models\\Video');
         CREATE TABLE content_types(id INTEGER PRIMARY KEY, model TEXT); INSERT INTO content_types VALUES (1,'post'),(2,'video');
         CREATE TABLE notes(id INTEGER PRIMARY KEY, content_type_id INT, object_id INT);
         INSERT INTO notes(content_type_id, object_id) VALUES (1,1),(1,1),(1,2),(2,3);",
    ).unwrap();
    let s = open("sqlite", ConnectionConfig { path: Some(path.to_string_lossy().into()), ..Default::default() });
    run_engine("sqlite", &s);
    drop(s);
    let _ = std::fs::remove_file(&path);
}

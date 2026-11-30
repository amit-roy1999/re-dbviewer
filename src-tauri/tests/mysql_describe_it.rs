//! Live regression: describing / opening MySQL tables with unusual metadata must not panic
//! (a panic aborts the whole app in release builds). Skipped unless the env var is set:
//! `REDBV_MYSQL_URL=mysql://root:redev@127.0.0.1:3306/app_demo cargo test --test mysql_describe_it`

use re_dbviewer_lib::db::{ConnectionConfig, SavedConnection, SessionState};

const ID: &str = "mysql_describe_it";

fn session() -> Option<SessionState> {
    let url = std::env::var("REDBV_MYSQL_URL").ok()?;
    let rest = url.split_once("://").map_or(url.as_str(), |(_, r)| r);
    let (auth, hostdb) = rest.rsplit_once('@').unwrap_or(("", rest));
    let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
    let (hostport, db) = hostdb.split_once('/').unwrap_or((hostdb, ""));
    let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, "3306"));
    let s = SessionState::new();
    s.open(SavedConnection {
        id: ID.into(),
        name: ID.into(),
        engine: "mysql".into(),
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

#[test]
fn describe_and_preview_tables_with_unusual_metadata() {
    let Some(s) = session() else {
        eprintln!("mysql_describe_it SKIPPED: REDBV_MYSQL_URL not set");
        return;
    };
    let run = |sql: &str| s.run_sql_on(Some(ID), sql).unwrap_or_else(|e| panic!("{sql}: {e}"));
    run("DROP TABLE IF EXISTS redbv_describe_probe");
    // functional index (COLUMN_NAME is NULL in information_schema.STATISTICS), generated column,
    // check constraint, JSON, BIT, ENUM/SET, binary + expression defaults, TIME beyond 24h.
    run("CREATE TABLE redbv_describe_probe (
           id INT AUTO_INCREMENT PRIMARY KEY,
           name VARCHAR(80) NOT NULL DEFAULT 'x',
           body JSON NULL,
           flags BIT(8) NULL,
           kind ENUM('a','b') NOT NULL DEFAULT 'a',
           tags SET('x','y') NULL,
           raw VARBINARY(8) NOT NULL DEFAULT 0xFFFE,
           created DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
           lower_name VARCHAR(80) AS (LOWER(name)) STORED,
           CONSTRAINT chk_name CHECK (CHAR_LENGTH(name) > 0),
           INDEX fx_lower ((LOWER(name))),
           INDEX ix_name (name)
         )");
    run("INSERT INTO redbv_describe_probe (name, body, flags, raw) VALUES ('Alpha', '{\"a\":1}', b'101', 0xFF00)");
    let d = s.describe_table_on(Some(ID), "redbv_describe_probe");
    let p = s.preview_table_on(ID, "redbv_describe_probe", 10, 0, &[], None);
    run("DROP TABLE IF EXISTS redbv_describe_probe");
    let d = d.expect("describe_table must not fail or panic");
    assert!(d.columns.iter().any(|c| c.name == "lower_name" && c.generated.is_some()));
    assert!(d.indexes.iter().any(|i| i.name == "ix_name"));
    p.expect("preview_table");
}

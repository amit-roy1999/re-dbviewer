//! Live `check_sql` (prepare-only syntax check) tests. Skipped unless the env var is set:
//! `REDBV_PG_URL=postgresql://postgres:redev@127.0.0.1:5432/app_demo`
//! `REDBV_MYSQL_URL=mysql://root:redev@127.0.0.1:3306/app_demo`
//! `cargo test --test sql_check_it`

use re_dbviewer_lib::db::{ConnectionConfig, SavedConnection, SessionState};

const ID: &str = "sqlcheck_it";

/// Parses `scheme://user:pass@host:port/db` into a session. None when the env var is unset.
fn session(var: &str, engine: &str, default_port: &str) -> Option<SessionState> {
    let url = std::env::var(var).ok()?;
    let rest = url.split_once("://").map_or(url.as_str(), |(_, r)| r);
    let (auth, hostdb) = rest.rsplit_once('@').unwrap_or(("", rest));
    let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
    let (hostport, db) = hostdb.split_once('/').unwrap_or((hostdb, ""));
    let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, default_port));
    let s = SessionState::new();
    s.open(SavedConnection {
        id: ID.into(),
        name: ID.into(),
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

fn check(s: &SessionState, sql: &str) -> Option<String> {
    s.check_sql_on(Some(ID), sql).expect(sql).map(|c| c.message)
}

fn run_check(var: &str, engine: &str, port: &str, int_ty: &str, syntax: &str, missing: &[&str]) {
    let Some(s) = session(var, engine, port) else {
        eprintln!("{var} not set; skipping");
        return;
    };

    let m = check(&s, "SELECT * FORM users").expect("syntax error expected");
    assert!(m.contains(syntax), "{m}");
    if engine == "postgres" {
        assert!(m.contains("(at character "), "{m}");
    }

    assert!(check(&s, "SELECT id FROM users LIMIT 1").is_none());

    let m = check(&s, "SELECT * FROM no_such_table_xyz").expect("missing table expected");
    assert!(missing.iter().any(|p| m.contains(p)), "{m}");

    assert!(check(&s, "SELECT 1; SELECT 2").is_none(), "multi-statement is skipped");
    assert!(check(&s, "").is_none());

    // Never-executes proof.
    let run = |sql: &str| s.run_sql_on(Some(ID), sql).expect(sql);
    run("DROP TABLE IF EXISTS sqlcheck_scratch");
    run(&format!("CREATE TABLE sqlcheck_scratch (id {int_ty})"));
    run("INSERT INTO sqlcheck_scratch (id) VALUES (1)");
    for sql in [
        "DELETE FROM sqlcheck_scratch",
        "UPDATE sqlcheck_scratch SET id = 99",
        "DROP TABLE sqlcheck_scratch",
    ] {
        assert!(check(&s, sql).is_none(), "{sql}");
    }
    let q = run("SELECT id FROM sqlcheck_scratch");
    assert_eq!(q.rows.len(), 1, "row was deleted");
    assert_eq!(q.rows[0][0].to_string().trim_matches('"'), "1", "row was updated");
    run("DROP TABLE IF EXISTS sqlcheck_scratch");
}

#[test]
fn postgres_check_sql() {
    run_check(
        "REDBV_PG_URL",
        "postgres",
        "5432",
        "int",
        "syntax error",
        &["does not exist"],
    );
}

#[test]
fn mysql_check_sql() {
    run_check(
        "REDBV_MYSQL_URL",
        "mysql",
        "3306",
        "INT",
        "You have an error in your SQL syntax",
        &["doesn't exist", "does not exist"],
    );
}

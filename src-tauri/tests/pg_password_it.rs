//! Live PostgreSQL credential-safety test: passwords/users/databases containing spaces, quotes,
//! backslashes, `=` or `key=value` fragments must authenticate verbatim and never inject
//! connection parameters. Skipped unless `REDBV_PG_URL` is set, e.g.
//! `REDBV_PG_URL=postgresql://postgres:redev@127.0.0.1:5432/app_demo cargo test --test pg_password_it`
//! Needs a superuser (creates and drops roles `pwtest_a`, `pwtest_b`).

use re_dbviewer_lib::db::{ConnectionConfig, SavedConnection, SessionState};

const PW_A: &str = "p@ss word'\"\\x";
const PW_B: &str = "x sslmode=disable";

fn conn(id: &str, host: &str, port: u16, user: &str, pass: &str, db: &str) -> SavedConnection {
    SavedConnection {
        id: id.into(),
        name: id.into(),
        engine: "postgres".into(),
        is_favorite: false,
        accent_color: "#2563eb".into(),
        config: ConnectionConfig {
            host: Some(host.into()),
            port: Some(port),
            user: Some(user.into()),
            password: Some(pass.into()),
            database: Some(db.into()),
            ..Default::default()
        },
        permissions: Default::default(),
    }
}

/// Opens a fresh session and runs `SELECT current_user`; Err if either step fails.
fn login(host: &str, port: u16, user: &str, pass: &str, db: &str) -> Result<String, String> {
    let s = SessionState::new();
    s.open(conn("pw_it_login", host, port, user, pass, db)).map_err(|e| format!("{e:?}"))?;
    let q = s.run_sql_on(Some("pw_it_login"), "SELECT current_user").map_err(|e| format!("{e:?}"))?;
    Ok(q.rows[0][0].to_string().trim_matches('"').to_string())
}

/// Revokes the database grant (PostgreSQL refuses to drop a role that still holds privileges),
/// then drops the roles. Safe when the roles do not exist.
fn cleanup(admin: &SessionState, db: &str) {
    for r in ["pwtest_a", "pwtest_b"] {
        // One plain statement per call (classifier rejects multi-statement); errors ignored.
        for q in [
            format!("REVOKE CONNECT ON DATABASE {db} FROM {r}"),
            format!("DROP OWNED BY {r}"),
            format!("DROP ROLE IF EXISTS {r}"),
        ] {
            let _ = admin.run_sql_on(Some("pw_it_admin"), &q);
        }
    }
}

#[test]
fn postgres_password_is_not_injectable() {
    let Ok(url) = std::env::var("REDBV_PG_URL") else {
        eprintln!("REDBV_PG_URL not set; skipping");
        return;
    };
    let rest = url.split_once("://").map_or(url.as_str(), |(_, r)| r);
    let (auth, hostdb) = rest.rsplit_once('@').unwrap_or(("", rest));
    let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
    let (hostport, db) = hostdb.split_once('/').unwrap_or((hostdb, ""));
    let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, "5432"));
    let port: u16 = port.parse().unwrap_or(5432);
    let db = db.split('?').next().unwrap_or("");

    let admin = SessionState::new();
    admin.open(conn("pw_it_admin", host, port, user, pass, db)).expect("admin connect");
    cleanup(&admin, db);

    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let sql = |q: String| admin.run_sql_on(Some("pw_it_admin"), &q).expect(&q);
        for (role, pw) in [("pwtest_a", PW_A), ("pwtest_b", PW_B)] {
            sql(format!("CREATE ROLE {role} LOGIN PASSWORD '{}'", pw.replace('\'', "''")));
            sql(format!("GRANT CONNECT ON DATABASE {db} TO {role}"));
        }

        // Correct passwords authenticate verbatim.
        for (role, pw) in [("pwtest_a", PW_A), ("pwtest_b", PW_B)] {
            assert_eq!(login(host, port, role, pw, db).as_deref(), Ok(role));
            // Wrong password rejected.
            assert!(login(host, port, role, &format!("{pw}x"), db).is_err(), "{role} wrong pw accepted");
        }

        // Hostile identifiers are plain (non-existent) names, never parameters: they must error.
        assert!(login(host, port, "pwtest_a", PW_A, &format!("{db} sslmode=disable")).is_err());
        assert!(login(host, port, "pwtest_a host=evil.example.com", PW_A, db).is_err());
        assert!(login(host, port, "pwtest_a", PW_A, &format!("{db}' host='evil.example.com")).is_err());
    }));

    cleanup(&admin, db);
    if let Err(e) = result {
        std::panic::resume_unwind(e);
    }
    let left = admin
        .run_sql_on(Some("pw_it_admin"), "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'pwtest\\_%'")
        .expect("count leftover roles");
    assert_eq!(left.rows[0][0].to_string().trim_matches('"'), "0", "pwtest_* roles left behind");
}

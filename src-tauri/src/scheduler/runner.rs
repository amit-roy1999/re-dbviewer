//! Runs one job on its own short-lived `SessionState`. No AppHandle: callable from a CLI later.
use super::store::{ExportFormat, Job, JobKind, RunRecord, RunStatus};
use crate::db::{
    classify_sql, rows_to_csv, rows_to_inserts, SavedConnection, SchemaNode, SessionState, SqlKind,
    EXPORT_ROW_CAP,
};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Cancel handle shared between the run thread and `scheduler_cancel`.
#[derive(Default)]
pub struct RunCancel {
    flag: AtomicBool,
    sess: Mutex<Option<(Arc<SessionState>, String)>>,
}

impl RunCancel {
    pub fn cancel(&self) -> String {
        self.flag.store(true, Ordering::SeqCst);
        let s = self.sess.lock().ok().and_then(|g| g.clone());
        match s {
            Some((sess, id)) => sess.cancel_query_on(Some(&id)).unwrap_or_else(|e| e),
            None => "Cancel requested".into(),
        }
    }
    fn cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

pub fn sha256_hex(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// File-name stem for a job: `[a-z0-9_-]`, max 40 chars, never empty.
pub fn slug(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c.to_ascii_lowercase() } else { '-' })
        .take(40)
        .collect();
    let s = s.trim_matches('-');
    if s.is_empty() { "job".into() } else { s.into() }
}

fn ext(job: &Job) -> &'static str {
    match &job.kind {
        JobKind::Dump { .. } => "sql",
        JobKind::Export { format: ExportFormat::Csv, .. } => "csv",
        JobKind::Export { format: ExportFormat::Jsonl, .. } => "jsonl",
        JobKind::Export { format: ExportFormat::SqlInserts, .. } => "sql",
        JobKind::Query { .. } => "txt",
    }
}

fn human(n: u64) -> String {
    match n {
        0..=1023 => format!("{n} B"),
        1024..=1048575 => format!("{:.1} KB", n as f64 / 1024.0),
        _ => format!("{:.1} MB", n as f64 / 1048576.0),
    }
}

struct Outcome {
    status: RunStatus,
    message: String,
    output_path: Option<String>,
    rows: Option<u64>,
    bytes: Option<u64>,
}

/// Runs `job` on `conn` (already hydrated). Never panics on bad input; errors are sanitized.
pub fn run_job(job: &Job, conn: SavedConnection, cancel: &RunCancel, trigger: &str) -> RunRecord {
    let started = now_ms();
    let o = exec(job, conn, cancel).unwrap_or_else(|e| {
        let status = if cancel.cancelled() { RunStatus::Cancelled } else { RunStatus::Error };
        Outcome { status, message: crate::diagnostics::sanitize(&e), output_path: None, rows: None, bytes: None }
    });
    RunRecord {
        id: 0,
        job_id: job.id.clone(),
        started_at: started,
        finished_at: now_ms(),
        status: o.status,
        message: o.message,
        output_path: o.output_path,
        rows: o.rows,
        bytes: o.bytes,
        trigger: trigger.into(),
    }
}

fn exec(job: &Job, conn: SavedConnection, cancel: &RunCancel) -> Result<Outcome, String> {
    if conn.config.password_in_vault && conn.config.password.as_deref().unwrap_or("").is_empty() {
        return Ok(Outcome {
            status: RunStatus::Skipped,
            message: "vault locked — unlock to run scheduled tasks".into(),
            output_path: None,
            rows: None,
            bytes: None,
        });
    }
    // Fail before connecting where we can.
    if let JobKind::Query { sql, allow_writes, confirmed_hash } = &job.kind {
        if !matches!(classify_sql(sql), Ok(SqlKind::Select)) {
            if !allow_writes {
                return Err("writes are not allowed for this task".into());
            }
            if confirmed_hash.as_deref() != Some(sha256_hex(sql).as_str()) {
                return Err("SQL changed since writes were confirmed".into());
            }
        }
    }
    let engine = conn.engine.clone();
    let id = conn.id.clone();
    let sess = Arc::new(SessionState::new());
    sess.open(conn)?;
    *cancel.sess.lock().map_err(|e| e.to_string())? = Some((sess.clone(), id.clone()));
    let r = exec_open(job, &sess, &id, &engine, cancel);
    let _ = sess.close_id(Some(&id));
    r
}

fn exec_open(job: &Job, sess: &SessionState, id: &str, engine: &str, cancel: &RunCancel) -> Result<Outcome, String> {
    let i = Some(id);
    match &job.kind {
        JobKind::Query { sql, .. } => {
            if matches!(classify_sql(sql), Ok(_)) {
                let r = sess.run_sql_on(i, sql)?;
                let n = if r.columns.is_empty() { r.rows_affected.unwrap_or(0) } else { r.rows.len() as u64 };
                Ok(Outcome { status: RunStatus::Ok, message: format!("{n} rows"), output_path: None, rows: Some(n), bytes: None })
            } else {
                let n = sess.run_sql_script_on(i, sql)?;
                Ok(Outcome { status: RunStatus::Ok, message: format!("{n} statements"), output_path: None, rows: Some(n), bytes: None })
            }
        }
        JobKind::Export { sql, format } => {
            if !matches!(classify_sql(sql)?, SqlKind::Select) {
                return Err("export requires a SELECT".into());
            }
            let r = sess.run_sql_on(i, sql)?;
            if r.rows.len() > EXPORT_ROW_CAP {
                return Err(format!("result exceeds {EXPORT_ROW_CAP} rows; add LIMIT"));
            }
            let text = match format {
                ExportFormat::Csv => rows_to_csv(&r),
                ExportFormat::SqlInserts => {
                    rows_to_inserts("export", &r, matches!(engine, "mysql" | "mariadb"))?
                }
                ExportFormat::Jsonl => {
                    let mut s = String::new();
                    for row in &r.rows {
                        let o: serde_json::Map<_, _> =
                            r.columns.iter().cloned().zip(row.iter().cloned()).collect();
                        s.push_str(&serde_json::Value::Object(o).to_string());
                        s.push('\n');
                    }
                    s
                }
            };
            let (path, bytes) = write_atomic(job, |w| w.write_all(text.as_bytes()))?;
            let n = r.rows.len() as u64;
            Ok(Outcome {
                status: RunStatus::Ok,
                message: format!("{n} rows, {}", human(bytes)),
                output_path: Some(path),
                rows: Some(n),
                bytes: Some(bytes),
            })
        }
        JobKind::Dump { tables, with_data } => {
            if !matches!(engine, "sqlite" | "postgres" | "mysql" | "mariadb" | "mssql") {
                return Err("dump is SQL-only".into());
            }
            let mut names = Vec::new();
            fn walk(n: &[SchemaNode], out: &mut Vec<String>) {
                for x in n {
                    if x.kind == "table" {
                        out.push(x.name.clone());
                    }
                    walk(&x.children, out);
                }
            }
            walk(&sess.list_schema_on(i)?, &mut names);
            if let Some(t) = tables {
                names.retain(|n| t.contains(n));
            }
            let mut count = 0u64;
            let (path, bytes) = write_atomic(job, |w| {
                writeln!(w, "-- re-dbviewer scheduled dump: {}, {}, {engine}\n", job.name.replace('\n', " "), chrono::Utc::now().to_rfc3339())?;
                for t in &names {
                    if cancel.cancelled() {
                        return Err(std::io::Error::other("cancelled"));
                    }
                    let sql = sess
                        .export_table_sql_on(i, t, true, *with_data, &[], None)
                        .map_err(std::io::Error::other)?;
                    writeln!(w, "{sql}")?;
                    count += 1;
                }
                Ok(())
            })?;
            Ok(Outcome {
                status: RunStatus::Ok,
                message: format!("{count} tables, {}", human(bytes)),
                output_path: Some(path),
                rows: None,
                bytes: Some(bytes),
            })
        }
    }
}

/// Writes `<output_dir>/<slug>-<stamp>.<ext>.part`, renames on success, deletes it on failure.
fn write_atomic(
    job: &Job,
    f: impl FnOnce(&mut std::io::BufWriter<std::fs::File>) -> std::io::Result<()>,
) -> Result<(String, u64), String> {
    let dir = job.output_dir.as_deref().ok_or("output folder is required")?;
    let dir = Path::new(dir);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("output folder must be an existing absolute path".into());
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let fin = dir.join(format!("{}-{stamp}.{}", slug(&job.name), ext(job)));
    let part = PathBuf::from(format!("{}.part", fin.display()));
    let res = (|| {
        let mut w = std::io::BufWriter::new(std::fs::File::create(&part)?);
        f(&mut w)?;
        w.flush()?;
        drop(w);
        std::fs::rename(&part, &fin)?;
        std::fs::metadata(&fin).map(|m| m.len())
    })();
    match res {
        Ok(n) => Ok((fin.to_string_lossy().into_owned(), n)),
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            Err(e.to_string())
        }
    }
}

/// Deletes output files beyond the newest `keep` that this job wrote. `paths` are the run
/// `output_path`s newest first. Only direct children of `output_dir` named `<slug>-*` are touched.
pub fn prune_outputs(job: &Job, paths: &[String], keep: usize) -> usize {
    let Some(dir) = job.output_dir.as_deref().map(Path::new) else { return 0 };
    let prefix = format!("{}-", slug(&job.name));
    let mut seen = std::collections::HashSet::new();
    let mut gone = 0;
    for p in paths.iter().filter(|p| seen.insert(p.as_str())).skip(keep) {
        let p = Path::new(p);
        let mine = p.parent() == Some(dir)
            && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(&prefix));
        if mine && std::fs::remove_file(p).is_ok() {
            gone += 1;
        }
    }
    gone
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{ConnectionConfig, Permissions};
    use crate::scheduler::schedule::{MissedPolicy, Schedule};

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("redbv-sched-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn sqlite_conn(dir: &Path, perms: Permissions) -> SavedConnection {
        let path = dir.join("t.sqlite");
        let c = rusqlite::Connection::open(&path).unwrap();
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT);
             DELETE FROM users;
             INSERT INTO users VALUES (1,'a@x.com'),(2,'b,\"q\"@x.com');",
        )
        .unwrap();
        SavedConnection {
            id: "c1".into(),
            name: "t".into(),
            engine: "sqlite".into(),
            is_favorite: false,
            accent_color: "#000".into(),
            config: ConnectionConfig { path: Some(path.to_string_lossy().into()), ..Default::default() },
            permissions: perms,
        }
    }

    fn job(kind: JobKind, out: Option<&Path>) -> Job {
        Job {
            id: "j1".into(),
            name: "My Job!".into(),
            connection_id: "c1".into(),
            enabled: true,
            schedule: Schedule::Interval { minutes: 5 },
            missed: MissedPolicy::Skip,
            kind,
            output_dir: out.map(|p| p.to_string_lossy().into()),
            keep_last: 10,
            next_run_at: None,
            last_status: None,
        }
    }

    fn query(sql: &str, allow: bool, hash: Option<String>) -> JobKind {
        JobKind::Query { sql: sql.into(), allow_writes: allow, confirmed_hash: hash }
    }

    fn files(d: &Path) -> Vec<String> {
        let mut v: Vec<_> = std::fs::read_dir(d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into()).collect();
        v.sort();
        v
    }

    #[test]
    fn slug_and_hash() {
        assert_eq!(slug("My Job!"), "my-job");
        assert_eq!(slug("!!!"), "job");
        assert_eq!(sha256_hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn export_csv_jsonl_inserts_and_dump() {
        let d = tmp("exp");
        let run = |kind| run_job(&job(kind, Some(&d)), sqlite_conn(&d, Default::default()), &RunCancel::default(), "manual");
        let sql = "SELECT id, email FROM users ORDER BY id";
        let r = run(JobKind::Export { sql: sql.into(), format: ExportFormat::Csv });
        assert_eq!(r.status, RunStatus::Ok, "{}", r.message);
        assert_eq!(r.rows, Some(2));
        let csv = std::fs::read_to_string(r.output_path.unwrap()).unwrap();
        assert!(csv.starts_with("id,email\n1,a@x.com\n"));
        let r = run(JobKind::Export { sql: sql.into(), format: ExportFormat::Jsonl });
        let t = std::fs::read_to_string(r.output_path.unwrap()).unwrap();
        assert_eq!(t.lines().count(), 2);
        assert!(t.lines().next().unwrap().contains("\"email\":\"a@x.com\""));
        let r = run(JobKind::Export { sql: sql.into(), format: ExportFormat::SqlInserts });
        assert!(std::fs::read_to_string(r.output_path.unwrap()).unwrap().contains("INSERT INTO"));
        let r = run(JobKind::Dump { tables: None, with_data: true });
        assert_eq!(r.status, RunStatus::Ok, "{}", r.message);
        let t = std::fs::read_to_string(r.output_path.unwrap()).unwrap();
        assert!(t.contains("CREATE TABLE") && t.contains("INSERT INTO"));
        assert!(files(&d).iter().all(|f| !f.ends_with(".part")));
        // non-SELECT export refused
        let r = run(JobKind::Export { sql: "DELETE FROM users".into(), format: ExportFormat::Csv });
        assert_eq!(r.status, RunStatus::Error);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn query_write_gates() {
        let d = tmp("q");
        let w = "UPDATE users SET email='z' WHERE id=1";
        let run = |k, p: Permissions| run_job(&job(k, None), sqlite_conn(&d, p), &RunCancel::default(), "manual");
        assert_eq!(run(query(w, false, None), Default::default()).status, RunStatus::Error);
        let r = run(query(w, true, Some("stale".into())), Default::default());
        assert!(r.message.contains("changed since"), "{}", r.message);
        assert_eq!(run(query(w, true, Some(sha256_hex(w))), Default::default()).status, RunStatus::Ok);
        let ro = Permissions { allow_update: false, ..Default::default() };
        let r = run(query(w, true, Some(sha256_hex(w))), ro);
        assert_eq!(r.status, RunStatus::Error, "{}", r.message);
        let r = run(query("SELECT * FROM users", false, None), Default::default());
        assert_eq!((r.status, r.rows), (RunStatus::Ok, Some(2)));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn vault_locked_is_skipped() {
        let d = tmp("v");
        let mut c = sqlite_conn(&d, Default::default());
        c.config.password_in_vault = true;
        let r = run_job(&job(query("SELECT 1", false, None), None), c, &RunCancel::default(), "schedule");
        assert_eq!(r.status, RunStatus::Skipped);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn prune_only_own_files() {
        let d = tmp("prune");
        let j = job(query("SELECT 1", false, None), Some(&d));
        let mut paths = vec![];
        for n in (1..=4).rev() {
            let p = d.join(format!("my-job-2024010{n}.csv"));
            std::fs::write(&p, "x").unwrap();
            paths.push(p.to_string_lossy().into_owned());
        }
        std::fs::write(d.join("other-20240101.csv"), "x").unwrap();
        // a recorded path outside the dir and one with a foreign prefix must survive
        let outside = tmp("outside").join("my-job-1.csv");
        std::fs::write(&outside, "x").unwrap();
        paths.push(outside.to_string_lossy().into_owned());
        let foreign = d.join("other-20240101.csv");
        paths.push(foreign.to_string_lossy().into_owned());
        assert_eq!(prune_outputs(&j, &paths, 2), 2);
        assert_eq!(files(&d), ["my-job-20240103.csv", "my-job-20240104.csv", "other-20240101.csv"]);
        assert!(outside.exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// `REDBV_PG_URL=postgresql://postgres:redev@127.0.0.1:5432/app_demo cargo test live_pg_export`
    #[test]
    fn live_pg_export() {
        let Ok(url) = std::env::var("REDBV_PG_URL") else { return };
        let rest = url.split_once("://").map_or(url.as_str(), |(_, r)| r);
        let (auth, hostdb) = rest.rsplit_once('@').unwrap_or(("", rest));
        let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
        let (hostport, db) = hostdb.split_once('/').unwrap_or((hostdb, ""));
        let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, "5432"));
        let conn = SavedConnection {
            id: "pg".into(),
            name: "pg".into(),
            engine: "postgres".into(),
            is_favorite: false,
            accent_color: "#000".into(),
            config: ConnectionConfig {
                host: Some(host.into()),
                port: port.parse().ok(),
                user: Some(user.into()),
                password: Some(pass.into()),
                database: Some(db.split('?').next().unwrap_or("").into()),
                ..Default::default()
            },
            permissions: Default::default(),
        };
        let d = tmp("pg");
        let k = JobKind::Export { sql: "SELECT * FROM public.users LIMIT 100".into(), format: ExportFormat::Csv };
        let r = run_job(&job(k, Some(&d)), conn, &RunCancel::default(), "manual");
        assert_eq!(r.status, RunStatus::Ok, "{}", r.message);
        let t = std::fs::read_to_string(r.output_path.unwrap()).unwrap();
        assert_eq!(t.lines().count(), 101);
        let _ = std::fs::remove_dir_all(&d);
    }
}

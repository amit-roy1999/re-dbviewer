//! Job/run persistence (own sqlite file) plus the job model shared with the UI.
use super::schedule::{MissedPolicy, Schedule};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const MAX_RUNS_PER_JOB: i64 = 200;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub name: String,
    pub connection_id: String,
    pub enabled: bool,
    pub schedule: Schedule,
    pub missed: MissedPolicy,
    pub kind: JobKind,
    pub output_dir: Option<String>,
    pub keep_last: u32,
    /// unix ms
    pub next_run_at: Option<i64>,
    pub last_status: Option<RunStatus>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum JobKind {
    #[serde(rename_all = "camelCase")]
    Dump { tables: Option<Vec<String>>, with_data: bool },
    #[serde(rename_all = "camelCase")]
    Query { sql: String, allow_writes: bool, confirmed_hash: Option<String> },
    #[serde(rename_all = "camelCase")]
    Export { sql: String, format: ExportFormat },
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ExportFormat {
    Csv,
    Jsonl,
    SqlInserts,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    Ok,
    Error,
    Skipped,
    Cancelled,
}

impl RunStatus {
    fn as_str(self) -> &'static str {
        match self {
            RunStatus::Ok => "ok",
            RunStatus::Error => "error",
            RunStatus::Skipped => "skipped",
            RunStatus::Cancelled => "cancelled",
        }
    }
    fn parse(s: &str) -> RunStatus {
        match s {
            "ok" => RunStatus::Ok,
            "skipped" => RunStatus::Skipped,
            "cancelled" => RunStatus::Cancelled,
            _ => RunStatus::Error,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    /// Ignored on insert (autoincrement); set on read.
    pub id: i64,
    pub job_id: String,
    pub started_at: i64,
    pub finished_at: i64,
    pub status: RunStatus,
    pub message: String,
    pub output_path: Option<String>,
    pub rows: Option<u64>,
    pub bytes: Option<u64>,
    /// "schedule" | "manual" | "missed"
    pub trigger: String,
}

/// Not thread-safe by itself; the scheduler wraps it in a `Mutex`.
pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Store, String> {
        Self::init(Connection::open(path).map_err(|e| e.to_string())?)
    }

    #[cfg(test)]
    fn memory() -> Result<Store, String> {
        Self::init(Connection::open_in_memory().map_err(|e| e.to_string())?)
    }

    fn init(conn: Connection) -> Result<Store, String> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS runs(
               id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL,
               started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL,
               status TEXT NOT NULL, message TEXT NOT NULL, output_path TEXT,
               rows INTEGER, bytes INTEGER, trigger TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS runs_job ON runs(job_id, id);",
        )
        .map_err(|e| e.to_string())?;
        Ok(Store { conn })
    }

    pub fn list_jobs(&self) -> Result<Vec<Job>, String> {
        let mut st = self.conn.prepare("SELECT json FROM jobs ORDER BY rowid").map_err(|e| e.to_string())?;
        let rows = st.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            // A corrupt row is skipped rather than hiding every job.
            if let Ok(j) = serde_json::from_str(&r.map_err(|e| e.to_string())?) {
                out.push(j);
            }
        }
        Ok(out)
    }

    pub fn get_job(&self, id: &str) -> Result<Option<Job>, String> {
        let r: Option<String> = self
            .conn
            .query_row("SELECT json FROM jobs WHERE id=?1", [id], |r| r.get(0))
            .map(Some)
            .or_else(|e| if e == rusqlite::Error::QueryReturnedNoRows { Ok(None) } else { Err(e) })
            .map_err(|e| e.to_string())?;
        r.map(|s| serde_json::from_str(&s).map_err(|e| e.to_string())).transpose()
    }

    /// Insert or replace by `job.id`.
    pub fn save_job(&self, job: &Job) -> Result<(), String> {
        let json = serde_json::to_string(job).map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "INSERT INTO jobs(id,json) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET json=excluded.json",
                params![job.id, json],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Deletes the job and its runs (output files are never touched).
    pub fn delete_job(&self, id: &str) -> Result<(), String> {
        self.conn.execute("DELETE FROM runs WHERE job_id=?1", [id]).map_err(|e| e.to_string())?;
        self.conn.execute("DELETE FROM jobs WHERE id=?1", [id]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Inserts and prunes to the last `MAX_RUNS_PER_JOB`; returns the row id.
    pub fn insert_run(&self, r: &RunRecord) -> Result<i64, String> {
        self.conn
            .execute(
                "INSERT INTO runs(job_id,started_at,finished_at,status,message,output_path,rows,bytes,trigger)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![
                    r.job_id, r.started_at, r.finished_at, r.status.as_str(), r.message,
                    r.output_path, r.rows.map(|v| v as i64), r.bytes.map(|v| v as i64), r.trigger
                ],
            )
            .map_err(|e| e.to_string())?;
        let id = self.conn.last_insert_rowid();
        self.conn
            .execute(
                "DELETE FROM runs WHERE job_id=?1 AND id NOT IN
                 (SELECT id FROM runs WHERE job_id=?1 ORDER BY id DESC LIMIT ?2)",
                params![r.job_id, MAX_RUNS_PER_JOB],
            )
            .map_err(|e| e.to_string())?;
        Ok(id)
    }

    /// Newest first; `limit` clamped to 1..=500 (default 50).
    pub fn list_runs(&self, job_id: Option<&str>, limit: Option<u32>) -> Result<Vec<RunRecord>, String> {
        let limit = limit.unwrap_or(50).clamp(1, 500) as i64;
        let mut st = self
            .conn
            .prepare(
                "SELECT id,job_id,started_at,finished_at,status,message,output_path,rows,bytes,trigger
                 FROM runs WHERE (?1 IS NULL OR job_id=?1) ORDER BY id DESC LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = st
            .query_map(params![job_id, limit], |r| {
                Ok(RunRecord {
                    id: r.get(0)?,
                    job_id: r.get(1)?,
                    started_at: r.get(2)?,
                    finished_at: r.get(3)?,
                    status: RunStatus::parse(&r.get::<_, String>(4)?),
                    message: r.get(5)?,
                    output_path: r.get(6)?,
                    rows: r.get::<_, Option<i64>>(7)?.map(|v| v as u64),
                    bytes: r.get::<_, Option<i64>>(8)?.map(|v| v as u64),
                    trigger: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(id: &str) -> Job {
        Job {
            id: id.into(),
            name: "n".into(),
            connection_id: "c".into(),
            enabled: true,
            schedule: Schedule::Daily { at: "02:00".into() },
            missed: MissedPolicy::Skip,
            kind: JobKind::Query { sql: "select 1".into(), allow_writes: false, confirmed_hash: None },
            output_dir: None,
            keep_last: 10,
            next_run_at: Some(5),
            last_status: None,
        }
    }
    fn run(job_id: &str, n: i64) -> RunRecord {
        RunRecord {
            id: 0, job_id: job_id.into(), started_at: n, finished_at: n + 1, status: RunStatus::Ok,
            message: format!("m{n}"), output_path: Some("/x".into()), rows: Some(3), bytes: None, trigger: "manual".into(),
        }
    }

    #[test]
    fn job_round_trip_and_update() {
        let s = Store::memory().unwrap();
        let mut j = job("a");
        s.save_job(&j).unwrap();
        assert_eq!(s.get_job("a").unwrap(), Some(j.clone()));
        j.name = "renamed".into();
        s.save_job(&j).unwrap();
        assert_eq!(s.list_jobs().unwrap(), vec![j]);
        assert_eq!(s.get_job("zz").unwrap(), None);
    }

    #[test]
    fn prunes_to_200_per_job() {
        let s = Store::memory().unwrap();
        for n in 0..205 {
            s.insert_run(&run("a", n)).unwrap();
        }
        s.insert_run(&run("b", 1)).unwrap();
        let a = s.list_runs(Some("a"), Some(500)).unwrap();
        assert_eq!(a.len(), 200);
        assert_eq!(a[0].started_at, 204); // newest first
        assert_eq!(a[199].started_at, 5);
        assert_eq!(s.list_runs(Some("b"), None).unwrap().len(), 1);
        assert_eq!(s.list_runs(None, Some(3)).unwrap().len(), 3);
    }

    #[test]
    fn delete_cascades_runs() {
        let s = Store::memory().unwrap();
        s.save_job(&job("a")).unwrap();
        s.save_job(&job("b")).unwrap();
        s.insert_run(&run("a", 1)).unwrap();
        s.insert_run(&run("b", 1)).unwrap();
        s.delete_job("a").unwrap();
        assert!(s.get_job("a").unwrap().is_none());
        assert!(s.list_runs(Some("a"), None).unwrap().is_empty());
        assert_eq!(s.list_runs(None, None).unwrap().len(), 1);
    }

    #[test]
    fn run_round_trip_fields() {
        let s = Store::memory().unwrap();
        let mut r = run("a", 7);
        r.status = RunStatus::Skipped;
        r.bytes = Some(9);
        let id = s.insert_run(&r).unwrap();
        r.id = id;
        assert_eq!(s.list_runs(Some("a"), None).unwrap(), vec![r]);
    }

    #[test]
    fn job_json_shape() {
        let v = serde_json::to_value(job("a")).unwrap();
        assert_eq!(v["connectionId"], "c");
        assert_eq!(v["kind"]["type"], "query");
        assert_eq!(v["kind"]["allowWrites"], false);
        assert_eq!(v["schedule"]["type"], "daily");
    }
}

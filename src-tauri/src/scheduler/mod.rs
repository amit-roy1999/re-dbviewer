//! In-app scheduler (plan 07): ticker thread + `scheduler_*` commands. Jobs run on plain
//! `std::thread`s (engine calls use `block_on`, which must not run inside a tokio worker).
pub mod runner;
pub mod schedule;
pub mod store;

use crate::AppState;
use chrono::{Local, TimeZone};
use runner::{now_ms, run_job, sha256_hex, RunCancel};
use schedule::{next_run, on_missed, validate, MissedAction};
use std::collections::HashMap;
use std::path::{Component, Path};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;
use store::{Job, JobKind, RunRecord, RunStatus, Store};
use tauri::{AppHandle, Emitter, Manager, State};

const TICK: Duration = Duration::from_secs(30);
/// A job later than this past its due time was missed (start-up / wake), not merely scheduled.
const MISSED_AFTER_MS: i64 = 90_000;
const MAX_CONCURRENT: usize = 2;
const MAX_SQL: usize = 1 << 20;

struct Inner {
    store: Mutex<Store>,
    running: Mutex<HashMap<String, Arc<RunCancel>>>,
    wake: (Mutex<()>, Condvar),
    app: OnceLock<AppHandle>,
}

#[derive(Clone)]
pub struct Scheduler(Arc<Inner>);

fn ms_at(ms: i64) -> chrono::DateTime<Local> {
    Local.timestamp_millis_opt(ms).single().unwrap_or_else(Local::now)
}

fn next_ms(j: &Job, after_ms: i64) -> i64 {
    next_run(&j.schedule, ms_at(after_ms)).timestamp_millis()
}

impl Scheduler {
    pub fn new(db_path: &Path) -> Result<Scheduler, String> {
        Ok(Scheduler(Arc::new(Inner {
            store: Mutex::new(Store::open(db_path)?),
            running: Mutex::new(HashMap::new()),
            wake: (Mutex::new(()), Condvar::new()),
            app: OnceLock::new(),
        })))
    }

    /// Spawns the ticker thread. Call once from `setup` after `AppState` is managed.
    pub fn start(&self, app: AppHandle) {
        let _ = self.0.app.set(app);
        let me = self.clone();
        std::thread::spawn(move || me.ticker());
    }

    fn poke(&self) {
        self.0.wake.1.notify_all();
    }

    fn with_store<T>(&self, f: impl FnOnce(&Store) -> Result<T, String>) -> Result<T, String> {
        f(&*self.0.store.lock().map_err(|e| e.to_string())?)
    }

    fn ticker(&self) {
        loop {
            let wait = self.tick().unwrap_or(TICK).clamp(Duration::from_millis(500), TICK);
            if let Ok(g) = self.0.wake.0.lock() {
                let _ = self.0.wake.1.wait_timeout(g, wait);
            }
        }
    }

    /// Starts due jobs; returns the time until the next one is due.
    fn tick(&self) -> Result<Duration, String> {
        let now = now_ms();
        let mut soonest = i64::MAX;
        for mut j in self.with_store(|s| s.list_jobs())? {
            if !j.enabled {
                continue;
            }
            let due = match j.next_run_at {
                Some(d) => d,
                None => {
                    j.next_run_at = Some(next_ms(&j, now));
                    self.with_store(|s| s.save_job(&j))?;
                    j.next_run_at.unwrap()
                }
            };
            if due > now {
                soonest = soonest.min(due);
                continue;
            }
            let (trigger, next) = if now - due > MISSED_AFTER_MS {
                match on_missed(j.missed, &j.schedule, ms_at(now)) {
                    MissedAction::RunNow => ("missed", next_ms(&j, now)),
                    MissedAction::SkipTo(t) => {
                        j.next_run_at = Some(t.timestamp_millis());
                        self.with_store(|s| s.save_job(&j))?;
                        soonest = soonest.min(j.next_run_at.unwrap());
                        continue;
                    }
                }
            } else {
                ("schedule", next_ms(&j, now))
            };
            let busy = self.0.running.lock().map_err(|e| e.to_string())?.contains_key(&j.id);
            if busy {
                let rec = self.finish_rec(&j, trigger, RunStatus::Skipped, "previous run still in progress");
                self.record(&j, rec);
            } else if self.0.running.lock().map_err(|e| e.to_string())?.len() >= MAX_CONCURRENT {
                continue; // wait for the next tick, don't advance
            } else {
                self.spawn(j.clone(), trigger)?;
            }
            j.next_run_at = Some(next);
            self.with_store(|s| s.save_job(&j))?;
            soonest = soonest.min(next);
        }
        Ok(if soonest == i64::MAX { TICK } else { Duration::from_millis((soonest - now).max(0) as u64) })
    }

    fn finish_rec(&self, j: &Job, trigger: &str, status: RunStatus, msg: &str) -> RunRecord {
        let t = now_ms();
        RunRecord {
            id: 0,
            job_id: j.id.clone(),
            started_at: t,
            finished_at: t,
            status,
            message: msg.into(),
            output_path: None,
            rows: None,
            bytes: None,
            trigger: trigger.into(),
        }
    }

    /// Persists the run, updates `last_status`, prunes old outputs and emits `scheduler://run`.
    fn record(&self, j: &Job, mut rec: RunRecord) {
        let _ = self.with_store(|s| {
            rec.id = s.insert_run(&rec)?;
            if let Some(mut cur) = s.get_job(&j.id)? {
                cur.last_status = Some(rec.status);
                s.save_job(&cur)?;
            }
            if j.keep_last > 0 && rec.output_path.is_some() {
                let paths: Vec<String> =
                    s.list_runs(Some(&j.id), Some(500))?.into_iter().filter_map(|r| r.output_path).collect();
                runner::prune_outputs(j, &paths, j.keep_last as usize);
            }
            Ok(())
        });
        if let Some(app) = self.0.app.get() {
            let _ = app.emit("scheduler://run", &rec);
        }
    }

    fn spawn(&self, j: Job, trigger: &'static str) -> Result<(), String> {
        let cancel = Arc::new(RunCancel::default());
        {
            let mut r = self.0.running.lock().map_err(|e| e.to_string())?;
            if r.contains_key(&j.id) {
                return Err("task is already running".into());
            }
            r.insert(j.id.clone(), cancel.clone());
        }
        let me = self.clone();
        std::thread::spawn(move || {
            let rec = match me.connection(&j.connection_id) {
                Ok(c) => run_job(&j, c, &cancel, trigger),
                Err(e) => me.finish_rec(&j, trigger, RunStatus::Error, &crate::diagnostics::sanitize(&e)),
            };
            me.record(&j, rec);
            if let Ok(mut r) = me.0.running.lock() {
                r.remove(&j.id);
            }
        });
        Ok(())
    }

    fn connection(&self, id: &str) -> Result<crate::db::SavedConnection, String> {
        let app = self.0.app.get().ok_or("scheduler not started")?;
        let st = app.state::<AppState>();
        let c = st.store.lock().map_err(|e| e.to_string())?.get(id)?;
        Ok(crate::hydrate(c))
    }
}

fn valid_id(id: &str) -> Result<(), String> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(())
    } else {
        Err("invalid id".into())
    }
}

/// Absolute, traversal-free, existing directory (canonicalized, never `/`).
fn check_dir(d: &str) -> Result<String, String> {
    let p = Path::new(d);
    if !p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("output folder must be an absolute path without '..'".into());
    }
    let c = std::fs::canonicalize(p).map_err(|_| "output folder does not exist".to_string())?;
    if !c.is_dir() || c.parent().is_none() {
        return Err("output folder must be an existing directory (not the root)".into());
    }
    Ok(c.to_string_lossy().into_owned())
}

/// Server-side validation + normalisation. `old` is the stored job being replaced, if any.
fn normalize(mut job: Job, old: Option<&Job>) -> Result<Job, String> {
    job.name = job.name.trim().to_string();
    if job.name.is_empty() || job.name.chars().count() > 80 {
        return Err("name must be 1-80 characters".into());
    }
    validate(&job.schedule)?;
    if job.keep_last > 1000 {
        return Err("keep last must be at most 1000".into());
    }
    job.output_dir = match job.output_dir.as_deref().map(str::trim) {
        Some(d) if !d.is_empty() => Some(check_dir(d)?),
        _ => None,
    };
    let needs_dir = !matches!(job.kind, JobKind::Query { .. });
    if needs_dir && job.output_dir.is_none() {
        return Err("output folder is required".into());
    }
    match &mut job.kind {
        JobKind::Dump { tables, .. } => {
            if tables.as_ref().is_some_and(|t| t.len() > 5000 || t.iter().any(|n| n.len() > 256)) {
                return Err("too many tables".into());
            }
        }
        JobKind::Export { sql, .. } => {
            if sql.len() > MAX_SQL {
                return Err("SQL is larger than 1 MB".into());
            }
            if !matches!(crate::db::classify_sql(sql)?, crate::db::SqlKind::Select) {
                return Err("export requires a single SELECT".into());
            }
        }
        JobKind::Query { sql, allow_writes, confirmed_hash } => {
            if sql.len() > MAX_SQL {
                return Err("SQL is larger than 1 MB".into());
            }
            if sql.trim().is_empty() {
                return Err("SQL is empty".into());
            }
            // The client can never supply a confirmation; keep it only while the SQL is unchanged.
            *confirmed_hash = match old.map(|o| &o.kind) {
                Some(JobKind::Query { sql: os, confirmed_hash: Some(h), .. }) if *allow_writes && os == sql => {
                    Some(h.clone())
                }
                _ => None,
            };
        }
    }
    Ok(job)
}

fn lookup(s: &Store, id: &str) -> Result<Job, String> {
    valid_id(id)?;
    s.get_job(id)?.ok_or_else(|| "unknown task".to_string())
}

#[tauri::command]
pub fn scheduler_list_jobs(sch: State<'_, Scheduler>) -> Result<Vec<Job>, String> {
    sch.with_store(|s| s.list_jobs())
}

#[tauri::command]
pub fn scheduler_save_job(sch: State<'_, Scheduler>, app: State<'_, AppState>, job: Job) -> Result<Job, String> {
    app.store.lock().map_err(|e| e.to_string())?.get(&job.connection_id).map_err(|_| "unknown connection")?;
    let old = if job.id.is_empty() { None } else { Some(sch.with_store(|s| lookup(s, &job.id))?) };
    let mut j = normalize(job, old.as_ref())?;
    if let Some(o) = &old {
        j.last_status = o.last_status;
    } else {
        j.id = uuid::Uuid::new_v4().to_string();
        j.last_status = None;
    }
    j.next_run_at = j.enabled.then(|| next_ms(&j, now_ms()));
    sch.with_store(|s| s.save_job(&j))?;
    sch.poke();
    Ok(j)
}

#[tauri::command]
pub fn scheduler_delete_job(sch: State<'_, Scheduler>, id: String) -> Result<(), String> {
    valid_id(&id)?;
    sch.with_store(|s| s.delete_job(&id))?;
    sch.poke();
    Ok(())
}

#[tauri::command]
pub fn scheduler_set_enabled(sch: State<'_, Scheduler>, id: String, enabled: bool) -> Result<Job, String> {
    let mut j = sch.with_store(|s| lookup(s, &id))?;
    j.enabled = enabled;
    j.next_run_at = enabled.then(|| next_ms(&j, now_ms()));
    sch.with_store(|s| s.save_job(&j))?;
    sch.poke();
    Ok(j)
}

#[tauri::command]
pub fn scheduler_run_now(sch: State<'_, Scheduler>, id: String) -> Result<(), String> {
    let j = sch.with_store(|s| lookup(s, &id))?;
    sch.spawn(j, "manual")
}

#[tauri::command]
pub fn scheduler_cancel(sch: State<'_, Scheduler>, id: String) -> Result<String, String> {
    valid_id(&id)?;
    let c = sch.0.running.lock().map_err(|e| e.to_string())?.get(&id).cloned();
    Ok(c.map_or_else(|| "Task is not running".to_string(), |c| c.cancel()))
}

#[tauri::command]
pub fn scheduler_list_runs(
    sch: State<'_, Scheduler>,
    job_id: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<RunRecord>, String> {
    if let Some(i) = &job_id {
        valid_id(i)?;
    }
    sch.with_store(|s| s.list_runs(job_id.as_deref(), limit))
}

#[tauri::command]
pub fn scheduler_confirm_writes(sch: State<'_, Scheduler>, id: String) -> Result<Job, String> {
    let mut j = sch.with_store(|s| lookup(s, &id))?;
    match &mut j.kind {
        JobKind::Query { sql, allow_writes: true, confirmed_hash } => *confirmed_hash = Some(sha256_hex(sql)),
        _ => return Err("task does not allow writes".into()),
    }
    sch.with_store(|s| s.save_job(&j))?;
    Ok(j)
}

#[cfg(test)]
mod tests {
    use super::*;
    use schedule::{MissedPolicy, Schedule};

    fn q(sql: &str, allow: bool, h: Option<&str>) -> Job {
        Job {
            id: "a".into(),
            name: " n ".into(),
            connection_id: "c".into(),
            enabled: true,
            schedule: Schedule::Interval { minutes: 1 },
            missed: MissedPolicy::Skip,
            kind: JobKind::Query { sql: sql.into(), allow_writes: allow, confirmed_hash: h.map(Into::into) },
            output_dir: None,
            keep_last: 10,
            next_run_at: None,
            last_status: None,
        }
    }

    #[test]
    fn confirmation_is_server_controlled() {
        let old = q("DELETE FROM t", true, Some("h"));
        // client-supplied hash is ignored; same SQL keeps the old one
        let j = normalize(q("DELETE FROM t", true, Some("forged")), Some(&old)).unwrap();
        assert!(matches!(j.kind, JobKind::Query { confirmed_hash: Some(ref h), .. } if h == "h"));
        assert_eq!(j.name, "n");
        // edited SQL, or writes turned off, clears it
        let j = normalize(q("DELETE FROM u", true, Some("h")), Some(&old)).unwrap();
        assert!(matches!(j.kind, JobKind::Query { confirmed_hash: None, .. }));
        let j = normalize(q("DELETE FROM t", false, None), Some(&old)).unwrap();
        assert!(matches!(j.kind, JobKind::Query { confirmed_hash: None, .. }));
        // new job never starts confirmed
        let j = normalize(q("DELETE FROM t", true, Some("forged")), None).unwrap();
        assert!(matches!(j.kind, JobKind::Query { confirmed_hash: None, .. }));
    }

    #[test]
    fn dir_and_id_validation() {
        assert!(check_dir("relative").is_err());
        assert!(check_dir("/tmp/../etc").is_err());
        assert!(check_dir("/").is_err());
        assert!(check_dir("/definitely/not/here").is_err());
        assert!(check_dir("/tmp").is_ok());
        assert!(valid_id("abc-1_2").is_ok());
        assert!(valid_id("../x").is_err() && valid_id("").is_err());
        let mut j = q("SELECT 1", false, None);
        j.kind = JobKind::Dump { tables: None, with_data: true };
        assert!(normalize(j, None).is_err()); // dump needs an output folder
    }
}

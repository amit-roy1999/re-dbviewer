//! Registry of running Redis jobs (memory scan, bulk, monitor) so the UI can cancel them by id.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

type Jobs = Mutex<HashMap<String, Arc<AtomicBool>>>;

fn jobs() -> &'static Jobs {
    static J: OnceLock<Jobs> = OnceLock::new();
    J.get_or_init(Default::default)
}

fn monitors() -> &'static Mutex<HashSet<String>> {
    static M: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

/// `^[A-Za-z0-9-]{8,64}$`
pub fn valid_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Removes the job (and monitor slot, if any) on drop.
pub struct JobGuard {
    id: String,
    monitor: Option<String>,
    pub cancel: Arc<AtomicBool>,
}

pub fn register(id: &str) -> Result<JobGuard, String> {
    if !valid_id(id) {
        return Err("invalid job id".into());
    }
    let flag = Arc::new(AtomicBool::new(false));
    let mut j = jobs().lock().unwrap_or_else(|e| e.into_inner());
    if j.contains_key(id) {
        return Err("job id already running".into());
    }
    j.insert(id.to_string(), flag.clone());
    Ok(JobGuard { id: id.to_string(), monitor: None, cancel: flag })
}

impl JobGuard {
    /// At most one MONITOR per connection.
    pub fn claim_monitor(&mut self, connection: &str) -> Result<(), String> {
        let mut m = monitors().lock().unwrap_or_else(|e| e.into_inner());
        if !m.insert(connection.to_string()) {
            return Err("a monitor is already running on this connection".into());
        }
        self.monitor = Some(connection.to_string());
        Ok(())
    }
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
        if let Some(c) = self.monitor.take() {
            monitors().lock().unwrap_or_else(|e| e.into_inner()).remove(&c);
        }
    }
}

pub fn cancel(id: &str) -> bool {
    match jobs().lock().unwrap_or_else(|e| e.into_inner()).get(id) {
        Some(f) => {
            f.store(true, Ordering::Relaxed);
            true
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_cancel() {
        assert!(valid_id("abcd-1234"));
        assert!(!valid_id("short"));
        assert!(!valid_id("has space 123"));
        assert!(!valid_id(&"a".repeat(65)));
        let g = register("job-test-0001").unwrap();
        assert!(register("job-test-0001").is_err());
        assert!(!g.cancel.load(Ordering::Relaxed));
        assert!(cancel("job-test-0001"));
        assert!(g.cancel.load(Ordering::Relaxed));
        drop(g);
        assert!(!cancel("job-test-0001"));
        let mut a = register("job-test-0002").unwrap();
        a.claim_monitor("c-unit").unwrap();
        let mut b = register("job-test-0003").unwrap();
        assert!(b.claim_monitor("c-unit").is_err());
        drop(a);
        assert!(b.claim_monitor("c-unit").is_ok());
    }
}

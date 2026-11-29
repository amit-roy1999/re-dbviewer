//! MCP limits, result shaping, masking, rate limiter and per-connection busy guard.
//!
//! Public items (for T5/T6):
//! - consts `HARD_MAX_ROWS` (re-export), `CELL_MAX_CHARS`, `RESPONSE_MAX_BYTES`, `SQL_MAX_CHARS`,
//!   `FILTERS_MAX`, `COLUMNS_MAX`, `PIPELINE_MAX_STAGES`, `MONGO_JSON_MAX_BYTES`, `LIST_TABLES_MAX`,
//!   `QUERY_TIMEOUT`, `CALLS_PER_MINUTE`, `GLOBAL_CONCURRENCY`, `SESSION_IDLE_CLOSE`, `AUDIT_KEEP`, `MASKED`
//! - `effective_limit`, `Shaped`, `shape_rows`, `cap_value`, `mask_doc`
//! - `RateLimiter::{new, check}`, `Busy::{new, try_acquire}` -> `BusyGuard` (RAII)

use serde_json::Value;
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub use super::config::HARD_MAX_ROWS;

pub const CELL_MAX_CHARS: usize = 2_000;
pub const RESPONSE_MAX_BYTES: usize = 131_072;
pub const SQL_MAX_CHARS: usize = 20_000;
pub const FILTERS_MAX: usize = 20;
pub const COLUMNS_MAX: usize = 200;
pub const PIPELINE_MAX_STAGES: usize = 30;
pub const MONGO_JSON_MAX_BYTES: usize = 16_384;
pub const LIST_TABLES_MAX: usize = 1_000;
pub const QUERY_TIMEOUT: Duration = Duration::from_secs(15);
pub const CALLS_PER_MINUTE: usize = 60;
pub const GLOBAL_CONCURRENCY: usize = 4;
pub const SESSION_IDLE_CLOSE: Duration = Duration::from_secs(300);
pub const AUDIT_KEEP: usize = 5_000;
pub const MASKED: &str = "[masked]";

const DEFAULT_LIMIT: u32 = 50;

/// None -> min(50, conn_max); otherwise clamped to 1..=min(conn_max, 300).
pub fn effective_limit(requested: Option<u32>, conn_max: u16) -> u32 {
    let max = (conn_max.min(HARD_MAX_ROWS) as u32).max(1);
    requested.unwrap_or(DEFAULT_LIMIT.min(max)).clamp(1, max)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Shaped {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub truncated: bool,
    /// "rows" | "bytes"
    pub truncated_by: Option<&'static str>,
    pub cells_truncated: u32,
}

/// Cuts strings (recursively) to `CELL_MAX_CHARS`, adding suffix `…[+N chars]`; counts cuts in `cut`.
pub fn cap_value(v: Value, cut: &mut u32) -> Value {
    match v {
        Value::String(s) => {
            let n = s.chars().count();
            if n > CELL_MAX_CHARS {
                *cut += 1;
                let mut o: String = s.chars().take(CELL_MAX_CHARS).collect();
                o.push_str(&format!("…[+{} chars]", n - CELL_MAX_CHARS));
                Value::String(o)
            } else {
                Value::String(s)
            }
        }
        Value::Array(a) => Value::Array(a.into_iter().map(|x| cap_value(x, cut)).collect()),
        Value::Object(m) => Value::Object(m.into_iter().map(|(k, x)| (k, cap_value(x, cut))).collect()),
        o => o,
    }
}

/// `rows.len() > limit` => truncated by "rows" (extra rows dropped). Masked columns become "[masked]"
/// (nulls included). Rows stop being added once the serialized total passes `RESPONSE_MAX_BYTES`.
pub fn shape_rows(columns: Vec<String>, rows: Vec<Vec<Value>>, limit: u32, masked: &[bool]) -> Shaped {
    let mut truncated_by = (rows.len() > limit as usize).then_some("rows");
    let mut out = Vec::new();
    let mut cut = 0u32;
    let mut bytes = columns.iter().map(|c| c.len() + 3).sum::<usize>();
    for row in rows.into_iter().take(limit as usize) {
        let row: Vec<Value> = row
            .into_iter()
            .enumerate()
            .map(|(i, v)| {
                if masked.get(i).copied().unwrap_or(false) {
                    Value::String(MASKED.into())
                } else {
                    cap_value(v, &mut cut)
                }
            })
            .collect();
        let sz = serde_json::to_string(&row).map(|s| s.len() + 1).unwrap_or(0);
        if bytes + sz > RESPONSE_MAX_BYTES {
            truncated_by = Some("bytes");
            break;
        }
        bytes += sz;
        out.push(row);
    }
    Shaped { columns, rows: out, truncated: truncated_by.is_some(), truncated_by, cells_truncated: cut }
}

/// Replaces values whose dotted path (`a.b.c`; arrays add no segment) is masked with "[masked]".
pub fn mask_doc(doc: Value, is_masked: &dyn Fn(&str) -> bool) -> Value {
    fn go(v: Value, path: &str, f: &dyn Fn(&str) -> bool) -> Value {
        match v {
            Value::Object(m) => Value::Object(
                m.into_iter()
                    .map(|(k, x)| {
                        let p = if path.is_empty() { k.clone() } else { format!("{path}.{k}") };
                        let x = if f(&p) { Value::String(MASKED.into()) } else { go(x, &p, f) };
                        (k, x)
                    })
                    .collect(),
            ),
            Value::Array(a) => Value::Array(a.into_iter().map(|x| go(x, path, f)).collect()),
            o => o,
        }
    }
    go(doc, "", is_masked)
}

/// Global sliding window of `CALLS_PER_MINUTE`.
#[derive(Default)]
pub struct RateLimiter(Mutex<VecDeque<Instant>>);

impl RateLimiter {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn check(&self) -> Result<(), String> {
        self.check_at(Instant::now())
    }
    pub(crate) fn check_at(&self, now: Instant) -> Result<(), String> {
        let mut q = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let win = Duration::from_secs(60);
        while q.front().is_some_and(|t| now.duration_since(*t) >= win) {
            q.pop_front();
        }
        if q.len() >= CALLS_PER_MINUTE {
            let wait = win.saturating_sub(now.duration_since(q[0])).as_secs() + 1;
            return Err(format!("rate limit: {CALLS_PER_MINUTE} calls/min, retry in {wait}s"));
        }
        q.push_back(now);
        Ok(())
    }
}

/// Tracks running calls: at most one per connection and `GLOBAL_CONCURRENCY` overall. Never queues.
#[derive(Clone, Default)]
pub struct Busy(Arc<Mutex<HashSet<String>>>);

#[derive(Debug)]
pub struct BusyGuard {
    set: Arc<Mutex<HashSet<String>>>,
    id: String,
}

impl Busy {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn try_acquire(&self, conn_id: &str, conn_name: &str) -> Result<BusyGuard, String> {
        let mut s = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if s.contains(conn_id) {
            return Err(format!("busy: another MCP call is running on \"{conn_name}\"; retry"));
        }
        if s.len() >= GLOBAL_CONCURRENCY {
            return Err("busy: too many MCP calls are running; retry".into());
        }
        s.insert(conn_id.to_string());
        Ok(BusyGuard { set: self.0.clone(), id: conn_id.to_string() })
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.set.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn limits() {
        assert_eq!(effective_limit(None, 300), 50);
        assert_eq!(effective_limit(None, 20), 20);
        assert_eq!(effective_limit(Some(999), 100), 100);
        assert_eq!(effective_limit(Some(0), 100), 1);
        assert_eq!(effective_limit(Some(999), 500), 300);
        assert_eq!(effective_limit(Some(10), 100), 10);
    }

    #[test]
    fn shape_truncates_rows() {
        let rows: Vec<Vec<Value>> = (0..4).map(|i| vec![json!(i)]).collect();
        let s = shape_rows(vec!["a".into()], rows, 3, &[false]);
        assert_eq!(s.rows.len(), 3);
        assert!(s.truncated && s.truncated_by == Some("rows"));
        let s = shape_rows(vec!["a".into()], vec![vec![json!(1)]], 3, &[false]);
        assert!(!s.truncated && s.truncated_by.is_none());
    }

    #[test]
    fn shape_truncates_bytes() {
        let rows: Vec<Vec<Value>> = (0..100).map(|_| vec![json!("x".repeat(1_900))]).collect();
        let s = shape_rows(vec!["a".into()], rows, 100, &[false]);
        assert!(s.truncated && s.truncated_by == Some("bytes"));
        assert!(!s.rows.is_empty() && s.rows.len() < 100);
        assert!(serde_json::to_string(&s.rows).unwrap().len() <= RESPONSE_MAX_BYTES);
    }

    #[test]
    fn cells_capped_and_masked() {
        let s = shape_rows(
            vec!["a".into(), "b".into()],
            vec![vec![json!("y".repeat(5_000)), json!("pw")], vec![json!(1), Value::Null]],
            10,
            &[false, true],
        );
        let cell = s.rows[0][0].as_str().unwrap();
        assert!(cell.starts_with(&"y".repeat(2_000)) && cell.ends_with("…[+3000 chars]"));
        assert_eq!(s.cells_truncated, 1);
        assert_eq!(s.rows[0][1], json!("[masked]"));
        assert_eq!(s.rows[1][1], json!("[masked]"));
    }

    #[test]
    fn mask_nested() {
        let d = json!({"name":"a","password":"p","profile":{"api_key":"k","tags":[{"secret":1,"ok":2}]}});
        let m = mask_doc(d, &|p| crate::mcp::config::glob_match("*password*", p) || p.ends_with("api_key") || p.ends_with("secret"));
        assert_eq!(m, json!({"name":"a","password":"[masked]","profile":{"api_key":"[masked]","tags":[{"secret":"[masked]","ok":2}]}}));
    }

    #[test]
    fn rate_limit_61st_fails() {
        let r = RateLimiter::new();
        let t = Instant::now();
        for _ in 0..60 {
            r.check_at(t).unwrap();
        }
        assert!(r.check_at(t).unwrap_err().starts_with("rate limit: 60 calls/min, retry in "));
        r.check_at(t + Duration::from_secs(61)).unwrap();
    }

    #[test]
    fn busy_guard() {
        let b = Busy::new();
        let g = b.try_acquire("a", "A").unwrap();
        assert!(b.try_acquire("a", "A").unwrap_err().contains("busy: another MCP call is running on \"A\""));
        let _g2 = b.try_acquire("b", "B").unwrap();
        drop(g);
        let _g3 = b.try_acquire("a", "A").unwrap();
    }

    #[test]
    fn global_concurrency() {
        let b = Busy::new();
        let _g: Vec<_> = (0..4).map(|i| b.try_acquire(&i.to_string(), "n").unwrap()).collect();
        assert!(b.try_acquire("x", "n").is_err());
    }
}

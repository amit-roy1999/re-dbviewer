//! Streamed SQL results (plan 06 §3.2): rows are pushed to the webview in chunks through a
//! Tauri channel, with a credit window (backpressure), row/byte caps and engine-side stop.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::TryStreamExt;
use serde_json::Value;

use super::engines::{mssql, mysql, postgres, sqlite};

const WINDOW: u32 = 4; // unacked chunks allowed in flight
const ACK_TIMEOUT: Duration = Duration::from_secs(30);
const FLUSH_EVERY: Duration = Duration::from_millis(100);

#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StreamEvent {
    Columns { columns: Vec<String> },
    Rows { seq: u32, rows: Vec<Vec<Value>> },
}

#[derive(serde::Serialize, Debug, Default, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreamSummary {
    pub rows: u64,
    pub truncated: bool,
    pub cancelled: bool,
    pub rows_affected: Option<u64>,
    pub error: Option<String>,
}

/// How an engine loop ended without a hard error.
#[derive(Debug, PartialEq)]
pub enum End {
    Done,
    /// Server reported the statement was interrupted (cancel / KILL QUERY / interrupt).
    Interrupted,
}

pub struct Limits {
    pub max_rows: u64,
    pub max_bytes: u64,
    pub chunk_rows: usize,
}

impl Limits {
    pub fn clamped(max_rows: u32, max_bytes: u64, chunk_rows: u32) -> Self {
        Self {
            max_rows: max_rows.clamp(1, 1_000_000) as u64,
            max_bytes: max_bytes.clamp(1 << 20, 256 << 20),
            chunk_rows: chunk_rows.clamp(100, 10_000) as usize,
        }
    }
}

// ---- backpressure registry -------------------------------------------------------------

type Ack = (Mutex<u32>, Condvar); // number of acked chunks

fn registry() -> &'static Mutex<HashMap<String, Arc<Ack>>> {
    static R: OnceLock<Mutex<HashMap<String, Arc<Ack>>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

pub fn valid_stream_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Registers a stream for its lifetime; unregisters on drop.
pub struct StreamGuard {
    id: String,
    pub ack: Arc<Ack>,
}

impl StreamGuard {
    pub fn new(id: &str) -> Result<Self, String> {
        if !valid_stream_id(id) {
            return Err("invalid stream id".into());
        }
        let ack: Arc<Ack> = Arc::new((Mutex::new(0), Condvar::new()));
        let mut r = registry().lock().map_err(|e| e.to_string())?;
        if r.contains_key(id) {
            return Err("stream id already in use".into());
        }
        r.insert(id.to_string(), ack.clone());
        Ok(Self { id: id.to_string(), ack })
    }
}

impl Drop for StreamGuard {
    fn drop(&mut self) {
        if let Ok(mut r) = registry().lock() {
            r.remove(&self.id);
        }
    }
}

/// Webview confirms it consumed chunk `seq`.
pub fn ack(stream_id: &str, seq: u32) -> Result<(), String> {
    let ack = registry().lock().map_err(|e| e.to_string())?.get(stream_id).cloned();
    if let Some(a) = ack {
        let mut n = a.0.lock().map_err(|e| e.to_string())?;
        *n = (*n).max(seq.saturating_add(1));
        a.1.notify_all();
    }
    Ok(())
}

// ---- chunking sink ---------------------------------------------------------------------

pub struct Sink<'a> {
    emit: Box<dyn FnMut(StreamEvent) -> Result<(), String> + 'a>,
    ack: Option<Arc<Ack>>,
    lim: Limits,
    buf: Vec<Vec<Value>>,
    pub rows: u64,
    bytes: u64,
    seq: u32,
    last_flush: Instant,
    pub truncated: bool,
    pub cancelled: bool,
}

impl<'a> Sink<'a> {
    pub fn new(
        lim: Limits,
        ack: Option<Arc<Ack>>,
        emit: impl FnMut(StreamEvent) -> Result<(), String> + 'a,
    ) -> Self {
        Self {
            emit: Box::new(emit),
            ack,
            lim,
            buf: Vec::new(),
            rows: 0,
            bytes: 0,
            seq: 0,
            last_flush: Instant::now(),
            truncated: false,
            cancelled: false,
        }
    }

    pub fn max_rows(&self) -> u64 {
        self.lim.max_rows
    }

    pub fn columns(&mut self, columns: Vec<String>) -> Result<(), String> {
        (self.emit)(StreamEvent::Columns { columns })
    }

    /// `Ok(false)` = stop reading (cap hit or consumer gone); remaining rows must be drained, not sent.
    pub fn push(&mut self, row: Vec<Value>) -> Result<bool, String> {
        if self.truncated || self.cancelled {
            return Ok(false);
        }
        // ponytail: per-row serialisation for the byte estimate; fine vs. IPC cost, cheapen if profiled hot.
        let len = serde_json::to_string(&row).map(|s| s.len() as u64).unwrap_or(0);
        if self.rows >= self.lim.max_rows || self.bytes + len > self.lim.max_bytes {
            self.truncated = true;
            return Ok(false);
        }
        self.rows += 1;
        self.bytes += len;
        self.buf.push(row);
        if self.buf.len() >= self.lim.chunk_rows || self.last_flush.elapsed() >= FLUSH_EVERY {
            self.flush()?;
        }
        Ok(!self.cancelled)
    }

    pub fn flush(&mut self) -> Result<(), String> {
        if self.buf.is_empty() {
            return Ok(());
        }
        if let Some(a) = &self.ack {
            let mut acked = a.0.lock().map_err(|e| e.to_string())?;
            while self.seq.saturating_sub(*acked) >= WINDOW {
                let (g, t) = a.1.wait_timeout(acked, ACK_TIMEOUT).map_err(|e| e.to_string())?;
                acked = g;
                if t.timed_out() && self.seq.saturating_sub(*acked) >= WINDOW {
                    self.cancelled = true; // webview gone
                    self.buf.clear();
                    return Ok(());
                }
            }
        }
        let rows = std::mem::take(&mut self.buf);
        (self.emit)(StreamEvent::Rows { seq: self.seq, rows })?;
        self.seq += 1;
        self.last_flush = Instant::now();
        Ok(())
    }

    /// Final flush + summary. A hard `err` after output became visible is reported inside the
    /// summary; before any output it is returned as `Err`.
    pub fn finish(mut self, res: Result<End, String>) -> Result<StreamSummary, String> {
        let _ = self.flush();
        let mut s = StreamSummary {
            rows: self.rows,
            truncated: self.truncated,
            cancelled: self.cancelled,
            ..Default::default()
        };
        match res {
            Ok(End::Interrupted) if !self.truncated => s.cancelled = true,
            Ok(_) => {}
            Err(_) if self.truncated => {} // error while draining after our own stop
            Err(e) if self.seq > 0 => s.error = Some(e),
            Err(e) => return Err(e),
        }
        Ok(s)
    }
}

// ---- engines ---------------------------------------------------------------------------

pub(crate) fn sqlite_stream(
    db: &rusqlite::Connection,
    sql: &str,
    sink: &mut Sink,
) -> Result<End, String> {
    let int = |e: &rusqlite::Error| {
        matches!(e, rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::OperationInterrupted)
    };
    let mut stmt = db.prepare(sql).map_err(sqlite::sqlite_err)?;
    let cols: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let n = cols.len();
    sink.columns(cols)?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    loop {
        match rows.next() {
            Ok(Some(r)) => {
                let mut vals = Vec::with_capacity(n);
                for i in 0..n {
                    vals.push(sqlite::value_to_json(r.get_ref(i).map_err(|e| e.to_string())?));
                }
                if !sink.push(vals)? {
                    return Ok(End::Done); // dropping the statement stops stepping
                }
            }
            Ok(None) => return Ok(End::Done),
            Err(e) if int(&e) => return Ok(End::Interrupted),
            Err(e) => return Err(e.to_string()),
        }
    }
}

pub(crate) async fn pg_stream(
    client: &tokio_postgres::Client,
    sql: &str,
    sink: &mut Sink<'_>,
    stop: &(dyn Fn() + Sync),
) -> Result<End, String> {
    use tokio_postgres::error::SqlState;
    let stmt = client.prepare(sql).await.map_err(postgres::pg_err)?;
    sink.columns(stmt.columns().iter().map(|c| c.name().to_string()).collect())?;
    let params: [&(dyn tokio_postgres::types::ToSql + Sync); 0] = [];
    let stream = client
        .query_raw(&stmt, params)
        .await
        .map_err(postgres::pg_err)?;
    futures_util::pin_mut!(stream);
    let mut stopped = false;
    loop {
        match stream.try_next().await {
            Ok(Some(row)) => {
                if !stopped && !sink.push(postgres::row_to_json(&row))? {
                    stopped = true;
                    stop(); // then drain: the server ends the stream with 57014
                }
            }
            Ok(None) => return Ok(End::Done),
            Err(e) if e.code() == Some(&SqlState::QUERY_CANCELED) => return Ok(End::Interrupted),
            Err(e) => return Err(postgres::pg_err(e)),
        }
    }
}

pub(crate) async fn mysql_stream(
    conn: &mut mysql_async::Conn,
    sql: &str,
    sink: &mut Sink<'_>,
    stop: &(dyn Fn() + Sync),
) -> Result<End, String> {
    use mysql_async::prelude::Queryable;
    let mut result = conn.query_iter(sql).await.map_err(|e| e.to_string())?;
    let columns: Vec<String> = result
        .columns_ref()
        .iter()
        .map(|c| String::from_utf8_lossy(c.name_ref()).into_owned())
        .collect();
    let n = columns.len();
    sink.columns(columns)?;
    let interrupted = |e: &mysql_async::Error| {
        matches!(e, mysql_async::Error::Server(s) if s.code == 1317)
    };
    let mut end = End::Done;
    loop {
        match result.next().await {
            Ok(Some(row)) => {
                if !sink.push(mysql::mysql_row_to_json(&row, n))? {
                    stop();
                    break;
                }
            }
            Ok(None) => break,
            Err(e) if interrupted(&e) => {
                end = End::Interrupted;
                break;
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    // Required before the connection can run another query.
    match result.drop_result().await {
        Ok(_) => Ok(end),
        Err(e) if interrupted(&e) => Ok(End::Interrupted),
        Err(e) => Err(e.to_string()),
    }
}

pub(crate) async fn mssql_stream(
    client: &mut mssql::MssqlClient,
    sql: &str,
    sink: &mut Sink<'_>,
) -> Result<End, String> {
    use tiberius::QueryItem;
    // Fixed statements, never concatenated with user SQL. +1 row only flags `truncated`.
    let limit = sink.max_rows() + 1;
    client
        .simple_query(format!("SET ROWCOUNT {limit}"))
        .await
        .map_err(|e| e.to_string())?
        .into_results()
        .await
        .map_err(|e| e.to_string())?;
    let res = async {
        let mut stream = client.simple_query(sql).await.map_err(|e| e.to_string())?;
        let mut n = 0;
        let mut first_set = true;
        while let Some(item) = stream.try_next().await.map_err(|e| e.to_string())? {
            match item {
                QueryItem::Metadata(m) if first_set => {
                    let cols: Vec<String> = m.columns().iter().map(|c| c.name().to_string()).collect();
                    n = cols.len();
                    sink.columns(cols)?;
                    first_set = false;
                }
                QueryItem::Row(r) if !first_set && r.result_index() == 0 => {
                    // keep draining after a stop; push() just returns false
                    sink.push(mssql::mssql_row_to_json(&r, n))?;
                }
                _ => {}
            }
        }
        Ok(End::Done)
    }
    .await;
    let reset = client
        .simple_query("SET ROWCOUNT 0")
        .await
        .map_err(|e| e.to_string())
        .and_then(|_| Ok(()));
    match (res, reset) {
        (Ok(e), Ok(())) => Ok(e),
        (Err(e), _) | (Ok(_), Err(e)) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lim(rows: u32, bytes: u64, chunk: u32) -> Limits {
        Limits::clamped(rows, bytes, chunk)
    }

    fn seeded() -> rusqlite::Connection {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE t(a INTEGER, b TEXT);
             WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1000)
             INSERT INTO t SELECT i, 'row' || i FROM n;",
        )
        .unwrap();
        c
    }

    fn run(rows: u32, bytes: u64, chunk: u32, sql: &str) -> (StreamSummary, Vec<StreamEvent>) {
        let db = seeded();
        let mut ev = Vec::new();
        let s = {
            let mut sink = Sink::new(lim(rows, bytes, chunk), None, |e| {
                ev.push(e);
                Ok(())
            });
            let r = sqlite_stream(&db, sql, &mut sink);
            sink.finish(r).unwrap()
        };
        (s, ev)
    }

    #[test]
    fn streams_all_rows_in_chunks() {
        let (s, ev) = run(10_000, 64 << 20, 100, "SELECT a, b FROM t ORDER BY a");
        assert_eq!(s, StreamSummary { rows: 1000, ..Default::default() });
        assert!(matches!(&ev[0], StreamEvent::Columns { columns } if columns == &["a", "b"]));
        let seqs: Vec<u32> = ev.iter().filter_map(|e| match e {
            StreamEvent::Rows { seq, rows } => { assert_eq!(rows.len(), 100); Some(*seq) }
            _ => None,
        }).collect();
        assert_eq!(seqs, (0..10).collect::<Vec<_>>());
    }

    #[test]
    fn row_cap_truncates() {
        let (s, ev) = run(250, 64 << 20, 100, "SELECT a FROM t");
        assert_eq!((s.rows, s.truncated, s.cancelled), (250, true, false));
        let total: usize = ev.iter().map(|e| match e { StreamEvent::Rows { rows, .. } => rows.len(), _ => 0 }).sum();
        assert_eq!(total, 250);
    }

    #[test]
    fn exact_cap_is_not_truncated() {
        let (s, _) = run(1000, 64 << 20, 100, "SELECT a FROM t");
        assert_eq!((s.rows, s.truncated), (1000, false));
    }

    #[test]
    fn byte_cap_truncates() {
        // 1 MiB floor; ~1100 rows of ~1 KiB text exceed it
        let (s, _) = run(1_000_000, 1, 100, "SELECT x.a, replace(hex(zeroblob(512)),'0','x') FROM t x, t y LIMIT 5000");
        assert!(s.truncated && s.rows > 0 && s.rows < 5000, "{s:?}");
    }

    #[test]
    fn error_before_output_is_err() {
        let db = seeded();
        let mut sink = Sink::new(lim(10, 1 << 20, 100), None, |_| Ok(()));
        let r = sqlite_stream(&db, "SELECT nope FROM t", &mut sink);
        assert!(sink.finish(r).is_err());
    }

    #[test]
    fn ack_window_blocks_then_unblocks() {
        let g = StreamGuard::new("test-stream-1").unwrap();
        let sent = Arc::new(Mutex::new(0u32));
        let s2 = sent.clone();
        let ack_arc = g.ack.clone();
        let h = std::thread::spawn(move || {
            let mut sink = Sink::new(lim(10_000, 64 << 20, 100), Some(ack_arc), move |e| {
                if matches!(e, StreamEvent::Rows { .. }) { *s2.lock().unwrap() += 1; }
                Ok(())
            });
            for i in 0..600 { sink.push(vec![Value::from(i)]).unwrap(); }
            sink.finish(Ok(End::Done)).unwrap()
        });
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(*sent.lock().unwrap(), WINDOW); // blocked on credit
        for seq in 0..6 { ack("test-stream-1", seq).unwrap(); }
        let s = h.join().unwrap();
        assert_eq!(s.rows, 600);
        assert!(!s.cancelled);
    }

    #[test]
    fn stream_id_validation() {
        assert!(valid_stream_id("abcd-1234"));
        assert!(!valid_stream_id("short"));
        assert!(!valid_stream_id("has space 12345"));
        assert!(StreamGuard::new("dup-stream-1").is_ok_and(|g| StreamGuard::new("dup-stream-1").is_err() && { drop(g); true }));
    }
}

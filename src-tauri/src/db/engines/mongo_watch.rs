//! Change streams (plan 12 §3.2). Engine-level: events go out through a callback, batched.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use futures_util::StreamExt;
use mongodb::bson::Document;
use mongodb::options::FullDocumentType;
use mongodb::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::time::Instant;

use super::mongo::{doc_to_json, json_to_pipeline};
use super::mongo_gridfs::{begin_transfer, cancel_transfer, finish_transfer, validate_names};

pub const MAX_WATCHES: usize = 3;
const BATCH_WINDOW: Duration = Duration::from_millis(200);
pub const NEED_REPLICA_SET: &str = "Change streams need a replica set or sharded cluster";

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WatchRequest {
    pub watch_id: String,
    pub db: String,
    pub coll: Option<String>,
    pub pipeline: Option<Value>,
    pub full_document: bool,
    pub max_batch: Option<u32>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WatchEvent {
    Batch { events: Vec<Value> },
    Error { message: String },
    Ended { reason: String },
}

static ACTIVE: AtomicUsize = AtomicUsize::new(0);

struct Slot(String);
impl Slot {
    fn take(watch_id: &str) -> Result<Slot, String> {
        if ACTIVE.fetch_add(1, Ordering::SeqCst) >= MAX_WATCHES {
            ACTIVE.fetch_sub(1, Ordering::SeqCst);
            return Err(format!("At most {MAX_WATCHES} change streams can run at once"));
        }
        let key = format!("watch:{watch_id}");
        if let Err(e) = begin_transfer(&key) {
            ACTIVE.fetch_sub(1, Ordering::SeqCst);
            return Err(e);
        }
        Ok(Slot(key))
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        finish_transfer(&self.0);
        ACTIVE.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Signals a running watch to stop; true when one was running.
pub fn stop(watch_id: &str) -> bool {
    cancel_transfer(&format!("watch:{watch_id}"))
}

/// Parses and validates the user's event filter pipeline; `$out`/`$merge` are rejected.
pub fn validate_pipeline(p: Option<&Value>) -> Result<Vec<Document>, String> {
    let stages = match p {
        None | Some(Value::Null) => return Ok(vec![]),
        Some(v) => json_to_pipeline(v)?,
    };
    for s in &stages {
        if s.contains_key("$out") || s.contains_key("$merge") {
            return Err("$out and $merge are not allowed in a change stream pipeline".into());
        }
    }
    Ok(stages)
}

fn friendly(msg: String) -> String {
    if msg.contains("40573") || msg.contains("only supported on replica sets") || msg.contains("replica set") {
        NEED_REPLICA_SET.into()
    } else {
        msg
    }
}

/// Runs until stopped, the stream ends or errors. Validation failures return `Err`; runtime
/// failures are delivered as `WatchEvent::Error` followed by `Ended`.
pub async fn run(client: &Client, req: WatchRequest, mut emit: impl FnMut(WatchEvent)) -> Result<(), String> {
    validate_names(&req.db, req.coll.as_deref().unwrap_or("x"))?;
    let pipeline = validate_pipeline(req.pipeline.as_ref())?;
    let max = req.max_batch.unwrap_or(50).clamp(1, 1000) as usize;
    let slot = Slot::take(&req.watch_id)?;
    let token = super::mongo_gridfs::token_of(&slot.0).ok_or("watch was cancelled before start")?;
    let d = client.database(&req.db);
    let fd = req.full_document.then_some(FullDocumentType::UpdateLookup);
    let started = match &req.coll {
        Some(c) => {
            let coll = d.collection::<Document>(c);
            let a = coll.watch().pipeline(pipeline);
            match fd { Some(f) => a.full_document(f).await, None => a.await }
        }
        None => {
            let a = d.watch().pipeline(pipeline);
            match fd { Some(f) => a.full_document(f).await, None => a.await }
        }
    };
    let mut stream = match started {
        Ok(s) => s.with_type::<Document>(),
        Err(e) => {
            emit(WatchEvent::Error { message: friendly(e.to_string()) });
            emit(WatchEvent::Ended { reason: "error".into() });
            return Ok(());
        }
    };
    let mut batch: Vec<Value> = Vec::new();
    let mut deadline: Option<Instant> = None;
    let reason = loop {
        let sleep = async {
            match deadline {
                Some(d) => tokio::time::sleep_until(d).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = token.cancelled() => break "stopped",
            _ = sleep => {
                deadline = None;
                emit(WatchEvent::Batch { events: std::mem::take(&mut batch) });
            }
            ev = stream.next() => match ev {
                Some(Ok(d)) => {
                    batch.push(doc_to_json(d));
                    deadline.get_or_insert(Instant::now() + BATCH_WINDOW);
                    if batch.len() >= max {
                        deadline = None;
                        emit(WatchEvent::Batch { events: std::mem::take(&mut batch) });
                    }
                }
                Some(Err(e)) => {
                    if !batch.is_empty() {
                        emit(WatchEvent::Batch { events: std::mem::take(&mut batch) });
                    }
                    emit(WatchEvent::Error { message: friendly(e.to_string()) });
                    break "error";
                }
                None => break "closed",
            }
        }
    };
    if !batch.is_empty() && reason != "error" {
        emit(WatchEvent::Batch { events: batch });
    }
    drop(stream);
    emit(WatchEvent::Ended { reason: reason.into() });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_write_stages() {
        assert!(validate_pipeline(Some(&json!([{"$match": {"operationType": "insert"}}]))).is_ok());
        assert!(validate_pipeline(Some(&json!([{"$out": "x"}]))).is_err());
        assert!(validate_pipeline(Some(&json!([{"$merge": {"into": "x"}}]))).is_err());
        assert!(validate_pipeline(Some(&json!({"a": 1}))).is_err());
        assert!(validate_pipeline(None).unwrap().is_empty());
    }

    #[test]
    fn replica_set_message() {
        assert_eq!(friendly("Command failed (Location40573): The $changeStream stage is only supported on replica sets".into()), NEED_REPLICA_SET);
        assert_eq!(friendly("boom".into()), "boom");
    }
}

//! GridFS bucket operations (plan 12 §3.1). Engine-level: no tauri types; progress goes through a callback.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::{AsyncReadExt, AsyncWriteExt};
use mongodb::bson::{doc, Bson, Document};
use mongodb::options::GridFsBucketOptions;
use mongodb::Client;
use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio_util::sync::CancellationToken;

use super::mongo::{doc_to_json, json_to_bson, to_json};

pub const CHUNK: usize = 256 * 1024;
pub const MAX_UPLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GridFsFile {
    pub id: Value,
    pub filename: String,
    pub length: u64,
    pub chunk_size: u32,
    pub upload_date: String,
    pub content_type: Option<String>,
    pub metadata: Option<Value>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    pub done: u64,
    pub total: u64,
}

// ---------- cancel map ----------

fn transfers() -> &'static Mutex<HashMap<String, CancellationToken>> {
    static M: OnceLock<Mutex<HashMap<String, CancellationToken>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

/// Registers a transfer and returns its token; `finish_transfer` must be called when done.
pub fn begin_transfer(id: &str) -> Result<CancellationToken, String> {
    if id.is_empty() || id.len() > 128 {
        return Err("invalid transfer id".into());
    }
    let mut m = transfers().lock().map_err(|e| e.to_string())?;
    if m.contains_key(id) {
        return Err("transfer id already in use".into());
    }
    let t = CancellationToken::new();
    m.insert(id.to_string(), t.clone());
    Ok(t)
}

/// Another handle to a registered token (used by the watch module).
pub fn token_of(id: &str) -> Option<CancellationToken> {
    transfers().lock().ok().and_then(|m| m.get(id).cloned())
}

pub fn finish_transfer(id: &str) {
    if let Ok(mut m) = transfers().lock() {
        m.remove(id);
    }
}

/// Returns true when a running transfer was signalled.
pub fn cancel_transfer(id: &str) -> bool {
    match transfers().lock().ok().and_then(|m| m.get(id).cloned()) {
        Some(t) => {
            t.cancel();
            true
        }
        None => false,
    }
}

// ---------- validation ----------

pub fn validate_names(db: &str, bucket: &str) -> Result<(), String> {
    for (label, v) in [("database", db), ("bucket", bucket)] {
        if v.trim().is_empty() || v.contains('$') || v.contains('\0') {
            return Err(format!("{label} name is required and must not contain '$'"));
        }
    }
    if bucket.chars().count() > 64 {
        return Err("bucket name is too long (max 64)".into());
    }
    Ok(())
}

/// Escapes regex metacharacters so a filename filter is a literal substring.
pub fn escape_regex(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 4);
    for c in s.chars() {
        if "\\.^$|?*+()[]{}-/".contains(c) {
            o.push('\\');
        }
        o.push(c);
    }
    o
}

fn bucket_of(client: &Client, db: &str, bucket: &str) -> mongodb::gridfs::GridFsBucket {
    client
        .database(db)
        .gridfs_bucket(GridFsBucketOptions::builder().bucket_name(bucket.to_string()).build())
}

fn num(d: &Document, k: &str) -> u64 {
    match d.get(k) {
        Some(Bson::Int32(n)) => (*n).max(0) as u64,
        Some(Bson::Int64(n)) => (*n).max(0) as u64,
        Some(Bson::Double(n)) => n.max(0.0) as u64,
        _ => 0,
    }
}

fn to_file(d: Document) -> GridFsFile {
    let metadata = d.get_document("metadata").ok().cloned();
    let content_type = metadata
        .as_ref()
        .and_then(|m| m.get_str("contentType").ok())
        .map(String::from)
        .or_else(|| d.get_str("contentType").ok().map(String::from));
    GridFsFile {
        id: d.get("_id").cloned().map(to_json).unwrap_or(Value::Null),
        filename: d.get_str("filename").unwrap_or("").to_string(),
        length: num(&d, "length"),
        chunk_size: num(&d, "chunkSize") as u32,
        upload_date: d
            .get_datetime("uploadDate")
            .ok()
            .and_then(|t| t.try_to_rfc3339_string().ok())
            .unwrap_or_default(),
        content_type,
        metadata: metadata.map(doc_to_json),
    }
}

// ---------- operations ----------

pub async fn list(
    client: &Client,
    db: &str,
    bucket: &str,
    name_filter: Option<&str>,
    skip: u64,
    limit: u64,
) -> Result<(Vec<GridFsFile>, u64), String> {
    use futures_util::TryStreamExt;
    validate_names(db, bucket)?;
    let limit = limit.clamp(1, 500) as i64;
    let filter = match name_filter.map(str::trim).filter(|s| !s.is_empty()) {
        Some(f) => doc! { "filename": { "$regex": escape_regex(f), "$options": "i" } },
        None => doc! {},
    };
    let coll = client.database(db).collection::<Document>(&format!("{bucket}.files"));
    let total = coll.count_documents(filter.clone()).await.map_err(|e| e.to_string())?;
    let docs: Vec<Document> = coll
        .find(filter)
        .sort(doc! { "uploadDate": -1, "_id": 1 })
        .skip(skip)
        .limit(limit)
        .await
        .map_err(|e| e.to_string())?
        .try_collect()
        .await
        .map_err(|e| e.to_string())?;
    Ok((docs.into_iter().map(to_file).collect(), total))
}

async fn find_file(client: &Client, db: &str, bucket: &str, id: &Bson) -> Result<Document, String> {
    client
        .database(db)
        .collection::<Document>(&format!("{bucket}.files"))
        .find_one(doc! { "_id": id.clone() })
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "file not found in bucket".to_string())
}

fn throttle_due(last: &mut Instant) -> bool {
    if last.elapsed() >= Duration::from_millis(100) {
        *last = Instant::now();
        true
    } else {
        false
    }
}

/// Streams a local file into the bucket. Returns the new `_id` (extended JSON).
pub async fn upload(
    client: &Client,
    db: &str,
    bucket: &str,
    path: &str,
    filename: Option<&str>,
    content_type: Option<&str>,
    cancel: &CancellationToken,
    mut on_progress: impl FnMut(TransferProgress),
) -> Result<Value, String> {
    validate_names(db, bucket)?;
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("file path must be absolute".into());
    }
    let meta = tokio::fs::metadata(p).await.map_err(|e| format!("cannot read file: {e}"))?;
    if !meta.is_file() {
        return Err("path is not a regular file".into());
    }
    let total = meta.len();
    if total > MAX_UPLOAD_BYTES {
        return Err("file is larger than the 2 GB upload limit".into());
    }
    let name = filename
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        .ok_or("filename is required")?;
    let mut file = tokio::fs::File::open(p).await.map_err(|e| format!("cannot open file: {e}"))?;
    let b = bucket_of(client, db, bucket);
    let mut up = match content_type.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ct) => b.open_upload_stream(name).metadata(doc! { "contentType": ct }).await,
        None => b.open_upload_stream(name).await,
    }
    .map_err(|e| e.to_string())?;
    let id = up.id().clone();
    let mut buf = vec![0u8; CHUNK];
    let mut done = 0u64;
    let mut last = Instant::now();
    on_progress(TransferProgress { done: 0, total });
    let res: Result<(), String> = async {
        loop {
            if cancel.is_cancelled() {
                return Err("cancelled".into());
            }
            let n = file.read(&mut buf).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            tokio::select! {
                _ = cancel.cancelled() => return Err("cancelled".into()),
                r = up.write_all(&buf[..n]) => r.map_err(|e| e.to_string())?,
            }
            done += n as u64;
            if throttle_due(&mut last) {
                on_progress(TransferProgress { done, total });
            }
        }
        up.close().await.map_err(|e| e.to_string())
    }
    .await;
    match res {
        Ok(()) => {
            on_progress(TransferProgress { done: total, total });
            Ok(to_json(id))
        }
        Err(e) => {
            let _ = up.abort().await; // removes chunks written so far
            Err(e)
        }
    }
}

/// Streams a file out of the bucket to `path`. Returns bytes written. Partial files are deleted on error/cancel.
pub async fn download(
    client: &Client,
    db: &str,
    bucket: &str,
    id: &Value,
    path: &str,
    cancel: &CancellationToken,
    mut on_progress: impl FnMut(TransferProgress),
) -> Result<u64, String> {
    validate_names(db, bucket)?;
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("file path must be absolute".into());
    }
    if tokio::fs::metadata(p).await.map(|m| m.is_dir()).unwrap_or(false) {
        return Err("target path is a directory".into());
    }
    let id = json_to_bson(id.clone())?;
    let total = num(&find_file(client, db, bucket, &id).await?, "length");
    let mut down = bucket_of(client, db, bucket)
        .open_download_stream(id)
        .await
        .map_err(|e| e.to_string())?;
    let mut out = tokio::fs::File::create(p).await.map_err(|e| format!("cannot create file: {e}"))?;
    let mut buf = vec![0u8; CHUNK];
    let mut done = 0u64;
    let mut last = Instant::now();
    on_progress(TransferProgress { done: 0, total });
    let res: Result<(), String> = async {
        loop {
            let n = tokio::select! {
                _ = cancel.cancelled() => return Err("cancelled".to_string()),
                r = down.read(&mut buf) => r.map_err(|e| e.to_string())?,
            };
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).await.map_err(|e| e.to_string())?;
            done += n as u64;
            if throttle_due(&mut last) {
                on_progress(TransferProgress { done, total });
            }
        }
        out.flush().await.map_err(|e| e.to_string())
    }
    .await;
    drop(out);
    match res {
        Ok(()) => {
            on_progress(TransferProgress { done: total.max(done), total: total.max(done) });
            Ok(done)
        }
        Err(e) => {
            let _ = tokio::fs::remove_file(p).await;
            Err(e)
        }
    }
}

pub async fn delete(client: &Client, db: &str, bucket: &str, id: &Value) -> Result<(), String> {
    validate_names(db, bucket)?;
    bucket_of(client, db, bucket)
        .delete(json_to_bson(id.clone())?)
        .await
        .map_err(|e| e.to_string())
}

pub async fn rename(client: &Client, db: &str, bucket: &str, id: &Value, new_name: &str) -> Result<(), String> {
    validate_names(db, bucket)?;
    if new_name.trim().is_empty() {
        return Err("new filename is required".into());
    }
    bucket_of(client, db, bucket)
        .rename(json_to_bson(id.clone())?, new_name.trim())
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_regex() {
        assert_eq!(escape_regex("a.b*c(d)"), "a\\.b\\*c\\(d\\)");
        assert_eq!(escape_regex("plain"), "plain");
    }

    #[test]
    fn names_validated() {
        assert!(validate_names("db", "fs").is_ok());
        assert!(validate_names("", "fs").is_err());
        assert!(validate_names("db", "a$b").is_err());
        assert!(validate_names("db", &"x".repeat(65)).is_err());
    }

    #[test]
    fn cancel_map() {
        let t = begin_transfer("t-unit").unwrap();
        assert!(begin_transfer("t-unit").is_err());
        assert!(cancel_transfer("t-unit"));
        assert!(t.is_cancelled());
        finish_transfer("t-unit");
        assert!(!cancel_transfer("t-unit"));
    }
}

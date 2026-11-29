//! `redis_*` Tauri commands. Async so a slow reply never blocks the UI thread.
//! The session lock is held only long enough to clone the multiplexed connection.

use std::future::Future;

use tauri::ipc::Channel;
use tauri::State;

use redis::aio::MultiplexedConnection;

use crate::db::redis::{
    self as redisdb, BulkAction, BulkResult, Classification, JobEvent, KeyMeta, KeyView, MemberOp,
    MemberPage, MemoryReport, MonitorResult, ScanPage, SlowlogEntry, StreamGroup,
};
use crate::db::{assert_op_allowed, OpKind};
use crate::redis_jobs;
use crate::AppState;

/// Permission-checked clone of the whole connection (needed for the MONITOR client).
fn handle(state: &State<'_, AppState>, id: Option<&str>, op: OpKind) -> Result<redisdb::RedisConn, String> {
    let h = state.session.redis_handle(id)?;
    assert_op_allowed(&h.permissions, op)?;
    Ok(h.conn)
}

async fn with_redis<T, F, Fut>(
    state: &State<'_, AppState>,
    connection_id: Option<String>,
    op: OpKind,
    f: F,
) -> Result<T, String>
where
    F: FnOnce(MultiplexedConnection) -> Fut,
    Fut: Future<Output = Result<T, String>>,
{
    f(handle(state, connection_id.as_deref(), op)?.conn).await
}

#[tauri::command]
pub async fn redis_ping(state: State<'_, AppState>, connection_id: Option<String>) -> Result<(), String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::ping(&mut c).await
    })
    .await
}

#[tauri::command]
pub async fn redis_info(state: State<'_, AppState>, connection_id: Option<String>) -> Result<String, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::version(&mut c).await
    })
    .await
}

#[tauri::command]
pub async fn redis_dbsize(state: State<'_, AppState>, connection_id: Option<String>) -> Result<i64, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::dbsize(&mut c).await
    })
    .await
}

#[tauri::command]
pub async fn redis_scan(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    cursor: String,
    pattern: String,
    count: Option<u32>,
    types: Option<bool>,
) -> Result<ScanPage, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::scan(&mut c, &cursor, &pattern, count.unwrap_or(200), types.unwrap_or(false)).await
    })
    .await
}

#[tauri::command]
pub async fn redis_key(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    key: String,
) -> Result<KeyView, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::key_view(&mut c, &key).await
    })
    .await
}

#[tauri::command]
pub async fn redis_set(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    key: String,
    value: String,
) -> Result<(), String> {
    with_redis(&state, connection_id, OpKind::Update, |mut c| async move {
        redisdb::set_string(&mut c, &key, &value).await
    })
    .await
}

#[tauri::command]
pub async fn redis_del(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    key: String,
) -> Result<i64, String> {
    with_redis(&state, connection_id, OpKind::Delete, |mut c| async move {
        redisdb::del(&mut c, &key).await
    })
    .await
}

#[tauri::command]
pub async fn redis_command(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    line: String,
) -> Result<String, String> {
    let (op, args) = redisdb::prepare(&line)?;
    with_redis(&state, connection_id, op, |mut c| async move {
        redisdb::exec(&mut c, &args).await
    })
    .await
}

#[tauri::command]
pub async fn redis_key_meta(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    key: String,
) -> Result<KeyMeta, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::key_meta(&mut c, &key).await
    })
    .await
}

#[tauri::command]
pub async fn redis_members(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    key: String,
    kind: String,
    cursor: String,
    count: Option<u32>,
    pattern: Option<String>,
) -> Result<MemberPage, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::members(&mut c, &key, &kind, &cursor, count.unwrap_or(200), pattern.as_deref()).await
    })
    .await
}

#[tauri::command]
pub async fn redis_member_write(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    key: String,
    op: MemberOp,
    create: Option<bool>,
) -> Result<i64, String> {
    let kind = op.op_kind();
    with_redis(&state, connection_id, kind, |mut c| async move {
        redisdb::member_write(&mut c, &key, &op, create.unwrap_or(false)).await
    })
    .await
}

#[tauri::command]
pub async fn redis_expire(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    key: String,
    ttl_ms: Option<i64>,
) -> Result<bool, String> {
    with_redis(&state, connection_id, OpKind::Update, |mut c| async move {
        redisdb::expire(&mut c, &key, ttl_ms).await
    })
    .await
}

#[tauri::command]
pub async fn redis_rename(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    from: String,
    to: String,
) -> Result<(), String> {
    with_redis(&state, connection_id, OpKind::Update, |mut c| async move {
        redisdb::rename(&mut c, &from, &to).await
    })
    .await
}

#[tauri::command]
pub async fn redis_stream_groups(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    key: String,
) -> Result<Vec<StreamGroup>, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::stream_groups(&mut c, &key).await
    })
    .await
}

#[tauri::command]
pub async fn redis_slowlog(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    count: u32,
) -> Result<Vec<SlowlogEntry>, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::slowlog(&mut c, count).await
    })
    .await
}

#[tauri::command]
pub async fn redis_slowlog_reset(
    state: State<'_, AppState>,
    connection_id: Option<String>,
) -> Result<(), String> {
    with_redis(&state, connection_id, OpKind::Ddl, |mut c| async move {
        redisdb::slowlog_reset(&mut c).await
    })
    .await
}

#[tauri::command]
pub async fn redis_info_raw(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    section: Option<String>,
) -> Result<String, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::info_raw(&mut c, section.as_deref()).await
    })
    .await
}

/// Pure: no connection needed.
#[tauri::command]
pub fn redis_classify(line: String) -> Classification {
    redisdb::classify_line(&line)
}

#[tauri::command]
pub fn redis_job_cancel(job_id: String) -> bool {
    redis_jobs::cancel(&job_id)
}

fn emitter(ch: &Channel<JobEvent>) -> impl FnMut(JobEvent) -> bool + Send + '_ {
    move |e| ch.send(e).is_ok()
}

#[tauri::command]
pub async fn redis_memory_scan(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    job_id: String,
    pattern: String,
    delimiter: String,
    max_keys: Option<u64>,
    on_event: Channel<JobEvent>,
) -> Result<MemoryReport, String> {
    let mut conn = handle(&state, connection_id.as_deref(), OpKind::Read)?.conn;
    let job = redis_jobs::register(&job_id)?;
    let mut emit = emitter(&on_event);
    let r = redisdb::memory_scan(&mut conn, &pattern, &delimiter, max_keys, &job.cancel, &mut emit).await;
    let _ = on_event.send(JobEvent::Done { reason: done_reason(r.as_ref().ok().map(|r| r.truncated), &job) });
    r
}

#[tauri::command]
pub async fn redis_bulk(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    job_id: String,
    pattern: String,
    action: String,
    ttl_ms: Option<i64>,
    max_keys: Option<u64>,
    on_event: Channel<JobEvent>,
) -> Result<BulkResult, String> {
    let action = BulkAction::parse(&action)?;
    // permission is checked before any scanning
    let mut conn = handle(&state, connection_id.as_deref(), action.op_kind())?.conn;
    let job = redis_jobs::register(&job_id)?;
    let mut emit = emitter(&on_event);
    let r = redisdb::bulk(&mut conn, &pattern, action, ttl_ms, max_keys, &job.cancel, &mut emit).await;
    let _ = on_event.send(JobEvent::Done { reason: done_reason(r.as_ref().ok().map(|r| r.cancelled), &job) });
    r
}

#[tauri::command]
pub async fn redis_monitor(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    job_id: String,
    max_lines: u32,
    max_secs: u32,
    on_event: Channel<JobEvent>,
) -> Result<MonitorResult, String> {
    let client = handle(&state, connection_id.as_deref(), OpKind::Ddl)?.client;
    let mut job = redis_jobs::register(&job_id)?;
    job.claim_monitor(connection_id.as_deref().unwrap_or(""))?;
    let mut emit = emitter(&on_event);
    let r = redisdb::monitor(&client, max_lines, max_secs, &job.cancel, &mut emit).await;
    let reason = r.as_ref().map(|m| m.reason.clone()).unwrap_or_else(|e| e.clone());
    let _ = on_event.send(JobEvent::Done { reason });
    r
}

fn done_reason(stopped: Option<bool>, job: &redis_jobs::JobGuard) -> String {
    match stopped {
        None => "error",
        Some(_) if job.cancel.load(std::sync::atomic::Ordering::Relaxed) => "cancelled",
        Some(true) => "stopped",
        Some(false) => "complete",
    }
    .into()
}

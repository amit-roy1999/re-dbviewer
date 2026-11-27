//! `redis_*` Tauri commands. Async so a slow reply never blocks the UI thread.
//! The session lock is held only long enough to clone the multiplexed connection.

use std::future::Future;

use tauri::State;

use redis::aio::MultiplexedConnection;

use crate::db::redis::{self as redisdb, KeyView, ScanPage};
use crate::db::{assert_op_allowed, OpKind};
use crate::AppState;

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
    let h = state.session.redis_handle(connection_id.as_deref())?;
    assert_op_allowed(&h.permissions, op)?;
    f(h.conn.conn).await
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
) -> Result<ScanPage, String> {
    with_redis(&state, connection_id, OpKind::Read, |mut c| async move {
        redisdb::scan(&mut c, &cursor, &pattern).await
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

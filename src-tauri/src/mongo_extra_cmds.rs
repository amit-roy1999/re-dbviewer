//! GridFS + change-stream commands (plan 12). Long transfers/watches are not killOp-tagged, so
//! these check permissions directly and use the cancel maps in `mongo_gridfs`.

use serde_json::Value;
use tauri::ipc::Channel;
use tauri::State;

use crate::db::mongo_gridfs::{self, GridFsFile, TransferProgress};
use crate::db::mongo_watch::{self, WatchEvent, WatchRequest};
use crate::db::{assert_op_allowed, OpKind};
use crate::AppState;

pub const GRIDFS_LIST_OP: OpKind = OpKind::Read;
pub const GRIDFS_DOWNLOAD_OP: OpKind = OpKind::Read;
pub const GRIDFS_UPLOAD_OP: OpKind = OpKind::Insert;
pub const GRIDFS_RENAME_OP: OpKind = OpKind::Update;
pub const GRIDFS_DELETE_OP: OpKind = OpKind::Delete;
pub const WATCH_OP: OpKind = OpKind::Read;

fn client_for(
    state: &State<'_, AppState>,
    connection_id: &Option<String>,
    op: OpKind,
) -> Result<mongodb::Client, String> {
    let h = state.session.mongo_handle(connection_id.as_deref())?;
    assert_op_allowed(&h.permissions, op)?;
    Ok(h.client)
}

#[derive(serde::Serialize)]
pub struct GridFsList {
    pub files: Vec<GridFsFile>,
    pub total: u64,
}

#[tauri::command]
pub async fn mongo_gridfs_list(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    bucket: String,
    name_filter: Option<String>,
    skip: u64,
    limit: u64,
) -> Result<GridFsList, String> {
    let c = client_for(&state, &connection_id, GRIDFS_LIST_OP)?;
    let (files, total) = mongo_gridfs::list(&c, &db, &bucket, name_filter.as_deref(), skip, limit).await?;
    Ok(GridFsList { files, total })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mongo_gridfs_upload(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    bucket: String,
    path: String,
    filename: Option<String>,
    content_type: Option<String>,
    transfer_id: String,
    on_progress: Channel<TransferProgress>,
) -> Result<Value, String> {
    let c = client_for(&state, &connection_id, GRIDFS_UPLOAD_OP)?;
    let token = mongo_gridfs::begin_transfer(&transfer_id)?;
    let r = mongo_gridfs::upload(
        &c, &db, &bucket, &path, filename.as_deref(), content_type.as_deref(), &token,
        |p| { let _ = on_progress.send(p); },
    )
    .await;
    mongo_gridfs::finish_transfer(&transfer_id);
    r
}

#[tauri::command]
pub async fn mongo_gridfs_download(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    bucket: String,
    id: Value,
    path: String,
    transfer_id: String,
    on_progress: Channel<TransferProgress>,
) -> Result<u64, String> {
    let c = client_for(&state, &connection_id, GRIDFS_DOWNLOAD_OP)?;
    let token = mongo_gridfs::begin_transfer(&transfer_id)?;
    let r = mongo_gridfs::download(&c, &db, &bucket, &id, &path, &token, |p| {
        let _ = on_progress.send(p);
    })
    .await;
    mongo_gridfs::finish_transfer(&transfer_id);
    r
}

#[tauri::command]
pub async fn mongo_gridfs_delete(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    bucket: String,
    id: Value,
) -> Result<(), String> {
    let c = client_for(&state, &connection_id, GRIDFS_DELETE_OP)?;
    mongo_gridfs::delete(&c, &db, &bucket, &id).await
}

#[tauri::command]
pub async fn mongo_gridfs_rename(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    bucket: String,
    id: Value,
    new_name: String,
) -> Result<(), String> {
    let c = client_for(&state, &connection_id, GRIDFS_RENAME_OP)?;
    mongo_gridfs::rename(&c, &db, &bucket, &id, &new_name).await
}

#[tauri::command]
pub fn mongo_transfer_cancel(transfer_id: String) -> bool {
    mongo_gridfs::cancel_transfer(&transfer_id)
}

#[tauri::command]
pub async fn mongo_watch_start(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    req: WatchRequest,
    on_event: Channel<WatchEvent>,
) -> Result<(), String> {
    let c = client_for(&state, &connection_id, WATCH_OP)?;
    mongo_watch::run(&c, req, |e| {
        let _ = on_event.send(e);
    })
    .await
}

#[tauri::command]
pub fn mongo_watch_stop(watch_id: String) -> bool {
    mongo_watch::stop(&watch_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn op_kinds() {
        assert_eq!(GRIDFS_LIST_OP, OpKind::Read);
        assert_eq!(GRIDFS_DOWNLOAD_OP, OpKind::Read);
        assert_eq!(GRIDFS_UPLOAD_OP, OpKind::Insert);
        assert_eq!(GRIDFS_RENAME_OP, OpKind::Update);
        assert_eq!(GRIDFS_DELETE_OP, OpKind::Delete);
        assert_eq!(WATCH_OP, OpKind::Read);
    }
}

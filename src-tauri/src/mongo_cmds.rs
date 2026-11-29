//! `mongo_*` Tauri commands. They are async so a slow query never blocks the UI thread,
//! and they only hold the session lock long enough to clone the client.

use std::future::Future;

use mongodb::bson::{doc, Bson};
use serde_json::Value;
use tauri::State;

use crate::db::mongo::{
    self, CollectionInfo, DatabaseInfo, DocsResult, ExplainRequest, FindRequest, IndexSpec,
    SearchHit, ShellRequest,
};
use crate::db::{assert_op_allowed, OpKind};
use crate::AppState;

async fn with_mongo<T, F, Fut>(
    state: &State<'_, AppState>,
    connection_id: Option<String>,
    op: OpKind,
    f: F,
) -> Result<T, String>
where
    F: FnOnce(mongodb::Client, String, String) -> Fut,
    Fut: Future<Output = Result<T, String>>,
{
    let h = state.session.mongo_handle(connection_id.as_deref())?;
    assert_op_allowed(&h.permissions, op)?;
    let tag = state.session.mongo_begin(&h)?;
    let out = f(h.client.clone(), h.default_db.clone(), tag).await;
    state.session.mongo_end(&h);
    out
}

#[tauri::command]
pub async fn mongo_ping(state: State<'_, AppState>, connection_id: Option<String>) -> Result<(), String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move { mongo::ping(&c).await }).await
}

#[tauri::command]
pub async fn mongo_default_db(state: State<'_, AppState>, connection_id: Option<String>) -> Result<String, String> {
    Ok(state.session.mongo_handle(connection_id.as_deref())?.default_db)
}

#[tauri::command]
pub async fn mongo_list_databases(
    state: State<'_, AppState>,
    connection_id: Option<String>,
) -> Result<Vec<DatabaseInfo>, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, def, _| async move {
        mongo::list_databases(&c, &def).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_list_collections(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
) -> Result<Vec<CollectionInfo>, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::list_collections(&c, &db).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_find(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    req: FindRequest,
) -> Result<DocsResult, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, tag| async move {
        mongo::find(&c, req, &tag).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_insert(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    docs: Vec<Value>,
) -> Result<Value, String> {
    with_mongo(&state, connection_id, OpKind::Insert, |c, _, _| async move {
        mongo::insert(&c, &db, &coll, docs).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_update_one(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    doc: Value,
) -> Result<Value, String> {
    with_mongo(&state, connection_id, OpKind::Update, |c, _, _| async move {
        mongo::replace_by_id(&c, &db, &coll, doc).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_delete(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    ids: Vec<Value>,
) -> Result<Value, String> {
    with_mongo(&state, connection_id, OpKind::Delete, |c, _, _| async move {
        mongo::delete_by_ids(&c, &db, &coll, ids).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_count(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    filter: Option<Value>,
) -> Result<u64, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::count(&c, &db, &coll, filter).await
    })
    .await
}

/// Console entry point: one parsed mongosh call.
#[tauri::command]
pub async fn mongo_command(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    req: ShellRequest,
) -> Result<DocsResult, String> {
    let op = mongo::shell_op_kind(&req)?;
    with_mongo(&state, connection_id, op, |c, _, tag| async move {
        mongo::run_shell(&c, req, &tag).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_run_command(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    command: Value,
) -> Result<Value, String> {
    let cmd = mongo::json_to_doc(Some(&command))?;
    let op = mongo::command_op_kind(&cmd);
    with_mongo(&state, connection_id, op, |c, _, _| async move {
        mongo::run_command(&c, &db, cmd).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_aggregate(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    pipeline: Value,
    limit: Option<i64>,
    max_time_ms: Option<u64>,
) -> Result<DocsResult, String> {
    let pipeline = mongo::json_to_pipeline(&pipeline)?;
    let writes = pipeline
        .iter()
        .any(|s| s.contains_key("$out") || s.contains_key("$merge"));
    let op = if writes { OpKind::Insert } else { OpKind::Read };
    with_mongo(&state, connection_id, op, |c, _, tag| async move {
        mongo::aggregate(&c, &db, &coll, pipeline, limit, max_time_ms, &tag).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_explain(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    req: ExplainRequest,
) -> Result<Value, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::explain(&c, req).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_sample_schema(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    sample: Option<i64>,
) -> Result<Value, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::sample_schema(&c, &db, &coll, sample.unwrap_or(1000)).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_list_indexes(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
) -> Result<Vec<Value>, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::list_indexes(&c, &db, &coll).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_create_index(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    spec: IndexSpec,
) -> Result<String, String> {
    with_mongo(&state, connection_id, OpKind::Ddl, |c, _, _| async move {
        mongo::create_index(&c, &db, &coll, spec).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_drop_index(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    name: String,
) -> Result<(), String> {
    with_mongo(&state, connection_id, OpKind::Ddl, |c, _, _| async move {
        mongo::drop_index(&c, &db, &coll, &name).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_get_validator(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
) -> Result<Value, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::get_validator(&c, &db, &coll).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_set_validator(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    validator: Value,
    level: String,
    action: String,
) -> Result<(), String> {
    with_mongo(&state, connection_id, OpKind::Ddl, |c, _, _| async move {
        mongo::set_validator(&c, &db, &coll, validator, &level, &action).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_create_collection(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    name: String,
    options: Option<mongo::CreateCollectionOptions>,
) -> Result<(), String> {
    with_mongo(&state, connection_id, OpKind::Ddl, |c, _, _| async move {
        mongo::create_collection(&c, &db, &name, options.as_ref()).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_drop_collection(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
) -> Result<(), String> {
    with_mongo(&state, connection_id, OpKind::Ddl, |c, _, _| async move {
        mongo::drop_collection(&c, &db, &coll).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_rename_collection(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    from: String,
    to: String,
) -> Result<(), String> {
    with_mongo(&state, connection_id, OpKind::Ddl, |c, _, _| async move {
        mongo::rename_collection(&c, &db, &from, &to).await
    })
    .await
}

/// MongoDB creates databases lazily, so this creates the first collection.
#[tauri::command]
pub async fn mongo_create_database(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
) -> Result<(), String> {
    with_mongo(&state, connection_id, OpKind::Ddl, |c, _, _| async move {
        mongo::create_collection(&c, db.trim(), &coll, None).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_drop_database(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
) -> Result<(), String> {
    with_mongo(&state, connection_id, OpKind::Ddl, |c, _, _| async move {
        mongo::drop_database(&c, &db).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_export(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    format: String,
    filter: Option<Value>,
    sort: Option<Value>,
) -> Result<String, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::export(&c, &db, &coll, filter, sort, &format).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_import(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
    format: String,
    data: String,
    mode: Option<String>,
) -> Result<u64, String> {
    let replace = match mode.as_deref().unwrap_or("append") {
        "append" => false,
        "replace" => true,
        other => return Err(format!("unknown import mode: {other}")),
    };
    let docs = mongo::parse_import(&data, &format)?;
    if replace {
        let h = state.session.mongo_handle(connection_id.as_deref())?;
        assert_op_allowed(&h.permissions, OpKind::Delete)?;
    }
    with_mongo(&state, connection_id, OpKind::Insert, |c, _, _| async move {
        mongo::import(&c, &db, &coll, docs, replace).await
    })
    .await
}

async fn admin_cmd(
    state: &State<'_, AppState>,
    connection_id: Option<String>,
    op: OpKind,
    db: String,
    cmd: mongodb::bson::Document,
) -> Result<Value, String> {
    with_mongo(state, connection_id, op, |c, def, _| async move {
        let target = if db.is_empty() { def } else { db };
        mongo::run_command(&c, &target, cmd).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_server_status(state: State<'_, AppState>, connection_id: Option<String>) -> Result<Value, String> {
    admin_cmd(&state, connection_id, OpKind::Read, "admin".into(), doc! { "serverStatus": 1 }).await
}

#[tauri::command]
pub async fn mongo_current_op(state: State<'_, AppState>, connection_id: Option<String>) -> Result<Value, String> {
    admin_cmd(
        &state,
        connection_id,
        OpKind::Read,
        "admin".into(),
        doc! { "currentOp": true, "active": true },
    )
    .await
}

#[tauri::command]
pub async fn mongo_kill_op(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    opid: Value,
) -> Result<Value, String> {
    let op: Bson = mongo::json_to_bson(opid)?;
    admin_cmd(&state, connection_id, OpKind::Ddl, "admin".into(), doc! { "killOp": 1, "op": op }).await
}

#[tauri::command]
pub async fn mongo_db_stats(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
) -> Result<Value, String> {
    admin_cmd(&state, connection_id, OpKind::Read, db, doc! { "dbStats": 1 }).await
}

#[tauri::command]
pub async fn mongo_coll_stats(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    coll: String,
) -> Result<Value, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::coll_stats(&c, &db, &coll).await
    })
    .await
}

#[tauri::command]
pub async fn mongo_list_users(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
) -> Result<Value, String> {
    admin_cmd(&state, connection_id, OpKind::Read, db, doc! { "usersInfo": 1 }).await
}

#[tauri::command]
pub async fn mongo_create_user(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    user: String,
    pwd: String,
    roles: Vec<Value>,
) -> Result<Value, String> {
    if user.trim().is_empty() || pwd.is_empty() {
        return Err("user name and password are required".into());
    }
    let roles = roles
        .into_iter()
        .map(mongo::json_to_bson)
        .collect::<Result<Vec<_>, _>>()?;
    admin_cmd(
        &state,
        connection_id,
        OpKind::Ddl,
        db,
        doc! { "createUser": user.trim(), "pwd": pwd, "roles": roles },
    )
    .await
}

#[tauri::command]
pub async fn mongo_drop_user(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    user: String,
) -> Result<Value, String> {
    admin_cmd(&state, connection_id, OpKind::Ddl, db, doc! { "dropUser": user }).await
}

#[tauri::command]
pub async fn mongo_rs_status(state: State<'_, AppState>, connection_id: Option<String>) -> Result<Value, String> {
    admin_cmd(
        &state,
        connection_id,
        OpKind::Read,
        "admin".into(),
        doc! { "replSetGetStatus": 1 },
    )
    .await
}

#[tauri::command]
pub async fn mongo_search(
    state: State<'_, AppState>,
    connection_id: Option<String>,
    db: String,
    term: String,
) -> Result<Vec<SearchHit>, String> {
    with_mongo(&state, connection_id, OpKind::Read, |c, _, _| async move {
        mongo::search(&c, &db, &term).await
    })
    .await
}

#[doc(hidden)]
pub mod db;
mod diagnostics;
mod builder_store;
mod connections_io;
mod mongo_cmds;
mod mongo_extra_cmds;
mod redis_cmds;
mod redis_jobs;
mod scheduler;
mod git;
mod mcp;

use db::{
    fake_data::{FakeDataPlan, FakeDataResult},
    keyring_store,
    vault::{self, VaultStatus},
    test_engine, AppStore, ConnectionConfig, Permissions, QueryResult, SavedConnection,
    SchemaNode, SessionState, TableDetails, TableFilter, TableSort,
};
use std::sync::Mutex;
use tauri::{Manager, State};

pub(crate) struct AppState {
    store: Mutex<AppStore>,
    pub(crate) session: SessionState,
}

/// One stored secret of a connection (DB password, SSH password, TLS key passphrase).
struct Slot {
    /// Appended to the connection id to form the keyring/vault key ("" keeps the legacy password key).
    suffix: &'static str,
    label: &'static str,
    get: fn(&mut ConnectionConfig) -> &mut Option<String>,
    in_keyring: fn(&mut ConnectionConfig) -> &mut bool,
    in_vault: fn(&mut ConnectionConfig) -> &mut bool,
}

const SLOTS: [Slot; 3] = [
    Slot {
        suffix: "",
        label: "Password",
        get: |c| &mut c.password,
        in_keyring: |c| &mut c.password_in_keyring,
        in_vault: |c| &mut c.password_in_vault,
    },
    Slot {
        suffix: ":ssh",
        label: "SSH password",
        get: |c| &mut c.ssh_password,
        in_keyring: |c| &mut c.ssh_password_in_keyring,
        in_vault: |c| &mut c.ssh_password_in_vault,
    },
    Slot {
        suffix: ":sslkey",
        label: "TLS key password",
        get: |c| &mut c.ssl_key_password,
        in_keyring: |c| &mut c.ssl_key_password_in_keyring,
        in_vault: |c| &mut c.ssl_key_password_in_vault,
    },
];

fn slot_key(id: &str, slot: &Slot) -> String {
    format!("{id}{}", slot.suffix)
}

fn has_secret(v: &Option<String>) -> bool {
    !v.as_deref().unwrap_or("").is_empty()
}

/// Remove every secret and storage flag (used before the first plaintext-free insert).
fn clear_all_secrets(config: &mut ConnectionConfig) {
    for s in &SLOTS {
        *(s.get)(config) = None;
        *(s.in_keyring)(config) = false;
        *(s.in_vault)(config) = false;
    }
}

/// Fill secrets of every slot from keyring or unlocked vault.
pub(crate) fn hydrate(mut c: SavedConnection) -> SavedConnection {
    for s in &SLOTS {
        if has_secret((s.get)(&mut c.config)) {
            // Legacy plaintext still in SQLite — expose for this session; migrate on save.
            continue;
        }
        let key = slot_key(&c.id, s);
        if *(s.in_keyring)(&mut c.config) {
            if let Some(pw) = keyring_store::get(&key) {
                *(s.get)(&mut c.config) = Some(pw);
                continue;
            }
        }
        if *(s.in_vault)(&mut c.config) {
            if let Ok(Ok(Some(pw))) = vault::with_vault(|v| {
                if !v.is_unlocked() {
                    return Ok(None);
                }
                v.get(&key)
            }) {
                *(s.get)(&mut c.config) = Some(pw);
            }
        }
    }
    c
}

/// Persist one slot to OS keyring, else encrypted vault. Never keeps plaintext.
fn secure_slot(id: &str, s: &Slot, config: &mut ConnectionConfig) -> Result<(), String> {
    let key = slot_key(id, s);
    let pw = (s.get)(config).clone().unwrap_or_default();

    if !config.store_password {
        keyring_store::delete(&key);
        let _ = vault::with_vault(|v| {
            if v.is_unlocked() {
                let _ = v.delete(&key);
            }
        });
        *(s.get)(config) = None;
        *(s.in_keyring)(config) = false;
        *(s.in_vault)(config) = false;
        return Ok(());
    }

    if pw.is_empty() {
        *(s.get)(config) = None;
        return Ok(());
    }

    if keyring_store::set(&key, &pw).is_ok() {
        let _ = vault::with_vault(|v| {
            if v.is_unlocked() {
                let _ = v.delete(&key);
            }
        });
        *(s.get)(config) = None;
        *(s.in_keyring)(config) = true;
        *(s.in_vault)(config) = false;
        return Ok(());
    }

    vault::with_vault(|v| {
        if !v.is_unlocked() {
            return Err(format!(
                "OS keyring unavailable and vault is locked. Unlock the vault (or create one) to store the {} securely.",
                s.label.to_lowercase()
            ));
        }
        v.set(&key, &pw)
    })??;

    keyring_store::delete(&key);
    *(s.get)(config) = None;
    *(s.in_keyring)(config) = false;
    *(s.in_vault)(config) = true;
    Ok(())
}

/// Persist all secret slots to keyring/vault. Never keeps plaintext in config_json.
fn secure_config(id: &str, mut config: ConnectionConfig) -> Result<ConnectionConfig, String> {
    for s in &SLOTS {
        secure_slot(id, s, &mut config)?;
    }
    Ok(config)
}

/// Persist config with secrets stripped; migrate legacy plaintext into keyring/vault.
fn persist_secured(
    store: &AppStore,
    id: &str,
    name: &str,
    engine: &str,
    is_favorite: bool,
    accent: &str,
    config: ConnectionConfig,
    permissions: &Permissions,
) -> Result<ConnectionConfig, String> {
    let secured = secure_config(id, config)?;
    store.update(
        id,
        name,
        engine,
        is_favorite,
        accent,
        &secured,
        permissions,
    )?;
    Ok(secured)
}

/// Migrate legacy plaintext secrets out of SQLite into keyring/vault when possible.
fn migrate_legacy_plaintext(
    store: &AppStore,
    mut c: SavedConnection,
) -> SavedConnection {
    let needs = SLOTS.iter().any(|s| {
        has_secret((s.get)(&mut c.config))
            && !*(s.in_keyring)(&mut c.config)
            && !*(s.in_vault)(&mut c.config)
    });
    if !needs {
        return c;
    }
    c.config.store_password = true;
    match persist_secured(
        store,
        &c.id,
        &c.name,
        &c.engine,
        c.is_favorite,
        &c.accent_color,
        c.config.clone(),
        &c.permissions,
    ) {
        Ok(secured) => {
            c.config = secured;
            hydrate(c)
        }
        Err(_) => c,
    }
}

/// Optional engines compiled into this build (the UI hides engines that are missing).
#[tauri::command]
fn engine_support() -> serde_json::Value {
    serde_json::json!({ "duckdb": cfg!(feature = "engine-duckdb") })
}

#[tauri::command]
fn list_connections(state: State<'_, AppState>) -> Result<Vec<SavedConnection>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let list = store.list()?;
    Ok(list
        .into_iter()
        .map(|c| migrate_legacy_plaintext(&store, c))
        .map(hydrate)
        .collect())
}

#[tauri::command]
fn save_connection(
    state: State<'_, AppState>,
    name: String,
    engine: String,
    is_favorite: bool,
    accent_color: Option<String>,
    config: ConnectionConfig,
    permissions: Permissions,
) -> Result<SavedConnection, String> {
    let accent = accent_color.as_deref().unwrap_or("#2563eb");
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let mut bare = config.clone();
    clear_all_secrets(&mut bare);
    let mut saved = store.save(&name, &engine, is_favorite, accent, &bare, &permissions)?;
    let secured = persist_secured(
        &store,
        &saved.id,
        &name,
        &engine,
        is_favorite,
        accent,
        config.clone(),
        &permissions,
    )?;
    saved.config = secured;
    // Return hydrated password for immediate connect UX when store=true.
    Ok(hydrate(saved))
}

#[tauri::command]
fn duplicate_connection(state: State<'_, AppState>, id: String) -> Result<SavedConnection, String> {
    let src = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        hydrate(store.get(&id)?)
    };
    save_connection(
        state,
        format!("{} (copy)", src.name),
        src.engine.clone(),
        false,
        Some(src.accent_color.clone()),
        src.config.clone(),
        src.permissions.clone(),
    )
}

#[tauri::command]
fn update_connection(
    state: State<'_, AppState>,
    mcp: State<'_, mcp::Mcp>,
    id: String,
    name: String,
    engine: String,
    is_favorite: bool,
    accent_color: Option<String>,
    config: ConnectionConfig,
    permissions: Permissions,
) -> Result<(), String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    // Per slot: preserve storage flags when the secret field is left blank and store remains on.
    let mut cfg = config;
    if cfg.store_password {
        let mut existing = store.get(&id)?.config;
        for s in &SLOTS {
            if !has_secret((s.get)(&mut cfg)) {
                *(s.in_keyring)(&mut cfg) = *(s.in_keyring)(&mut existing);
                *(s.in_vault)(&mut cfg) = *(s.in_vault)(&mut existing);
            }
        }
    }
    persist_secured(
        &store,
        &id,
        &name,
        &engine,
        is_favorite,
        accent_color.as_deref().unwrap_or("#2563eb"),
        cfg,
        &permissions,
    )?;
    mcp.forget(&id);
    Ok(())
}

#[tauri::command]
fn set_favorite(
    state: State<'_, AppState>,
    id: String,
    is_favorite: bool,
) -> Result<(), String> {
    state
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .set_favorite(&id, is_favorite)
}

#[tauri::command]
fn delete_connection(state: State<'_, AppState>, mcp: State<'_, mcp::Mcp>, builder: State<'_, builder_store::BuilderStore>, id: String) -> Result<(), String> {
    for s in &SLOTS {
        let key = slot_key(&id, s);
        keyring_store::delete(&key);
        let _ = vault::with_vault(|v| {
            if v.is_unlocked() {
                let _ = v.delete(&key);
            }
        });
    }
    let _ = state.session.close_id(Some(&id));
    mcp.forget_deleted(&id);
    builder.forget_connection(&id);
    state.store.lock().map_err(|e| e.to_string())?.delete(&id)
}

#[tauri::command]
fn clear_connection_password(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let mut conn = store.get(&id)?;
    for s in &SLOTS {
        let key = slot_key(&id, s);
        keyring_store::delete(&key);
        if *(s.in_vault)(&mut conn.config) {
            vault::with_vault(|v| {
                if !v.is_unlocked() {
                    return Err(format!(
                        "{} is in the app vault but the vault is locked. Unlock the vault first.",
                        s.label
                    ));
                }
                v.delete(&key)
            })??;
        }
    }
    clear_all_secrets(&mut conn.config);
    conn.config.store_password = false;
    store.update(
        &id,
        &conn.name,
        &conn.engine,
        conn.is_favorite,
        &conn.accent_color,
        &conn.config,
        &conn.permissions,
    )
}

#[tauri::command]
fn vault_status() -> Result<VaultStatus, String> {
    let keyring_available = keyring_store::available();
    vault::with_vault(|v| v.status(keyring_available))
}

#[tauri::command]
fn vault_unlock(master_password: String) -> Result<VaultStatus, String> {
    vault::with_vault(|v| {
        v.unlock_or_create(&master_password)?;
        Ok(v.status(keyring_store::available()))
    })?
}

#[tauri::command]
fn vault_lock(mcp: State<'_, mcp::Mcp>) -> Result<VaultStatus, String> {
    mcp.close_all_sessions();
    vault::with_vault(|v| {
        v.lock();
        Ok(v.status(keyring_store::available()))
    })?
}

#[tauri::command]
fn test_connection(engine: String, config: ConnectionConfig) -> Result<String, String> {
    match test_engine(&engine, &config) {
        Ok(msg) => Ok(msg),
        Err(e) => {
            log::error!("test_connection failed engine={engine}");
            Err(e)
        }
    }
}

#[tauri::command]
fn open_connection(state: State<'_, AppState>, id: String) -> Result<SavedConnection, String> {
    let conn = hydrate(state.store.lock().map_err(|e| e.to_string())?.get(&id)?);
    if conn.config.password_in_vault
        && conn.config.password.as_deref().unwrap_or("").is_empty()
    {
        return Err(
            "Password is in the app vault but the vault is locked. Unlock the vault first."
                .into(),
        );
    }
    let engine = conn.engine.clone();
    match state.session.open(conn.clone()) {
        Ok(()) => Ok(conn),
        Err(e) => {
            log::error!("open_connection failed engine={engine}");
            Err(e)
        }
    }
}

/// Closes `connection_id`, or the active connection when omitted.
#[tauri::command]
fn close_connection(
    state: State<'_, AppState>,
    connection_id: Option<String>,
) -> Result<(), String> {
    state.session.close_id(connection_id.as_deref())
}

#[tauri::command]
fn set_active_connection(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.session.set_active(&id)
}

#[tauri::command]
fn list_open_connections(state: State<'_, AppState>) -> Vec<String> {
    state.session.open_ids()
}

#[tauri::command]
fn list_schema(
    state: State<'_, AppState>,
    connection_id: Option<String>,
) -> Result<Vec<SchemaNode>, String> {
    state.session.list_schema_on(connection_id.as_deref())
}

#[tauri::command]
fn describe_table(
    state: State<'_, AppState>,
    table: String,
    connection_id: Option<String>,
) -> Result<TableDetails, String> {
    state
        .session
        .describe_table_on(connection_id.as_deref(), &table)
}

#[tauri::command]
fn preview_table(
    state: State<'_, AppState>,
    table: String,
    limit: Option<u32>,
    offset: Option<u32>,
    filters: Option<Vec<TableFilter>>,
    sort: Option<TableSort>,
) -> Result<QueryResult, String> {
    let filters = filters.unwrap_or_default();
    state.session.preview_table(
        &table,
        limit.unwrap_or(100),
        offset.unwrap_or(0),
        &filters,
        sort.as_ref(),
    )
}

#[tauri::command]
fn run_sql(
    state: State<'_, AppState>,
    sql: String,
    connection_id: Option<String>,
) -> Result<QueryResult, String> {
    state.session.run_sql_on(connection_id.as_deref(), &sql)
}

#[tauri::command]
async fn run_sql_stream(
    app: tauri::AppHandle,
    sql: String,
    connection_id: Option<String>,
    stream_id: String,
    max_rows: u32,
    max_bytes: Option<u64>,
    chunk_rows: Option<u32>,
    on_event: tauri::ipc::Channel<db::stream::StreamEvent>,
) -> Result<db::stream::StreamSummary, String> {
    let lim = db::stream::Limits::clamped(
        max_rows,
        max_bytes.unwrap_or(64 << 20),
        chunk_rows.unwrap_or(2_000),
    );
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<AppState>().session.run_sql_stream_on(connection_id.as_deref(), &sql, &stream_id, lim, |e| {
            on_event.send(e).map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn stream_ack(stream_id: String, seq: u32) -> Result<(), String> {
    db::stream::ack(&stream_id, seq)
}

#[tauri::command]
fn mssql_showplan(
    state: State<'_, AppState>,
    sql: String,
    actual: bool,
    connection_id: Option<String>,
) -> Result<Vec<String>, String> {
    state
        .session
        .mssql_showplan_on(connection_id.as_deref(), &sql, actual)
}

/// Parse-only syntax check (never executes). `None` = fine or skipped.
#[tauri::command]
fn check_sql(
    state: State<'_, AppState>,
    sql: String,
    connection_id: Option<String>,
) -> Result<Option<db::SqlCheck>, String> {
    state.session.check_sql_on(connection_id.as_deref(), &sql)
}

/// Best-effort cancel of the in-flight query (SQLite interrupt / KILL QUERY / pg_cancel_backend).
#[tauri::command]
fn cancel_query(
    state: State<'_, AppState>,
    connection_id: Option<String>,
) -> Result<String, String> {
    state.session.cancel_query_on(connection_id.as_deref())
}

#[tauri::command]
fn generate_fake_data(
    state: State<'_, AppState>,
    plan: FakeDataPlan,
    connection_id: Option<String>,
) -> Result<FakeDataResult, String> {
    state
        .session
        .generate_fake_data_on(connection_id.as_deref(), plan)
}

#[tauri::command]
fn export_table_csv(
    state: State<'_, AppState>,
    table: String,
    filters: Option<Vec<TableFilter>>,
    sort: Option<TableSort>,
) -> Result<String, String> {
    let filters = filters.unwrap_or_default();
    state
        .session
        .export_table_csv(&table, &filters, sort.as_ref())
}

#[tauri::command]
fn export_table_sql(
    state: State<'_, AppState>,
    table: String,
    include_schema: bool,
    include_data: bool,
    filters: Option<Vec<TableFilter>>,
    sort: Option<TableSort>,
    connection_id: Option<String>,
) -> Result<String, String> {
    let filters = filters.unwrap_or_default();
    state.session.export_table_sql_on(
        connection_id.as_deref(),
        &table,
        include_schema,
        include_data,
        &filters,
        sort.as_ref(),
    )
}

#[tauri::command]
fn write_clipboard(text: String) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_clipboard() -> Result<String, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.get_text().map_err(|e| e.to_string())
}

#[tauri::command]
fn run_sql_script(
    state: State<'_, AppState>,
    sql: String,
    connection_id: Option<String>,
) -> Result<u64, String> {
    state
        .session
        .run_sql_script_on(connection_id.as_deref(), &sql)
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > 50 * 1024 * 1024 {
        return Err("file exceeds 50MB limit".into());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Raw bytes (xlsx / non-UTF-8 imports). Returned as a binary IPC response, so JS gets an ArrayBuffer.
#[tauri::command]
fn read_bytes_file(path: String) -> Result<tauri::ipc::Response, String> {
    const IMPORT_BYTES_CAP: u64 = 50 * 1024 * 1024;
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > IMPORT_BYTES_CAP {
        return Err("file exceeds 50MB limit".into());
    }
    std::fs::read(&path)
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_bytes_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
fn append_log(level: String, message: String) -> Result<(), String> {
    diagnostics::append(&level, &message)
}

#[tauri::command]
fn read_diagnostics() -> Result<String, String> {
    diagnostics::read_bundle()
}

/// `re-dbviewer --mcp-stdio`: relay for stdio-only MCP clients. Opens no window.
pub fn mcp_stdio_main() -> i32 {
    mcp::stdio::run_with_defs(mcp::tools::definitions())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
            if let Err(e) = diagnostics::init(&data_dir) {
                eprintln!("diagnostics init failed: {e}");
            }
            vault::init(data_dir.join("password-vault.json"));
            let store = match AppStore::open(data_dir.clone()) {
                Ok(s) => s,
                Err(e) => {
                    log::error!("app store open failed");
                    return Err(e.into());
                }
            };
            app.manage(AppState {
                store: Mutex::new(store),
                session: SessionState::new(),
            });
            let sched = scheduler::Scheduler::new(&data_dir.join("scheduler.sqlite"))?;
            app.manage(sched.clone());
            sched.start(app.handle().clone());
            let mcp = mcp::Mcp::new(&data_dir.join("mcp.sqlite"))?;
            app.manage(mcp.clone());
            mcp.start(app.handle().clone());
            let bs = builder_store::BuilderStore::open(&data_dir.join("builder.sqlite"))?;
            app.manage(bs);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            engine_support,
            mcp::mcp_status,
            mcp::mcp_get_settings,
            mcp::mcp_save_settings,
            mcp::mcp_client_config,
            mcp::mcp_regenerate_token,
            mcp::mcp_audit_list,
            mcp::mcp_audit_clear,
            list_connections,
            save_connection,
            update_connection,
            set_favorite,
            delete_connection,
            clear_connection_password,
            vault_status,
            vault_unlock,
            vault_lock,
            test_connection,
            duplicate_connection,
            open_connection,
            close_connection,
            set_active_connection,
            list_open_connections,
            list_schema,
            describe_table,
            preview_table,
            run_sql,
            run_sql_stream,
            stream_ack,
            mssql_showplan,
            check_sql,
            cancel_query,
            generate_fake_data,
            export_table_csv,
            export_table_sql,
            run_sql_script,
            read_text_file,
            read_bytes_file,
            write_text_file,
            write_bytes_file,
            write_clipboard,
            read_clipboard,
            append_log,
            read_diagnostics,
            db::tunnel::ssh_config_hosts,
            db::tunnel::ssh_resolve_host,
            db::tunnel::ssh_host_fingerprint,
            db::tunnel::ssh_trust_host,
            connections_io::export_connections,
            connections_io::export_connections_json,
            connections_io::import_connections,
            mongo_cmds::mongo_ping,
            mongo_cmds::mongo_default_db,
            mongo_cmds::mongo_list_databases,
            mongo_cmds::mongo_list_collections,
            mongo_cmds::mongo_find,
            mongo_cmds::mongo_insert,
            mongo_cmds::mongo_update_one,
            mongo_cmds::mongo_delete,
            mongo_cmds::mongo_count,
            mongo_cmds::mongo_command,
            mongo_cmds::mongo_run_command,
            mongo_cmds::mongo_aggregate,
            mongo_cmds::mongo_explain,
            mongo_cmds::mongo_sample_schema,
            mongo_cmds::mongo_list_indexes,
            mongo_cmds::mongo_create_index,
            mongo_cmds::mongo_drop_index,
            mongo_cmds::mongo_get_validator,
            mongo_cmds::mongo_set_validator,
            mongo_cmds::mongo_create_collection,
            mongo_extra_cmds::mongo_gridfs_list,
            mongo_extra_cmds::mongo_gridfs_upload,
            mongo_extra_cmds::mongo_gridfs_download,
            mongo_extra_cmds::mongo_gridfs_delete,
            mongo_extra_cmds::mongo_gridfs_rename,
            mongo_extra_cmds::mongo_transfer_cancel,
            mongo_extra_cmds::mongo_watch_start,
            mongo_extra_cmds::mongo_watch_stop,
            mongo_cmds::mongo_drop_collection,
            mongo_cmds::mongo_rename_collection,
            mongo_cmds::mongo_create_database,
            mongo_cmds::mongo_drop_database,
            mongo_cmds::mongo_export,
            mongo_cmds::mongo_import,
            mongo_cmds::mongo_server_status,
            mongo_cmds::mongo_current_op,
            mongo_cmds::mongo_kill_op,
            mongo_cmds::mongo_db_stats,
            mongo_cmds::mongo_coll_stats,
            mongo_cmds::mongo_list_users,
            mongo_cmds::mongo_create_user,
            mongo_cmds::mongo_drop_user,
            mongo_cmds::mongo_rs_status,
            mongo_cmds::mongo_search,
            redis_cmds::redis_ping,
            redis_cmds::redis_info,
            redis_cmds::redis_dbsize,
            redis_cmds::redis_scan,
            redis_cmds::redis_key,
            redis_cmds::redis_set,
            redis_cmds::redis_del,
            redis_cmds::redis_command,
            redis_cmds::redis_key_meta,
            redis_cmds::redis_members,
            redis_cmds::redis_member_write,
            redis_cmds::redis_expire,
            redis_cmds::redis_rename,
            redis_cmds::redis_stream_groups,
            redis_cmds::redis_slowlog,
            redis_cmds::redis_slowlog_reset,
            redis_cmds::redis_info_raw,
            redis_cmds::redis_classify,
            redis_cmds::redis_memory_scan,
            redis_cmds::redis_bulk,
            redis_cmds::redis_monitor,
            redis_cmds::redis_job_cancel,
            builder_store::builder_list,
            builder_store::builder_save,
            builder_store::builder_delete,
            scheduler::scheduler_list_jobs,
            scheduler::scheduler_save_job,
            scheduler::scheduler_delete_job,
            scheduler::scheduler_set_enabled,
            scheduler::scheduler_run_now,
            scheduler::scheduler_cancel,
            scheduler::scheduler_list_runs,
            scheduler::scheduler_confirm_writes,
            git::git_status,
            git::git_list_sql,
            git::git_diff,
            git::git_stage,
            git::git_unstage,
            git::git_commit,
            git::git_init,
            git::git_pull,
            git::git_push
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod slot_tests {
    use super::*;

    #[test]
    fn slot_keys_keep_legacy_password_key() {
        let k: Vec<String> = SLOTS.iter().map(|s| slot_key("abc", s)).collect();
        assert_eq!(k, ["abc", "abc:ssh", "abc:sslkey"]);
    }

    #[test]
    fn clear_all_secrets_strips_every_slot() {
        let mut c = ConnectionConfig {
            password: Some("a".into()),
            ssh_password: Some("b".into()),
            ssl_key_password: Some("c".into()),
            password_in_keyring: true,
            ssh_password_in_vault: true,
            ssl_key_password_in_keyring: true,
            store_password: true,
            ..Default::default()
        };
        clear_all_secrets(&mut c);
        for s in &SLOTS {
            assert!(!has_secret((s.get)(&mut c)));
            assert!(!*(s.in_keyring)(&mut c) && !*(s.in_vault)(&mut c));
        }
        assert!(c.store_password);
    }

    #[test]
    fn secure_without_store_drops_all_plaintext() {
        let mut c = ConnectionConfig {
            password: Some("a".into()),
            ssh_password: Some("b".into()),
            ssl_key_password: Some("c".into()),
            store_password: false,
            ..Default::default()
        };
        let out = secure_config("zz-test-no-store", std::mem::take(&mut c)).unwrap();
        assert!(out.password.is_none() && out.ssh_password.is_none() && out.ssl_key_password.is_none());
    }
}

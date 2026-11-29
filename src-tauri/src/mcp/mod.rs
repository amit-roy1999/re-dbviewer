//! Server state, dispatch glue, tauri commands and the `mcp://status` event (plan 14 §3.8).
//!
//! Commands: `mcp_status`, `mcp_get_settings`, `mcp_save_settings`, `mcp_client_config`,
//! `mcp_regenerate_token`, `mcp_audit_list`, `mcp_audit_clear`. Event: `mcp://status` (`McpStatus`).

pub mod config;
pub mod audit;
pub mod limits;
pub mod guard;
pub mod protocol;
pub mod http;
pub mod stdio;
pub mod tools;
pub mod tools_nosql;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db::{SavedConnection, SessionState};
use config::McpSettings;
use limits::{Busy, RateLimiter};

pub const STATUS_EVENT: &str = "mcp://status";
type Source = Arc<dyn Fn() -> Result<Vec<SavedConnection>, String> + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastActivity {
    pub at: i64,
    pub client: String,
    pub tool: String,
    pub connection_name: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub error: Option<String>,
    pub token_set: bool,
    pub enabled_connection_ids: Vec<String>,
    pub last_activity: Option<LastActivity>,
    pub calls_last_hour: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientConfig {
    pub url: String,
    pub port: u16,
    pub token: Option<String>,
    pub token_hint: String,
    pub kept_securely: bool,
    pub claude_code: String,
    pub cursor: String,
    pub claude_desktop: String,
}

struct Inner {
    store: Mutex<rusqlite::Connection>,
    settings: RwLock<McpSettings>,
    sessions: SessionState,
    limiter: RateLimiter,
    busy: Busy,
    last_used: Mutex<HashMap<String, Instant>>,
    http: Mutex<Option<http::HttpHandle>>,
    error: Mutex<Option<String>>,
    calls: Mutex<VecDeque<Instant>>,
    last_emit: Mutex<Option<Instant>>,
    /// Plaintext of a freshly made token that could not be kept in keyring/vault (shown once).
    fresh_token: Mutex<Option<String>>,
    app: OnceLock<AppHandle>,
    source: OnceLock<Source>,
    reaper: AtomicBool,
}

#[derive(Clone)]
pub struct Mcp(Arc<Inner>);

impl Mcp {
    pub fn new(path: &std::path::Path) -> Result<Self, String> {
        let db = config::open_db(path)?;
        let settings = config::load_settings(&db)?;
        Ok(Self(Arc::new(Inner {
            store: Mutex::new(db),
            settings: RwLock::new(settings),
            sessions: SessionState::new_readonly(),
            limiter: RateLimiter::new(),
            busy: Busy::new(),
            last_used: Mutex::new(HashMap::new()),
            http: Mutex::new(None),
            error: Mutex::new(None),
            calls: Mutex::new(VecDeque::new()),
            last_emit: Mutex::new(None),
            fresh_token: Mutex::new(None),
            app: OnceLock::new(),
            source: OnceLock::new(),
            reaper: AtomicBool::new(false),
        })))
    }

    /// Wires the app (connection store + events) and starts the server if the master switch is on.
    pub fn start(&self, app: AppHandle) {
        let a = app.clone();
        let _ = self.0.app.set(app);
        let src: Source = Arc::new(move || {
            let st = a.state::<crate::AppState>();
            let g = st.store.lock().map_err(|e| e.to_string())?;
            g.list()
        });
        self.start_with(src);
    }

    /// Like `start` with an explicit connection source (tests).
    pub(crate) fn start_with(&self, src: Source) {
        let _ = self.0.source.set(src);
        if let Ok(list) = self.connections() {
            let known: HashMap<_, _> = list.into_iter().map(|c| (c.id.clone(), c)).collect();
            if let Ok(mut s) = self.0.settings.write() {
                if config::prune_unknown(&mut s, &known) {
                    if let Ok(db) = self.0.store.lock() {
                        let _ = config::save_settings(&db, &s);
                    }
                }
            }
        }
        self.spawn_reaper();
        self.apply();
    }

    fn connections(&self) -> Result<Vec<SavedConnection>, String> {
        (self.0.source.get().ok_or("mcp not started")?)()
    }

    fn spawn_reaper(&self) {
        if self.0.reaper.swap(true, Ordering::SeqCst) {
            return;
        }
        let weak = Arc::downgrade(&self.0);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(30));
            let Some(i) = weak.upgrade() else { return };
            let last = i.last_used.lock().map(|m| m.clone()).unwrap_or_default();
            for id in i.sessions.open_ids() {
                if last.get(&id).map_or(true, |t| t.elapsed() > limits::SESSION_IDLE_CLOSE) {
                    let _ = i.sessions.close_id(Some(&id));
                }
            }
        });
    }

    /// (Re)starts or stops the HTTP server to match `settings.enabled` / `port`.
    fn apply(&self) {
        let mut h = self.0.http.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut old) = h.take() {
            old.stop();
        }
        *self.0.error.lock().unwrap_or_else(|e| e.into_inner()) = None;
        let (enabled, port) = {
            let s = self.0.settings.read().unwrap_or_else(|e| e.into_inner());
            (s.enabled, s.port)
        };
        if !enabled {
            return;
        }
        let me = self.clone();
        let verify: http::Verifier = Arc::new({
            let me = self.clone();
            move |t| {
                let s = me.0.settings.read().unwrap_or_else(|e| e.into_inner());
                s.token_sha256.as_deref().is_some_and(|h| http::verify_against_hash(h, t))
            }
        });
        let handler: http::Handler = Arc::new(move |body, meta| {
            protocol::handle(body, meta, &tools::definitions(), &|n, a, ctx| me.call_tool(n, a, &ctx.client))
        });
        match http::start(port, verify, handler) {
            Ok(handle) => *h = Some(handle),
            Err(e) => *self.0.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e),
        }
    }

    /// Runs on an HTTP worker thread (a plain `std::thread`, so `block_on` in sessions is safe).
    fn call_tool(&self, name: &str, args: &Value, client: &str) -> Result<Value, String> {
        let list = self.connections()?;
        let settings = self.0.settings.read().map_err(|e| e.to_string())?.clone();
        let used = args
            .get("connection")
            .and_then(Value::as_str)
            .and_then(|k| list.iter().find(|c| c.id == k || c.name == k))
            .map(|c| c.id.clone());
        let touch = |me: &Self| {
            if let (Some(id), Ok(mut m)) = (&used, me.0.last_used.lock()) {
                m.insert(id.clone(), Instant::now());
            }
        };
        touch(self);
        let env = tools::ToolEnv {
            sessions: &self.0.sessions,
            settings: &settings,
            connections: &list,
            limiter: &self.0.limiter,
            busy: &self.0.busy,
            audit: &self.0.store,
            client,
        };
        let r = tools::call(&env, name, args);
        touch(self);
        if let Ok(mut c) = self.0.calls.lock() {
            let now = Instant::now();
            c.push_back(now);
            while c.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(3600)) {
                c.pop_front();
            }
        }
        self.emit_throttled();
        r
    }

    fn emit_throttled(&self) {
        let Some(app) = self.0.app.get() else { return };
        {
            let mut l = self.0.last_emit.lock().unwrap_or_else(|e| e.into_inner());
            if l.is_some_and(|t| t.elapsed() < Duration::from_secs(1)) {
                return;
            }
            *l = Some(Instant::now());
        }
        let _ = app.emit(STATUS_EVENT, self.status());
    }

    pub fn status(&self) -> McpStatus {
        let s = self.0.settings.read().unwrap_or_else(|e| e.into_inner()).clone();
        let running = self.0.http.lock().map(|h| h.is_some()).unwrap_or(false);
        let last_activity = self.0.store.lock().ok().and_then(|db| audit::list(&db, None, 1).ok()).and_then(|v| {
            v.into_iter().next().map(|a| LastActivity {
                at: a.at,
                client: a.client,
                tool: a.tool,
                connection_name: a.connection_name,
                status: a.status,
            })
        });
        let now = Instant::now();
        let calls = self
            .0
            .calls
            .lock()
            .map(|c| c.iter().filter(|t| now.duration_since(**t) <= Duration::from_secs(3600)).count())
            .unwrap_or(0) as u32;
        McpStatus {
            enabled: s.enabled,
            running,
            port: s.port,
            url: url(s.port),
            error: self.0.error.lock().ok().and_then(|e| e.clone()),
            token_set: s.token_sha256.is_some(),
            enabled_connection_ids: s.connections.iter().filter(|(_, c)| c.enabled).map(|(k, _)| k.clone()).collect(),
            last_activity,
            calls_last_hour: calls,
        }
    }

    pub fn settings(&self) -> McpSettings {
        self.0.settings.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn save_settings(&self, mut new: McpSettings) -> Result<McpStatus, String> {
        let list = self.connections()?;
        let known: HashMap<_, _> = list.into_iter().map(|c| (c.id.clone(), c)).collect();
        config::validate(&new, &known)?;
        let old = self.settings();
        new.version = 1;
        new.token_sha256 = old.token_sha256.clone();
        if new.enabled && new.token_sha256.is_none() {
            self.make_token(&mut new)?;
        }
        {
            let db = self.0.store.lock().map_err(|e| e.to_string())?;
            config::save_settings(&db, &new)?;
        }
        let restart = old.enabled != new.enabled || old.port != new.port || !self.status().running && new.enabled;
        let all = !new.enabled && old.enabled;
        *self.0.settings.write().map_err(|e| e.to_string())? = new.clone();
        if all {
            self.close_all_sessions();
        } else {
            for (id, c) in &old.connections {
                if new.connections.get(id) != Some(c) {
                    self.forget(id);
                }
            }
        }
        if restart {
            self.apply();
        }
        let st = self.status();
        if let Some(app) = self.0.app.get() {
            let _ = app.emit(STATUS_EVENT, &st);
        }
        Ok(st)
    }

    /// Creates a token: stores the hash, keeps the plaintext in keyring/vault or in memory (once).
    fn make_token(&self, s: &mut McpSettings) -> Result<String, String> {
        let t = config::new_token();
        let h = config::token_hash(&t);
        config::save_token_hash(&*self.0.store.lock().map_err(|e| e.to_string())?, &h)?;
        s.token_sha256 = Some(h);
        let kept = config::store_token_plain(&t);
        *self.0.fresh_token.lock().map_err(|e| e.to_string())? = if kept { None } else { Some(t.clone()) };
        Ok(t)
    }

    pub fn regenerate_token(&self) -> Result<McpClientConfig, String> {
        let mut s = self.settings();
        let t = self.make_token(&mut s)?;
        self.0.settings.write().map_err(|e| e.to_string())?.token_sha256 = s.token_sha256;
        let mut c = self.client_config();
        c.token = Some(t);
        Ok(c)
    }

    pub fn client_config(&self) -> McpClientConfig {
        let port = self.settings().port;
        let kept = config::load_token_plain();
        let token = kept.clone().or_else(|| self.0.fresh_token.lock().ok().and_then(|t| t.clone()));
        build_config(port, token, kept.is_some(), &exe_path())
    }

    pub fn audit_list(&self, connection_id: Option<&str>, limit: u32) -> Result<Vec<audit::AuditEntry>, String> {
        audit::list(&*self.0.store.lock().map_err(|e| e.to_string())?, connection_id, limit.min(500))
    }

    pub fn audit_clear(&self) -> Result<(), String> {
        audit::clear(&*self.0.store.lock().map_err(|e| e.to_string())?)
    }

    /// Closes the MCP session of one connection (called when it is edited or deleted; delete also
    /// drops the settings entry).
    pub fn forget(&self, conn_id: &str) {
        let _ = self.0.sessions.close_id(Some(conn_id));
        if let Ok(mut m) = self.0.last_used.lock() {
            m.remove(conn_id);
        }
    }

    pub fn forget_deleted(&self, conn_id: &str) {
        self.forget(conn_id);
        let mut s = self.settings();
        if s.connections.remove(conn_id).is_some() {
            if let Ok(db) = self.0.store.lock() {
                let _ = config::save_settings(&db, &s);
            }
            if let Ok(mut w) = self.0.settings.write() {
                w.connections.remove(conn_id);
            }
        }
    }

    /// Vault lock: drop every MCP DB session.
    pub fn close_all_sessions(&self) {
        for id in self.0.sessions.open_ids() {
            self.forget(&id);
        }
    }

    #[cfg(test)]
    pub(crate) fn port(&self) -> Option<u16> {
        self.0.http.lock().ok().and_then(|h| h.as_ref().map(|h| h.port()))
    }
}

fn url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp")
}

/// `$APPIMAGE` when set (inside an AppImage `current_exe()` is a temporary mount), else the binary.
fn exe_path() -> String {
    std::env::var("APPIMAGE")
        .ok()
        .filter(|p| !p.is_empty())
        .or_else(|| std::env::current_exe().ok().map(|p| p.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "re-dbviewer".into())
}

fn build_config(port: u16, token: Option<String>, kept: bool, exe: &str) -> McpClientConfig {
    let u = url(port);
    let t = token.clone().unwrap_or_else(|| "<YOUR_TOKEN>".into());
    let auth = format!("Bearer {t}");
    McpClientConfig {
        claude_code: format!(
            "claude mcp add --transport http --scope user re-dbviewer {u} --header \"Authorization: {auth}\""
        ),
        cursor: json!({"mcpServers":{"re-dbviewer":{"url":u,"headers":{"Authorization":auth}}}}).to_string(),
        claude_desktop: json!({"mcpServers":{"re-dbviewer":{"command":exe,"args":["--mcp-stdio"],
            "env":{"REDBV_MCP_TOKEN":t,"REDBV_MCP_PORT":port.to_string()}}}})
        .to_string(),
        token_hint: token.as_deref().map(config::token_hint).unwrap_or_default(),
        token,
        kept_securely: kept,
        url: u,
        port,
    }
}

// ---- tauri commands ---------------------------------------------------------

#[tauri::command]
pub fn mcp_status(mcp: State<'_, Mcp>) -> Result<McpStatus, String> {
    Ok(mcp.status())
}

#[tauri::command]
pub fn mcp_get_settings(mcp: State<'_, Mcp>) -> Result<McpSettings, String> {
    Ok(mcp.settings())
}

#[tauri::command]
pub fn mcp_save_settings(mcp: State<'_, Mcp>, settings: McpSettings) -> Result<McpStatus, String> {
    mcp.save_settings(settings)
}

#[tauri::command]
pub fn mcp_client_config(mcp: State<'_, Mcp>) -> Result<McpClientConfig, String> {
    Ok(mcp.client_config())
}

#[tauri::command]
pub fn mcp_regenerate_token(mcp: State<'_, Mcp>) -> Result<McpClientConfig, String> {
    mcp.regenerate_token()
}

#[tauri::command]
pub fn mcp_audit_list(mcp: State<'_, Mcp>, connection_id: Option<String>, limit: Option<u32>) -> Result<Vec<audit::AuditEntry>, String> {
    mcp.audit_list(connection_id.as_deref(), limit.unwrap_or(200))
}

#[tauri::command]
pub fn mcp_audit_clear(mcp: State<'_, Mcp>) -> Result<(), String> {
    mcp.audit_clear()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpStream;

    fn post(port: u16, token: &str, body: &Value) -> (u16, Value) {
        let b = body.to_string();
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        write!(
            s,
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}",
            b.len()
        )
        .unwrap();
        let mut r = String::new();
        s.read_to_string(&mut r).unwrap();
        let status = r.split_whitespace().nth(1).unwrap().parse().unwrap();
        let json = r.split_once("\r\n\r\n").and_then(|(_, b)| serde_json::from_str(b).ok()).unwrap_or(Value::Null);
        (status, json)
    }

    fn rpc(id: u32, method: &str, params: Value) -> Value {
        json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
    }

    #[test]
    fn server_end_to_end() {
        let dir = std::env::temp_dir().join(format!("redbv-mcp-e2e-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dbp = dir.join("t.sqlite");
        {
            let c = rusqlite::Connection::open(&dbp).unwrap();
            c.execute_batch(
                "CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT, password TEXT);
                 CREATE TABLE hidden(id INTEGER);
                 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1000)
                 INSERT INTO users SELECT i, 'u'||i, 'pw'||i FROM n;",
            )
            .unwrap();
        }
        let on = super::tools::saved_from_url("sqlite", dbp.to_str().unwrap());
        let mut off = on.clone();
        off.id = "off".into();
        off.name = "off".into();
        let list = vec![on.clone(), off];
        let mcp = Mcp::new(&dir.join("mcp.sqlite")).unwrap();
        mcp.start_with(Arc::new(move || Ok(list.clone())));

        let token = config::new_token();
        {
            let mut s = mcp.0.settings.write().unwrap();
            s.enabled = true;
            s.port = 0;
            s.token_sha256 = Some(config::token_hash(&token));
            let mut c = config::McpConnSettings { enabled: true, max_rows: 300, ..Default::default() };
            c.table_mode = config::TableMode::All;
            s.connections.insert(on.id.clone(), c);
            s.connections.insert("off".into(), config::McpConnSettings::default());
        }
        mcp.apply();
        let port = mcp.port().expect("server running");

        // wrong token
        assert_eq!(post(port, "nope", &rpc(1, "tools/list", json!({}))).0, 401);
        // legacy handshake
        let (st, r) = post(port, &token, &rpc(1, "initialize", json!({"protocolVersion":"2025-06-18","clientInfo":{"name":"t"}})));
        assert_eq!(st, 200);
        assert_eq!(r["result"]["serverInfo"]["name"], "re-dbviewer");
        let (_, r) = post(port, &token, &rpc(2, "tools/list", json!({})));
        let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, tools::TOOL_NAMES);
        // disabled connection invisible
        let (_, r) = post(port, &token, &rpc(3, "tools/call", json!({"name":"list_connections","arguments":{}})));
        let conns = r["result"]["structuredContent"]["connections"].as_array().unwrap().clone();
        assert_eq!(conns.len(), 1);
        assert_eq!(conns[0]["id"], on.id.as_str());
        let (_, r) = post(port, &token, &rpc(4, "tools/call", json!({"name":"list_tables","arguments":{"connection":"off"}})));
        assert_eq!(r["result"]["isError"], true);
        // read_table is capped at 300
        let (_, r) = post(
            port,
            &token,
            &rpc(5, "tools/call", json!({"name":"read_table","arguments":{"connection":on.id,"table":"users","limit":300}})),
        );
        let sc = &r["result"]["structuredContent"];
        let n = sc["rows"].as_array().unwrap().len();
        assert!(n > 0 && n <= 300, "rows {n}: {r}");
        assert_eq!(sc["truncated"], true);
        assert!(sc["rows"].to_string().contains("[masked]"));
        // audit recorded, no values
        let a = mcp.audit_list(None, 10).unwrap();
        assert!(a.iter().any(|e| e.tool == "read_table" && e.status == "ok"));
        assert!(mcp.status().last_activity.is_some());
        assert!(mcp.status().calls_last_hour >= 3);

        // master switch off -> port closed
        mcp.0.settings.write().unwrap().enabled = false;
        mcp.apply();
        assert!(!mcp.status().running);
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn client_snippets() {
        let c = build_config(47821, None, false, "/opt/re-dbviewer");
        assert!(c.claude_code.contains("<YOUR_TOKEN>") && c.claude_code.contains("--transport http"));
        let d: Value = serde_json::from_str(&c.claude_desktop).unwrap();
        assert_eq!(d["mcpServers"]["re-dbviewer"]["args"][0], "--mcp-stdio");
        assert_eq!(d["mcpServers"]["re-dbviewer"]["env"]["REDBV_MCP_PORT"], "47821");
        let cu: Value = serde_json::from_str(&build_config(1, Some("t".into()), true, "x").cursor).unwrap();
        assert_eq!(cu["mcpServers"]["re-dbviewer"]["headers"]["Authorization"], "Bearer t");
    }
}

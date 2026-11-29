//! MCP settings model, validation, token handling and persistence (`<app_data>/mcp.sqlite`).
//!
//! Public items (for T4/T5/T6):
//! - consts `HARD_MAX_ROWS`, `DEFAULT_MAX_ROWS`, `DEFAULT_PORT`, `DEFAULT_MASKS`, `TOKEN_KEY`
//! - types `McpSettings`, `McpConnSettings`, `McpAccess`, `TableMode`
//! - `validate`, `glob_match`, `table_allowed`, `column_masked`
//! - token: `new_token`, `token_hash`, `token_hint`, `store_token_plain`, `load_token_plain`
//! - persistence: `open_db` (creates `settings` + `audit` tables), `load_settings`, `save_settings`,
//!   `save_token_hash`, `prune_unknown`

use crate::db::SavedConnection;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::{rngs::OsRng, RngCore};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

pub const HARD_MAX_ROWS: u16 = 300;
pub const DEFAULT_MAX_ROWS: u16 = 100;
pub const DEFAULT_PORT: u16 = 47821;
pub const DEFAULT_MASKS: &[&str] = &[
    "*password*",
    "*passwd*",
    "*secret*",
    "*token*",
    "*api_key*",
    "*apikey*",
];
/// Keyring / vault key under which the plaintext token is kept.
pub const TOKEN_KEY: &str = "__mcp_token__";

const MAX_PATTERNS: usize = 200;
const MAX_PATTERN_LEN: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpAccess {
    Schema,
    Data,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TableMode {
    All,
    Allow,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McpConnSettings {
    pub enabled: bool,
    pub access: McpAccess,
    pub max_rows: u16,
    pub allow_queries: bool,
    pub table_mode: TableMode,
    pub tables: Vec<String>,
    pub masked_columns: Vec<String>,
}

impl Default for McpConnSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            access: McpAccess::Data,
            max_rows: DEFAULT_MAX_ROWS,
            allow_queries: false,
            table_mode: TableMode::All,
            tables: vec![],
            masked_columns: DEFAULT_MASKS.iter().map(|s| s.to_string()).collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McpSettings {
    pub version: u32,
    pub enabled: bool,
    pub port: u16,
    pub connections: BTreeMap<String, McpConnSettings>,
    /// Never serialized (so never sent to the webview nor written in the settings row);
    /// persisted separately by `save_token_hash`.
    #[serde(skip_serializing)]
    pub token_sha256: Option<String>,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            version: 1,
            enabled: false,
            port: DEFAULT_PORT,
            connections: BTreeMap::new(),
            token_sha256: None,
        }
    }
}

fn check_patterns(what: &str, v: &[String]) -> Result<(), String> {
    if v.len() > MAX_PATTERNS {
        return Err(format!("{what}: at most {MAX_PATTERNS} patterns"));
    }
    for p in v {
        let n = p.chars().count();
        if n == 0 || n > MAX_PATTERN_LEN || p.chars().any(|c| c.is_control()) {
            return Err(format!("{what}: patterns must be 1-{MAX_PATTERN_LEN} printable characters"));
        }
    }
    Ok(())
}

pub fn validate(s: &McpSettings, known: &HashMap<String, SavedConnection>) -> Result<(), String> {
    if s.port < 1024 {
        return Err("port must be between 1024 and 65535".into());
    }
    for (id, c) in &s.connections {
        let Some(saved) = known.get(id) else {
            return Err(format!("unknown connection id {id}"));
        };
        if c.max_rows < 1 || c.max_rows > HARD_MAX_ROWS {
            return Err(format!("max rows must be between 1 and {HARD_MAX_ROWS}"));
        }
        check_patterns("tables", &c.tables)?;
        check_patterns("masked columns", &c.masked_columns)?;
        if c.enabled && !saved.permissions.allow_select {
            return Err("SELECT is disabled on this connection, so MCP cannot expose it".into());
        }
        if c.allow_queries && (c.table_mode != TableMode::All || !c.masked_columns.is_empty()) {
            return Err(
                "free read queries cannot honour table lists or masked columns; clear them first".into(),
            );
        }
    }
    Ok(())
}

/// Case-insensitive glob; `*` matches any run of characters (including '.'), nothing else is special.
pub fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_lowercase().chars().collect();
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let (mut pi, mut ti) = (0, 0);
    let (mut star, mut mark) = (None, 0);
    while ti < t.len() {
        if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            mark = ti;
            pi += 1;
        } else if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == '*')
}

pub fn table_allowed(c: &McpConnSettings, qualified: &str) -> bool {
    let hit = c.tables.iter().any(|p| glob_match(p, qualified));
    match c.table_mode {
        TableMode::All => true,
        TableMode::Allow => hit,
        TableMode::Deny => !hit,
    }
}

/// Pattern without '.' matches the column name; with '.' matches `<qualified table>.<column>`.
pub fn column_masked(c: &McpConnSettings, qualified_table: &str, column: &str) -> bool {
    let full = format!("{qualified_table}.{column}");
    c.masked_columns.iter().any(|p| {
        if p.contains('.') {
            glob_match(p, &full)
        } else {
            glob_match(p, column)
        }
    })
}

// ---- token -------------------------------------------------------------

/// `redbv_` + base64url(32 random bytes) (49 chars).
pub fn new_token() -> String {
    let mut b = [0u8; 32];
    OsRng.fill_bytes(&mut b);
    format!("redbv_{}", URL_SAFE_NO_PAD.encode(b))
}

fn sha256_bytes(t: &str) -> [u8; 32] {
    Sha256::digest(t.as_bytes()).into()
}

/// Lowercase hex sha256 of the token (the only form persisted).
pub fn token_hash(t: &str) -> String {
    sha256_bytes(t).iter().map(|b| format!("{b:02x}")).collect()
}

/// `redbv_…q7Xc` display hint.
pub fn token_hint(t: &str) -> String {
    let tail: String = t.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("redbv_…{tail}")
}

/// Keep the plaintext in the OS keyring, else the vault if unlocked. True if kept.
pub fn store_token_plain(t: &str) -> bool {
    if crate::db::secrets::set(TOKEN_KEY, t).is_ok() {
        return true;
    }
    crate::db::vault::with_vault(|v| v.set(TOKEN_KEY, t).is_ok()).unwrap_or(false)
}

pub fn load_token_plain() -> Option<String> {
    crate::db::secrets::get(TOKEN_KEY).or_else(|| {
        crate::db::vault::with_vault(|v| v.get(TOKEN_KEY).ok().flatten())
            .ok()
            .flatten()
    })
}

// ---- persistence -------------------------------------------------------

/// Opens (creating) `mcp.sqlite` with the `settings` and `audit` tables.
pub fn open_db(path: &Path) -> Result<Connection, String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    init_schema(&conn)?;
    Ok(conn)
}

pub(crate) fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, json TEXT NOT NULL);")
        .map_err(|e| e.to_string())?;
    super::audit::init_schema(conn)
}

fn get_row(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT json FROM settings WHERE key=?1", params![key], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

fn put_row(conn: &Connection, key: &str, json: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings(key,json) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET json=excluded.json",
        params![key, json],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// Missing row (or unreadable JSON) = defaults. Includes the stored token hash.
pub fn load_settings(conn: &Connection) -> Result<McpSettings, String> {
    let mut s: McpSettings = match get_row(conn, "settings")? {
        Some(j) => serde_json::from_str(&j).unwrap_or_default(),
        None => McpSettings::default(),
    };
    s.token_sha256 = get_row(conn, "token")?.and_then(|j| serde_json::from_str(&j).ok());
    Ok(s)
}

/// Writes the settings row only; the token hash is untouched (see `save_token_hash`).
pub fn save_settings(conn: &Connection, s: &McpSettings) -> Result<(), String> {
    put_row(conn, "settings", &serde_json::to_string(s).map_err(|e| e.to_string())?)
}

pub fn save_token_hash(conn: &Connection, hash_hex: &str) -> Result<(), String> {
    put_row(conn, "token", &serde_json::to_string(hash_hex).map_err(|e| e.to_string())?)
}

/// Drops entries whose connection no longer exists. Returns true if anything was removed.
pub fn prune_unknown(s: &mut McpSettings, known: &HashMap<String, SavedConnection>) -> bool {
    let n = s.connections.len();
    s.connections.retain(|id, _| known.contains_key(id));
    s.connections.len() != n
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{ConnectionConfig, Permissions};

    fn saved(id: &str, select: bool) -> SavedConnection {
        SavedConnection {
            id: id.into(),
            name: id.into(),
            engine: "sqlite".into(),
            is_favorite: false,
            accent_color: "#000".into(),
            config: ConnectionConfig::default(),
            permissions: Permissions { allow_select: select, ..Permissions::default() },
        }
    }
    fn known() -> HashMap<String, SavedConnection> {
        [("a", true), ("ro", false)].iter().map(|(i, s)| (i.to_string(), saved(i, *s))).collect()
    }
    fn with(c: McpConnSettings) -> McpSettings {
        let mut s = McpSettings::default();
        s.connections.insert("a".into(), c);
        s
    }

    #[test]
    fn defaults() {
        let s = McpSettings::default();
        assert!(!s.enabled && s.port == 47821 && s.version == 1);
        let c = McpConnSettings::default();
        assert!(!c.enabled && c.max_rows == 100 && !c.allow_queries && c.access == McpAccess::Data);
        assert_eq!(c.masked_columns.len(), DEFAULT_MASKS.len());
        assert!(validate(&s, &known()).is_ok());
    }

    #[test]
    fn validation() {
        let k = known();
        let c = McpConnSettings { allow_queries: false, ..Default::default() };
        assert!(validate(&with(c.clone()), &k).is_ok());
        let mut over = c.clone();
        over.max_rows = 301;
        assert!(validate(&with(over), &k).is_err());
        let mut zero = c.clone();
        zero.max_rows = 0;
        assert!(validate(&with(zero), &k).is_err());
        let mut s = with(c.clone());
        s.port = 80;
        assert!(validate(&s, &k).is_err());
        let mut s = McpSettings::default();
        s.connections.insert("nope".into(), c.clone());
        assert!(validate(&s, &k).is_err());
        let mut s = McpSettings::default();
        s.connections.insert("ro".into(), McpConnSettings { enabled: true, ..c.clone() });
        assert!(validate(&s, &k).unwrap_err().contains("SELECT is disabled"));
        // allow_queries + masks (default masks non-empty) -> error; cleared -> ok
        let q = McpConnSettings { allow_queries: true, ..c.clone() };
        assert!(validate(&with(q.clone()), &k).unwrap_err().contains("free read queries"));
        let q2 = McpConnSettings { masked_columns: vec![], ..q.clone() };
        assert!(validate(&with(q2.clone()), &k).is_ok());
        let q3 = McpConnSettings { table_mode: TableMode::Deny, ..q2 };
        assert!(validate(&with(q3), &k).is_err());
        // pattern limits
        let bad = McpConnSettings { tables: vec!["".into()], ..c.clone() };
        assert!(validate(&with(bad), &k).is_err());
        let bad = McpConnSettings { tables: vec!["a\nb".into()], ..c.clone() };
        assert!(validate(&with(bad), &k).is_err());
        let bad = McpConnSettings { tables: vec!["x".repeat(201)], ..c.clone() };
        assert!(validate(&with(bad), &k).is_err());
        let bad = McpConnSettings { tables: vec!["x".into(); 201], ..c };
        assert!(validate(&with(bad), &k).is_err());
    }

    #[test]
    fn globs() {
        assert!(glob_match("*password*", "user_password_hash"));
        assert!(glob_match("sales.*", "sales.orders"));
        assert!(glob_match("SALES.*", "sales.orders"));
        assert!(glob_match("*orders", "sales.eu.orders"));
        assert!(glob_match("*", ""));
        assert!(glob_match("a*b*c", "aXXbYYc"));
        assert!(!glob_match("a*b", "abc"));
        assert!(!glob_match("sales.*", "hr.orders"));
        assert!(!glob_match("a.b", "aXb"));
    }

    #[test]
    fn table_and_column_rules() {
        let mut c = McpConnSettings { tables: vec!["sales.*".into()], ..Default::default() };
        assert!(table_allowed(&c, "hr.x"));
        c.table_mode = TableMode::Allow;
        assert!(table_allowed(&c, "sales.orders") && !table_allowed(&c, "hr.x"));
        c.table_mode = TableMode::Deny;
        assert!(!table_allowed(&c, "sales.orders") && table_allowed(&c, "hr.x"));
        let c = McpConnSettings { masked_columns: vec!["*password*".into(), "users.ssn".into()], ..Default::default() };
        assert!(column_masked(&c, "app.users", "Password_Hash"));
        assert!(!column_masked(&c, "app.users", "ssn"));
        let c = McpConnSettings { masked_columns: vec!["*users.ssn".into()], ..c };
        assert!(column_masked(&c, "app.users", "ssn"));
        assert!(!column_masked(&c, "app.orders", "ssn"));
    }

    #[test]
    fn token() {
        let t = new_token();
        assert!(t.starts_with("redbv_") && t.len() == 49);
        assert_ne!(t, new_token());
        let h = token_hash(&t);
        assert_eq!(h.len(), 64);
        assert!(!h.contains(&t));
        assert!(token_hint(&t).starts_with("redbv_…") && token_hint(&t).ends_with(&t[t.len() - 4..]));
    }

    #[test]
    fn persistence_roundtrip_and_old_rows() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        assert_eq!(load_settings(&conn).unwrap(), McpSettings::default());
        let mut s = with(McpConnSettings { enabled: true, max_rows: 42, ..Default::default() });
        s.enabled = true;
        save_settings(&conn, &s).unwrap();
        let h = token_hash("x");
        save_token_hash(&conn, &h).unwrap();
        let l = load_settings(&conn).unwrap();
        assert!(l.enabled && l.connections["a"].max_rows == 42);
        assert_eq!(l.token_sha256.as_deref(), Some(h.as_str()));
        // saving settings again does not touch the token; hash is not in the settings row
        save_settings(&conn, &l).unwrap();
        assert!(!get_row(&conn, "settings").unwrap().unwrap().contains(&h));
        assert_eq!(load_settings(&conn).unwrap().token_sha256.as_deref(), Some(h.as_str()));
        // old row missing new fields
        put_row(&conn, "settings", r#"{"enabled":true,"connections":{"a":{"enabled":true}}}"#).unwrap();
        let l = load_settings(&conn).unwrap();
        assert!(l.enabled && l.port == 47821 && l.version == 1);
        assert!(l.connections["a"].enabled && l.connections["a"].max_rows == 100);
        assert_eq!(l.connections["a"].masked_columns.len(), DEFAULT_MASKS.len());
    }

    #[test]
    fn prune() {
        let mut s = with(McpConnSettings::default());
        s.connections.insert("gone".into(), McpConnSettings::default());
        assert!(prune_unknown(&mut s, &known()));
        assert_eq!(s.connections.len(), 1);
        assert!(!prune_unknown(&mut s, &known()));
    }

    #[test]
    fn open_db_creates_file() {
        let dir = std::env::temp_dir().join(format!("redbv-mcp-{}", uuid::Uuid::new_v4()));
        let p = dir.join("mcp.sqlite");
        let c = open_db(&p).unwrap();
        assert_eq!(load_settings(&c).unwrap(), McpSettings::default());
        drop(c);
        let _ = std::fs::remove_dir_all(dir);
    }
}

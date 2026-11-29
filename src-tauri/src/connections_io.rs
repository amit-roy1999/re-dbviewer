//! Connection export/import (plan 08 §3.6). Files never carry secrets: export omits every
//! password, import ignores any that appear. Imported rows get new random ids.

use crate::db::{ConnectionConfig, Permissions, SavedConnection};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;

const FORMAT: &str = "re-dbviewer-connections";
const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_ENTRIES: usize = 500;
const MAX_PATH: usize = 4096;
const ENGINES: [&str; 9] = ["sqlite", "duckdb", "postgres", "mysql", "mariadb", "mssql", "mongodb", "redis", "clickhouse"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportFile {
    format: &'static str,
    app: &'static str,
    version: u32,
    exported_at: String,
    connections: Vec<ExportConn>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportConn {
    name: String,
    engine: String,
    is_favorite: bool,
    accent_color: String,
    config: ConnectionConfig,
    permissions: Permissions,
    /// Names of secrets that existed and were left out (omitted when none).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    secrets_stripped: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportEnvelope {
    #[serde(default)]
    format: Option<String>,
    #[serde(default)]
    version: Option<u32>,
    #[serde(default)]
    connections: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportConn {
    name: String,
    engine: String,
    #[serde(default)]
    is_favorite: bool,
    #[serde(default)]
    accent_color: Option<String>,
    #[serde(default)]
    config: ConnectionConfig,
    /// Absent = the app default (full access), same as a freshly created connection.
    #[serde(default)]
    permissions: Option<Permissions>,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct Skipped {
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct Renamed {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Serialize, Default)]
pub struct ImportReport {
    pub imported: u32,
    pub skipped: Vec<Skipped>,
    pub renamed: Vec<Renamed>,
    pub errors: Vec<String>,
}

/// A validated entry ready for `AppStore::save` (secrets already cleared).
#[derive(Debug)]
pub struct PlannedConn {
    pub name: String,
    pub engine: String,
    pub is_favorite: bool,
    pub accent_color: String,
    pub config: ConnectionConfig,
    pub permissions: Permissions,
}

/// Clears every secret and storage flag; returns the names of secrets that were present.
pub fn strip_secrets(c: &mut ConnectionConfig) -> Vec<&'static str> {
    let mut out = Vec::new();
    let has = |v: &Option<String>| v.as_deref().is_some_and(|s| !s.is_empty());
    if has(&c.password) || c.password_in_keyring || c.password_in_vault {
        out.push("password");
    }
    if has(&c.ssh_password) || c.ssh_password_in_keyring || c.ssh_password_in_vault {
        out.push("sshPassword");
    }
    if has(&c.ssl_key_password) || c.ssl_key_password_in_keyring || c.ssl_key_password_in_vault {
        out.push("sslKeyPassword");
    }
    c.password = None;
    c.ssh_password = None;
    c.ssl_key_password = None;
    c.password_in_keyring = false;
    c.password_in_vault = false;
    c.ssh_password_in_keyring = false;
    c.ssh_password_in_vault = false;
    c.ssl_key_password_in_keyring = false;
    c.ssl_key_password_in_vault = false;
    c.store_password = true;
    out
}

/// Pure: build the export JSON (pretty) from stored (not hydrated) connections.
pub fn build_export(conns: Vec<SavedConnection>) -> Result<(String, u32), String> {
    let connections: Vec<ExportConn> = conns
        .into_iter()
        .map(|c| {
            let mut config = c.config;
            let stripped = strip_secrets(&mut config);
            let note = (!stripped.is_empty())
                .then(|| format!("Secrets not exported ({}); re-enter after import.", stripped.join(", ")));
            ExportConn {
                name: c.name,
                engine: c.engine,
                is_favorite: c.is_favorite,
                accent_color: c.accent_color,
                config,
                permissions: c.permissions,
                secrets_stripped: stripped,
                note,
            }
        })
        .collect();
    let n = connections.len() as u32;
    let file = ExportFile {
        format: FORMAT,
        app: "re-dbviewer",
        version: 1,
        exported_at: chrono::Utc::now().to_rfc3339(),
        connections,
    };
    Ok((serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?, n))
}

fn ok_chars(s: &str, extra: &str) -> bool {
    s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

/// Hostname / IPv6 literal: no leading '-', limited charset (blocks ssh option injection).
fn valid_host(s: &str) -> bool {
    !s.is_empty() && s.len() <= 255 && !s.starts_with('-') && ok_chars(s, "._-:[]%")
}

fn valid_ssh_user(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && !s.starts_with('-') && ok_chars(s, "._-@")
}

fn valid_text(s: &str, max: usize) -> bool {
    s.len() <= max && !s.contains('\0')
}

/// Strict sanity checks for an untrusted config. SSH rules match tunnel arg rules (no leading '-').
pub fn validate_config(c: &ConnectionConfig) -> Result<(), String> {
    fn opt(v: &Option<String>) -> Option<&str> {
        v.as_deref().filter(|s| !s.is_empty())
    }
    if let Some(h) = opt(&c.host) {
        if !valid_host(h) {
            return Err("invalid host".into());
        }
    }
    if let Some(h) = opt(&c.ssh_host) {
        if !valid_host(h) {
            return Err("invalid sshHost".into());
        }
    }
    if let Some(u) = opt(&c.ssh_user) {
        if !valid_ssh_user(u) {
            return Err("invalid sshUser".into());
        }
    }
    if let Some(j) = opt(&c.ssh_jump_hosts) {
        for hop in j.split(',').map(str::trim) {
            let (user, hostport) = hop.rsplit_once('@').map_or(("", hop), |(u, h)| (u, h));
            let host = hostport.rsplit_once(':').map_or(hostport, |(h, p)| {
                if p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty() { h } else { hostport }
            });
            if !(user.is_empty() || valid_ssh_user(user)) || !valid_host(host) {
                return Err("invalid sshJumpHosts".into());
            }
        }
    }
    if c.port == Some(0) || c.ssh_port == Some(0) {
        return Err("port out of range".into());
    }
    if opt(&c.ssh_auth).is_some_and(|a| !["key", "agent", "password"].contains(&a)) {
        return Err("invalid sshAuth".into());
    }
    if opt(&c.ssh_host_key_policy).is_some_and(|a| !["accept-new", "strict"].contains(&a)) {
        return Err("invalid sshHostKeyPolicy".into());
    }
    if opt(&c.auth_method).is_some_and(|a| !["password", "aws-iam", "azure-ad", "gcp-iam"].contains(&a)) {
        return Err("invalid authMethod".into());
    }
    if let Some(r) = opt(&c.aws_region) {
        if !(r.len() <= 32 && ok_chars(r, "-") && r.chars().all(|c| !c.is_ascii_uppercase())) {
            return Err("invalid awsRegion".into());
        }
    }
    if let Some(p) = opt(&c.aws_profile) {
        if !(p.len() <= 128 && ok_chars(p, "._-")) {
            return Err("invalid awsProfile".into());
        }
    }
    for (label, v) in [
        ("path", &c.path),
        ("sslCert", &c.ssl_cert),
        ("sslKey", &c.ssl_key),
        ("sslCa", &c.ssl_ca),
        ("socketPath", &c.socket_path),
        ("sshKeyPath", &c.ssh_key_path),
    ] {
        if v.as_deref().is_some_and(|s| !valid_text(s, MAX_PATH)) {
            return Err(format!("invalid {label}"));
        }
    }
    for (label, v) in [
        ("user", &c.user),
        ("database", &c.database),
        ("sslMode", &c.ssl_mode),
        ("authSource", &c.auth_source),
        ("replicaSet", &c.replica_set),
    ] {
        if v.as_deref().is_some_and(|s| !valid_text(s, 512)) {
            return Err(format!("invalid {label}"));
        }
    }
    Ok(())
}

fn unique_name(base: &str, taken: &mut HashSet<String>) -> String {
    let mut name = base.to_string();
    let mut n = 2;
    while taken.contains(&name.to_lowercase()) {
        name = format!("{base} ({n})");
        n += 1;
    }
    taken.insert(name.to_lowercase());
    name
}

/// Pure: parse + validate. File-level problems are `Err`; per-entry problems land in the report.
pub fn plan_import(
    json: &str,
    existing_names: &[String],
) -> Result<(Vec<PlannedConn>, ImportReport), String> {
    if json.len() > MAX_BYTES {
        return Err("file exceeds the 2 MB import limit".into());
    }
    let env: ImportEnvelope =
        serde_json::from_str(json).map_err(|_| "not a valid connections file (bad JSON)".to_string())?;
    if env.format.as_deref() != Some(FORMAT) {
        return Err("not a re-dbviewer connections file".into());
    }
    if env.version != Some(1) {
        return Err(format!("unsupported file version: {}", env.version.map_or("missing".into(), |v| v.to_string())));
    }
    if env.connections.len() > MAX_ENTRIES {
        return Err(format!("too many connections (max {MAX_ENTRIES})"));
    }
    let mut taken: HashSet<String> = existing_names.iter().map(|n| n.to_lowercase()).collect();
    let mut report = ImportReport::default();
    let mut planned = Vec::new();
    for v in env.connections {
        let label = v.get("name").and_then(|n| n.as_str()).unwrap_or("(unnamed)").chars().take(120).collect::<String>();
        let skip = |report: &mut ImportReport, reason: String| {
            report.skipped.push(Skipped { name: label.clone(), reason })
        };
        let mut c: ImportConn = match serde_json::from_value(v) {
            Ok(c) => c,
            Err(_) => {
                skip(&mut report, "malformed entry".into());
                continue;
            }
        };
        let name = c.name.trim().to_string();
        if name.is_empty() || name.chars().count() > 120 || name.contains('\0') {
            skip(&mut report, "name must be 1-120 characters".into());
            continue;
        }
        if !ENGINES.contains(&c.engine.as_str()) {
            skip(&mut report, "unsupported engine".into());
            continue;
        }
        if let Err(e) = validate_config(&c.config) {
            skip(&mut report, e);
            continue;
        }
        strip_secrets(&mut c.config); // never accept secrets from a file
        let unique = unique_name(&name, &mut taken);
        if unique != name {
            report.renamed.push(Renamed { from: name, to: unique.clone() });
        }
        planned.push(PlannedConn {
            name: unique,
            engine: c.engine,
            is_favorite: c.is_favorite,
            accent_color: c.accent_color.unwrap_or_default(), // store normalizes invalid/empty
            config: c.config,
            permissions: c.permissions.unwrap_or_default(),
        });
    }
    Ok((planned, report))
}

/// Export saved connections (all, or only `ids`) as pretty JSON text, no secrets.
#[tauri::command]
pub fn export_connections_json(state: State<'_, AppState>, ids: Option<Vec<String>>) -> Result<String, String> {
    let list = state.store.lock().map_err(|e| e.to_string())?.list()?;
    let list = match ids {
        Some(ids) => list.into_iter().filter(|c| ids.contains(&c.id)).collect(),
        None => list,
    };
    Ok(build_export(list)?.0)
}

/// Export to `path` (from the save dialog); returns the number of connections written.
#[tauri::command]
pub fn export_connections(state: State<'_, AppState>, path: String, ids: Option<Vec<String>>) -> Result<u32, String> {
    let list = state.store.lock().map_err(|e| e.to_string())?.list()?;
    let list = match ids {
        Some(ids) => list.into_iter().filter(|c| ids.contains(&c.id)).collect(),
        None => list,
    };
    let (json, n) = build_export(list)?;
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(n)
}

/// Import connections from JSON text. Secrets in the file are ignored; ids are regenerated.
#[tauri::command]
pub fn import_connections(state: State<'_, AppState>, json: String) -> Result<ImportReport, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let names: Vec<String> = store.list()?.into_iter().map(|c| c.name).collect();
    let (planned, mut report) = plan_import(&json, &names)?;
    for p in planned {
        match store.save(&p.name, &p.engine, p.is_favorite, &p.accent_color, &p.config, &p.permissions) {
            Ok(_) => report.imported += 1,
            Err(e) => report.errors.push(format!("{}: {e}", p.name)),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(name: &str) -> SavedConnection {
        SavedConnection {
            id: "orig-id".into(),
            name: name.into(),
            engine: "postgres".into(),
            is_favorite: true,
            accent_color: "#112233".into(),
            config: ConnectionConfig {
                host: Some("db.local".into()),
                port: Some(5432),
                password: Some("PW-SECRET".into()),
                password_in_keyring: true,
                ssh_password: Some("SSH-SECRET".into()),
                ssh_password_in_vault: true,
                ssl_key_password: Some("KEY-SECRET".into()),
                ..Default::default()
            },
            permissions: Permissions { allow_ddl: false, ..Default::default() },
        }
    }

    fn file(conns: &str) -> String {
        format!(r#"{{"format":"{FORMAT}","version":1,"connections":[{conns}]}}"#)
    }

    #[test]
    fn export_strips_every_secret() {
        let (json, n) = build_export(vec![saved("a")]).unwrap();
        assert_eq!(n, 1);
        assert!(!json.contains("SECRET"));
        assert!(!json.contains("orig-id"));
        assert!(!json.contains("InKeyring\": true") && !json.contains("InVault\": true"));
        assert!(json.contains("\"secretsStripped\"") && json.contains("sshPassword") && json.contains("\"note\""));
        assert!(json.contains("\"version\": 1") && json.contains("exportedAt"));
    }

    #[test]
    fn round_trip_keeps_fields_and_permissions() {
        let (json, _) = build_export(vec![saved("a")]).unwrap();
        let (plan, rep) = plan_import(&json, &[]).unwrap();
        assert!(rep.skipped.is_empty());
        let p = &plan[0];
        assert_eq!((p.name.as_str(), p.engine.as_str(), p.is_favorite), ("a", "postgres", true));
        assert_eq!(p.accent_color, "#112233");
        assert_eq!(p.config.host.as_deref(), Some("db.local"));
        assert_eq!(p.config.port, Some(5432));
        assert!(!p.permissions.allow_ddl && p.permissions.allow_select);
        assert!(p.config.password.is_none() && !p.config.password_in_keyring);
    }

    #[test]
    fn secrets_in_input_are_ignored() {
        let j = file(r#"{"name":"x","engine":"mysql","config":{"password":"P","sshPassword":"S","sslKeyPassword":"K","passwordInKeyring":true,"sshPasswordInVault":true,"storePassword":false}}"#);
        let (plan, _) = plan_import(&j, &[]).unwrap();
        let c = &plan[0].config;
        assert!(c.password.is_none() && c.ssh_password.is_none() && c.ssl_key_password.is_none());
        assert!(!c.password_in_keyring && !c.ssh_password_in_vault && c.store_password);
    }

    #[test]
    fn missing_permissions_default_full() {
        let (plan, _) = plan_import(&file(r#"{"name":"x","engine":"sqlite"}"#), &[]).unwrap();
        assert!(plan[0].permissions.allow_ddl && plan[0].permissions.allow_delete);
    }

    #[test]
    fn rejects_bad_files() {
        assert!(plan_import("{nope", &[]).is_err());
        assert!(plan_import(&" ".repeat(MAX_BYTES + 1), &[]).is_err());
        assert!(plan_import(r#"{"format":"other","version":1,"connections":[]}"#, &[]).is_err());
        assert!(plan_import(&format!(r#"{{"format":"{FORMAT}","version":2,"connections":[]}}"#), &[]).is_err());
        assert!(plan_import(&format!(r#"{{"format":"{FORMAT}","connections":[]}}"#), &[]).is_err());
        let many = vec![r#"{"name":"n","engine":"sqlite"}"#; MAX_ENTRIES + 1].join(",");
        assert!(plan_import(&file(&many), &[]).is_err());
    }

    #[test]
    fn skips_bad_entries_keeps_good() {
        let j = file(&[
            r#"{"name":"bad","engine":"oracle"}"#,
            r#"{"name":"inj","engine":"postgres","config":{"sshHost":"-oProxyCommand=x"}}"#,
            r#"{"name":"inj2","engine":"postgres","config":{"sshUser":"-oFoo"}}"#,
            r#"{"name":"inj3","engine":"postgres","config":{"sshJumpHosts":"a@b:22,-oX"}}"#,
            r#"{"name":"port","engine":"postgres","config":{"port":0}}"#,
            r#"{"name":"","engine":"postgres"}"#,
            r#"{"engine":"postgres"}"#,
            r#"{"name":"ok","engine":"postgres","config":{"host":"h.example.com","sshHost":"bastion","sshJumpHosts":"u@j:22,k"}}"#,
        ].join(","));
        let (plan, rep) = plan_import(&j, &[]).unwrap();
        assert_eq!(plan.len(), 1);
        assert_eq!(rep.skipped.len(), 7);
        assert_eq!(rep.skipped[0].reason, "unsupported engine");
    }

    #[test]
    fn duplicate_names_get_suffix() {
        let j = file(r#"{"name":"a","engine":"sqlite"},{"name":"A","engine":"sqlite"},{"name":"b","engine":"sqlite"}"#);
        let (plan, rep) = plan_import(&j, &["a".to_string()]).unwrap();
        let names: Vec<_> = plan.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["a (2)", "A (3)", "b"]);
        assert_eq!(rep.renamed.len(), 2);
    }

    #[test]
    fn ids_not_exported_so_always_regenerated() {
        // Export omits ids and PlannedConn has none; AppStore::save mints a new uuid.
        let (json, _) = build_export(vec![saved("a")]).unwrap();
        assert!(!json.contains("\"id\""));
        let j = file(r#"{"id":"evil","name":"x","engine":"sqlite"}"#);
        assert!(plan_import(&j, &[]).is_ok());
    }
}

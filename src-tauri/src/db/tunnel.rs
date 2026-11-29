//! SSH tunnel: spawns the system `ssh -N -L`. No extra crates.
//! Every value that reaches the `ssh` command line is validated (no option injection) and the
//! destination follows a literal `--`. Passwords are never on the command line: they travel in
//! the env of the ssh child and are handed to ssh by this binary re-invoked as SSH_ASKPASS
//! (see `main.rs`).
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::config::ConnectionConfig;

const MAX_JUMP_HOPS: usize = 5;
const STDERR_RING: usize = 4096;

pub struct Tunnel {
    child: Child,
    stderr: Arc<Mutex<Vec<u8>>>,
    host: String,
    secret: Option<String>,
}

impl Tunnel {
    /// Last stderr output of ssh, mapped to a friendly message (None when empty).
    pub fn last_error(&self) -> Option<String> {
        let buf = self.stderr.lock().ok()?;
        let text = String::from_utf8_lossy(&buf).to_string();
        if text.trim().is_empty() {
            return None;
        }
        Some(friendly_error(&text, &self.host, self.secret.as_deref()))
    }
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// ---------- validation ----------

fn host_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '[' | ']' | '%' | '-')
}

/// `^[A-Za-z0-9._:\[\]%-]+$`, not starting with `-`.
pub fn valid_host(s: &str) -> bool {
    !s.is_empty() && s.len() <= 255 && !s.starts_with('-') && s.chars().all(host_char)
}

/// `^[A-Za-z0-9._-]+$`, not starting with `-`.
pub fn valid_user(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// One jump hop: `[user@]host[:port]`.
pub fn valid_jump_hop(s: &str) -> bool {
    let (user, rest) = match s.rsplit_once('@') {
        Some((u, r)) => (Some(u), r),
        None => (None, s),
    };
    if user.is_some_and(|u| !valid_user(u)) || !valid_host(rest) {
        return false;
    }
    // `host:port` (single colon, no brackets) -> check the port; IPv6 forms are left to the charset.
    if !rest.contains('[') && rest.matches(':').count() == 1 {
        let port = rest.rsplit(':').next().unwrap_or("");
        return port.parse::<u16>().is_ok_and(|p| p > 0);
    }
    true
}

/// Validated, comma-joined value for `-J`.
pub fn jump_list(raw: &str) -> Result<String, String> {
    let hops: Vec<&str> = raw.split(',').map(str::trim).filter(|h| !h.is_empty()).collect();
    if hops.len() > MAX_JUMP_HOPS {
        return Err(format!("SSH: at most {MAX_JUMP_HOPS} jump hosts are allowed"));
    }
    for h in &hops {
        if !valid_jump_hop(h) {
            return Err(format!("SSH: invalid jump host '{h}'"));
        }
    }
    Ok(hops.join(","))
}

// ---------- ssh command construction ----------

/// True when ssh must be given a secret through askpass (password auth, or key + passphrase).
fn needs_askpass(cfg: &ConnectionConfig) -> bool {
    cfg.ssh_password_opt().is_some() && matches!(cfg.ssh_auth_mode(), "password" | "key")
}

/// Pure argument vector for `ssh` (no program name). The secret is never part of it.
pub fn ssh_args(
    cfg: &ConnectionConfig,
    local_port: u16,
    remote_host: &str,
    remote_port: u16,
) -> Result<Vec<String>, String> {
    let host = cfg.ssh_host_opt().ok_or("SSH host is required")?.trim();
    if !valid_host(host) {
        return Err("SSH: invalid host (letters, digits, . _ : [ ] % - only; must not start with '-')".into());
    }
    let target = match cfg.ssh_user.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
        Some(u) if valid_user(u) => format!("{u}@{host}"),
        Some(_) => return Err("SSH: invalid user (letters, digits, . _ - only; must not start with '-')".into()),
        None => host.to_string(),
    };
    let port = cfg.ssh_port.unwrap_or(22);
    if port == 0 {
        return Err("SSH: port must be 1-65535".into());
    }
    if !valid_host(remote_host) {
        return Err("SSH: invalid database host for the tunnel".into());
    }
    let remote = if remote_host.contains(':') && !remote_host.starts_with('[') {
        format!("[{remote_host}]")
    } else {
        remote_host.to_string()
    };

    let mut a: Vec<String> = vec![
        "-N".into(),
        "-L".into(),
        format!("127.0.0.1:{local_port}:{remote}:{remote_port}"),
        "-p".into(),
        port.to_string(),
    ];
    let mut opt = |o: &str| {
        a.push("-o".into());
        a.push(o.into());
    };
    opt("ServerAliveInterval=15");
    opt("ServerAliveCountMax=3");
    opt("ConnectTimeout=10");
    opt("ExitOnForwardFailure=yes");
    opt(if cfg.ssh_strict_host_key() {
        "StrictHostKeyChecking=yes"
    } else {
        "StrictHostKeyChecking=accept-new"
    });
    if needs_askpass(cfg) {
        opt("BatchMode=no");
        opt("NumberOfPasswordPrompts=1");
    } else {
        opt("BatchMode=yes");
    }
    let mode = cfg.ssh_auth_mode();
    if mode == "password" {
        opt("PreferredAuthentications=password,keyboard-interactive");
    }
    if mode == "agent" {
        opt("IdentitiesOnly=no");
    }
    if mode != "password" {
        if let Some(k) = cfg.ssh_key_path.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
            a.push("-i".into());
            a.push(k.into());
            if mode == "agent" {
                a.push("-o".into());
                a.push("IdentitiesOnly=yes".into());
            }
        }
    }
    if let Some(j) = cfg.ssh_jump_hosts_opt() {
        let list = jump_list(j)?;
        if !list.is_empty() {
            a.push("-J".into());
            a.push(list);
        }
    }
    a.push("--".into());
    a.push(target);
    Ok(a)
}

/// Env for the ssh child when a secret is needed (empty otherwise). `exe` = this binary.
pub fn ssh_env(cfg: &ConnectionConfig, exe: &str, display_set: bool) -> Vec<(String, String)> {
    let Some(secret) = cfg.ssh_password_opt().filter(|_| needs_askpass(cfg)) else {
        return Vec::new();
    };
    let mut e = vec![
        ("SSH_ASKPASS".to_string(), exe.to_string()),
        ("SSH_ASKPASS_REQUIRE".to_string(), "force".to_string()),
        ("REDBV_ASKPASS".to_string(), "1".to_string()),
        ("REDBV_SSH_SECRET".to_string(), secret.to_string()),
    ];
    if !display_set {
        e.push(("DISPLAY".to_string(), ":0".to_string()));
    }
    e
}

/// Map ssh stderr to an actionable one-liner; secrets are masked, length is capped.
pub fn friendly_error(stderr: &str, host: &str, secret: Option<&str>) -> String {
    let mut text = stderr.to_string();
    if let Some(s) = secret.filter(|s| !s.is_empty()) {
        text = text.replace(s, "***");
    }
    if text.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        return format!(
            "SSH host key changed for {host} — remove the old key from ~/.ssh/known_hosts if this is expected"
        );
    }
    if text.contains("Host key verification failed") {
        return format!(
            "SSH host key for {host} is not trusted — use \"Trust host key…\" or switch the policy to trust on first use"
        );
    }
    if text.contains("Permission denied") {
        return format!("SSH authentication failed for {host} (permission denied) — check user, key and password");
    }
    if text.contains("Could not resolve hostname") {
        return format!("SSH: could not resolve hostname {host}");
    }
    let line = text.lines().rev().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    line.chars().take(300).collect()
}

fn drain_stderr(mut err: std::process::ChildStderr, buf: Arc<Mutex<Vec<u8>>>) {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 512];
        while let Ok(n) = err.read(&mut chunk) {
            if n == 0 {
                break;
            }
            if let Ok(mut b) = buf.lock() {
                b.extend_from_slice(&chunk[..n]);
                if b.len() > STDERR_RING {
                    let cut = b.len() - STDERR_RING;
                    b.drain(..cut);
                }
            }
        }
    });
}

/// If `config.ssh_host` is set, start a tunnel and return a config pointing at 127.0.0.1:<local>.
pub fn maybe_tunnel(
    engine: &str,
    config: &ConnectionConfig,
) -> Result<(ConnectionConfig, Option<Tunnel>), String> {
    let Some(ssh_host) = config.ssh_host_opt() else {
        return Ok((config.clone(), None));
    };
    if engine == "sqlite" || engine == "duckdb" {
        return Ok((config.clone(), None));
    }
    if engine == "mongodb" && config.srv {
        return Err(
            "SSH tunnel cannot be used with mongodb+srv (SRV resolves to several hosts); use a host:port connection instead".into(),
        );
    }
    let ssh_host = ssh_host.trim().to_string();
    let remote_host = config.host_or("127.0.0.1").to_string();
    let remote_port = config.port.unwrap_or(default_port(engine));
    if cfg_wants_secret(config) && config.ssh_password_opt().is_none() {
        return Err("SSH password is required for password authentication".into());
    }
    let local_port = TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map_err(|e| e.to_string())?
        .port();

    let args = ssh_args(config, local_port, &remote_host, remote_port)?;
    let mut cmd = Command::new("ssh");
    cmd.args(&args);
    if config.ssh_password_opt().is_some() && needs_askpass(config) {
        let exe = std::env::current_exe()
            .map_err(|e| format!("SSH: cannot locate the app binary for askpass: {e}"))?;
        let display_set = std::env::var_os("DISPLAY").is_some();
        for (k, v) in ssh_env(config, &exe.to_string_lossy(), display_set) {
            cmd.env(k, v);
        }
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("SSH tunnel: cannot run `ssh`: {e}"))?;
    let secret = config.ssh_password_opt().map(str::to_string);

    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            let mut msg = String::new();
            if let Some(mut err) = child.stderr.take() {
                let _ = err.read_to_string(&mut msg);
            }
            let friendly = friendly_error(&msg, &ssh_host, secret.as_deref());
            return Err(format!("SSH tunnel exited ({status}): {friendly}"));
        }
        if TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], local_port)),
            Duration::from_millis(200),
        )
        .is_ok()
        {
            break;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("SSH tunnel: timed out waiting for forwarded port".into());
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    let ring = Arc::new(Mutex::new(Vec::new()));
    if let Some(err) = child.stderr.take() {
        drain_stderr(err, ring.clone());
    }

    let mut cfg = config.clone();
    cfg.host = Some("127.0.0.1".into());
    cfg.port = Some(local_port);
    cfg.socket_path = None;
    // Replica set discovery would redirect to the remote member hostnames.
    if engine == "mongodb" {
        cfg.direct_connection = true;
    }
    Ok((
        cfg,
        Some(Tunnel { child, stderr: ring, host: ssh_host, secret }),
    ))
}

fn cfg_wants_secret(cfg: &ConnectionConfig) -> bool {
    cfg.ssh_auth_mode() == "password"
}

pub fn default_port(engine: &str) -> u16 {
    match engine {
        "postgres" => 5432,
        "mssql" => 1433,
        "mongodb" => 27017,
        "redis" => 6379,
        "clickhouse" => 8123,
        _ => 3306,
    }
}

// ---------- ~/.ssh/config import ----------

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshResolved {
    pub hostname: String,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub proxy_jump: Option<String>,
}

fn unquote(v: &str) -> &str {
    v.trim().trim_matches('"')
}

/// Split `Key value` / `Key=value`.
fn split_kv(line: &str) -> Option<(String, &str)> {
    let end = line.find(|c: char| c.is_whitespace() || c == '=')?;
    let key = line[..end].to_ascii_lowercase();
    let val = line[end..].trim_start_matches(|c: char| c.is_whitespace() || c == '=');
    Some((key, unquote(val)))
}

/// Parse `Host` blocks: (alias, values). Wildcard/negated patterns are skipped, `Match` ends a
/// block, `Include` is not followed. First value of a key wins (ssh semantics).
pub fn parse_ssh_config(text: &str) -> Vec<(String, SshResolved)> {
    let mut out: Vec<(String, SshResolved)> = Vec::new();
    let mut current: Vec<usize> = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, val)) = split_kv(line) else { continue };
        match key.as_str() {
            "host" => {
                current.clear();
                for alias in val.split_whitespace().map(unquote) {
                    if alias.contains(['*', '?', '!']) || !valid_host(alias) {
                        continue;
                    }
                    if let Some(i) = out.iter().position(|(a, _)| a == alias) {
                        current.push(i);
                    } else {
                        out.push((
                            alias.to_string(),
                            SshResolved { hostname: alias.to_string(), ..Default::default() },
                        ));
                        current.push(out.len() - 1);
                    }
                }
            }
            "match" => current.clear(),
            "hostname" | "user" | "port" | "identityfile" | "proxyjump" => {
                // hostname defaults to the alias, so only the first explicit HostName counts.
                for &i in &current {
                    let alias = out[i].0.clone();
                    let e = &mut out[i].1;
                    match key.as_str() {
                        "hostname" => {
                            if e.hostname == alias && valid_host(val) {
                                e.hostname = val.to_string();
                            }
                        }
                        "user" => {
                            if e.user.is_none() && valid_user(val) {
                                e.user = Some(val.to_string());
                            }
                        }
                        "port" => {
                            if e.port.is_none() {
                                e.port = val.parse().ok().filter(|p| *p > 0);
                            }
                        }
                        "identityfile" => {
                            if e.identity_file.is_none() {
                                e.identity_file = Some(val.to_string());
                            }
                        }
                        _ => {
                            if e.proxy_jump.is_none() && !val.eq_ignore_ascii_case("none") {
                                e.proxy_jump = Some(val.to_string());
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Parse `ssh -G` output (lowercase keys). Default identity files are ignored.
pub fn parse_ssh_g(out: &str, alias: &str) -> SshResolved {
    let mut r = SshResolved { hostname: alias.to_string(), ..Default::default() };
    let (mut got_host, mut got_user, mut got_port) = (false, false, false);
    for line in out.lines() {
        let Some((key, val)) = line.trim().split_once(' ') else { continue };
        let val = val.trim();
        match key {
            "hostname" if !got_host => {
                r.hostname = val.to_string();
                got_host = true;
            }
            "user" if !got_user => {
                r.user = Some(val.to_string());
                got_user = true;
            }
            "port" if !got_port => {
                r.port = val.parse().ok();
                got_port = true;
            }
            "identityfile" if r.identity_file.is_none() => {
                let base = val.rsplit(['/', '\\']).next().unwrap_or("");
                let default = matches!(
                    base,
                    "id_rsa" | "id_ecdsa" | "id_ecdsa_sk" | "id_ed25519" | "id_ed25519_sk" | "id_xmss" | "id_dsa"
                );
                if !default {
                    r.identity_file = Some(val.to_string());
                }
            }
            "proxyjump" if r.proxy_jump.is_none() && !val.eq_ignore_ascii_case("none") => {
                r.proxy_jump = Some(val.to_string());
            }
            _ => {}
        }
    }
    r
}

fn home_dir() -> Result<std::path::PathBuf, String> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(std::path::PathBuf::from)
        .ok_or_else(|| "cannot determine the home directory".to_string())
}

fn config_text() -> String {
    home_dir()
        .ok()
        .and_then(|h| std::fs::read_to_string(h.join(".ssh").join("config")).ok())
        .unwrap_or_default()
}

/// Run a command with an args array, optional stdin, and a timeout. Returns (ok, stdout, stderr).
fn run_capture(mut cmd: Command, stdin: Option<&str>, secs: u64) -> Result<(bool, String, String), String> {
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    if let (Some(s), Some(mut si)) = (stdin, child.stdin.take()) {
        let _ = si.write_all(s.as_bytes());
    }
    let deadline = Instant::now() + Duration::from_secs(secs);
    let status = loop {
        if let Some(st) = child.try_wait().map_err(|e| e.to_string())? {
            break st;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("timed out".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let (mut o, mut e) = (String::new(), String::new());
    if let Some(mut s) = child.stdout.take() {
        let _ = s.read_to_string(&mut o);
    }
    if let Some(mut s) = child.stderr.take() {
        let _ = s.read_to_string(&mut e);
    }
    Ok((status.success(), o, e))
}

fn resolve_host_blocking(alias: &str) -> Result<SshResolved, String> {
    if !valid_host(alias) {
        return Err("invalid SSH host alias".into());
    }
    let mut cmd = Command::new("ssh");
    cmd.args(["-G", "--", alias]);
    match run_capture(cmd, None, 5) {
        Ok((true, out, _)) => Ok(parse_ssh_g(&out, alias)),
        // ssh missing / failed: fall back to our own config parse.
        _ => parse_ssh_config(&config_text())
            .into_iter()
            .find(|(a, _)| a == alias)
            .map(|(_, r)| r)
            .ok_or_else(|| format!("cannot resolve SSH host '{alias}'")),
    }
}

/// Aliases from `~/.ssh/config` `Host` lines (no wildcards, no Include).
#[tauri::command]
pub async fn ssh_config_hosts() -> Result<Vec<String>, String> {
    Ok(parse_ssh_config(&config_text()).into_iter().map(|(a, _)| a).collect())
}

/// Effective settings for a config alias (`ssh -G -- alias`).
#[tauri::command]
pub async fn ssh_resolve_host(alias: String) -> Result<SshResolved, String> {
    tauri::async_runtime::spawn_blocking(move || resolve_host_blocking(alias.trim()))
        .await
        .map_err(|e| e.to_string())?
}

// ---------- host key fingerprint / trust ----------

/// `256 SHA256:abc host (ED25519)` -> `SHA256:abc (ED25519)`.
pub fn format_fingerprint(line: &str) -> Option<String> {
    let t: Vec<&str> = line.split_whitespace().collect();
    let fp = t.get(1).filter(|f| f.starts_with("SHA256:") || f.starts_with("MD5:"))?;
    match t.last().filter(|l| l.starts_with('(') && l.ends_with(')')) {
        Some(kind) => Some(format!("{fp} {kind}")),
        None => Some((*fp).to_string()),
    }
}

fn keyscan(host: &str, port: u16) -> Result<String, String> {
    if !valid_host(host) {
        return Err("invalid SSH host".into());
    }
    if port == 0 {
        return Err("SSH: port must be 1-65535".into());
    }
    let mut cmd = Command::new("ssh-keyscan");
    cmd.args(["-p", &port.to_string(), "-T", "5", "--", host]);
    let (_, out, _) = run_capture(cmd, None, 10).map_err(|e| format!("ssh-keyscan: {e}"))?;
    let keys: Vec<&str> = out.lines().filter(|l| !l.trim().is_empty() && !l.starts_with('#')).collect();
    if keys.is_empty() {
        return Err(format!("could not read a host key from {host}:{port}"));
    }
    Ok(keys.join("\n") + "\n")
}

fn fingerprint_blocking(host: &str, port: u16) -> Result<Vec<String>, String> {
    let keys = keyscan(host, port)?;
    let mut cmd = Command::new("ssh-keygen");
    cmd.args(["-lf", "-"]);
    let (ok, out, _) = run_capture(cmd, Some(&keys), 10).map_err(|e| format!("ssh-keygen: {e}"))?;
    let fps: Vec<String> = out.lines().filter_map(format_fingerprint).collect();
    if !ok || fps.is_empty() {
        return Err("could not compute the host key fingerprint".into());
    }
    Ok(fps)
}

fn trust_blocking(host: &str, port: u16) -> Result<(), String> {
    let keys = keyscan(host, port)?;
    let dir = home_dir()?.join(".ssh");
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        b.mode(0o700);
    }
    b.create(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("known_hosts");
    let existing = std::fs::read_to_string(&path).unwrap_or_default();
    let mut add = String::new();
    if !existing.is_empty() && !existing.ends_with('\n') {
        add.push('\n');
    }
    for l in keys.lines() {
        if !existing.lines().any(|e| e.trim() == l.trim()) {
            add.push_str(l);
            add.push('\n');
        }
    }
    if add.trim().is_empty() {
        return Ok(());
    }
    let mut o = std::fs::OpenOptions::new();
    o.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(&path)
        .and_then(|mut f| f.write_all(add.as_bytes()))
        .map_err(|e| format!("cannot write known_hosts: {e}"))
}

/// SHA256 fingerprints of the host's keys, for the user to confirm. Does not modify anything.
#[tauri::command]
pub async fn ssh_host_fingerprint(host: String, port: Option<u16>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || fingerprint_blocking(host.trim(), port.unwrap_or(22)))
        .await
        .map_err(|e| e.to_string())?
}

/// Append the host's keys to `~/.ssh/known_hosts`. Call only after the user confirmed the
/// fingerprint shown by `ssh_host_fingerprint`.
#[tauri::command]
pub async fn ssh_trust_host(host: String, port: Option<u16>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || trust_blocking(host.trim(), port.unwrap_or(22)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(host: &str) -> ConnectionConfig {
        ConnectionConfig { ssh_host: Some(host.into()), ..Default::default() }
    }

    fn has_pair(a: &[String], k: &str, v: &str) -> bool {
        a.windows(2).any(|w| w[0] == k && w[1] == v)
    }

    #[test]
    fn default_ports() {
        assert_eq!(default_port("mongodb"), 27017);
        assert_eq!(default_port("redis"), 6379);
        assert_eq!(default_port("postgres"), 5432);
        assert_eq!(default_port("mariadb"), 3306);
    }

    #[test]
    fn srv_rejects_tunnel() {
        let cfg = ConnectionConfig {
            ssh_host: Some("bastion".into()),
            srv: true,
            ..Default::default()
        };
        let err = maybe_tunnel("mongodb", &cfg).err().unwrap();
        assert!(err.contains("mongodb+srv"));
    }

    #[test]
    fn no_ssh_host_passthrough() {
        let cfg = ConnectionConfig {
            host: Some("db".into()),
            srv: true,
            ..Default::default()
        };
        let (out, t) = maybe_tunnel("mongodb", &cfg).unwrap();
        assert!(t.is_none());
        assert_eq!(out.host.as_deref(), Some("db"));
    }

    #[test]
    fn host_validation() {
        for ok in ["bastion", "bastion.example.com", "10.0.0.5", "::1", "[fe80::1]", "fe80::1%eth0", "a_b-c"] {
            assert!(valid_host(ok), "{ok}");
        }
        for bad in ["", "-oProxyCommand=x", "a b", "a;b", "a|b", "a`b`", "a$(b)", "a&b", "a\nb", "a/b", "a'b", "-v"] {
            assert!(!valid_host(bad), "{bad:?}");
        }
    }

    #[test]
    fn user_validation() {
        assert!(valid_user("ec2-user"));
        assert!(valid_user("a.b_c"));
        for bad in ["", "-oProxyCommand=x", "a b", "a@b", "a;b", "a:b"] {
            assert!(!valid_user(bad), "{bad:?}");
        }
    }

    #[test]
    fn jump_validation() {
        assert!(valid_jump_hop("jump"));
        assert!(valid_jump_hop("dev@jump:2222"));
        assert!(valid_jump_hop("dev@[::1]:22"));
        assert!(valid_jump_hop("::1"));
        assert!(!valid_jump_hop("-oProxyCommand=x"));
        assert!(!valid_jump_hop("dev@-oProxyCommand=x"));
        assert!(!valid_jump_hop("-x@host"));
        assert!(!valid_jump_hop("host:99999"));
        assert!(!valid_jump_hop("host:0"));
        assert!(!valid_jump_hop("a b"));
        assert!(!valid_jump_hop("a;b"));
        assert_eq!(jump_list("a@b:22, c").unwrap(), "a@b:22,c");
        assert!(jump_list("a,-oProxyCommand=x").is_err());
        assert!(jump_list("a,b,c,d,e,f").is_err());
    }

    #[test]
    fn args_reject_injection() {
        assert!(ssh_args(&cfg("-oProxyCommand=touch /tmp/x"), 1, "db", 3306).is_err());
        assert!(ssh_args(&cfg("-oProxyCommand=x"), 1, "db", 3306).is_err());
        let mut c = cfg("bastion");
        c.ssh_user = Some("-oProxyCommand=x".into());
        assert!(ssh_args(&c, 1, "db", 3306).is_err());
        c.ssh_user = Some("a b".into());
        assert!(ssh_args(&c, 1, "db", 3306).is_err());
        c.ssh_user = None;
        c.ssh_jump_hosts = Some("ok,-oProxyCommand=x".into());
        assert!(ssh_args(&c, 1, "db", 3306).is_err());
        c.ssh_jump_hosts = None;
        c.ssh_port = Some(0);
        assert!(ssh_args(&c, 1, "db", 3306).is_err());
        assert!(ssh_args(&cfg("bastion"), 1, "-oX", 3306).is_err());
    }

    #[test]
    fn args_exact_defaults() {
        let mut c = cfg("bastion");
        c.ssh_user = Some("dev".into());
        c.ssh_port = Some(2222);
        let a = ssh_args(&c, 5555, "db.internal", 5432).unwrap();
        let want: Vec<String> = [
            "-N",
            "-L",
            "127.0.0.1:5555:db.internal:5432",
            "-p",
            "2222",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            "-o",
            "ConnectTimeout=10",
            "-o",
            "ExitOnForwardFailure=yes",
            "-o",
            "StrictHostKeyChecking=accept-new",
            "-o",
            "BatchMode=yes",
            "--",
            "dev@bastion",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(a, want);
    }

    #[test]
    fn args_jump_strict_key_agent() {
        let mut c = cfg("inner");
        c.ssh_jump_hosts = Some("a@b:22, c".into());
        c.ssh_host_key_policy = Some("strict".into());
        c.ssh_key_path = Some(" /k/id ".into());
        c.ssh_use_agent = true;
        let a = ssh_args(&c, 1, "::1", 1).unwrap();
        assert!(has_pair(&a, "-J", "a@b:22,c"));
        assert!(has_pair(&a, "-o", "StrictHostKeyChecking=yes"));
        assert!(has_pair(&a, "-i", "/k/id"));
        assert!(has_pair(&a, "-o", "IdentitiesOnly=yes"));
        assert!(a.contains(&"127.0.0.1:1:[::1]:1".to_string()));
        let n = a.len();
        assert_eq!(a[n - 2], "--");
        assert_eq!(a[n - 1], "inner");
        // -J must come before the `--` terminator
        assert!(a.iter().position(|x| x == "-J").unwrap() < n - 2);
    }

    #[test]
    fn password_mode_args_and_env() {
        let mut c = cfg("bastion");
        c.ssh_auth = Some("password".into());
        c.ssh_password = Some("s3cr3t pass".into());
        c.ssh_key_path = Some("/k/id".into());
        let a = ssh_args(&c, 1, "db", 1).unwrap();
        assert!(has_pair(&a, "-o", "BatchMode=no"));
        assert!(has_pair(&a, "-o", "NumberOfPasswordPrompts=1"));
        assert!(has_pair(&a, "-o", "PreferredAuthentications=password,keyboard-interactive"));
        assert!(!a.contains(&"-i".to_string()));
        assert!(!a.iter().any(|x| x.contains("s3cr3t")));
        let env = ssh_env(&c, "/app/bin", false);
        let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        assert_eq!(get("SSH_ASKPASS"), Some("/app/bin"));
        assert_eq!(get("SSH_ASKPASS_REQUIRE"), Some("force"));
        assert_eq!(get("REDBV_ASKPASS"), Some("1"));
        assert_eq!(get("REDBV_SSH_SECRET"), Some("s3cr3t pass"));
        assert_eq!(get("DISPLAY"), Some(":0"));
        assert_eq!(ssh_env(&c, "/app/bin", true).len(), 4);
    }

    #[test]
    fn key_with_passphrase_uses_askpass_and_plain_key_does_not() {
        let mut c = cfg("bastion");
        c.ssh_key_path = Some("/k/id".into());
        assert!(ssh_env(&c, "/x", true).is_empty());
        assert!(has_pair(&ssh_args(&c, 1, "db", 1).unwrap(), "-o", "BatchMode=yes"));
        c.ssh_password = Some("pp".into());
        let a = ssh_args(&c, 1, "db", 1).unwrap();
        assert!(has_pair(&a, "-o", "BatchMode=no"));
        assert!(has_pair(&a, "-i", "/k/id"));
        assert!(!has_pair(&a, "-o", "PreferredAuthentications=password,keyboard-interactive"));
        assert_eq!(ssh_env(&c, "/x", true).len(), 4);
    }

    #[test]
    fn password_mode_without_password_errors() {
        let mut c = cfg("bastion");
        c.ssh_auth = Some("password".into());
        c.host = Some("db".into());
        let err = maybe_tunnel("postgres", &c).err().unwrap();
        assert!(err.contains("password"));
    }

    #[test]
    fn ssh_config_parser() {
        let t = "\
# comment
Host *
  User nobody
Host bastion jump-2 *.corp !bad
  HostName 10.0.0.1
  User ec2-user
  Port 2200
  IdentityFile ~/.ssh/key_a
  IdentityFile ~/.ssh/key_b
Host inner
    HostName=inner.local
    ProxyJump bastion
Match host x
  User ignored
Host weird
  HostName a;b
  User -oBad
";
        let h = parse_ssh_config(t);
        let names: Vec<&str> = h.iter().map(|(a, _)| a.as_str()).collect();
        assert_eq!(names, ["bastion", "jump-2", "inner", "weird"]);
        let b = &h[0].1;
        assert_eq!(b.hostname, "10.0.0.1");
        assert_eq!(b.user.as_deref(), Some("ec2-user"));
        assert_eq!(b.port, Some(2200));
        assert_eq!(b.identity_file.as_deref(), Some("~/.ssh/key_a"));
        assert_eq!(h[1].1.hostname, "10.0.0.1");
        assert_eq!(h[2].1.hostname, "inner.local");
        assert_eq!(h[2].1.proxy_jump.as_deref(), Some("bastion"));
        assert_eq!(h[2].1.user, None);
        assert_eq!(h[3].1.hostname, "weird");
        assert_eq!(h[3].1.user, None);
    }

    #[test]
    fn ssh_g_parser() {
        let out = "host b\nuser dev\nhostname 10.1.1.1\nport 2222\nidentityfile ~/.ssh/id_rsa\nidentityfile /home/u/.ssh/work\nproxyjump jump\nuser other\n";
        let r = parse_ssh_g(out, "b");
        assert_eq!(r.hostname, "10.1.1.1");
        assert_eq!(r.user.as_deref(), Some("dev"));
        assert_eq!(r.port, Some(2222));
        assert_eq!(r.identity_file.as_deref(), Some("/home/u/.ssh/work"));
        assert_eq!(r.proxy_jump.as_deref(), Some("jump"));
        let d = parse_ssh_g("hostname x\nproxyjump none\nidentityfile ~/.ssh/id_ed25519\n", "x");
        assert_eq!(d.proxy_jump, None);
        assert_eq!(d.identity_file, None);
    }

    #[test]
    fn fingerprint_formatting() {
        assert_eq!(
            format_fingerprint("256 SHA256:AbC+/123 bastion (ED25519)").as_deref(),
            Some("SHA256:AbC+/123 (ED25519)")
        );
        assert_eq!(
            format_fingerprint("3072 SHA256:zzz host (RSA)").as_deref(),
            Some("SHA256:zzz (RSA)")
        );
        assert_eq!(format_fingerprint("garbage"), None);
        assert_eq!(format_fingerprint(""), None);
    }

    #[test]
    fn friendly_errors() {
        let e = friendly_error("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.", "bastion", None);
        assert!(e.starts_with("SSH host key changed for bastion"));
        assert!(friendly_error("Host key verification failed.", "h", None).contains("not trusted"));
        assert!(friendly_error("dev@h: Permission denied (publickey).", "h", None).contains("authentication failed"));
        assert!(friendly_error("ssh: Could not resolve hostname x", "x", None).contains("resolve"));
        let m = friendly_error("weird failure with hunter2 inside", "h", Some("hunter2"));
        assert!(!m.contains("hunter2") && m.contains("***"));
    }
}

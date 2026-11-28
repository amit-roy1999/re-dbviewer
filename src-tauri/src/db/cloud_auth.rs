//! Cloud IAM sign-in by shelling out to the vendor CLIs (aws / az / gcloud).
//!
//! The access token replaces the stored password for the lifetime of one
//! connection attempt. Tokens are memory-only: never persisted, logged, or put
//! in error strings. Every spawn uses a fixed argument vector (no shell),
//! validated inputs, null stdin, a timeout and an output size cap.

use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use super::config::ConnectionConfig;

const CLI_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_OUTPUT: u64 = 16 * 1024;
/// AWS RDS tokens last 15 min; Azure/GCP access tokens ~60 min.
const AWS_TTL: Duration = Duration::from_secs(15 * 60);
const OAUTH_TTL: Duration = Duration::from_secs(55 * 60);

/// One CLI invocation: tool name (`aws`/`az`/`gcloud`) and its argument vector.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliCall {
    pub tool: &'static str,
    pub args: Vec<String>,
}

/// Runs a [`CliCall`] and returns its raw stdout. Injectable for tests.
pub type CliRunner<'a> = &'a dyn Fn(&CliCall) -> Result<String, String>;

/// Remembers when a token was issued so callers can decide to refresh it.
#[derive(Debug, Clone, Copy)]
pub struct TokenExpiry {
    issued: Instant,
    ttl: Duration,
}

impl TokenExpiry {
    pub fn new(method: &str) -> Self {
        let ttl = if method == "aws-iam" { AWS_TTL } else { OAUTH_TTL };
        Self { issued: Instant::now(), ttl }
    }
    pub fn expired(&self) -> bool {
        self.issued.elapsed() >= self.ttl
    }
}

// ---------- validation ----------

fn valid(s: &str, max: usize, extra: &str) -> bool {
    !s.is_empty()
        && s.len() <= max
        && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c) || extra.contains(c))
}

fn check<'a>(what: &str, v: &'a str, max: usize, extra: &str) -> Result<&'a str, String> {
    if valid(v, max, extra) {
        Ok(v)
    } else {
        Err(format!("invalid {what} for cloud sign-in"))
    }
}

// ---------- argument construction ----------

/// Builds the CLI call for `(engine, method)`; pure and unit-tested.
pub fn build_call(engine: &str, cfg: &ConnectionConfig) -> Result<CliCall, String> {
    let method = cfg.auth_method_or_default();
    let sql_like = matches!(engine, "postgres" | "mysql" | "mariadb");
    let s = |v: &str| v.to_string();
    match (method, engine) {
        ("aws-iam", _) if sql_like => {
            let host = check("host", cfg.host_or("localhost"), 255, ":[]%")?;
            let port = cfg.port.unwrap_or(if engine == "postgres" { 5432 } else { 3306 });
            let user = check("user", cfg.user_or(""), 128, "")?;
            let region = cfg
                .aws_region_opt()
                .ok_or("AWS region is required for AWS IAM sign-in")?;
            let region = check("AWS region", region, 32, "")?;
            if !region.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
                return Err("invalid AWS region for cloud sign-in".into());
            }
            let mut args = vec![
                s("rds"), s("generate-db-auth-token"),
                s("--hostname"), s(host),
                s("--port"), port.to_string(),
                s("--username"), s(user),
                s("--region"), s(region),
            ];
            if let Some(p) = cfg.aws_profile_opt() {
                args.push(s("--profile"));
                args.push(s(check("AWS profile", p, 64, "")?));
            }
            Ok(CliCall { tool: "aws", args })
        }
        ("azure-ad", _) if sql_like || engine == "mssql" => {
            let mut args = vec![s("account"), s("get-access-token")];
            if engine == "mssql" {
                args.extend([s("--resource"), s("https://database.windows.net/")]);
            } else {
                args.extend([s("--resource-type"), s("oss-rdbms")]);
            }
            args.extend([s("--query"), s("accessToken"), s("-o"), s("tsv")]);
            Ok(CliCall { tool: "az", args })
        }
        ("gcp-iam", "postgres" | "mysql" | "mariadb") => Ok(CliCall {
            tool: "gcloud",
            args: vec![s("auth"), s("print-access-token")],
        }),
        (m, e) => Err(format!("{m} sign-in is not supported for {e}")),
    }
}

// ---------- output / error handling ----------

/// Extracts the token from CLI stdout: first non-empty line, or `accessToken`
/// when the CLI printed JSON.
pub fn parse_token(out: &str) -> Result<String, String> {
    let t = out.trim();
    let tok = if t.starts_with('{') {
        serde_json::from_str::<serde_json::Value>(t)
            .ok()
            .and_then(|v| v.get("accessToken").and_then(|x| x.as_str()).map(str::to_string))
            .unwrap_or_default()
    } else {
        t.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").to_string()
    };
    if tok.is_empty() || tok.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("cloud CLI returned no usable token".into());
    }
    Ok(tok)
}

/// First stderr line, control chars stripped, long opaque words (possible
/// tokens) masked, truncated.
pub fn sanitize_stderr(tool: &str, stderr: &str) -> String {
    let line = stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("command failed");
    let cleaned: Vec<String> = line
        .split_whitespace()
        .map(|w| {
            let w: String = w.chars().filter(|c| !c.is_control()).collect();
            if w.len() >= 40 { "[redacted]".to_string() } else { w }
        })
        .collect();
    let mut msg = cleaned.join(" ");
    if msg.chars().count() > 200 {
        msg = msg.chars().take(200).collect::<String>() + "…";
    }
    format!("{tool}: {msg}")
}

fn tool_label(tool: &str) -> &'static str {
    match tool {
        "aws" => "aws CLI not found — install AWS CLI v2 or set its path in Preferences",
        "az" => "az CLI not found — install Azure CLI or set its path in Preferences",
        _ => "gcloud CLI not found — install the Google Cloud CLI or set its path in Preferences",
    }
}

fn candidate_names(tool: &str) -> Vec<String> {
    if cfg!(windows) {
        let ext: &[&str] = match tool {
            "aws" => &["exe", "cmd"],
            _ => &["cmd", "exe"],
        };
        ext.iter().map(|e| format!("{tool}.{e}")).collect()
    } else {
        vec![tool.to_string()]
    }
}

/// Finds a CLI in `cli_dir`, `PATH`, then well-known install dirs (GUI apps on
/// macOS do not inherit the shell PATH).
pub fn find_cli(tool: &str, cli_dir: Option<&str>) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(d) = cli_dir.map(str::trim).filter(|d| !d.is_empty()) {
        dirs.push(PathBuf::from(d));
    }
    if let Some(p) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&p));
    }
    for d in ["/opt/homebrew/bin", "/usr/local/bin"] {
        dirs.push(PathBuf::from(d));
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        dirs.push(PathBuf::from(home).join("google-cloud-sdk").join("bin"));
    }
    let names = candidate_names(tool);
    dirs.iter()
        .flat_map(|d| names.iter().map(move |n| d.join(n)))
        .find(|p| p.is_file())
}

/// True when the CLI for `tool` ("aws" | "az" | "gcloud") can be found.
pub fn cli_available(tool: &str, cli_dir: Option<&str>) -> bool {
    find_cli(tool, cli_dir).is_some()
}

fn read_capped<R: Read + Send + 'static>(r: R) -> std::thread::JoinHandle<(String, bool)> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = r.take(MAX_OUTPUT + 1).read_to_end(&mut buf);
        let over = buf.len() as u64 > MAX_OUTPUT;
        (String::from_utf8_lossy(&buf).into_owned(), over)
    })
}

/// Real runner: spawns the CLI directly (no shell), 30 s timeout, capped output.
pub fn run_cli(call: &CliCall, cli_dir: Option<&str>) -> Result<String, String> {
    let path = find_cli(call.tool, cli_dir).ok_or_else(|| tool_label(call.tool).to_string())?;
    let mut child = Command::new(path)
        .args(&call.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| format!("{}: could not start", call.tool))?;
    let out_h = read_capped(child.stdout.take().ok_or("no stdout")?);
    let err_h = read_capped(child.stderr.take().ok_or("no stderr")?);
    let start = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(s) => break s,
            None if start.elapsed() >= CLI_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{}: timed out after {}s", call.tool, CLI_TIMEOUT.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    };
    let (stdout, over) = out_h.join().map_err(|_| "reader failed".to_string())?;
    let (stderr, _) = err_h.join().map_err(|_| "reader failed".to_string())?;
    if !status.success() {
        return Err(sanitize_stderr(call.tool, &stderr));
    }
    if over {
        return Err(format!("{}: output too large", call.tool));
    }
    Ok(stdout)
}

// ---------- public API ----------

/// Fetches the token for `cfg` using `runner`. `None` for password auth.
pub fn resolve_password_with(
    engine: &str,
    cfg: &ConnectionConfig,
    runner: CliRunner<'_>,
) -> Result<Option<String>, String> {
    if !cfg.uses_cloud_auth() {
        return Ok(None);
    }
    let call = build_call(engine, cfg)?;
    parse_token(&runner(&call)?).map(Some)
}

/// Token to use instead of the stored password (`None` for password auth).
pub fn resolve_password(engine: &str, cfg: &ConnectionConfig) -> Result<Option<String>, String> {
    resolve_password_with(engine, cfg, &|c| run_cli(c, None))
}

fn raise_ssl(cfg: &mut ConnectionConfig) {
    let off = cfg
        .ssl_mode
        .as_deref()
        .map(|m| matches!(m.trim().to_ascii_lowercase().as_str(), "" | "off" | "disable" | "disabled" | "false"))
        .unwrap_or(true);
    if off {
        cfg.ssl_mode = Some("require".into());
    }
}

/// Returns `cfg` cloned; for cloud auth, with `password = token` and TLS forced
/// on. Call BEFORE the SSH tunnel rewrites the host. `cli_dir` is the optional
/// Preferences override. Engines detect Azure SQL / MySQL cleartext via
/// `cfg.auth_method_or_default()`.
pub fn resolve_auth_in(
    engine: &str,
    cfg: &ConnectionConfig,
    cli_dir: Option<&str>,
    runner: CliRunner<'_>,
) -> Result<ConnectionConfig, String> {
    let mut out = cfg.clone();
    let _ = cli_dir; // the real runner closes over it; kept for call-site clarity
    if let Some(token) = resolve_password_with(engine, cfg, runner)? {
        out.password = Some(token);
        raise_ssl(&mut out);
        if cfg.auth_method_or_default() == "gcp-iam" && engine == "postgres" {
            if let Some(u) = out.user.as_deref() {
                out.user = Some(u.trim_end_matches(".gserviceaccount.com").to_string());
            }
        }
    }
    Ok(out)
}

/// Convenience used by `session.rs`.
pub fn resolve_auth(engine: &str, cfg: &ConnectionConfig) -> Result<ConnectionConfig, String> {
    resolve_auth_in(engine, cfg, None, &|c| run_cli(c, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(method: &str) -> ConnectionConfig {
        ConnectionConfig {
            host: Some("db.example.com".into()),
            port: Some(5432),
            user: Some("iamuser".into()),
            auth_method: Some(method.into()),
            aws_region: Some("eu-west-1".into()),
            ..Default::default()
        }
    }

    #[test]
    fn aws_args() {
        let mut c = cfg("aws-iam");
        c.aws_profile = Some("dev".into());
        let call = build_call("postgres", &c).unwrap();
        assert_eq!(call.tool, "aws");
        assert_eq!(
            call.args.join(" "),
            "rds generate-db-auth-token --hostname db.example.com --port 5432 --username iamuser --region eu-west-1 --profile dev"
        );
    }

    #[test]
    fn azure_gcp_args() {
        let az = build_call("mssql", &cfg("azure-ad")).unwrap();
        assert!(az.args.contains(&"https://database.windows.net/".to_string()));
        let az = build_call("mysql", &cfg("azure-ad")).unwrap();
        assert!(az.args.contains(&"oss-rdbms".to_string()));
        let g = build_call("postgres", &cfg("gcp-iam")).unwrap();
        assert_eq!((g.tool, g.args.join(" ")), ("gcloud", "auth print-access-token".to_string()));
        assert!(build_call("mongodb", &cfg("gcp-iam")).is_err());
        assert!(build_call("mssql", &cfg("aws-iam")).is_err());
    }

    #[test]
    fn rejects_bad_inputs() {
        for bad in ["eu;rm", "-oX", "a b", "a\nb", "EU-West", ""] {
            let mut c = cfg("aws-iam");
            c.aws_region = Some(bad.into());
            assert!(build_call("postgres", &c).is_err(), "region {bad:?}");
        }
        for bad in ["-x", "a;b", "a b", "a\nb", "$(x)", "a`b"] {
            let mut c = cfg("aws-iam");
            c.aws_profile = Some(bad.into());
            assert!(build_call("postgres", &c).is_err(), "profile {bad:?}");
            let mut c = cfg("aws-iam");
            c.host = Some(bad.into());
            assert!(build_call("postgres", &c).is_err(), "host {bad:?}");
            let mut c = cfg("aws-iam");
            c.user = Some(bad.into());
            assert!(build_call("postgres", &c).is_err(), "user {bad:?}");
        }
    }

    #[test]
    fn parses_output() {
        assert_eq!(parse_token("  tok123\n").unwrap(), "tok123");
        assert_eq!(parse_token("{\"accessToken\":\"abc\"}").unwrap(), "abc");
        assert!(parse_token("").is_err());
        assert!(parse_token("{\"x\":1}").is_err());
        assert!(parse_token("two words").is_err());
    }

    #[test]
    fn errors_never_contain_token() {
        let tok = "T".repeat(80);
        let msg = sanitize_stderr("aws", &format!("boom token={tok} {tok}\nline2"));
        assert!(!msg.contains(&tok));
        assert!(msg.starts_with("aws: boom"));
        let long = sanitize_stderr("az", &"word ".repeat(100));
        assert!(long.chars().count() < 215);
        // runner failure and bad-parse paths do not echo the token either
        let r = resolve_password_with("postgres", &cfg("aws-iam"), &|_| Err(sanitize_stderr("aws", &tok)));
        assert!(!r.unwrap_err().contains(&tok));
        let r = resolve_password_with("postgres", &cfg("aws-iam"), &|_| Ok(format!("{tok} x")));
        assert!(!r.unwrap_err().contains(&tok));
    }

    #[test]
    fn resolves_with_fake_runner() {
        let seen = std::cell::RefCell::new(None);
        let c = cfg("aws-iam");
        let out = resolve_auth_in("postgres", &c, None, &|call| {
            *seen.borrow_mut() = Some(call.clone());
            Ok("TOKEN123\n".into())
        })
        .unwrap();
        assert_eq!(out.password.as_deref(), Some("TOKEN123"));
        assert_eq!(out.ssl_mode.as_deref(), Some("require"));
        assert_eq!(seen.borrow().as_ref().unwrap().tool, "aws");
        // stored config untouched; existing stronger ssl mode kept
        assert!(c.password.is_none());
        let mut c2 = cfg("gcp-iam");
        c2.ssl_mode = Some("verify-full".into());
        c2.user = Some("svc@p.iam.gserviceaccount.com".into());
        let out = resolve_auth_in("postgres", &c2, None, &|_| Ok("g".into())).unwrap();
        assert_eq!(out.ssl_mode.as_deref(), Some("verify-full"));
        assert_eq!(out.user.as_deref(), Some("svc@p.iam"));
    }

    #[test]
    fn password_auth_is_passthrough() {
        let mut c = ConnectionConfig::default();
        c.password = Some("pw".into());
        let out = resolve_auth_in("postgres", &c, None, &|_| panic!("must not run")).unwrap();
        assert_eq!(out.password.as_deref(), Some("pw"));
    }

    #[test]
    fn cli_missing_message() {
        let dir = std::env::temp_dir().join("redbv-no-cli-here");
        let call = build_call("postgres", &cfg("aws-iam")).unwrap();
        if find_cli("aws", Some(dir.to_str().unwrap())).is_none() {
            let e = run_cli(&call, Some(dir.to_str().unwrap())).unwrap_err();
            assert!(e.contains("aws CLI not found") && e.contains("Preferences"));
        }
    }

    #[test]
    fn expiry_bookkeeping() {
        assert!(!TokenExpiry::new("aws-iam").expired());
        let past = TokenExpiry { issued: Instant::now(), ttl: Duration::ZERO };
        assert!(past.expired());
        assert!(AWS_TTL < OAUTH_TTL);
    }
}

//! Redis engine: one multiplexed connection per saved profile, plus the calls behind `redis_*`.

use std::time::Duration;

use redis::aio::MultiplexedConnection;
use redis::Value;
use serde::Serialize;

use crate::db::config::ConnectionConfig;
use crate::db::permissions::OpKind;

const CAP: usize = 256 * 1024;

#[derive(Clone)]
pub struct RedisConn {
    pub conn: MultiplexedConnection,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanPage {
    pub cursor: String,
    pub keys: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyView {
    pub key: String,
    pub kind: String,
    pub ttl: i64,
    pub text: String,
    pub editable: bool,
}

pub fn build_url(cfg: &ConnectionConfig) -> Result<String, String> {
    let host = cfg
        .host
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Host is required")?;
    let host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let port = cfg.port.unwrap_or(6379);
    let db = cfg.db_index.unwrap_or(0);
    let scheme = if cfg.ssl_enabled() { "rediss" } else { "redis" };
    let user = nonempty(&cfg.user);
    let pass = nonempty(&cfg.password);
    let auth = match (user, pass) {
        (Some(u), Some(p)) => format!("{}:{}@", enc(u), enc(p)),
        (Some(u), None) => format!("{}@", enc(u)),
        (None, Some(p)) => format!(":{}@", enc(p)),
        (None, None) => String::new(),
    };
    let insecure = if cfg.ssl_enabled() && cfg.tls_allow_invalid {
        "#insecure"
    } else {
        ""
    };
    Ok(format!("{scheme}://{auth}{host}:{port}/{db}{insecure}"))
}

/// Reads a PEM file; errors name the path but never echo contents.
fn read_pem(label: &str, path: &str) -> Result<Vec<u8>, String> {
    let b = std::fs::read(path).map_err(|e| format!("ssl {label} {path}: {}", e.kind()))?;
    if !b.windows(11).any(|w| w == b"-----BEGIN ") {
        return Err(format!("ssl {label} {path}: not a PEM file"));
    }
    Ok(b)
}

/// CA / client cert for `rediss://`; None = system trust store, no client auth.
fn tls_certs(cfg: &ConnectionConfig) -> Result<Option<redis::TlsCertificates>, String> {
    if !cfg.ssl_enabled() {
        return Ok(None);
    }
    let root_cert = cfg.ssl_ca_path().map(|p| read_pem("CA", p)).transpose()?;
    let client_tls = match (cfg.ssl_cert_path(), cfg.ssl_key_path()) {
        (Some(c), Some(k)) => Some(redis::ClientTlsConfig {
            client_cert: read_pem("cert", c)?,
            client_key: read_pem("key", k)?,
        }),
        (None, None) => None,
        _ => return Err("client certificate and key must both be set".into()),
    };
    if root_cert.is_none() && client_tls.is_none() {
        return Ok(None);
    }
    Ok(Some(redis::TlsCertificates { client_tls, root_cert }))
}

pub async fn connect(cfg: &ConnectionConfig) -> Result<RedisConn, String> {
    let url = build_url(cfg)?;
    let client = match tls_certs(cfg)? {
        Some(t) => redis::Client::build_with_tls(url, t),
        None => redis::Client::open(url),
    }
    .map_err(|e| e.to_string())?;
    let timeout = redis::AsyncConnectionConfig::new()
        .set_connection_timeout(Some(Duration::from_secs(10)))
        .set_response_timeout(Some(Duration::from_secs(15)));
    let mut conn = client
        .get_multiplexed_async_connection_with_config(&timeout)
        .await
        .map_err(|e| e.to_string())?;
    let pong: String = redis::cmd("PING")
        .query_async(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    if pong != "PONG" {
        return Err(format!("unexpected PING reply: {pong}"));
    }
    Ok(RedisConn { conn })
}

pub async fn test(cfg: &ConnectionConfig) -> Result<String, String> {
    let mut conn = connect(cfg).await?;
    Ok(format!("ok (Redis {})", version(&mut conn.conn).await?))
}

pub async fn ping(conn: &mut MultiplexedConnection) -> Result<(), String> {
    let _: String = redis::cmd("PING")
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn version(conn: &mut MultiplexedConnection) -> Result<String, String> {
    let info: String = redis::cmd("INFO")
        .arg("server")
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(info
        .lines()
        .find_map(|l| l.strip_prefix("redis_version:"))
        .unwrap_or("?")
        .trim()
        .to_string())
}

pub async fn dbsize(conn: &mut MultiplexedConnection) -> Result<i64, String> {
    redis::cmd("DBSIZE")
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())
}

pub async fn scan(
    conn: &mut MultiplexedConnection,
    cursor: &str,
    pattern: &str,
) -> Result<ScanPage, String> {
    let pattern = if pattern.trim().is_empty() { "*" } else { pattern };
    let reply: Value = redis::cmd("SCAN")
        .arg(cursor)
        .arg("MATCH")
        .arg(pattern)
        .arg("COUNT")
        .arg(200)
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())?;
    let Value::Array(parts) = reply else {
        return Err("unexpected SCAN reply".into());
    };
    let cursor = parts.first().map(fmt_value).unwrap_or_else(|| "0".into());
    let keys = match parts.get(1) {
        Some(Value::Array(keys)) => keys.iter().map(fmt_value).collect(),
        _ => Vec::new(),
    };
    Ok(ScanPage { cursor, keys })
}

pub async fn key_view(conn: &mut MultiplexedConnection, key: &str) -> Result<KeyView, String> {
    let kind = fmt_value(
        &redis::cmd("TYPE")
            .arg(key)
            .query_async(conn)
            .await
            .map_err(|e| e.to_string())?,
    );
    let ttl: i64 = redis::cmd("TTL")
        .arg(key)
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())?;
    let (text, editable) = match kind.as_str() {
        "string" => (
            fmt_value(
                &redis::cmd("GET")
                    .arg(key)
                    .query_async(conn)
                    .await
                    .map_err(|e| e.to_string())?,
            ),
            true,
        ),
        "none" => (String::new(), true),
        "hash" => (pairs(conn, &["HGETALL", key]).await?, false),
        "list" => (lines(conn, &["LRANGE", key, "0", "499"]).await?, false),
        "set" => (lines(conn, &["SMEMBERS", key]).await?, false),
        "zset" => (pairs(conn, &["ZRANGE", key, "0", "499", "WITHSCORES"]).await?, false),
        other => (
            format!("{other} values are shown in the console"),
            false,
        ),
    };
    Ok(KeyView {
        key: key.to_string(),
        kind,
        ttl,
        text: cap(text),
        editable,
    })
}

pub async fn set_string(
    conn: &mut MultiplexedConnection,
    key: &str,
    value: &str,
) -> Result<(), String> {
    let _: () = redis::cmd("SET")
        .arg(key)
        .arg(value)
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn del(conn: &mut MultiplexedConnection, key: &str) -> Result<i64, String> {
    redis::cmd("DEL")
        .arg(key)
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())
}

/// Splits a redis-cli-style line and classifies it for the connection permissions.
pub fn prepare(line: &str) -> Result<(OpKind, Vec<String>), String> {
    let args = split_command(line)?;
    let op = classify(&args[0])?;
    Ok((op, args))
}

pub async fn exec(conn: &mut MultiplexedConnection, args: &[String]) -> Result<String, String> {
    let Some(name) = args.first() else {
        return Err("empty command".into());
    };
    let mut cmd = redis::cmd(name);
    for arg in &args[1..] {
        cmd.arg(arg.as_str());
    }
    let reply: Value = cmd.query_async(conn).await.map_err(|e| e.to_string())?;
    Ok(cap(fmt_value(&reply)))
}

fn classify(name: &str) -> Result<OpKind, String> {
    let name = name.to_ascii_uppercase();
    if name == "SELECT" {
        return Err("DB index is set on the connection".into());
    }
    if matches!(
        name.as_str(),
        "SHUTDOWN" | "DEBUG" | "MIGRATE" | "REPLICAOF" | "SLAVEOF" | "FAILOVER"
    ) {
        return Err(format!("{name} is not available from this console"));
    }
    Ok(match name.as_str() {
        "GET" | "MGET" | "GETRANGE" | "STRLEN" | "SCAN" | "KEYS" | "TYPE" | "TTL" | "PTTL"
        | "EXISTS" | "DBSIZE" | "INFO" | "PING" | "ECHO" | "TIME" | "RANDOMKEY" | "OBJECT"
        | "MEMORY" | "HGET" | "HGETALL" | "HKEYS" | "HVALS" | "HLEN" | "HEXISTS" | "LRANGE"
        | "LLEN" | "LINDEX" | "SMEMBERS" | "SCARD" | "SISMEMBER" | "ZRANGE" | "ZCARD"
        | "ZSCORE" | "XRANGE" | "XLEN" | "XINFO" | "SLOWLOG" => OpKind::Read,
        "DEL" | "UNLINK" | "HDEL" | "LREM" | "LPOP" | "RPOP" | "SREM" | "ZREM" | "XDEL"
        | "FLUSHDB" | "FLUSHALL" => OpKind::Delete,
        "SET" | "SETEX" | "PSETEX" | "SETNX" | "MSET" | "APPEND" | "INCR" | "INCRBY" | "DECR"
        | "DECRBY" | "GETSET" | "HSET" | "HSETNX" | "HMSET" | "HINCRBY" | "LPUSH" | "RPUSH"
        | "LSET" | "SADD" | "ZADD" | "XADD" | "RENAME" | "EXPIRE" | "EXPIREAT" | "PERSIST"
        | "PEXPIRE" => OpKind::Update,
        _ => OpKind::Ddl,
    })
}

pub fn split_command(line: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut chars = line.chars().peekable();
    let mut quote: Option<char> = None;
    while let Some(c) = chars.next() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) if c == '\\' => {
                if let Some(n) = chars.next() {
                    cur.push(n);
                }
            }
            Some(_) => cur.push(c),
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c.is_whitespace() => {
                if !cur.is_empty() {
                    args.push(std::mem::take(&mut cur));
                }
            }
            None => cur.push(c),
        }
    }
    if quote.is_some() {
        return Err("unclosed quote".into());
    }
    if !cur.is_empty() {
        args.push(cur);
    }
    if args.is_empty() {
        return Err("empty command".into());
    }
    Ok(args)
}

async fn pairs(conn: &mut MultiplexedConnection, args: &[&str]) -> Result<String, String> {
    let reply = call(conn, args).await?;
    let text = match reply {
        Value::Array(items) if items.len() % 2 == 0 => items
            .chunks(2)
            .map(|c| format!("{}\t{}", fmt_value(&c[0]), fmt_value(&c[1])))
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Map(items) => items
            .iter()
            .map(|(k, v)| format!("{}\t{}", fmt_value(k), fmt_value(v)))
            .collect::<Vec<_>>()
            .join("\n"),
        other => fmt_value(&other),
    };
    Ok(text)
}

async fn lines(conn: &mut MultiplexedConnection, args: &[&str]) -> Result<String, String> {
    let reply = call(conn, args).await?;
    Ok(match reply {
        Value::Array(items) => items.iter().map(fmt_value).collect::<Vec<_>>().join("\n"),
        Value::Set(items) => items.iter().map(fmt_value).collect::<Vec<_>>().join("\n"),
        Value::Nil => String::new(),
        other => fmt_value(&other),
    })
}

async fn call(conn: &mut MultiplexedConnection, args: &[&str]) -> Result<Value, String> {
    let mut cmd = redis::cmd(args[0]);
    for arg in &args[1..] {
        cmd.arg(*arg);
    }
    cmd.query_async(conn).await.map_err(|e| e.to_string())
}

fn fmt_value(v: &Value) -> String {
    match v {
        Value::Nil => "(nil)".into(),
        Value::Int(n) => n.to_string(),
        Value::BulkString(b) => String::from_utf8_lossy(b).into_owned(),
        Value::SimpleString(s) => s.clone(),
        Value::Okay => "OK".into(),
        Value::Boolean(b) => b.to_string(),
        Value::Double(n) => n.to_string(),
        Value::BigNumber(n) => n.to_string(),
        Value::VerbatimString { text, .. } => text.clone(),
        Value::ServerError(e) => e.to_string(),
        Value::Array(items) | Value::Set(items) => {
            if items.is_empty() {
                "(empty list)".into()
            } else {
                items
                    .iter()
                    .enumerate()
                    .map(|(i, v)| format!("{}) {}", i + 1, fmt_value(v)))
                    .collect::<Vec<_>>()
                    .join("\n")
            }
        }
        Value::Map(items) => items
            .iter()
            .map(|(k, v)| format!("{}: {}", fmt_value(k), fmt_value(v)))
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Attribute { data, .. } => fmt_value(data),
        Value::Push { data, .. } => fmt_value(&Value::Array(data.clone())),
        _ => format!("{v:?}"),
    }
}

fn cap(s: String) -> String {
    if s.len() <= CAP {
        s
    } else {
        // ponytail: hard 256KB cut, page with SCAN/LRANGE if a key is bigger
        format!("{}\n… truncated", &s[..CAP])
    }
}

fn nonempty(v: &Option<String>) -> Option<&str> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_quotes_and_command_class() {
        let cfg = ConnectionConfig {
            host: Some("127.0.0.1".into()),
            port: Some(6379),
            password: Some("p@ss".into()),
            db_index: Some(2),
            ssl_mode: Some("require".into()),
            tls_allow_invalid: true,
            ..Default::default()
        };
        assert_eq!(
            build_url(&cfg).unwrap(),
            "rediss://:p%40ss@127.0.0.1:6379/2#insecure"
        );
        let (op, args) = prepare(r#"SET k "a b""#).unwrap();
        assert_eq!(op, OpKind::Update);
        assert_eq!(args, vec!["SET", "k", "a b"]);
        assert!(matches!(prepare("GET a").unwrap().0, OpKind::Read));
        assert!(prepare("SELECT 1").is_err());
        assert!(matches!(prepare("DEL a").unwrap().0, OpKind::Delete));
        assert!(matches!(prepare("FLUSHALL").unwrap().0, OpKind::Delete));
        assert!(matches!(prepare("CONFIG GET *").unwrap().0, OpKind::Ddl));
    }
}

#[cfg(test)]
mod tls_tests {
    use super::*;

    #[test]
    fn tls_certs_validation() {
        let dir = std::env::temp_dir().join(format!("redbv-redis-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ok = dir.join("ca.pem");
        let bad = dir.join("bad.pem");
        std::fs::write(&ok, "-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n").unwrap();
        std::fs::write(&bad, "TOP-SECRET-CONTENT").unwrap();
        let mut c = ConnectionConfig { host: Some("h".into()), ssl_mode: Some("require".into()), ..Default::default() };
        assert!(tls_certs(&c).unwrap().is_none());
        c.ssl_ca = Some(ok.to_str().unwrap().into());
        assert!(tls_certs(&c).unwrap().unwrap().root_cert.is_some());
        c.ssl_cert = Some(ok.to_str().unwrap().into());
        assert!(tls_certs(&c).unwrap_err().contains("both"));
        c.ssl_cert = None;
        c.ssl_ca = Some(bad.to_str().unwrap().into());
        let e = tls_certs(&c).unwrap_err();
        assert!(e.contains("not a PEM") && !e.contains("SECRET"));
        c.ssl_mode = None; // TLS off: files ignored
        assert!(tls_certs(&c).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

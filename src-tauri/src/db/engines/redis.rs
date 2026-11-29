//! Redis engine: one multiplexed connection per saved profile, plus the calls behind `redis_*`.

use std::collections::{BinaryHeap, HashMap};
use std::cmp::Reverse;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use redis::aio::MultiplexedConnection;
use redis::Value;
use serde::{Deserialize, Serialize};

use crate::db::config::ConnectionConfig;
use crate::db::permissions::OpKind;

const CAP: usize = 256 * 1024;

#[derive(Clone)]
pub struct RedisConn {
    pub conn: MultiplexedConnection,
    /// Kept (already tunnelled config) so MONITOR gets its own dedicated connection.
    pub client: redis::Client,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanPage {
    pub cursor: String,
    pub keys: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub types: Option<Vec<String>>,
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
    Ok(RedisConn { conn, client })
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
    count: u32,
    types: bool,
) -> Result<ScanPage, String> {
    let pattern = if pattern.trim().is_empty() { "*" } else { pattern };
    let reply: Value = redis::cmd("SCAN")
        .arg(num_cursor(cursor)?)
        .arg("MATCH")
        .arg(pattern)
        .arg("COUNT")
        .arg(count.clamp(10, 5000))
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())?;
    let (cursor, items) = scan_parts(reply)?;
    let keys: Vec<String> = items.iter().map(fmt_value).collect();
    let types = if types && !keys.is_empty() {
        let mut p = redis::pipe();
        for k in &keys {
            p.cmd("TYPE").arg(k);
        }
        let t: Vec<Value> = p.query_async(conn).await.map_err(|e| e.to_string())?;
        Some(t.iter().map(fmt_value).collect())
    } else {
        None
    };
    Ok(ScanPage { cursor, keys, types })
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
        "string" => {
            let v: Value = redis::cmd("GET")
                .arg(key)
                .query_async(conn)
                .await
                .map_err(|e| e.to_string())?;
            string_view(fmt_value(&v))
        }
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

/// A string value longer than `CAP` is shown cut, so it must not be saved back.
fn string_view(text: String) -> (String, bool) {
    let editable = text.len() <= CAP;
    (text, editable)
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
    let op = classify(&args)?;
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

/// Single source of truth for console + UI: Err = refused (reason), Ok = permission bucket.
pub fn classify(args: &[String]) -> Result<OpKind, String> {
    let name = args.first().ok_or("empty command")?.to_ascii_uppercase();
    let sub = args.get(1).map(|s| s.to_ascii_uppercase()).unwrap_or_default();
    let refused = |why: &str| Err(format!("{name} {why}"));
    match name.as_str() {
        "SELECT" => return Err("DB index is set on the connection".into()),
        "MONITOR" => return refused("is not available from the console; use the Profiler tab"),
        "SHUTDOWN" | "DEBUG" | "MIGRATE" | "REPLICAOF" | "SLAVEOF" | "FAILOVER" => {
            return refused("is not available from this console")
        }
        "SUBSCRIBE" | "PSUBSCRIBE" | "SSUBSCRIBE" | "UNSUBSCRIBE" | "SYNC" | "PSYNC" | "WAIT"
        | "WAITAOF" | "BLPOP" | "BRPOP" | "BRPOPLPUSH" | "BLMOVE" | "BLMPOP" | "BZPOPMIN"
        | "BZPOPMAX" | "BZMPOP" => return refused("would block the shared connection"),
        "RESET" | "QUIT" | "HELLO" | "AUTH" => return refused("would change the shared session"),
        "CLIENT" if sub == "REPLY" => return refused("REPLY would change the shared session"),
        "XREAD" | "XREADGROUP"
            if args[1..]
                .iter()
                .take_while(|a| !a.eq_ignore_ascii_case("STREAMS"))
                .any(|a| a.eq_ignore_ascii_case("BLOCK")) =>
        {
            return refused("BLOCK would block the shared connection")
        }
        _ => {}
    }
    let sub = sub.as_str();
    Ok(match name.as_str() {
        "SLOWLOG" if matches!(sub, "GET" | "LEN") => OpKind::Read,
        "MEMORY" if matches!(sub, "USAGE" | "STATS" | "DOCTOR" | "MALLOC-STATS") => OpKind::Read,
        "CLIENT" if matches!(sub, "LIST" | "INFO" | "GETNAME" | "ID") => OpKind::Read,
        "OBJECT" => OpKind::Read,
        "XGROUP" if matches!(sub, "CREATE" | "SETID" | "CREATECONSUMER") => OpKind::Update,
        "XGROUP" if matches!(sub, "DESTROY" | "DELCONSUMER") => OpKind::Delete,
        "SLOWLOG" | "MEMORY" | "CLIENT" | "XGROUP" => OpKind::Ddl,
        "GET" | "MGET" | "GETRANGE" | "STRLEN" | "SCAN" | "KEYS" | "TYPE" | "TTL" | "PTTL"
        | "EXISTS" | "DBSIZE" | "INFO" | "PING" | "ECHO" | "TIME" | "RANDOMKEY" | "HGET"
        | "HGETALL" | "HKEYS" | "HVALS" | "HLEN" | "HEXISTS" | "LRANGE" | "LLEN" | "LINDEX"
        | "SMEMBERS" | "SCARD" | "SISMEMBER" | "ZRANGE" | "ZCARD" | "ZSCORE" | "XRANGE"
        | "XLEN" | "XINFO" | "HSCAN" | "SSCAN" | "ZSCAN" | "ZRANGEBYSCORE" | "ZRANGEBYLEX"
        | "ZREVRANGE" | "ZREVRANGEBYSCORE" | "ZRANK" | "ZREVRANK" | "ZCOUNT" | "ZLEXCOUNT"
        | "ZMSCORE" | "ZRANDMEMBER" | "SRANDMEMBER" | "SMISMEMBER" | "SINTER" | "SUNION"
        | "SDIFF" | "HSTRLEN" | "HRANDFIELD" | "HMGET" | "LPOS" | "XREVRANGE" | "XPENDING"
        | "XREAD" | "EXPIRETIME" | "PEXPIRETIME" | "TOUCH" | "BITCOUNT" | "BITPOS" | "GETBIT"
        | "PFCOUNT" | "GEOPOS" | "GEODIST" | "GEOSEARCH" | "GEOHASH" | "LASTSAVE" | "ROLE"
        | "COMMAND" => OpKind::Read,
        "DEL" | "UNLINK" | "HDEL" | "LREM" | "LPOP" | "RPOP" | "SREM" | "ZREM" | "XDEL"
        | "FLUSHDB" | "FLUSHALL" | "GETDEL" | "LTRIM" | "XTRIM" | "ZREMRANGEBYSCORE"
        | "ZREMRANGEBYRANK" | "ZREMRANGEBYLEX" | "ZPOPMIN" | "ZPOPMAX" | "SPOP" | "LMPOP"
        | "ZMPOP" => OpKind::Delete,
        "SET" | "SETEX" | "PSETEX" | "SETNX" | "MSET" | "APPEND" | "INCR" | "INCRBY" | "DECR"
        | "DECRBY" | "GETSET" | "HSET" | "HSETNX" | "HMSET" | "HINCRBY" | "LPUSH" | "RPUSH"
        | "LSET" | "SADD" | "ZADD" | "XADD" | "RENAME" | "EXPIRE" | "EXPIREAT" | "PERSIST"
        | "PEXPIRE" | "INCRBYFLOAT" | "HINCRBYFLOAT" | "ZINCRBY" | "LINSERT" | "LMOVE"
        | "SMOVE" | "RENAMENX" | "COPY" | "PEXPIREAT" | "GETEX" | "SETRANGE" | "SETBIT"
        | "PFADD" | "PFMERGE" | "GEOADD" | "XACK" | "XCLAIM" | "XAUTOCLAIM" | "XSETID"
        | "SINTERSTORE" | "SUNIONSTORE" | "SDIFFSTORE" | "ZUNIONSTORE" | "ZINTERSTORE" => {
            OpKind::Update
        }
        _ => OpKind::Ddl,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Classification {
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// `redis_classify`: read | write | destructive | refused (+ reason).
pub fn classify_line(line: &str) -> Classification {
    let r = split_command(line).and_then(|a| classify(&a));
    match r {
        Ok(OpKind::Read) => Classification { kind: "read", reason: None },
        Ok(OpKind::Insert | OpKind::Update) => Classification { kind: "write", reason: None },
        Ok(OpKind::Delete | OpKind::Ddl) => Classification { kind: "destructive", reason: None },
        Err(e) => Classification { kind: "refused", reason: Some(e) },
    }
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
        format!("{}\n… truncated", &s[..floor_boundary(&s, CAP)])
    }
}

fn floor_boundary(s: &str, mut i: usize) -> usize {
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn clip(s: String, max: usize) -> (String, bool) {
    if s.len() <= max {
        return (s, false);
    }
    let i = floor_boundary(&s, max);
    (s[..i].to_string(), true)
}

// ---------------------------------------------------------------- key meta / members

const MEMBER_CAP: usize = 64 * 1024;

fn check_key(key: &str) -> Result<(), String> {
    if key.is_empty() {
        return Err("key must not be empty".into());
    }
    if key.len() > 64 * 1024 {
        return Err("key is too long".into());
    }
    Ok(())
}

/// SCAN cursors are unsigned integers; refuse anything else before it reaches the server.
fn num_cursor(c: &str) -> Result<u64, String> {
    c.trim().parse::<u64>().map_err(|_| "invalid cursor".to_string())
}

fn scan_parts(reply: Value) -> Result<(String, Vec<Value>), String> {
    let Value::Array(mut parts) = reply else {
        return Err("unexpected SCAN reply".into());
    };
    if parts.len() < 2 {
        return Err("unexpected SCAN reply".into());
    }
    let items = match parts.remove(1) {
        Value::Array(i) | Value::Set(i) => i,
        Value::Map(m) => m.into_iter().flat_map(|(k, v)| [k, v]).collect(),
        _ => Vec::new(),
    };
    Ok((fmt_value(&parts[0]), items))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyMeta {
    pub key: String,
    pub kind: String,
    /// -1 no TTL, -2 missing key
    pub ttl_ms: i64,
    pub len: i64,
    pub encoding: Option<String>,
}

pub async fn key_meta(conn: &mut MultiplexedConnection, key: &str) -> Result<KeyMeta, String> {
    check_key(key)?;
    let kind = fmt_value(&call(conn, &["TYPE", key]).await?);
    let ttl_ms: i64 = redis::cmd("PTTL").arg(key).query_async(conn).await.map_err(|e| e.to_string())?;
    let len_cmd = match kind.as_str() {
        "string" => "STRLEN",
        "hash" => "HLEN",
        "list" => "LLEN",
        "set" => "SCARD",
        "zset" => "ZCARD",
        "stream" => "XLEN",
        _ => "",
    };
    let len = if len_cmd.is_empty() {
        0
    } else {
        redis::cmd(len_cmd).arg(key).query_async(conn).await.map_err(|e| e.to_string())?
    };
    let encoding = if kind == "none" {
        None
    } else {
        redis::cmd("OBJECT").arg("ENCODING").arg(key).query_async::<Option<String>>(conn).await.ok().flatten()
    };
    Ok(KeyMeta { key: key.to_string(), kind, ttl_ms, len, encoding })
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub field: Option<String>,
    pub value: String,
    pub score: Option<f64>,
    pub index: Option<i64>,
    pub id: Option<String>,
    pub fields: Option<Vec<(String, String)>>,
    /// Non-UTF-8 bytes were shown lossy: editing must be disabled.
    pub binary: bool,
    /// Value was cut at 64 KB: editing must be disabled.
    pub truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberPage {
    /// "0" = done
    pub cursor: String,
    pub items: Vec<Member>,
    pub ordered: bool,
}

/// (text, lossy, truncated)
fn text_of(v: &Value) -> (String, bool, bool) {
    let (s, binary) = match v {
        Value::BulkString(b) => match std::str::from_utf8(b) {
            Ok(s) => (s.to_string(), false),
            Err(_) => (String::from_utf8_lossy(b).into_owned(), true),
        },
        other => (fmt_value(other), false),
    };
    let (s, truncated) = clip(s, MEMBER_CAP);
    (s, binary, truncated)
}

fn score_of(v: &Value) -> Option<f64> {
    match v {
        Value::Double(d) => Some(*d),
        Value::Int(i) => Some(*i as f64),
        Value::BulkString(_) | Value::SimpleString(_) => fmt_value(v).parse().ok(),
        _ => None,
    }
}

/// Flat `[a, b, a, b]` or nested `[[a, b], …]` → pairs.
fn pairs_of(items: Vec<Value>) -> Vec<(Value, Value)> {
    if matches!(items.first(), Some(Value::Array(_))) {
        return items
            .into_iter()
            .filter_map(|i| match i {
                Value::Array(mut p) if p.len() >= 2 => {
                    let b = p.swap_remove(1);
                    Some((p.swap_remove(0), b))
                }
                _ => None,
            })
            .collect();
    }
    let mut it = items.into_iter();
    let mut out = Vec::new();
    while let (Some(a), Some(b)) = (it.next(), it.next()) {
        out.push((a, b));
    }
    out
}

fn arr(v: Value) -> Vec<Value> {
    match v {
        Value::Array(i) | Value::Set(i) => i,
        Value::Map(m) => m.into_iter().flat_map(|(k, v)| [k, v]).collect(),
        _ => Vec::new(),
    }
}

pub async fn members(
    conn: &mut MultiplexedConnection,
    key: &str,
    kind: &str,
    cursor: &str,
    count: u32,
    pattern: Option<&str>,
) -> Result<MemberPage, String> {
    check_key(key)?;
    let n = count.clamp(10, 1000) as u64;
    let pat = pattern.map(str::trim).filter(|p| !p.is_empty());
    match kind {
        "hash" | "set" | "zset" if kind != "zset" || pat.is_some() => {
            let name = match kind {
                "hash" => "HSCAN",
                "set" => "SSCAN",
                _ => "ZSCAN",
            };
            let mut c = redis::cmd(name);
            c.arg(key).arg(num_cursor(cursor)?);
            if let Some(p) = pat {
                c.arg("MATCH").arg(p);
            }
            c.arg("COUNT").arg(n);
            let reply: Value = c.query_async(conn).await.map_err(|e| e.to_string())?;
            let (next, items) = scan_parts(reply)?;
            let mut out = Vec::new();
            if kind == "set" {
                for v in &items {
                    let (value, binary, truncated) = text_of(v);
                    out.push(Member { value, binary, truncated, ..Default::default() });
                }
            } else {
                for (a, b) in pairs_of(items) {
                    let (f, fb, _) = text_of(&a);
                    if kind == "hash" {
                        let (value, vb, truncated) = text_of(&b);
                        out.push(Member { field: Some(f), value, binary: fb || vb, truncated, ..Default::default() });
                    } else {
                        out.push(Member { value: f, score: score_of(&b), binary: fb, ..Default::default() });
                    }
                }
            }
            Ok(MemberPage { cursor: next, items: out, ordered: false })
        }
        "list" | "zset" => {
            let off = num_cursor(cursor)?;
            let end = (off + n - 1).to_string();
            let mut c = redis::cmd(if kind == "list" { "LRANGE" } else { "ZRANGE" });
            c.arg(key).arg(off).arg(end);
            if kind == "zset" {
                c.arg("WITHSCORES");
            }
            let reply: Value = c.query_async(conn).await.map_err(|e| e.to_string())?;
            let items = arr(reply);
            let mut out = Vec::new();
            if kind == "list" {
                for (i, v) in items.iter().enumerate() {
                    let (value, binary, truncated) = text_of(v);
                    out.push(Member { value, index: Some((off as i64) + i as i64), binary, truncated, ..Default::default() });
                }
            } else {
                for (i, (a, b)) in pairs_of(items).into_iter().enumerate() {
                    let (value, binary, _) = text_of(&a);
                    out.push(Member { value, score: score_of(&b), index: Some((off as i64) + i as i64), binary, ..Default::default() });
                }
            }
            let next = if (out.len() as u64) < n { "0".into() } else { (off + n).to_string() };
            Ok(MemberPage { cursor: next, items: out, ordered: true })
        }
        "stream" => {
            let start = if cursor == "0" || cursor.is_empty() {
                "-".to_string()
            } else {
                check_stream_id(cursor.trim_start_matches('('))?;
                cursor.to_string()
            };
            let reply: Value = redis::cmd("XRANGE")
                .arg(key)
                .arg(start)
                .arg("+")
                .arg("COUNT")
                .arg(n)
                .query_async(conn)
                .await
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for e in arr(reply) {
                let mut p = arr(e);
                if p.len() < 2 {
                    continue;
                }
                let fv = p.swap_remove(1);
                let id = fmt_value(&p[0]);
                let fields: Vec<(String, String)> = pairs_of(arr(fv))
                    .iter()
                    .map(|(a, b)| (text_of(a).0, text_of(b).0))
                    .collect();
                let value = fields.iter().map(|(a, b)| format!("{a}={b}")).collect::<Vec<_>>().join(" ");
                out.push(Member { value: clip(value, MEMBER_CAP).0, id: Some(id), fields: Some(fields), ..Default::default() });
            }
            let next = match out.last().and_then(|m| m.id.as_ref()) {
                Some(id) if (out.len() as u64) >= n => format!("({id}"),
                _ => "0".into(),
            };
            Ok(MemberPage { cursor: next, items: out, ordered: true })
        }
        _ => Err(format!("unsupported key type: {kind}")),
    }
}

fn check_stream_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= 41
        && id.chars().all(|c| c.is_ascii_digit() || c == '-')
        && id.matches('-').count() <= 1;
    if ok { Ok(()) } else { Err("invalid stream id".into()) }
}

// ---------------------------------------------------------------- member writes

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum MemberOp {
    HashSet { field: String, value: String },
    HashDel { fields: Vec<String> },
    ListPush { head: bool, values: Vec<String> },
    ListSet { index: i64, value: String },
    ListRem { value: String, count: i64 },
    SetAdd { members: Vec<String> },
    SetRem { members: Vec<String> },
    ZAdd { member: String, score: f64 },
    ZRem { members: Vec<String> },
    XAdd { fields: Vec<(String, String)> },
    XDel { ids: Vec<String> },
}

impl MemberOp {
    pub fn op_kind(&self) -> OpKind {
        match self {
            MemberOp::HashDel { .. }
            | MemberOp::ListRem { .. }
            | MemberOp::SetRem { .. }
            | MemberOp::ZRem { .. }
            | MemberOp::XDel { .. } => OpKind::Delete,
            _ => OpKind::Update,
        }
    }
}

const MAX_OP_ITEMS: usize = 1000;

fn nonempty_list<T>(v: &[T]) -> Result<(), String> {
    if v.is_empty() || v.len() > MAX_OP_ITEMS {
        return Err(format!("expected 1..={MAX_OP_ITEMS} items"));
    }
    Ok(())
}

/// Applies one member edit; returns the server's integer reply (1 for OK-style replies).
pub async fn member_write(
    conn: &mut MultiplexedConnection,
    key: &str,
    op: &MemberOp,
    create: bool,
) -> Result<i64, String> {
    check_key(key)?;
    let mut c;
    match op {
        MemberOp::HashSet { field, value } => {
            c = redis::cmd("HSET");
            c.arg(key).arg(field).arg(value);
        }
        MemberOp::HashDel { fields } => {
            nonempty_list(fields)?;
            c = redis::cmd("HDEL");
            c.arg(key).arg(fields);
        }
        MemberOp::ListPush { head, values } => {
            nonempty_list(values)?;
            c = redis::cmd(if *head { "LPUSH" } else { "RPUSH" });
            c.arg(key).arg(values);
        }
        MemberOp::ListSet { index, value } => {
            c = redis::cmd("LSET");
            c.arg(key).arg(*index).arg(value);
        }
        MemberOp::ListRem { value, count } => {
            c = redis::cmd("LREM");
            c.arg(key).arg(*count).arg(value);
        }
        MemberOp::SetAdd { members } => {
            nonempty_list(members)?;
            c = redis::cmd("SADD");
            c.arg(key).arg(members);
        }
        MemberOp::SetRem { members } => {
            nonempty_list(members)?;
            c = redis::cmd("SREM");
            c.arg(key).arg(members);
        }
        MemberOp::ZAdd { member, score } => {
            if !score.is_finite() {
                return Err("score must be a finite number".into());
            }
            c = redis::cmd("ZADD");
            c.arg(key).arg(*score).arg(member);
        }
        MemberOp::ZRem { members } => {
            nonempty_list(members)?;
            c = redis::cmd("ZREM");
            c.arg(key).arg(members);
        }
        MemberOp::XAdd { fields } => {
            nonempty_list(fields)?;
            c = redis::cmd("XADD");
            c.arg(key).arg("*");
            for (f, v) in fields {
                c.arg(f).arg(v);
            }
        }
        MemberOp::XDel { ids } => {
            nonempty_list(ids)?;
            for i in ids {
                check_stream_id(i)?;
            }
            c = redis::cmd("XDEL");
            c.arg(key).arg(ids);
        }
    }
    if create {
        let exists: i64 = redis::cmd("EXISTS").arg(key).query_async(conn).await.map_err(|e| e.to_string())?;
        if exists > 0 {
            return Err("key already exists".into());
        }
    }
    let reply: Value = c.query_async(conn).await.map_err(|e| e.to_string())?;
    Ok(match reply {
        Value::Int(n) => n,
        _ => 1,
    })
}

/// `ttl_ms = None` removes the TTL (PERSIST).
pub async fn expire(conn: &mut MultiplexedConnection, key: &str, ttl_ms: Option<i64>) -> Result<bool, String> {
    check_key(key)?;
    let n: i64 = match ttl_ms {
        Some(ms) if ms > 0 => redis::cmd("PEXPIRE").arg(key).arg(ms).query_async(conn).await,
        Some(_) => return Err("ttl must be greater than 0".into()),
        None => redis::cmd("PERSIST").arg(key).query_async(conn).await,
    }
    .map_err(|e| e.to_string())?;
    Ok(n == 1)
}

pub async fn rename(conn: &mut MultiplexedConnection, from: &str, to: &str) -> Result<(), String> {
    check_key(from)?;
    check_key(to)?;
    if from == to {
        return Err("new name equals the old name".into());
    }
    let n: i64 = redis::cmd("RENAMENX").arg(from).arg(to).query_async(conn).await.map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("target key exists".into());
    }
    Ok(())
}

// ---------------------------------------------------------------- stream groups

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamConsumer {
    pub name: String,
    pub pending: i64,
    pub idle_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamGroup {
    pub name: String,
    pub consumers: i64,
    pub pending: i64,
    pub last_delivered_id: String,
    pub lag: Option<i64>,
    pub consumer_list: Vec<StreamConsumer>,
}

/// XINFO replies: RESP2 flat `[k, v, …]` or RESP3 map → (name, value).
fn kv(v: Value) -> Vec<(String, Value)> {
    match v {
        Value::Map(m) => m.into_iter().map(|(k, v)| (fmt_value(&k), v)).collect(),
        other => {
            let mut it = arr(other).into_iter();
            let mut out = Vec::new();
            while let (Some(k), Some(v)) = (it.next(), it.next()) {
                out.push((fmt_value(&k), v));
            }
            out
        }
    }
}

fn int_of(v: &Value) -> Option<i64> {
    match v {
        Value::Int(n) => Some(*n),
        Value::Nil => None,
        other => fmt_value(other).parse().ok(),
    }
}

pub async fn stream_groups(conn: &mut MultiplexedConnection, key: &str) -> Result<Vec<StreamGroup>, String> {
    check_key(key)?;
    let reply = call(conn, &["XINFO", "GROUPS", key]).await?;
    let mut out = Vec::new();
    for g in arr(reply) {
        let mut sg = StreamGroup {
            name: String::new(),
            consumers: 0,
            pending: 0,
            last_delivered_id: String::new(),
            lag: None,
            consumer_list: Vec::new(),
        };
        for (k, v) in kv(g) {
            match k.as_str() {
                "name" => sg.name = fmt_value(&v),
                "consumers" => sg.consumers = int_of(&v).unwrap_or(0),
                "pending" => sg.pending = int_of(&v).unwrap_or(0),
                "last-delivered-id" => sg.last_delivered_id = fmt_value(&v),
                "lag" => sg.lag = int_of(&v),
                _ => {}
            }
        }
        let cons = call(conn, &["XINFO", "CONSUMERS", key, &sg.name]).await?;
        for c in arr(cons) {
            let mut sc = StreamConsumer { name: String::new(), pending: 0, idle_ms: 0 };
            for (k, v) in kv(c) {
                match k.as_str() {
                    "name" => sc.name = fmt_value(&v),
                    "pending" => sc.pending = int_of(&v).unwrap_or(0),
                    "idle" => sc.idle_ms = int_of(&v).unwrap_or(0),
                    _ => {}
                }
            }
            sg.consumer_list.push(sc);
        }
        out.push(sg);
    }
    Ok(out)
}

// ---------------------------------------------------------------- slowlog / info

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlowlogEntry {
    pub id: i64,
    pub ts: i64,
    pub duration_us: i64,
    pub args: Vec<String>,
    pub client: String,
    pub name: String,
}

pub async fn slowlog(conn: &mut MultiplexedConnection, count: u32) -> Result<Vec<SlowlogEntry>, String> {
    if !(1..=1024).contains(&count) {
        return Err("count must be 1..=1024".into());
    }
    let reply: Value = redis::cmd("SLOWLOG").arg("GET").arg(count).query_async(conn).await.map_err(|e| e.to_string())?;
    Ok(arr(reply)
        .into_iter()
        .map(|e| {
            let p = arr(e);
            let s = |i: usize| p.get(i).map(fmt_value).unwrap_or_default();
            let n = |i: usize| p.get(i).and_then(int_of).unwrap_or(0);
            SlowlogEntry {
                id: n(0),
                ts: n(1),
                duration_us: n(2),
                args: match p.get(3) {
                    Some(Value::Array(a)) => a.iter().map(|v| clip(fmt_value(v), 1024).0).collect(),
                    _ => Vec::new(),
                },
                client: s(4),
                name: s(5),
            }
        })
        .collect())
}

pub async fn slowlog_reset(conn: &mut MultiplexedConnection) -> Result<(), String> {
    let _: Value = redis::cmd("SLOWLOG").arg("RESET").query_async(conn).await.map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn info_raw(conn: &mut MultiplexedConnection, section: Option<&str>) -> Result<String, String> {
    let mut c = redis::cmd("INFO");
    if let Some(s) = section.map(str::trim).filter(|s| !s.is_empty()) {
        let s = s.to_ascii_lowercase();
        if !matches!(
            s.as_str(),
            "server" | "clients" | "memory" | "stats" | "keyspace" | "replication" | "persistence" | "cpu" | "all"
        ) {
            return Err("unsupported INFO section".into());
        }
        c.arg(s);
    }
    let r: String = c.query_async(conn).await.map_err(|e| e.to_string())?;
    Ok(r)
}

// ---------------------------------------------------------------- long jobs

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum JobEvent {
    Progress { scanned: u64, total: u64 },
    Monitor { lines: Vec<String> },
    Done { reason: String },
}

/// Returns false when the receiver is gone (window closed): the job then stops.
pub type Emit<'a> = &'a mut (dyn FnMut(JobEvent) -> bool + Send);

const BATCH: u32 = 500;
const FLUSH: Duration = Duration::from_millis(250);

async fn scan_batch(
    conn: &mut MultiplexedConnection,
    cursor: &str,
    pattern: &str,
) -> Result<(String, Vec<String>), String> {
    let reply: Value = redis::cmd("SCAN")
        .arg(cursor)
        .arg("MATCH")
        .arg(pattern)
        .arg("COUNT")
        .arg(BATCH)
        .query_async(conn)
        .await
        .map_err(|e| e.to_string())?;
    let (c, items) = scan_parts(reply)?;
    Ok((c, items.iter().map(fmt_value).collect()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeStat {
    pub kind: String,
    pub count: u64,
    pub bytes: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopKey {
    pub key: String,
    pub kind: String,
    pub bytes: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrefixStat {
    pub prefix: String,
    pub count: u64,
    pub bytes: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryReport {
    pub scanned: u64,
    pub by_type: Vec<TypeStat>,
    pub top_keys: Vec<TopKey>,
    pub top_prefixes: Vec<PrefixStat>,
    /// stopped early (max keys, cancel or window closed)
    pub truncated: bool,
}

const MAX_PREFIXES: usize = 10_000;

pub async fn memory_scan(
    conn: &mut MultiplexedConnection,
    pattern: &str,
    delimiter: &str,
    max_keys: Option<u64>,
    cancel: &AtomicBool,
    emit: Emit<'_>,
) -> Result<MemoryReport, String> {
    let pattern = if pattern.trim().is_empty() { "*" } else { pattern };
    let max_keys = max_keys.unwrap_or(1_000_000).max(1);
    let total = dbsize(conn).await?.max(0) as u64;
    let (mut scanned, mut cursor, mut truncated) = (0u64, "0".to_string(), false);
    let mut by_type: HashMap<String, (u64, u64)> = HashMap::new();
    let mut prefixes: HashMap<String, (u64, u64)> = HashMap::new();
    let mut heap: BinaryHeap<Reverse<(u64, String, String)>> = BinaryHeap::new();
    let mut last = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            truncated = true;
            break;
        }
        let (next, keys) = scan_batch(conn, &cursor, pattern).await?;
        if !keys.is_empty() {
            let mut p = redis::pipe();
            for k in &keys {
                p.cmd("TYPE").arg(k);
                p.cmd("MEMORY").arg("USAGE").arg(k).arg("SAMPLES").arg(5);
            }
            let r: Vec<Value> = p.query_async(conn).await.map_err(|e| e.to_string())?;
            for (k, pair) in keys.iter().zip(r.chunks(2)) {
                let kind = fmt_value(&pair[0]);
                let bytes = pair.get(1).and_then(int_of).unwrap_or(0).max(0) as u64;
                let e = by_type.entry(kind.clone()).or_default();
                e.0 += 1;
                e.1 += bytes;
                let pre = match k.split_once(delimiter).filter(|_| !delimiter.is_empty()) {
                    Some((a, _)) => a.to_string(),
                    None => "(none)".to_string(),
                };
                let pre = if prefixes.contains_key(&pre) || prefixes.len() < MAX_PREFIXES { pre } else { "(other)".into() };
                let e = prefixes.entry(pre).or_default();
                e.0 += 1;
                e.1 += bytes;
                heap.push(Reverse((bytes, k.clone(), kind)));
                if heap.len() > 50 {
                    heap.pop();
                }
                scanned += 1;
            }
        }
        cursor = next;
        if cursor == "0" {
            let t = total.max(scanned);
            let _ = emit(JobEvent::Progress { scanned: t, total: t });
            break;
        }
        if scanned >= max_keys {
            truncated = true;
            break;
        }
        if last.elapsed() >= FLUSH {
            last = Instant::now();
            if !emit(JobEvent::Progress { scanned: scanned.min(total), total }) {
                truncated = true;
                break;
            }
        }
    }
    let mut by_type: Vec<TypeStat> = by_type.into_iter().map(|(kind, (count, bytes))| TypeStat { kind, count, bytes }).collect();
    by_type.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    let mut top_keys: Vec<TopKey> = heap.into_iter().map(|Reverse((bytes, key, kind))| TopKey { key, kind, bytes }).collect();
    top_keys.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    let mut top_prefixes: Vec<PrefixStat> = prefixes.into_iter().map(|(prefix, (count, bytes))| PrefixStat { prefix, count, bytes }).collect();
    top_prefixes.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    top_prefixes.truncate(20);
    Ok(MemoryReport { scanned, by_type, top_keys, top_prefixes, truncated })
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum BulkAction {
    Count,
    Delete,
    Expire,
    Persist,
}

impl BulkAction {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "count" => Ok(Self::Count),
            "delete" => Ok(Self::Delete),
            "expire" => Ok(Self::Expire),
            "persist" => Ok(Self::Persist),
            _ => Err("action must be count, delete, expire or persist".into()),
        }
    }
    pub fn op_kind(self) -> OpKind {
        match self {
            Self::Count => OpKind::Read,
            Self::Delete => OpKind::Delete,
            Self::Expire | Self::Persist => OpKind::Update,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkResult {
    pub matched: u64,
    pub affected: u64,
    pub cancelled: bool,
}

pub async fn bulk(
    conn: &mut MultiplexedConnection,
    pattern: &str,
    action: BulkAction,
    ttl_ms: Option<i64>,
    max_keys: Option<u64>,
    cancel: &AtomicBool,
    emit: Emit<'_>,
) -> Result<BulkResult, String> {
    if pattern.trim().is_empty() {
        return Err("pattern is required".into());
    }
    if action == BulkAction::Expire && !matches!(ttl_ms, Some(t) if t > 0) {
        return Err("ttl must be greater than 0".into());
    }
    let max_keys = max_keys.unwrap_or(10_000_000).max(1);
    let total = dbsize(conn).await?.max(0) as u64;
    let (mut matched, mut affected, mut cancelled, mut cursor) = (0u64, 0u64, false, "0".to_string());
    let mut last = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let (next, mut keys) = scan_batch(conn, &cursor, pattern).await?;
        keys.truncate((max_keys - matched) as usize);
        matched += keys.len() as u64;
        if !keys.is_empty() && action != BulkAction::Count {
            let n: u64 = match action {
                BulkAction::Delete => {
                    let n: i64 = redis::cmd("UNLINK").arg(&keys).query_async(conn).await.map_err(|e| e.to_string())?;
                    n.max(0) as u64
                }
                _ => {
                    let mut p = redis::pipe();
                    for k in &keys {
                        if action == BulkAction::Expire {
                            p.cmd("PEXPIRE").arg(k).arg(ttl_ms.unwrap_or(1));
                        } else {
                            p.cmd("PERSIST").arg(k);
                        }
                    }
                    let r: Vec<i64> = p.query_async(conn).await.map_err(|e| e.to_string())?;
                    r.iter().filter(|n| **n == 1).count() as u64
                }
            };
            affected += n;
        }
        cursor = next;
        if cursor == "0" || matched >= max_keys {
            break;
        }
        if last.elapsed() >= FLUSH {
            last = Instant::now();
            if !emit(JobEvent::Progress { scanned: matched.min(total), total }) {
                cancelled = true;
                break;
            }
        }
    }
    Ok(BulkResult { matched, affected, cancelled })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorResult {
    pub lines: Vec<String>,
    pub reason: String,
}

/// MONITOR on a dedicated connection. Never logs lines. Reason: maxLines | maxSecs | cancelled | closed.
pub async fn monitor(
    client: &redis::Client,
    max_lines: u32,
    max_secs: u32,
    cancel: &AtomicBool,
    emit: Emit<'_>,
) -> Result<MonitorResult, String> {
    let max_lines = max_lines.clamp(1, 10_000) as usize;
    let deadline = Instant::now() + Duration::from_secs(max_secs.clamp(1, 300) as u64);
    let mut mon = client.get_async_monitor().await.map_err(|e| e.to_string())?;
    let mut stream = Box::pin(mon.on_message::<String>());
    let (mut all, mut pending, mut last) = (Vec::new(), Vec::new(), Instant::now());
    let reason = loop {
        if cancel.load(Ordering::Relaxed) {
            break "cancelled";
        }
        if Instant::now() >= deadline {
            break "maxSecs";
        }
        match tokio::time::timeout(Duration::from_millis(100), stream.next()).await {
            Ok(Some(line)) => {
                let line = clip(line, 1024).0;
                pending.push(line.clone());
                all.push(line);
                if all.len() >= max_lines {
                    break "maxLines";
                }
            }
            Ok(None) => break "closed",
            Err(_) => {}
        }
        if !pending.is_empty() && last.elapsed() >= FLUSH {
            last = Instant::now();
            if !emit(JobEvent::Monitor { lines: std::mem::take(&mut pending) }) {
                break "closed";
            }
        }
    };
    if !pending.is_empty() {
        let _ = emit(JobEvent::Monitor { lines: pending });
    }
    Ok(MonitorResult { lines: all, reason: reason.into() })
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

    #[test]
    fn classification_table() {
        let k = |l: &str| prepare(l).map(|p| p.0);
        for (line, want) in [
            ("SLOWLOG GET 5", OpKind::Read),
            ("SLOWLOG RESET", OpKind::Ddl),
            ("MEMORY USAGE k", OpKind::Read),
            ("MEMORY PURGE", OpKind::Ddl),
            ("XREAD COUNT 1 STREAMS s 0", OpKind::Read),
            ("HSCAN h 0", OpKind::Read),
            ("CLIENT LIST", OpKind::Read),
            ("CLIENT KILL x", OpKind::Ddl),
            ("OBJECT ENCODING k", OpKind::Read),
            ("ZINCRBY z 1 m", OpKind::Update),
            ("XGROUP CREATE s g $", OpKind::Update),
            ("XGROUP DESTROY s g", OpKind::Delete),
            ("LTRIM l 0 1", OpKind::Delete),
            ("EVAL x 0", OpKind::Ddl),
            ("NOPE", OpKind::Ddl),
        ] {
            assert_eq!(k(line).unwrap(), want, "{line}");
        }
        for line in [
            "MONITOR", "SUBSCRIBE a", "BLPOP l 0", "XREAD BLOCK 0 STREAMS s $",
            "XREADGROUP GROUP g c BLOCK 5 STREAMS s >", "CLIENT REPLY OFF", "HELLO 3", "QUIT", "SELECT 1",
        ] {
            assert!(k(line).is_err(), "{line}");
        }
        assert!(k("MONITOR").unwrap_err().contains("Profiler"));
        assert_eq!(classify_line("GET a").kind, "read");
        assert_eq!(classify_line("SET a 1").kind, "write");
        assert_eq!(classify_line("DEL a").kind, "destructive");
        assert_eq!(classify_line("MONITOR").kind, "refused");
    }

    #[test]
    fn member_op_kinds_and_truncation() {
        let del = |j: &str| serde_json::from_str::<MemberOp>(j).unwrap().op_kind();
        assert_eq!(del(r#"{"op":"hashDel","fields":["a"]}"#), OpKind::Delete);
        assert_eq!(del(r#"{"op":"listRem","value":"a","count":0}"#), OpKind::Delete);
        assert_eq!(del(r#"{"op":"xDel","ids":["1-0"]}"#), OpKind::Delete);
        assert_eq!(del(r#"{"op":"hashSet","field":"a","value":"b"}"#), OpKind::Update);
        assert_eq!(del(r#"{"op":"listPush","head":true,"values":["a"]}"#), OpKind::Update);
        assert_eq!(del(r#"{"op":"zAdd","member":"a","score":1.5}"#), OpKind::Update);
        assert!(string_view("ok".into()).1);
        assert!(!string_view("é".repeat(CAP)).1);
        // multi-byte cut must not panic
        assert!(cap("é".repeat(CAP)).ends_with("truncated"));
        assert!(check_stream_id("1-0").is_ok() && check_stream_id("1;2").is_err());
        assert!(num_cursor("12").is_ok() && num_cursor("x").is_err());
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

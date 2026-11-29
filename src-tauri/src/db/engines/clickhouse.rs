//! ClickHouse over the HTTP interface (reqwest + native-tls, same TLS stack as the other engines).
//! Config: host, port (8123), user (`default`), password, database (`default`), sslMode
//! (empty/disable = http; require = https without verification; verify-* = https verified, optional CA).
//! Results use `JSONCompactEachRowWithNamesAndTypes` (line 1 names, line 2 types, then one array per
//! row) so rows are parsed incrementally and a row cap / Stop can drop the response early.
//! Credentials travel only in the Basic auth header; error text never includes the URL.
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;

use super::super::config::ConnectionConfig;
use super::super::stream::{End, Sink};
use super::super::types::{
    build_filter_sort, quote_ident_mysql, split_table, ColumnInfo, IndexInfo, PlaceholderStyle,
    QueryResult, SchemaNode, TableDetails, TableFilter, TableSort,
};

const FORMAT: &str = "JSONCompactEachRowWithNamesAndTypes";
/// Server-side `max_execution_time` for every data query (seconds).
const QUERY_TIMEOUT_SECS: u64 = 300;
/// `run_sql` / preview keep at most this many rows (the streaming path has its own `Sink` caps).
pub const RUN_ROW_CAP: usize = 100_000;
const ERR_MAX: usize = 2048;
const LINE_MAX: usize = 64 << 20;
const TEXT_MAX: usize = 10 << 20;

#[derive(Clone)]
pub struct ChConn {
    http: reqwest::Client,
    base: String,
    user: String,
    pass: String,
    database: String,
    read_only: bool,
    /// query_id of the statement in flight (set by `begin`); read by Stop from another thread.
    qid: Arc<Mutex<Option<String>>>,
}

fn new_qid() -> String {
    format!("redbv-{}", uuid::Uuid::new_v4())
}

impl ChConn {
    /// Starts a cancellable statement: returns the query_id its requests will carry.
    pub fn begin(&self) -> String {
        let id = new_qid();
        if let Ok(mut g) = self.qid.lock() {
            *g = Some(id.clone());
        }
        id
    }

    fn current_qid(&self) -> String {
        self.qid.lock().ok().and_then(|g| g.clone()).unwrap_or_else(new_qid)
    }

    /// Never echo the password, even if the server reflects it.
    fn scrub(&self, s: &str) -> String {
        if self.pass.is_empty() { s.to_string() } else { s.replace(&self.pass, "***") }
    }
}

fn http_err(e: reqwest::Error) -> String {
    let e = e.without_url();
    if e.is_timeout() {
        "ClickHouse request timed out".into()
    } else if e.is_connect() {
        format!("cannot connect to ClickHouse: {e}")
    } else {
        format!("ClickHouse request failed: {e}")
    }
}

/// HTTP query parameters are parsed as TSV-escaped text: `\\`, tab, CR and LF must be escaped.
fn escape_param(v: &str) -> String {
    v.replace('\\', "\\\\").replace('\t', "\\t").replace('\n', "\\n").replace('\r', "\\r")
}

/// Error bodies come back in the result format (`[]`, `["Code: …"]`); unwrap to plain text.
fn plain_error(body: &str) -> String {
    let lines: Vec<String> = body
        .lines()
        .filter_map(|l| match serde_json::from_str::<Value>(l) {
            Ok(Value::Array(a)) => a.first().and_then(Value::as_str).map(String::from),
            _ => Some(l.to_string()),
        })
        .collect();
    lines.join("\n")
}

fn truncate_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn is_cancelled(msg: &str) -> bool {
    msg.contains("Code: 394") || msg.contains("QUERY_WAS_CANCELLED")
}

fn build_base(config: &ConnectionConfig) -> String {
    let scheme = if config.ssl_enabled() { "https" } else { "http" };
    let host = config.host_or("127.0.0.1").trim();
    let host = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.to_string() };
    format!("{scheme}://{host}:{}/", config.port.unwrap_or(8123))
}

pub async fn connect(config: &ConnectionConfig, read_only: bool) -> Result<ChConn, String> {
    let mut b = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(QUERY_TIMEOUT_SECS + 30))
        .no_proxy();
    if config.ssl_enabled() {
        let mode = config.ssl_mode.as_deref().unwrap_or("").to_ascii_lowercase();
        if let Some(ca) = config.ssl_ca_path() {
            let pem = std::fs::read(ca).map_err(|e| format!("cannot read CA file: {e}"))?;
            let cert = reqwest::Certificate::from_pem(&pem).map_err(|_| "invalid CA certificate (PEM expected)".to_string())?;
            b = b.add_root_certificate(cert);
        }
        if !mode.starts_with("verify") {
            b = b.danger_accept_invalid_certs(true);
        }
    }
    let conn = ChConn {
        http: b.build().map_err(http_err)?,
        base: build_base(config),
        user: config.user_or("default").to_string(),
        pass: config.password.clone().unwrap_or_default(),
        database: config.database.as_deref().map(str::trim).filter(|d| !d.is_empty()).unwrap_or("default").to_string(),
        read_only,
        qid: Arc::new(Mutex::new(None)),
    };
    // fail fast on bad host / credentials / database
    query_rows(&conn, "SELECT 1", &[]).await?;
    Ok(conn)
}

pub async fn test(config: &ConnectionConfig) -> Result<String, String> {
    let c = connect(config, true).await?;
    let r = query_rows(&c, "SELECT version()", &[]).await?;
    let v = r.rows.first().and_then(|r| r.first()).and_then(Value::as_str).unwrap_or("?");
    Ok(format!("ok (clickhouse {v})"))
}

async fn send(
    c: &ChConn,
    sql: &str,
    params: &[String],
    qid: &str,
    read_only: bool,
) -> Result<reqwest::Response, String> {
    let timeout = QUERY_TIMEOUT_SECS.to_string();
    let mut q: Vec<(String, String)> = vec![
        ("database".into(), c.database.clone()),
        ("query_id".into(), qid.into()),
        ("default_format".into(), FORMAT.into()),
        ("output_format_json_quote_decimals".into(), "1".into()),
        ("output_format_json_quote_denormals".into(), "1".into()),
        ("max_execution_time".into(), timeout),
    ];
    if read_only {
        q.push(("readonly".into(), "2".into())); // server-side: reads + settings only
    }
    for (i, p) in params.iter().enumerate() {
        q.push((format!("param_p{}", i + 1), escape_param(p)));
    }
    let resp = c
        .http
        .post(&c.base)
        .basic_auth(&c.user, Some(&c.pass))
        .query(&q)
        .body(sql.to_string())
        .send()
        .await
        .map_err(http_err)?;
    if resp.status().is_success() {
        return Ok(resp);
    }
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    let body = truncate_chars(c.scrub(plain_error(&body).trim()).as_str(), ERR_MAX);
    Err(if body.is_empty() { format!("ClickHouse HTTP {status}") } else { body })
}

/// Reads a (possibly mid-stream failing) result. `on_cols` once, `on_row` per row (`false` = stop).
async fn consume(
    c: &ChConn,
    mut resp: reqwest::Response,
    mut on_cols: impl FnMut(Vec<String>) -> Result<(), String>,
    mut on_row: impl FnMut(Vec<Value>) -> Result<bool, String>,
) -> Result<End, String> {
    let plain = resp
        .headers()
        .get("x-clickhouse-format")
        .and_then(|v| v.to_str().ok())
        .map(|f| f != FORMAT)
        .unwrap_or(false);
    if plain {
        // user wrote their own FORMAT clause: show the raw body as one text cell
        let mut text = Vec::new();
        while let Some(ch) = resp.chunk().await.map_err(http_err)? {
            text.extend_from_slice(&ch);
            if text.len() > TEXT_MAX {
                break;
            }
        }
        on_cols(vec!["result".into()])?;
        let s = c.scrub(&String::from_utf8_lossy(&text));
        on_row(vec![Value::String(s.trim_end().to_string())])?;
        return Ok(End::Done);
    }
    let mut buf: Vec<u8> = Vec::new();
    let mut header: Option<Vec<bool>> = None; // per column: integer type (string-quoted 64/128-bit ints)
    let mut names_seen = false;
    let mut eof = false;
    loop {
        // pull complete lines
        while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line[..line.len() - 1]).into_owned();
            if line.trim().is_empty() {
                continue;
            }
            match handle_line(c, &line, &mut header, &mut names_seen, &mut on_cols, &mut on_row)? {
                Step::Next => {}
                Step::Stop => return Ok(End::Done),
                Step::Cancelled => return Ok(End::Interrupted),
            }
        }
        if eof {
            break;
        }
        match resp.chunk().await.map_err(http_err)? {
            Some(ch) => {
                buf.extend_from_slice(&ch);
                if buf.len() > LINE_MAX {
                    return Err("ClickHouse row too large".into());
                }
            }
            None => {
                eof = true;
                if !buf.is_empty() && buf.last() != Some(&b'\n') {
                    buf.push(b'\n');
                }
            }
        }
    }
    Ok(End::Done)
}

enum Step {
    Next,
    Stop,
    Cancelled,
}

fn handle_line(
    c: &ChConn,
    line: &str,
    header: &mut Option<Vec<bool>>,
    names_seen: &mut bool,
    on_cols: &mut impl FnMut(Vec<String>) -> Result<(), String>,
    on_row: &mut impl FnMut(Vec<Value>) -> Result<bool, String>,
) -> Result<Step, String> {
    let parsed: Option<Value> = serde_json::from_str(line).ok();
    let arr = match parsed {
        Some(Value::Array(a)) => a,
        other => {
            // exception written into the body after a 200 (JSON object or plain "Code: …")
            let msg = match other {
                Some(Value::Object(o)) => o.get("exception").and_then(Value::as_str).map(String::from),
                _ => None,
            }
            .unwrap_or_else(|| line.to_string());
            let msg = truncate_chars(&c.scrub(&msg), ERR_MAX);
            if is_cancelled(&msg) {
                return Ok(Step::Cancelled);
            }
            return Err(msg);
        }
    };
    if !*names_seen {
        *names_seen = true;
        on_cols(arr.iter().map(|v| v.as_str().unwrap_or("").to_string()).collect())?;
        return Ok(Step::Next);
    }
    if header.is_none() {
        *header = Some(
            arr.iter()
                .map(|t| {
                    let t = t.as_str().unwrap_or("");
                    let t = t.trim_start_matches("LowCardinality(").trim_start_matches("Nullable(");
                    t.starts_with("Int") || t.starts_with("UInt")
                })
                .collect(),
        );
        return Ok(Step::Next);
    }
    let ints = header.as_ref().unwrap();
    let row: Vec<Value> = arr
        .into_iter()
        .enumerate()
        .map(|(i, v)| match v {
            Value::String(s) if ints.get(i).copied().unwrap_or(false) => match s.parse::<i64>() {
                Ok(n) if n.unsigned_abs() <= 1 << 53 => Value::from(n),
                _ => Value::String(s),
            },
            v => v,
        })
        .collect();
    Ok(if on_row(row)? { Step::Next } else { Step::Stop })
}

fn summary_written(resp: &reqwest::Response) -> u64 {
    resp.headers()
        .get("x-clickhouse-summary")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .and_then(|v| v.get("written_rows").and_then(|w| w.as_str().and_then(|s| s.parse().ok()).or(w.as_u64())))
        .unwrap_or(0)
}

/// Runs `sql` and collects up to `RUN_ROW_CAP` rows. Uses the in-flight query_id when one was begun.
async fn query_rows(c: &ChConn, sql: &str, params: &[String]) -> Result<QueryResult, String> {
    query_rows_id(c, sql, params, &new_qid()).await
}

async fn query_rows_id(c: &ChConn, sql: &str, params: &[String], qid: &str) -> Result<QueryResult, String> {
    let resp = send(c, sql, params, qid, c.read_only).await?;
    let (mut columns, mut rows) = (Vec::new(), Vec::new());
    let end = consume(
        c,
        resp,
        |cols| {
            columns = cols;
            Ok(())
        },
        |r| {
            rows.push(r);
            Ok(rows.len() < RUN_ROW_CAP)
        },
    )
    .await?;
    if end == End::Interrupted {
        return Err("Query cancelled".into());
    }
    Ok(QueryResult { columns, rows, rows_affected: None })
}

fn returns_rows(sql: &str) -> bool {
    let l = sql.trim_start().to_ascii_lowercase();
    super::super::types::is_result_query(sql) || l.starts_with("exists") || l.starts_with("check")
}

pub async fn run_sql(c: &ChConn, sql: &str) -> Result<QueryResult, String> {
    let qid = c.current_qid();
    if returns_rows(sql) {
        return query_rows_id(c, sql, &[], &qid).await;
    }
    let resp = send(c, sql, &[], &qid, c.read_only).await?;
    let n = summary_written(&resp);
    let _ = resp.bytes().await.map_err(http_err)?;
    Ok(QueryResult {
        columns: vec!["rows_affected".into()],
        rows: vec![vec![serde_json::json!(n)]],
        rows_affected: Some(n),
    })
}

pub async fn stream(c: &ChConn, sql: &str, sink: &mut Sink<'_>) -> Result<End, String> {
    let qid = c.current_qid();
    let resp = send(c, sql, &[], &qid, c.read_only).await?;
    let sink_cell = std::cell::RefCell::new(sink);
    let mut stopped_early = false;
    let end = consume(
        c,
        resp,
        |cols| sink_cell.borrow_mut().columns(cols),
        |row| {
            let more = sink_cell.borrow_mut().push(row)?;
            stopped_early = !more;
            Ok(more)
        },
    )
    .await;
    if stopped_early {
        // response is dropped (connection closed); also tell the server to stop producing
        let _ = tokio::time::timeout(Duration::from_secs(5), kill(c, &qid, false)).await;
    }
    end
}

/// Stop: `KILL QUERY` for `qid` on a separate request (never readonly-restricted: the server decides).
pub async fn kill(c: &ChConn, qid: &str, sync: bool) -> Result<String, String> {
    let mode = if sync { "SYNC" } else { "ASYNC" };
    let sql = format!("KILL QUERY WHERE query_id = {{p1:String}} {mode}");
    let resp = tokio::time::timeout(
        Duration::from_secs(10),
        send(c, &sql, &[qid.to_string()], &new_qid(), false),
    )
    .await
    .map_err(|_| "KILL QUERY timed out".to_string())??;
    let _ = resp.bytes().await;
    Ok("Sent KILL QUERY".into())
}

fn split_db<'a>(c: &'a ChConn, table: &'a str) -> (&'a str, &'a str) {
    match split_table(table) {
        (Some(d), t) => (d, t),
        (None, t) => (c.database.as_str(), t),
    }
}

fn s(v: &Value) -> String {
    v.as_str().map(String::from).unwrap_or_else(|| if v.is_null() { String::new() } else { v.to_string() })
}

pub async fn list_schema(c: &ChConn) -> Result<Vec<SchemaNode>, String> {
    let r = query_rows(
        c,
        "SELECT database, name, engine FROM system.tables \
         WHERE database NOT IN ('system','INFORMATION_SCHEMA','information_schema') \
         ORDER BY database, name",
        &[],
    )
    .await?;
    let mut out: Vec<SchemaNode> = Vec::new();
    for row in r.rows {
        let (db, name, engine) = (s(&row[0]), s(&row[1]), s(&row[2]));
        if out.last().map(|n| n.name != db).unwrap_or(true) {
            out.push(SchemaNode { name: db, kind: "schema".into(), children: vec![] });
        }
        let view = matches!(engine.as_str(), "View" | "MaterializedView" | "LiveView" | "WindowView");
        out.last_mut().unwrap().children.push(SchemaNode {
            name,
            kind: if view { "view" } else { "table" }.into(),
            children: vec![],
        });
    }
    Ok(out)
}

pub async fn describe_table(c: &ChConn, table: &str) -> Result<TableDetails, String> {
    let (db, t) = split_db(c, table);
    let params = [db.to_string(), t.to_string()];
    let r = query_rows(
        c,
        "SELECT name, type, default_kind, default_expression, is_in_primary_key FROM system.columns \
         WHERE database = {p1:String} AND table = {p2:String} ORDER BY position",
        &params,
    )
    .await?;
    if r.rows.is_empty() {
        return Err(format!("table not found: {table}"));
    }
    let columns = r
        .rows
        .iter()
        .map(|row| {
            let (ty, kind, expr) = (s(&row[1]), s(&row[2]), s(&row[3]));
            let generated = matches!(kind.as_str(), "MATERIALIZED" | "ALIAS") && !expr.is_empty();
            ColumnInfo {
                name: s(&row[0]),
                nullable: ty.starts_with("Nullable(") || ty.starts_with("LowCardinality(Nullable("),
                data_type: ty,
                default_value: (kind == "DEFAULT" && !expr.is_empty()).then(|| expr.clone()),
                is_pk: row[4].as_u64() == Some(1) || row[4].as_str() == Some("1"),
                generated: generated.then_some(expr),
            }
        })
        .collect();
    // data-skipping indices; best effort (table may be a view / older server)
    let indexes = query_rows(
        c,
        "SELECT name, expr FROM system.data_skipping_indices WHERE database = {p1:String} AND table = {p2:String} ORDER BY name",
        &params,
    )
    .await
    .map(|r| {
        r.rows
            .iter()
            .map(|row| IndexInfo { name: s(&row[0]), unique: false, columns: vec![s(&row[1])] })
            .collect()
    })
    .unwrap_or_default();
    Ok(TableDetails { columns, foreign_keys: vec![], indexes, check_constraints: vec![] })
}

pub async fn preview_table(
    c: &ChConn,
    table: &str,
    limit: u32,
    offset: u32,
    filters: &[TableFilter],
    sort: Option<&TableSort>,
) -> Result<QueryResult, String> {
    let safe = quote_ident_mysql(table)?;
    let (where_sql, order_sql, binds) =
        build_filter_sort(filters, sort, quote_ident_mysql, PlaceholderStyle::ClickHouse)?;
    // no ORDER BY = unstable page order (documented)
    let sql = format!("SELECT * FROM {safe}{where_sql}{order_sql} LIMIT {limit} OFFSET {offset}");
    query_rows_id(c, &sql, &binds, &c.current_qid()).await
}

pub async fn create_sql(c: &ChConn, table: &str) -> Result<String, String> {
    let safe = quote_ident_mysql(table)?;
    let r = query_rows(c, &format!("SHOW CREATE TABLE {safe}"), &[]).await?;
    r.rows
        .first()
        .and_then(|r| r.first())
        .map(s)
        .ok_or_else(|| format!("no CREATE SQL for table {table}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg_from_url(url: &str) -> ConnectionConfig {
        let https = url.starts_with("https://");
        let rest = url.split("://").nth(1).unwrap();
        let (auth, rest) = rest.split_once('@').unwrap_or(("default", rest));
        let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
        let (hostport, db) = rest.split_once('/').unwrap_or((rest, ""));
        let (host, port) = hostport.split_once(':').unwrap_or((hostport, "8123"));
        ConnectionConfig {
            host: Some(host.into()),
            port: port.parse().ok(),
            user: Some(user.into()),
            password: Some(pass.into()),
            database: Some(db.into()),
            ssl_mode: https.then(|| "require".into()),
            ..Default::default()
        }
    }

    fn live() -> Option<ConnectionConfig> {
        std::env::var("REDBV_CLICKHOUSE_URL").ok().filter(|u| !u.is_empty()).map(|u| cfg_from_url(&u))
    }

    #[test]
    fn base_url_and_scheme() {
        let c = ConnectionConfig { host: Some("::1".into()), port: Some(8443), ssl_mode: Some("require".into()), ..Default::default() };
        assert_eq!(build_base(&c), "https://[::1]:8443/");
        assert_eq!(build_base(&ConnectionConfig::default()), "http://127.0.0.1:8123/");
        assert_eq!(build_base(&ConnectionConfig { ssl_mode: Some("disable".into()), ..Default::default() }), "http://127.0.0.1:8123/");
    }

    #[test]
    fn identifiers_are_validated() {
        assert!(quote_ident_mysql("app_demo.users").is_ok());
        assert!(quote_ident_mysql("a`; DROP TABLE x; --").is_err());
        assert!(quote_ident_mysql("a\\b").is_err());
    }

    #[test]
    fn placeholders_and_cancel_detection() {
        let f = [TableFilter { column: "id".into(), op: "eq".into(), value: Some("1".into()), join: None },
                 TableFilter { column: "n".into(), op: "like".into(), value: Some("%a%".into()), join: Some("or".into()) }];
        let (w, _, b) = build_filter_sort(&f, None, quote_ident_mysql, PlaceholderStyle::ClickHouse).unwrap();
        assert_eq!(w, " WHERE `id` = {p1:String} OR `n` LIKE {p2:String}");
        assert_eq!(b, ["1", "%a%"]);
        assert!(is_cancelled("Code: 394. DB::Exception: Query was cancelled"));
        assert!(!is_cancelled("Code: 60. DB::Exception: Unknown table"));
    }

    #[test]
    fn param_escape_and_error_unwrap() {
        assert_eq!(escape_param("a\\'b\n\t"), "a\\\\'b\\n\\t");
        assert_eq!(plain_error("[]\n[]\n[\"Code: 60. DB::Exception: x\"]\n"), "Code: 60. DB::Exception: x");
        assert_eq!(plain_error("Code: 516. DB::Exception: auth"), "Code: 516. DB::Exception: auth");
    }

    #[test]
    fn password_is_scrubbed() {
        let c = ChConn {
            http: reqwest::Client::new(), base: String::new(), user: "u".into(), pass: "hunter2".into(),
            database: "default".into(), read_only: false, qid: Default::default(),
        };
        assert_eq!(c.scrub("bad password hunter2 here"), "bad password *** here");
    }

    #[tokio::test]
    async fn live_browse_query_and_values() {
        let Some(cfg) = live() else { return };
        let c = connect(&cfg, false).await.unwrap();
        assert!(test(&cfg).await.unwrap().starts_with("ok (clickhouse "));
        let schema = list_schema(&c).await.unwrap();
        let app = schema.iter().find(|n| n.name == "app_demo").expect("app_demo");
        for t in ["users", "orders", "events"] {
            assert!(app.children.iter().any(|n| n.name == t && n.kind == "table"), "{t}");
        }
        assert!(!schema.iter().any(|n| n.name == "system"));
        let r = run_sql(&c, "SELECT count() FROM users").await.unwrap();
        assert_eq!(r.rows[0][0], 1000);
        let r = run_sql(&c, "SELECT count() FROM app_demo.orders").await.unwrap();
        assert_eq!(r.rows[0][0], 4000);
        // value mapping
        let r = run_sql(&c, "SELECT toUInt64(7), toInt64(9007199254740993), toDecimal64(1.5, 2), nan, toDate('2024-02-03'), NULL, [1,2], 'x' AS s").await.unwrap();
        assert_eq!(r.rows[0][0], 7);
        assert_eq!(r.rows[0][1], "9007199254740993");
        assert_eq!(r.rows[0][2], "1.5");
        assert_eq!(r.rows[0][3], "nan");
        assert_eq!(r.rows[0][4], "2024-02-03");
        assert!(r.rows[0][5].is_null());
        assert_eq!(r.rows[0][6], serde_json::json!([1, 2]));
        assert_eq!(r.columns.last().unwrap(), "s");
        // user FORMAT clause -> raw text cell
        let r = run_sql(&c, "SELECT 1 AS a FORMAT CSV").await.unwrap();
        assert_eq!(r.columns, ["result"]);
        assert_eq!(r.rows[0][0], "1");
        // server error text kept, no credentials
        let e = run_sql(&c, "SELECT * FROM app_demo.no_such_table").await.unwrap_err();
        assert!(e.contains("DB::Exception"), "{e}");
        assert!(!e.contains("127.0.0.1") && !e.contains("redev"), "{e}");
        // parameters: backslash and quote travel as data
        let r = query_rows(&c, "SELECT {p1:String}", &["a\\'b\n".into()]).await.unwrap();
        assert_eq!(r.rows[0][0], "a\\'b\n");
        // row cap
        let r = run_sql(&c, "SELECT number FROM numbers(150000)").await.unwrap();
        assert_eq!(r.rows.len(), RUN_ROW_CAP);
        assert!(create_sql(&c, "app_demo.users").await.unwrap().contains("CREATE TABLE"));
    }

    #[tokio::test]
    async fn live_describe_and_preview() {
        let Some(cfg) = live() else { return };
        let c = connect(&cfg, false).await.unwrap();
        let d = describe_table(&c, "app_demo.users").await.unwrap();
        assert!(!d.columns.is_empty() && d.foreign_keys.is_empty());
        assert!(describe_table(&c, "app_demo.nope").await.is_err());
        let first = d.columns[0].name.clone();
        let sort = TableSort { column: first.clone(), desc: false };
        let p = preview_table(&c, "users", 5, 0, &[], Some(&sort)).await.unwrap();
        assert_eq!(p.rows.len(), 5);
        let p2 = preview_table(&c, "app_demo.users", 5, 5, &[], Some(&sort)).await.unwrap();
        assert_eq!(p2.rows.len(), 5);
        assert_ne!(p.rows[0], p2.rows[0]);
        // numeric column compared with a String parameter
        let num = d.columns.iter().find(|c| c.data_type.contains("Int")).expect("an int column").name.clone();
        let v = p.rows[0][p.columns.iter().position(|n| *n == num).unwrap()].to_string().trim_matches('"').to_string();
        let f = [TableFilter { column: num, op: "eq".into(), value: Some(v), join: None }];
        let r = preview_table(&c, "app_demo.users", 10, 0, &f, None).await.unwrap();
        assert!(!r.rows.is_empty());
        let f = [TableFilter { column: first.clone(), op: "is_null".into(), value: None, join: None }];
        assert!(preview_table(&c, "app_demo.users", 10, 0, &f, None).await.unwrap().rows.is_empty());
        let bad = [TableFilter { column: "a`b".into(), op: "eq".into(), value: Some("1".into()), join: None }];
        assert!(preview_table(&c, "app_demo.users", 10, 0, &bad, None).await.is_err());
        assert!(preview_table(&c, "users; DROP TABLE users", 10, 0, &[], None).await.is_err());
    }

    #[tokio::test]
    async fn live_scratch_table_dml_and_read_only() {
        let Some(cfg) = live() else { return };
        let c = connect(&cfg, false).await.unwrap();
        let t = format!("redbv_scratch_{}", uuid::Uuid::new_v4().simple());
        run_sql(&c, &format!("CREATE TABLE {t} (id UInt32, name String DEFAULT 'z') ENGINE = MergeTree ORDER BY id")).await.unwrap();
        let r = run_sql(&c, &format!("INSERT INTO {t} (id) VALUES (1),(2),(3)")).await;
        let r = r.map(|r| r.rows_affected);
        let ro = connect(&cfg, true).await.unwrap();
        let ro_write = run_sql(&ro, &format!("INSERT INTO {t} (id) VALUES (9)")).await;
        let ro_ddl = run_sql(&ro, &format!("CREATE TABLE {t}_x (a UInt8) ENGINE = Memory")).await;
        let ro_read = run_sql(&ro, &format!("SELECT count() FROM {t}")).await.map(|r| r.rows[0][0].clone());
        let d = describe_table(&c, &t).await;
        let _ = run_sql(&c, &format!("DROP TABLE IF EXISTS {t}")).await;
        let _ = run_sql(&c, &format!("DROP TABLE IF EXISTS {t}_x")).await;
        assert_eq!(r.unwrap(), Some(3));
        assert!(ro_write.is_err() && ro_ddl.is_err());
        assert_eq!(ro_read.unwrap(), 3);
        let d = d.unwrap();
        assert_eq!(d.columns[1].default_value.as_deref(), Some("'z'"));
        assert!(d.columns[0].is_pk);
    }

    #[tokio::test]
    async fn live_stream_caps_and_cancel() {
        let Some(cfg) = live() else { return };
        let c = connect(&cfg, false).await.unwrap();
        use crate::db::stream::{Limits, Sink};
        let mut got = 0usize;
        let sum = {
            let mut sink = Sink::new(Limits::clamped(500, 64 << 20, 100), None, |ev| {
                if let crate::db::stream::StreamEvent::Rows { rows, .. } = ev { got += rows.len(); }
                Ok(())
            });
            let res = stream(&c, "SELECT number FROM numbers(100000)", &mut sink).await;
            sink.finish(res).unwrap()
        };
        assert!(sum.truncated && sum.rows == 500 && got == 500, "{sum:?} {got}");
        // Stop: KILL QUERY by query_id from another task
        let qid = c.begin();
        let killer = {
            let c2 = c.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(700)).await;
                kill(&c2, &qid, true).await
            })
        };
        let start = std::time::Instant::now();
        let r = run_sql(&c, "SELECT sleepEachRow(1) FROM numbers(30) SETTINGS max_block_size = 1").await;
        let _ = killer.await;
        assert!(r.is_err(), "{r:?}");
        assert!(start.elapsed() < Duration::from_secs(8), "{:?}", start.elapsed());
        assert_eq!(run_sql(&c, "SELECT 1").await.unwrap().rows[0][0], 1);
    }

    #[tokio::test]
    async fn live_bad_credentials_do_not_leak() {
        let Some(mut cfg) = live() else { return };
        cfg.password = Some("wrong-pass-xyz".into());
        let e = connect(&cfg, false).await.err().expect("must fail");
        assert!(!e.contains("wrong-pass-xyz"), "{e}");
    }
}

use tokio_postgres::error::ErrorPosition;
use tokio_postgres::types::{FromSql, Type};
use tokio_postgres::{NoTls, Row};

use super::super::config::ConnectionConfig;
use super::super::types::{
    build_filter_sort, is_result_query, quote_ident, split_table, CheckConstraintInfo, ColumnInfo,
    ForeignKeyInfo, IndexInfo, PlaceholderStyle, QueryResult, SchemaNode, TableDetails,
    TableFilter, TableSort,
};

/// Structured connection config (no string formatting: passwords/hosts with spaces, quotes or
/// `key=value` text can neither break login nor inject connection parameters).
fn pg_config(config: &ConnectionConfig) -> tokio_postgres::Config {
    let mut c = tokio_postgres::Config::new();
    if let Some(sock) = config.socket() {
        #[cfg(unix)]
        c.host_path(sock);
        #[cfg(not(unix))]
        c.host(sock);
    } else {
        let host = config.host_or("127.0.0.1").trim();
        c.host(host.trim_start_matches('[').trim_end_matches(']'));
    }
    c.port(config.port.unwrap_or(5432));
    c.user(config.user_or("postgres"));
    c.password(config.password_or());
    c.dbname(config.database_or("postgres"));
    if config.ssl_enabled() && config.socket().is_none() {
        c.ssl_mode(tokio_postgres::config::SslMode::Require);
    }
    c
}

fn tls_connector(config: &ConnectionConfig) -> Result<postgres_native_tls::MakeTlsConnector, String> {
    let mode = config.ssl_mode.as_deref().unwrap_or("").to_ascii_lowercase();
    let verify = mode.starts_with("verify");
    let mut b = native_tls::TlsConnector::builder();
    if let Some(ca) = config.ssl_ca_path() {
        let pem = std::fs::read(ca).map_err(|e| format!("ssl CA {ca}: {e}"))?;
        b.add_root_certificate(native_tls::Certificate::from_pem(&pem).map_err(|e| e.to_string())?);
    }
    if let (Some(cert), Some(key)) = (config.ssl_cert_path(), config.ssl_key_path()) {
        let c = std::fs::read(cert).map_err(|e| format!("ssl cert {cert}: {e}"))?;
        let k = std::fs::read(key).map_err(|e| format!("ssl key {key}: {e}"))?;
        b.identity(native_tls::Identity::from_pkcs8(&c, &k).map_err(|e| {
            format!("client certificate/key rejected ({e}); the key must be PKCS#8 (openssl pkcs8 -topk8 -nocrypt -in key.pem)")
        })?);
    }
    if !verify {
        b.danger_accept_invalid_certs(true);
        b.danger_accept_invalid_hostnames(true);
    } else if mode == "verify-ca" {
        b.danger_accept_invalid_hostnames(true);
    }
    Ok(postgres_native_tls::MakeTlsConnector::new(
        b.build().map_err(|e| e.to_string())?,
    ))
}

async fn connect(config: &ConnectionConfig) -> Result<tokio_postgres::Client, String> {
    let pg = pg_config(config);
    if config.ssl_enabled() && config.socket().is_none() {
        let (client, connection) = pg.connect(tls_connector(config)?).await.map_err(|e| e.to_string())?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        Ok(client)
    } else {
        let (client, connection) = pg.connect(NoTls).await.map_err(|e| e.to_string())?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        Ok(client)
    }
}

pub async fn test(config: &ConnectionConfig) -> Result<String, String> {
    let client = connect(config).await?;
    let row = client
        .query_one("SELECT version()", &[])
        .await
        .map_err(|e| e.to_string())?;
    let v: String = row.get(0);
    Ok(format!("ok ({v})"))
}

pub async fn open(config: &ConnectionConfig) -> Result<tokio_postgres::Client, String> {
    connect(config).await
}

pub async fn list_schema(client: &tokio_postgres::Client) -> Result<Vec<SchemaNode>, String> {
    // Include tables, views, materialized views, and sequences (relkind r/p/v/m/S).
    let rows = client
        .query(
            "SELECT n.nspname, c.relname,
                    CASE c.relkind
                      WHEN 'r' THEN 'table'
                      WHEN 'p' THEN 'table'
                      WHEN 'v' THEN 'view'
                      WHEN 'm' THEN 'matview'
                      WHEN 'S' THEN 'sequence'
                      ELSE 'other'
                    END AS kind
             FROM pg_catalog.pg_class c
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S')
               AND n.nspname NOT IN ('pg_catalog', 'information_schema')
               AND n.nspname NOT LIKE 'pg_toast%'
               AND n.nspname NOT LIKE 'pg_temp_%'
             ORDER BY n.nspname, c.relname",
            &[],
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut schemas: Vec<SchemaNode> = Vec::new();
    for row in rows {
        let schema: String = row.get(0);
        let name: String = row.get(1);
        let kind: String = row.get(2);
        if let Some(s) = schemas.iter_mut().find(|s| s.name == schema) {
            s.children.push(SchemaNode {
                name,
                kind,
                children: vec![],
            });
        } else {
            schemas.push(SchemaNode {
                name: schema,
                kind: "schema".into(),
                children: vec![SchemaNode {
                    name,
                    kind,
                    children: vec![],
                }],
            });
        }
    }
    Ok(schemas)
}

pub async fn preview_table(
    client: &tokio_postgres::Client,
    table: &str,
    limit: u32,
    offset: u32,
    filters: &[TableFilter],
    sort: Option<&TableSort>,
) -> Result<QueryResult, String> {
    let safe = quote_ident(table)?;
    let (where_sql, order_sql, binds) =
        build_filter_sort(filters, sort, quote_ident, PlaceholderStyle::Dollar)?;
    let n = binds.len();
    let sql = format!(
        "SELECT * FROM {safe}{where_sql}{order_sql} LIMIT ${} OFFSET ${}",
        n + 1,
        n + 2
    );
    let mut params: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = Vec::new();
    for b in &binds {
        params.push(b);
    }
    let lim = limit as i64;
    let off = offset as i64;
    params.push(&lim);
    params.push(&off);
    run_query_params(client, &sql, &params).await
}

pub async fn describe_table(
    client: &tokio_postgres::Client,
    table: &str,
) -> Result<TableDetails, String> {
    let (schema_opt, name) = split_table(table);
    let schema = schema_opt.unwrap_or("public");

    let col_rows = client
        .query(
            "SELECT c.column_name, c.data_type, c.is_nullable, c.column_default,
                    EXISTS (
                      SELECT 1 FROM information_schema.table_constraints tc
                      JOIN information_schema.key_column_usage kcu
                        ON tc.constraint_name = kcu.constraint_name
                       AND tc.table_schema = kcu.table_schema
                      WHERE tc.constraint_type = 'PRIMARY KEY'
                        AND tc.table_schema = c.table_schema
                        AND tc.table_name = c.table_name
                        AND kcu.column_name = c.column_name
                    ) AS is_pk,
                    CASE WHEN c.is_generated = 'ALWAYS' THEN c.generation_expression ELSE NULL END
             FROM information_schema.columns c
             WHERE c.table_schema = $1 AND c.table_name = $2
             ORDER BY c.ordinal_position",
            &[&schema, &name],
        )
        .await
        .map_err(|e| e.to_string())?;

    let columns = col_rows
        .iter()
        .map(|r| ColumnInfo {
            name: r.get(0),
            data_type: r.get(1),
            nullable: r.get::<_, String>(2).eq_ignore_ascii_case("YES"),
            default_value: r.get(3),
            is_pk: r.get(4),
            generated: r.get(5),
        })
        .collect();

    let fk_rows = client
        .query(
            "SELECT tc.constraint_name, kcu.column_name, ccu.table_name, ccu.column_name
             FROM information_schema.table_constraints tc
             JOIN information_schema.key_column_usage kcu
               ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
             JOIN information_schema.constraint_column_usage ccu
               ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
             WHERE tc.constraint_type = 'FOREIGN KEY'
               AND tc.table_schema = $1 AND tc.table_name = $2
             ORDER BY tc.constraint_name, kcu.ordinal_position",
            &[&schema, &name],
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut foreign_keys: Vec<ForeignKeyInfo> = Vec::new();
    for r in fk_rows {
        let cname: String = r.get(0);
        let col: String = r.get(1);
        let ref_t: String = r.get(2);
        let ref_c: String = r.get(3);
        if let Some(fk) = foreign_keys.iter_mut().find(|f| f.name == cname) {
            fk.columns.push(col);
            fk.ref_columns.push(ref_c);
        } else {
            foreign_keys.push(ForeignKeyInfo {
                name: cname,
                columns: vec![col],
                ref_table: ref_t,
                ref_columns: vec![ref_c],
            });
        }
    }

    let idx_rows = client
        .query(
            "SELECT i.relname, ix.indisunique, a.attname
             FROM pg_class t
             JOIN pg_index ix ON t.oid = ix.indrelid
             JOIN pg_class i ON i.oid = ix.indexrelid
             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
             JOIN pg_namespace n ON n.oid = t.relnamespace
             WHERE n.nspname = $1 AND t.relname = $2
             ORDER BY i.relname, a.attnum",
            &[&schema, &name],
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut indexes: Vec<IndexInfo> = Vec::new();
    for r in idx_rows {
        let iname: String = r.get(0);
        let unique: bool = r.get(1);
        let col: String = r.get(2);
        if let Some(ix) = indexes.iter_mut().find(|i| i.name == iname) {
            ix.columns.push(col);
        } else {
            indexes.push(IndexInfo {
                name: iname,
                unique,
                columns: vec![col],
            });
        }
    }

    let check_rows = client
        .query(
            "SELECT con.conname, pg_get_constraintdef(con.oid)
             FROM pg_constraint con
             JOIN pg_class rel ON rel.oid = con.conrelid
             JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
             WHERE con.contype = 'c'
               AND nsp.nspname = $1 AND rel.relname = $2
             ORDER BY con.conname",
            &[&schema, &name],
        )
        .await
        .map_err(|e| e.to_string())?;
    let check_constraints = check_rows
        .iter()
        .map(|r| CheckConstraintInfo {
            name: r.get(0),
            definition: r.get(1),
        })
        .collect();

    Ok(TableDetails {
        columns,
        foreign_keys,
        indexes,
        check_constraints,
    })
}

async fn run_query_params(
    client: &tokio_postgres::Client,
    sql: &str,
    params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
) -> Result<QueryResult, String> {
    let rows = client
        .query(sql, params)
        .await
        .map_err(|e| e.to_string())?;
    if rows.is_empty() {
        let stmt = client.prepare(sql).await.map_err(|e| e.to_string())?;
        let columns = stmt
            .columns()
            .iter()
            .map(|c| c.name().to_string())
            .collect();
        return Ok(QueryResult {
            columns,
            rows: vec![],
            rows_affected: None,
        });
    }
    let columns: Vec<String> = rows[0]
        .columns()
        .iter()
        .map(|c| c.name().to_string())
        .collect();
    let data = rows.iter().map(row_to_json).collect();
    Ok(QueryResult {
        columns,
        rows: data,
        rows_affected: None,
    })
}

/// Appends ` (at character N)` (1-based character index) when the server reported a position.
fn with_pg_position(msg: String, pos: Option<u32>) -> String {
    match pos {
        Some(n) => format!("{msg} (at character {n})"),
        None => msg,
    }
}

/// `message` (+ ` — detail` when present).
fn format_db_error(message: &str, detail: Option<&str>) -> String {
    match detail {
        Some(d) if !d.is_empty() => format!("{message} — {d}"),
        _ => message.to_string(),
    }
}

/// Server message/detail plus the original-query error position, if any.
pub(crate) fn pg_err(e: tokio_postgres::Error) -> String {
    match e.as_db_error() {
        Some(d) => {
            let pos = match d.position() {
                Some(ErrorPosition::Original(n)) => Some(*n),
                _ => None,
            };
            with_pg_position(format_db_error(d.message(), d.detail()), pos)
        }
        None => e.to_string(),
    }
}

/// Parse/describe only (never executes). `Some(message)` = server rejected the statement.
pub async fn check_sql(client: &tokio_postgres::Client, sql: &str) -> Result<Option<String>, String> {
    match client.prepare(sql).await {
        Ok(_) => Ok(None),
        Err(e) if e.as_db_error().is_some() => Ok(Some(pg_err(e))),
        Err(e) => Err(e.to_string()),
    }
}

pub async fn run_sql(
    client: &tokio_postgres::Client,
    sql: &str,
) -> Result<QueryResult, String> {
    if is_result_query(sql) {
        run_query(client, sql).await
    } else {
        let n = client
            .execute(sql, &[])
            .await
            .map_err(pg_err)?;
        Ok(QueryResult {
            columns: vec!["rows_affected".into()],
            rows: vec![vec![serde_json::json!(n)]],
            rows_affected: Some(n),
        })
    }
}

async fn run_query(client: &tokio_postgres::Client, sql: &str) -> Result<QueryResult, String> {
    let rows = client.query(sql, &[]).await.map_err(pg_err)?;
    if rows.is_empty() {
        // still need columns — describe via prepare
        let stmt = client.prepare(sql).await.map_err(pg_err)?;
        let columns = stmt
            .columns()
            .iter()
            .map(|c| c.name().to_string())
            .collect();
        return Ok(QueryResult {
            columns,
            rows: vec![],
            rows_affected: None,
        });
    }
    let columns: Vec<String> = rows[0]
        .columns()
        .iter()
        .map(|c| c.name().to_string())
        .collect();
    let data = rows.iter().map(row_to_json).collect();
    Ok(QueryResult {
        columns,
        rows: data,
        rows_affected: None,
    })
}

pub(crate) fn row_to_json(row: &Row) -> Vec<serde_json::Value> {
    let mut vals = Vec::with_capacity(row.len());
    for i in 0..row.len() {
        vals.push(pg_value(row, i));
    }
    vals
}

fn pg_value(row: &Row, i: usize) -> serde_json::Value {
    use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat, Utc};
    use serde_json::Value;
    if let Ok(v) = row.try_get::<_, Option<bool>>(i) {
        return v.map_or(Value::Null, |b| serde_json::json!(b));
    }
    if let Ok(v) = row.try_get::<_, Option<i64>>(i) {
        return v.map_or(Value::Null, |n| serde_json::json!(n));
    }
    if let Ok(v) = row.try_get::<_, Option<i32>>(i) {
        return v.map_or(Value::Null, |n| serde_json::json!(n));
    }
    if let Ok(v) = row.try_get::<_, Option<i16>>(i) {
        return v.map_or(Value::Null, |n| serde_json::json!(n));
    }
    if let Ok(v) = row.try_get::<_, Option<u32>>(i) {
        return v.map_or(Value::Null, |n| serde_json::json!(n));
    }
    if let Ok(v) = row.try_get::<_, Option<f64>>(i) {
        return v.map_or(Value::Null, |n| serde_json::json!(n));
    }
    if let Ok(v) = row.try_get::<_, Option<f32>>(i) {
        return v.map_or(Value::Null, |n| serde_json::json!(n));
    }
    if let Ok(v) = row.try_get::<_, Option<String>>(i) {
        return v.map_or(Value::Null, Value::String);
    }
    if let Ok(v) = row.try_get::<_, Option<NaiveDateTime>>(i) {
        return v.map_or(Value::Null, |d| {
            Value::String(d.format("%Y-%m-%d %H:%M:%S%.f").to_string())
        });
    }
    if let Ok(v) = row.try_get::<_, Option<DateTime<Utc>>>(i) {
        return v.map_or(Value::Null, |d| {
            Value::String(d.to_rfc3339_opts(SecondsFormat::AutoSi, true))
        });
    }
    if let Ok(v) = row.try_get::<_, Option<NaiveDate>>(i) {
        return v.map_or(Value::Null, |d| Value::String(d.format("%Y-%m-%d").to_string()));
    }
    if let Ok(v) = row.try_get::<_, Option<NaiveTime>>(i) {
        return v.map_or(Value::Null, |d| Value::String(d.format("%H:%M:%S%.f").to_string()));
    }
    if let Ok(v) = row.try_get::<_, Option<uuid::Uuid>>(i) {
        return v.map_or(Value::Null, |u| Value::String(u.to_string()));
    }
    // json / jsonb (e.g. EXPLAIN FORMAT JSON) — not readable as String
    if let Ok(v) = row.try_get::<_, Option<serde_json::Value>>(i) {
        return v.unwrap_or(Value::Null);
    }
    if let Ok(v) = row.try_get::<_, Option<Vec<u8>>>(i) {
        return match v {
            None => Value::Null,
            Some(b) => Value::String(super::blob_to_text(&b)),
        };
    }
    // numeric, inet, interval, timetz, money, infinity dates, enums, ... — never silently NULL
    match row.try_get::<_, Option<PgText>>(i) {
        Ok(v) => v.map_or(Value::Null, |t| Value::String(t.0)),
        Err(_) => Value::String(format!("<{} value>", row.columns()[i].type_().name())),
    }
}

/// Fallback for any type without a dedicated decoder: decodes the binary wire format to text.
struct PgText(String);

impl<'a> FromSql<'a> for PgText {
    fn from_sql(ty: &Type, raw: &'a [u8]) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(PgText(raw_to_text(ty, raw)))
    }
    fn accepts(_: &Type) -> bool {
        true
    }
}

fn be_i16(b: &[u8], o: usize) -> Option<i16> {
    Some(i16::from_be_bytes(b.get(o..o + 2)?.try_into().ok()?))
}
fn be_i32(b: &[u8], o: usize) -> Option<i32> {
    Some(i32::from_be_bytes(b.get(o..o + 4)?.try_into().ok()?))
}
fn be_i64(b: &[u8], o: usize) -> Option<i64> {
    Some(i64::from_be_bytes(b.get(o..o + 8)?.try_into().ok()?))
}

fn raw_to_text(ty: &Type, raw: &[u8]) -> String {
    let placeholder = || format!("<{} value>", ty.name());
    let is = |t: Type| *ty == t;
    let decoded = if is(Type::NUMERIC) {
        numeric_to_string(raw)
    } else if is(Type::INET) || is(Type::CIDR) {
        inet_to_string(raw, is(Type::CIDR))
    } else if is(Type::INTERVAL) {
        interval_to_string(raw)
    } else if is(Type::TIMETZ) {
        timetz_to_string(raw)
    } else if is(Type::MONEY) {
        be_i64(raw, 0).map(|c| {
            let sign = if c < 0 { "-" } else { "" };
            let a = c.unsigned_abs();
            format!("{sign}{}.{:02}", a / 100, a % 100)
        })
    } else if is(Type::MACADDR) && raw.len() == 6 {
        Some(hex_join(raw))
    } else if is(Type::TIMESTAMP) || is(Type::TIMESTAMPTZ) {
        match be_i64(raw, 0) {
            Some(i64::MAX) => Some("infinity".into()),
            Some(i64::MIN) => Some("-infinity".into()),
            _ => None,
        }
    } else if is(Type::DATE) {
        match be_i32(raw, 0) {
            Some(i32::MAX) => Some("infinity".into()),
            Some(i32::MIN) => Some("-infinity".into()),
            _ => None,
        }
    } else if is(Type::XML)
        || matches!(ty.kind(), tokio_postgres::types::Kind::Enum(_))
        || matches!(ty.name(), "citext" | "ltree")
    {
        // text-like on the wire
        Some(String::from_utf8_lossy(raw).into_owned())
    } else {
        None
    };
    decoded.unwrap_or_else(placeholder)
}

fn hex_join(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect::<Vec<_>>().join(":")
}

/// Decodes the PostgreSQL binary `numeric` format to an exact decimal string.
fn numeric_to_string(raw: &[u8]) -> Option<String> {
    let nd = be_i16(raw, 0)?;
    let weight = i32::from(be_i16(raw, 2)?);
    let sign = be_i16(raw, 4)? as u16;
    let dscale = (be_i16(raw, 6)? as u16) as usize;
    if nd < 0 || raw.len() < 8 + 2 * nd as usize {
        return None;
    }
    match sign {
        0xC000 => return Some("NaN".into()),
        0xD000 => return Some("Infinity".into()),
        0xF000 => return Some("-Infinity".into()),
        _ => {}
    }
    let digit = |idx: i32| -> i32 {
        if idx >= 0 && idx < i32::from(nd) {
            i32::from(be_i16(raw, 8 + 2 * idx as usize).unwrap_or(0))
        } else {
            0
        }
    };
    let mut int_part = String::new();
    for idx in 0..=weight {
        let d = digit(idx);
        if int_part.is_empty() {
            if d != 0 {
                int_part.push_str(&d.to_string());
            }
        } else {
            int_part.push_str(&format!("{d:04}"));
        }
    }
    if int_part.is_empty() {
        int_part.push('0');
    }
    let mut frac = String::new();
    let mut k = 1;
    while frac.len() < dscale {
        frac.push_str(&format!("{:04}", digit(weight + k)));
        k += 1;
    }
    frac.truncate(dscale);
    let mut out = String::new();
    if sign == 0x4000 && (int_part != "0" || frac.bytes().any(|c| c != b'0')) {
        out.push('-');
    }
    out.push_str(&int_part);
    if dscale > 0 {
        out.push('.');
        out.push_str(&frac);
    }
    Some(out)
}

fn inet_to_string(raw: &[u8], cidr: bool) -> Option<String> {
    let (family, bits) = (*raw.first()?, *raw.get(1)?);
    let addr = raw.get(4..)?;
    let (s, max) = match (family, addr.len()) {
        (2, 4) => (std::net::Ipv4Addr::new(addr[0], addr[1], addr[2], addr[3]).to_string(), 32),
        (3, 16) => {
            let a: [u8; 16] = addr.try_into().ok()?;
            (std::net::Ipv6Addr::from(a).to_string(), 128)
        }
        _ => return None,
    };
    Some(if cidr || bits != max { format!("{s}/{bits}") } else { s })
}

fn fmt_micros(us: i64) -> String {
    let sign = if us < 0 { "-" } else { "" };
    let a = us.unsigned_abs();
    let (h, m, s, f) = (a / 3_600_000_000, a / 60_000_000 % 60, a / 1_000_000 % 60, a % 1_000_000);
    let mut out = format!("{sign}{h:02}:{m:02}:{s:02}");
    if f != 0 {
        out.push_str(format!(".{f:06}").trim_end_matches('0'));
    }
    out
}

fn interval_to_string(raw: &[u8]) -> Option<String> {
    let (us, days, months) = (be_i64(raw, 0)?, be_i32(raw, 8)?, be_i32(raw, 12)?);
    let mut parts: Vec<String> = Vec::new();
    let (y, mo) = (months / 12, months % 12);
    let plural = |n: i32, one: &str, many: &str| format!("{n} {}", if n.abs() == 1 { one } else { many });
    if y != 0 {
        parts.push(plural(y, "year", "years"));
    }
    if mo != 0 {
        parts.push(plural(mo, "mon", "mons"));
    }
    if days != 0 {
        parts.push(plural(days, "day", "days"));
    }
    if us != 0 || parts.is_empty() {
        parts.push(fmt_micros(us));
    }
    Some(parts.join(" "))
}

fn timetz_to_string(raw: &[u8]) -> Option<String> {
    let (us, west) = (be_i64(raw, 0)?, be_i32(raw, 8)?);
    // wire offset is seconds WEST of UTC; display is east-positive
    let east = -west;
    let sign = if east < 0 { '-' } else { '+' };
    let a = east.unsigned_abs();
    let mut z = format!("{sign}{:02}", a / 3600);
    if a % 3600 != 0 {
        z.push_str(&format!(":{:02}", a / 60 % 60));
    }
    Some(format!("{}{z}", fmt_micros(us)))
}

#[cfg(test)]
mod value_tests {
    use super::*;

    fn num(nd: i16, weight: i16, sign: u16, dscale: u16, digits: &[i16]) -> Vec<u8> {
        let mut v = Vec::new();
        for x in [nd, weight, sign as i16, dscale as i16] {
            v.extend_from_slice(&x.to_be_bytes());
        }
        for d in digits {
            v.extend_from_slice(&d.to_be_bytes());
        }
        v
    }

    #[test]
    fn numeric_decodes() {
        assert_eq!(numeric_to_string(&num(2, 0, 0, 1, &[1, 5000])).unwrap(), "1.5");
        assert_eq!(numeric_to_string(&num(2, 0, 0, 2, &[12, 5000])).unwrap(), "12.50");
        assert_eq!(numeric_to_string(&num(0, 0, 0, 0, &[])).unwrap(), "0");
        assert_eq!(numeric_to_string(&num(0, 0, 0, 2, &[])).unwrap(), "0.00");
        assert_eq!(numeric_to_string(&num(1, 1, 0, 0, &[1])).unwrap(), "10000");
        assert_eq!(numeric_to_string(&num(2, 1, 0, 0, &[1, 2345])).unwrap(), "12345");
        assert_eq!(numeric_to_string(&num(1, -1, 0, 4, &[12])).unwrap(), "0.0012");
        assert_eq!(numeric_to_string(&num(2, 0, 0x4000, 2, &[3, 1400])).unwrap(), "-3.14");
        assert_eq!(numeric_to_string(&num(0, 0, 0xC000, 0, &[])).unwrap(), "NaN");
        assert!(numeric_to_string(&[0, 5, 0, 0, 0, 0, 0, 0]).is_none());
    }

    #[test]
    fn inet_interval_time() {
        assert_eq!(inet_to_string(&[2, 32, 0, 4, 10, 0, 0, 1], false).unwrap(), "10.0.0.1");
        assert_eq!(inet_to_string(&[2, 24, 1, 4, 10, 0, 0, 0], true).unwrap(), "10.0.0.0/24");
        let mut iv = 3_723_500_000i64.to_be_bytes().to_vec();
        iv.extend_from_slice(&3i32.to_be_bytes());
        iv.extend_from_slice(&14i32.to_be_bytes());
        assert_eq!(interval_to_string(&iv).unwrap(), "1 year 2 mons 3 days 01:02:03.5");
        assert_eq!(fmt_micros(-1_000_000), "-00:00:01");
        let mut t = 3_600_000_000i64.to_be_bytes().to_vec();
        t.extend_from_slice(&(-7200i32).to_be_bytes());
        assert_eq!(timetz_to_string(&t).unwrap(), "01:00:00+02");
    }
}

#[cfg(test)]
mod check_tests {
    use super::with_pg_position;

    #[test]
    fn position_suffix() {
        assert_eq!(with_pg_position("ERROR: x".into(), Some(10)), "ERROR: x (at character 10)");
        assert_eq!(with_pg_position("ERROR: x".into(), None), "ERROR: x");
        assert_eq!(super::format_db_error("m", Some("d")), "m — d");
        assert_eq!(super::format_db_error("m", None), "m");
    }
}

#[cfg(test)]
mod conn_tests {
    use super::*;
    use tokio_postgres::config::{Host, SslMode};

    fn base() -> ConnectionConfig {
        ConnectionConfig {
            host: Some("db.example".into()),
            user: Some("u".into()),
            database: Some("d".into()),
            ..Default::default()
        }
    }

    #[test]
    fn awkward_password_is_verbatim_and_cannot_inject() {
        for pw in ["p@ss word'\"\\", "a b'c sslmode=disable", "x sslmode=disable"] {
            let mut c = base();
            c.password = Some(pw.into());
            c.ssl_mode = Some("require".into());
            let pg = pg_config(&c);
            assert_eq!(pg.get_password(), Some(pw.as_bytes()));
            assert_eq!(pg.get_ssl_mode(), SslMode::Require);
            assert_eq!(pg.get_dbname(), Some("d"));
        }
    }

    #[test]
    fn hostile_host_and_db_stay_single_values() {
        let mut c = base();
        c.host = Some("h sslmode=disable".into());
        c.database = Some("d user=root".into());
        c.ssl_mode = Some("require".into());
        let pg = pg_config(&c);
        assert_eq!(pg.get_hosts().len(), 1);
        assert_eq!(pg.get_ssl_mode(), SslMode::Require);
        assert_eq!(pg.get_dbname(), Some("d user=root"));
        assert_eq!(pg.get_user(), Some("u"));
    }

    #[test]
    fn ipv6_brackets_stripped_and_no_ssl_keeps_default_mode() {
        let mut c = base();
        c.host = Some("[::1]".into());
        c.port = Some(5433);
        let pg = pg_config(&c);
        assert!(matches!(&pg.get_hosts()[0], Host::Tcp(h) if h == "::1"));
        assert_eq!(pg.get_ports(), &[5433]);
        assert_eq!(pg.get_ssl_mode(), SslMode::Prefer);
    }

    #[cfg(unix)]
    #[test]
    fn unix_socket_is_a_path_host_without_tls() {
        let mut c = base();
        c.socket_path = Some("/var/run/postgresql".into());
        c.ssl_mode = Some("require".into());
        let pg = pg_config(&c);
        assert!(matches!(&pg.get_hosts()[0], Host::Unix(p) if p.to_str() == Some("/var/run/postgresql")));
        assert_eq!(pg.get_ssl_mode(), SslMode::Prefer);
    }

    #[test]
    fn bad_key_error_has_hint_and_no_contents() {
        let dir = std::env::temp_dir().join(format!("redbv-pg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (c, k) = (dir.join("c.pem"), dir.join("k.pem"));
        std::fs::write(&c, "SECRET-CERT-BODY").unwrap();
        std::fs::write(&k, "SECRET-KEY-BODY").unwrap();
        let mut cfg = base();
        cfg.ssl_mode = Some("require".into());
        cfg.ssl_cert = Some(c.to_str().unwrap().into());
        cfg.ssl_key = Some(k.to_str().unwrap().into());
        let e = tls_connector(&cfg).err().unwrap();
        assert!(e.contains("PKCS#8") && !e.contains("SECRET"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

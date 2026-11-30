use mysql_async::prelude::*;
use mysql_async::{Params, Row, Value};

use super::super::config::ConnectionConfig;
use super::super::types::{
    build_filter_sort, is_result_query, quote_ident_mysql, split_table, ColumnInfo, ForeignKeyInfo,
    IndexInfo, PlaceholderStyle, QueryResult, SchemaNode, TableDetails, TableFilter, TableSort,
};

const P12_HINT: &str = "MySQL client certificates must be a PKCS#12 (.p12/.pfx) file - convert with: openssl pkcs12 -export -in client.pem -inkey client.key -out client.p12";

/// Client identity (mTLS) from the saved cert path; PKCS#12 only. Never echoes file contents.
fn client_identity(config: &ConnectionConfig) -> Result<Option<mysql_async::ClientIdentity>, String> {
    let Some(cert) = config.ssl_cert_path() else {
        return Ok(None);
    };
    let lower = cert.to_ascii_lowercase();
    if !(lower.ends_with(".p12") || lower.ends_with(".pfx")) {
        return Err(P12_HINT.to_string());
    }
    if !std::path::Path::new(cert).is_file() {
        return Err(format!("client identity file not found: {cert}"));
    }
    let mut id = mysql_async::ClientIdentity::new(std::path::PathBuf::from(cert).into());
    if let Some(pw) = config.ssl_key_password_opt() {
        id = id.with_password(pw.to_string());
    }
    Ok(Some(id))
}

fn opts(config: &ConnectionConfig) -> Result<mysql_async::OptsBuilder, String> {
    let mut b = mysql_async::OptsBuilder::default()
        .ip_or_hostname(config.host_or("127.0.0.1"))
        .tcp_port(config.port.unwrap_or(3306))
        .user(Some(config.user_or("root")))
        .pass(Some(config.password_or()))
        .db_name(Some(config.database_or("mysql")));
    if let Some(sock) = config.socket() {
        b = b.socket(Some(sock));
    } else if config.ssl_enabled() {
        let mode = config.ssl_mode.as_deref().unwrap_or("").to_ascii_lowercase();
        let verify = mode.starts_with("verify");
        let mut ssl = mysql_async::SslOpts::default();
        if let Some(ca) = config.ssl_ca_path() {
            ssl = ssl.with_root_certs(vec![std::path::PathBuf::from(ca).into()]);
        }
        if !verify {
            ssl = ssl.with_danger_accept_invalid_certs(true);
        }
        if mode == "verify-ca" {
            ssl = ssl.with_danger_skip_domain_validation(true);
        }
        ssl = ssl.with_client_identity(client_identity(config)?);
        b = b.ssl_opts(Some(ssl));
    }
    // Cloud IAM tokens are sent in cleartext inside the (forced) TLS channel.
    if config.uses_cloud_auth() {
        b = b.enable_cleartext_plugin(true);
    }
    Ok(b)
}

pub async fn test(config: &ConnectionConfig) -> Result<String, String> {
    let pool = mysql_async::Pool::new(opts(config)?);
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    let v: Option<String> = conn
        .query_first("SELECT VERSION()")
        .await
        .map_err(|e| e.to_string())?;
    drop(conn);
    pool.disconnect().await.map_err(|e| e.to_string())?;
    Ok(format!("ok (mysql {})", v.unwrap_or_default()))
}

pub async fn open(config: &ConnectionConfig) -> Result<mysql_async::Conn, String> {
    let pool = mysql_async::Pool::new(opts(config)?);
    pool.get_conn().await.map_err(|e| e.to_string())
}

pub async fn list_schema(conn: &mut mysql_async::Conn) -> Result<Vec<SchemaNode>, String> {
    let rows: Vec<(String, String, String)> = conn
        .query(
            "SELECT table_schema, table_name, table_type
             FROM information_schema.tables
             WHERE table_schema NOT IN ('mysql','information_schema','performance_schema','sys')
             ORDER BY table_schema, table_name",
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut schemas: Vec<SchemaNode> = Vec::new();
    for (schema, name, ttype) in rows {
        let kind = if ttype.contains("VIEW") {
            "view"
        } else {
            "table"
        }
        .to_string();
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

pub async fn describe_table(
    conn: &mut mysql_async::Conn,
    table: &str,
) -> Result<TableDetails, String> {
    let (schema_opt, name) = split_table(table);
    let schema: String = if let Some(s) = schema_opt {
        s.to_string()
    } else {
        let db: Option<String> = conn
            .exec_first("SELECT DATABASE()", ())
            .await
            .map_err(|e| e.to_string())?;
        db.unwrap_or_else(|| "re_dbviewer".into())
    };

    let col_rows: Vec<(
        String,
        String,
        String,
        Option<String>,
        String,
        String,
        Option<String>,
    )> = conn
        .exec(
            "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY,
                    EXTRA, GENERATION_EXPRESSION
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
             ORDER BY ORDINAL_POSITION",
            (schema.as_str(), name),
        )
        .await
        .map_err(|e| e.to_string())?;

    let columns = col_rows
        .into_iter()
        .map(|(n, t, nullable, def, key, extra, gen)| {
            let generated = if extra.to_ascii_lowercase().contains("generated") {
                Some(
                    gen.filter(|s| !s.is_empty())
                        .unwrap_or_else(|| extra.clone()),
                )
            } else {
                None
            };
            ColumnInfo {
                name: n,
                data_type: t,
                nullable: nullable.eq_ignore_ascii_case("YES"),
                default_value: def,
                is_pk: key == "PRI",
                generated,
            }
        })
        .collect();

    let fk_rows: Vec<(String, String, String, String)> = conn
        .exec(
            "SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
             FROM information_schema.KEY_COLUMN_USAGE
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
             ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION",
            (schema.as_str(), name),
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut foreign_keys: Vec<ForeignKeyInfo> = Vec::new();
    for (cname, col, ref_t, ref_c) in fk_rows {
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

    let idx_rows: Vec<(String, i64, String)> = conn
        .exec(
            // COLUMN_NAME is NULL for functional key parts (MySQL 8.0.13+ / Aurora v3): never decode it as a plain String.
            "SELECT INDEX_NAME, NON_UNIQUE, COALESCE(COLUMN_NAME, '(expression)')
             FROM information_schema.STATISTICS
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
             ORDER BY INDEX_NAME, SEQ_IN_INDEX",
            (schema.as_str(), name),
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut indexes: Vec<IndexInfo> = Vec::new();
    for (iname, non_unique, col) in idx_rows {
        if let Some(ix) = indexes.iter_mut().find(|i| i.name == iname) {
            ix.columns.push(col);
        } else {
            indexes.push(IndexInfo {
                name: iname,
                unique: non_unique == 0,
                columns: vec![col],
            });
        }
    }

    let check_rows: Vec<(String, String)> = conn
        .exec(
            "SELECT cc.CONSTRAINT_NAME, cc.CHECK_CLAUSE
             FROM information_schema.CHECK_CONSTRAINTS cc
             JOIN information_schema.TABLE_CONSTRAINTS tc
               ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
              AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
             WHERE tc.TABLE_SCHEMA = ? AND tc.TABLE_NAME = ?
               AND tc.CONSTRAINT_TYPE = 'CHECK'
             ORDER BY cc.CONSTRAINT_NAME",
            (schema.as_str(), name),
        )
        .await
        .unwrap_or_default();
    let check_constraints = check_rows
        .into_iter()
        .map(|(n, d)| super::super::types::CheckConstraintInfo {
            name: n,
            definition: d,
        })
        .collect();

    Ok(TableDetails {
        columns,
        foreign_keys,
        indexes,
        check_constraints,
    })
}

pub async fn preview_table(
    conn: &mut mysql_async::Conn,
    table: &str,
    limit: u32,
    offset: u32,
    filters: &[TableFilter],
    sort: Option<&TableSort>,
) -> Result<QueryResult, String> {
    let safe = quote_ident_mysql(table)?;
    let (where_sql, order_sql, binds) =
        build_filter_sort(filters, sort, quote_ident_mysql, PlaceholderStyle::Question)?;
    let sql = format!("SELECT * FROM {safe}{where_sql}{order_sql} LIMIT ? OFFSET ?");
    let mut params: Vec<Value> = binds.into_iter().map(Value::from).collect();
    params.push(Value::from(limit));
    params.push(Value::from(offset));

    let mut result = conn
        .exec_iter(sql, Params::Positional(params))
        .await
        .map_err(|e| e.to_string())?;
    let columns: Vec<String> = result
        .columns_ref()
        .iter()
        .map(|c| String::from_utf8_lossy(c.name_ref()).into_owned())
        .collect();
    let mut rows = Vec::new();
    while let Some(row) = result.next().await.map_err(|e| e.to_string())? {
        rows.push(mysql_row_to_json(&row, columns.len()));
    }
    Ok(QueryResult {
        columns,
        rows,
        rows_affected: None,
    })
}

pub async fn create_sql(conn: &mut mysql_async::Conn, table: &str) -> Result<String, String> {
    let safe = quote_ident_mysql(table)?;
    let row: Option<(String, String)> = conn
        .query_first(format!("SHOW CREATE TABLE {safe}"))
        .await
        .map_err(|e| e.to_string())?;
    row.map(|(_, ddl)| {
        if ddl.trim_end().ends_with(';') {
            ddl
        } else {
            format!("{ddl};")
        }
    })
    .ok_or_else(|| format!("no CREATE SQL for table {table}"))
}

/// COM_STMT_PREPARE then close (never executes). `Some(message)` = server rejected the statement;
/// ER_UNSUPPORTED_PS (1295) means "cannot be prepared", treated as no result.
pub async fn check_sql(conn: &mut mysql_async::Conn, sql: &str) -> Result<Option<String>, String> {
    match conn.prep(sql).await {
        Ok(stmt) => {
            let _ = conn.close(stmt).await;
            Ok(None)
        }
        Err(mysql_async::Error::Server(e)) if e.code == 1295 => Ok(None),
        Err(e @ mysql_async::Error::Server(_)) => Ok(Some(e.to_string())),
        Err(e) => Err(e.to_string()),
    }
}

pub async fn run_sql(conn: &mut mysql_async::Conn, sql: &str) -> Result<QueryResult, String> {
    if is_result_query(sql) {
        let mut result = conn.query_iter(sql).await.map_err(|e| e.to_string())?;
        let columns: Vec<String> = result
            .columns_ref()
            .iter()
            .map(|c| String::from_utf8_lossy(c.name_ref()).into_owned())
            .collect();
        let mut rows = Vec::new();
        while let Some(row) = result.next().await.map_err(|e| e.to_string())? {
            rows.push(mysql_row_to_json(&row, columns.len()));
        }
        Ok(QueryResult {
            columns,
            rows,
            rows_affected: None,
        })
    } else {
        let result = conn.query_iter(sql).await.map_err(|e| e.to_string())?;
        let n = result.affected_rows();
        Ok(QueryResult {
            columns: vec!["rows_affected".into()],
            rows: vec![vec![serde_json::json!(n)]],
            rows_affected: Some(n),
        })
    }
}

fn mysql_value_to_json(v: &Value) -> serde_json::Value {
    match v {
        Value::NULL => serde_json::Value::Null,
        Value::Bytes(b) => match std::str::from_utf8(b) {
            Ok(s) => serde_json::Value::String(s.to_owned()),
            Err(_) => serde_json::Value::String(super::blob_to_text(&b)),
        },
        Value::Int(n) => serde_json::json!(n),
        Value::UInt(n) => serde_json::json!(n),
        Value::Float(n) => serde_json::json!(n),
        Value::Double(n) => serde_json::json!(n),
        Value::Date(y, m, d, h, min, s, micros) => {
            serde_json::Value::String(format_mysql_date(*y, *m, *d, *h, *min, *s, *micros))
        }
        Value::Time(neg, days, h, min, s, micros) => {
            serde_json::Value::String(format_mysql_time(*neg, *days, *h, *min, *s, *micros))
        }
    }
}

fn format_mysql_date(y: u16, m: u8, d: u8, h: u8, min: u8, s: u8, micros: u32) -> String {
    if h == 0 && min == 0 && s == 0 && micros == 0 {
        format!("{y:04}-{m:02}-{d:02}")
    } else if micros == 0 {
        format!("{y:04}-{m:02}-{d:02} {h:02}:{min:02}:{s:02}")
    } else {
        format!("{y:04}-{m:02}-{d:02} {h:02}:{min:02}:{s:02}.{micros:06}")
    }
}

fn format_mysql_time(neg: bool, days: u32, h: u8, min: u8, s: u8, micros: u32) -> String {
    let total_h = days * 24 + u32::from(h);
    let sign = if neg { "-" } else { "" };
    if micros == 0 {
        format!("{sign}{total_h:02}:{min:02}:{s:02}")
    } else {
        format!("{sign}{total_h:02}:{min:02}:{s:02}.{micros:06}")
    }
}

pub(crate) fn mysql_row_to_json(row: &Row, ncols: usize) -> Vec<serde_json::Value> {
    (0..ncols)
        .map(|i| mysql_value_to_json(row.as_ref(i).unwrap_or(&Value::NULL)))
        .collect()
}

#[cfg(test)]
mod tls_tests {
    use super::*;

    fn cfg(cert: &str) -> ConnectionConfig {
        ConnectionConfig {
            ssl_mode: Some("require".into()),
            ssl_cert: Some(cert.into()),
            ..Default::default()
        }
    }

    #[test]
    fn pem_cert_gives_conversion_hint() {
        let e = client_identity(&cfg("/x/client-cert.pem")).unwrap_err();
        assert!(e.contains("openssl pkcs12 -export"));
        assert!(opts(&cfg("/x/client-cert.pem")).is_err());
    }

    #[test]
    fn missing_p12_errors_without_secrets() {
        let mut c = cfg("/nonexistent/c.P12");
        c.ssl_key_password = Some("sekret".into());
        let e = client_identity(&c).unwrap_err();
        assert!(e.contains("not found") && !e.contains("sekret"));
    }

    #[test]
    fn p12_gives_identity_and_no_cert_none() {
        let dir = std::env::temp_dir().join(format!("redbv-p12-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("c.p12");
        std::fs::write(&f, b"x").unwrap();
        let mut c = cfg(f.to_str().unwrap());
        c.ssl_key_password = Some("pw".into());
        let id = client_identity(&c).unwrap().unwrap();
        assert_eq!(id.password(), Some("pw"));
        assert!(client_identity(&ConnectionConfig::default()).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

//! DuckDB (embedded, bundled; parquet + json built in; no network extensions).
//! Config: `path` empty / `:memory:` => in-memory, else a `.duckdb` file.
use std::sync::Arc;

use ::duckdb::types::Value;
use ::duckdb::{params_from_iter, AccessMode, Config, Connection, InterruptHandle, ToSql};

use super::super::config::ConnectionConfig;
use super::super::stream::{End, Sink};
use super::super::types::{
    build_filter_sort, is_result_query, quote_ident, split_table, ColumnInfo, ForeignKeyInfo,
    IndexInfo, PlaceholderStyle, QueryResult, SchemaNode, TableDetails, TableFilter, TableSort,
};

const SEP: &str = "\u{1f}";

fn err(e: ::duckdb::Error) -> String {
    e.to_string()
}

fn is_interrupt(msg: &str) -> bool {
    msg.to_ascii_uppercase().contains("INTERRUPT")
}

fn mem_path(config: &ConnectionConfig) -> Option<&str> {
    config
        .path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty() && *p != ":memory:")
}

/// `read_only` opens a file DB read-only (second line of defence behind `assert_sql_allowed`).
/// `no_external` (MCP) also blocks local file reads / ATTACH / INSTALL and locks the config.
pub fn open(config: &ConnectionConfig, read_only: bool, no_external: bool) -> Result<Connection, String> {
    // no autoinstall/autoload: DuckDB never downloads anything
    let mut cfg = Config::default().enable_autoload_extension(false).map_err(err)?;
    if no_external {
        cfg = cfg.enable_external_access(false).map_err(err)?.with("lock_configuration", "true").map_err(err)?;
    }
    match mem_path(config) {
        None => Connection::open_in_memory_with_flags(cfg).map_err(err),
        Some(p) => {
            let cfg = if read_only { cfg.access_mode(AccessMode::ReadOnly).map_err(err)? } else { cfg };
            Connection::open_with_flags(p, cfg).map_err(err)
        }
    }
}

pub fn test(config: &ConnectionConfig) -> Result<String, String> {
    let db = open(config, true, false)?;
    let v: String = db.query_row("SELECT version()", [], |r| r.get(0)).map_err(err)?;
    Ok(format!("ok (duckdb {v})"))
}

pub fn interrupt_handle(db: &Connection) -> Arc<InterruptHandle> {
    db.interrupt_handle()
}

pub fn list_schema(db: &Connection) -> Result<Vec<SchemaNode>, String> {
    let mut stmt = db
        .prepare(
            "SELECT table_schema, table_name, table_type FROM information_schema.tables
             WHERE table_catalog = current_database()
               AND table_schema NOT IN ('information_schema','pg_catalog')
             ORDER BY 1, 2",
        )
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    let mut out: Vec<SchemaNode> = Vec::new();
    for (schema, name, ty) in rows {
        if out.last().map(|s| s.name != schema).unwrap_or(true) {
            out.push(SchemaNode { name: schema, kind: "schema".into(), children: vec![] });
        }
        out.last_mut().unwrap().children.push(SchemaNode {
            name,
            kind: if ty == "VIEW" { "view" } else { "table" }.into(),
            children: vec![],
        });
    }
    Ok(out)
}

fn split_list(s: Option<String>) -> Vec<String> {
    s.filter(|s| !s.is_empty()).map(|s| s.split(SEP).map(String::from).collect()).unwrap_or_default()
}

pub fn describe_table(db: &Connection, table: &str) -> Result<TableDetails, String> {
    let (schema, name) = split_table(table);
    let schema = schema.unwrap_or("main");

    let mut foreign_keys = Vec::new();
    let mut pk: Vec<String> = Vec::new();
    {
        let mut stmt = db
            .prepare(
                "SELECT constraint_type, constraint_name,
                        array_to_string(constraint_column_names, chr(31)), referenced_table,
                        array_to_string(referenced_column_names, chr(31))
                 FROM duckdb_constraints()
                 WHERE database_name = current_database() AND schema_name = ? AND table_name = ?
                   AND constraint_type IN ('PRIMARY KEY','FOREIGN KEY')
                 ORDER BY constraint_index",
            )
            .map_err(err)?;
        let rows = stmt
            .query_map([schema, name], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            })
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        for (ty, cname, cols, rtable, rcols) in rows {
            if ty == "PRIMARY KEY" {
                pk.extend(split_list(cols));
            } else {
                foreign_keys.push(ForeignKeyInfo {
                    name: cname.unwrap_or_else(|| format!("fk_{}", foreign_keys.len())),
                    columns: split_list(cols),
                    ref_table: rtable.unwrap_or_default(),
                    ref_columns: split_list(rcols),
                });
            }
        }
    }

    let mut stmt = db
        .prepare(
            "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
             WHERE table_catalog = current_database() AND table_schema = ? AND table_name = ?
             ORDER BY ordinal_position",
        )
        .map_err(err)?;
    let columns = stmt
        .query_map([schema, name], |r| {
            let n: String = r.get(0)?;
            Ok(ColumnInfo {
                is_pk: pk.contains(&n),
                name: n,
                data_type: r.get(1)?,
                nullable: r.get::<_, String>(2)? == "YES",
                default_value: r.get(3)?,
                generated: None,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;

    let mut stmt = db
        .prepare(
            "SELECT index_name, is_unique, expressions::VARCHAR FROM duckdb_indexes()
             WHERE database_name = current_database() AND schema_name = ? AND table_name = ?
             ORDER BY index_name",
        )
        .map_err(err)?;
    let indexes = stmt
        .query_map([schema, name], |r| {
            let expr: Option<String> = r.get(2)?;
            Ok(IndexInfo {
                name: r.get(0)?,
                unique: r.get(1)?,
                // best effort: "[a, b]" / "['a', 'b']" -> a, b
                columns: expr
                    .unwrap_or_default()
                    .trim_matches(|c| c == '[' || c == ']')
                    .split(',')
                    .map(|c| c.trim().trim_matches(|c| c == '\'' || c == '"').to_string())
                    .filter(|c| !c.is_empty())
                    .collect(),
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;

    Ok(TableDetails { columns, foreign_keys, indexes, check_constraints: vec![] })
}

pub fn preview_table(
    db: &Connection,
    table: &str,
    limit: u32,
    offset: u32,
    filters: &[TableFilter],
    sort: Option<&TableSort>,
) -> Result<QueryResult, String> {
    let safe = quote_ident(table)?;
    let (where_sql, order_sql, binds) =
        build_filter_sort(filters, sort, quote_ident, PlaceholderStyle::Question)?;
    let sql = format!("SELECT * FROM {safe}{where_sql}{order_sql} LIMIT ? OFFSET ?");
    let mut stmt = db.prepare(&sql).map_err(err)?;
    let mut params: Vec<Box<dyn ToSql>> = binds.into_iter().map(|v| Box::new(v) as Box<dyn ToSql>).collect();
    params.push(Box::new(limit));
    params.push(Box::new(offset));
    let mut rows = stmt.query(params_from_iter(params.iter().map(|p| p.as_ref()))).map_err(err)?;
    let columns = col_names(&rows);
    let rows = collect_rows(&mut rows, columns.len())?;
    Ok(QueryResult { columns, rows, rows_affected: None })
}

pub fn create_sql(db: &Connection, table: &str) -> Result<String, String> {
    let (schema, name) = split_table(table);
    db.query_row(
        "SELECT sql FROM duckdb_tables() WHERE database_name = current_database() AND schema_name = ? AND table_name = ?",
        [schema.unwrap_or("main"), name],
        |r| r.get::<_, Option<String>>(0),
    )
    .map_err(err)?
    .ok_or_else(|| format!("no CREATE SQL for table {name}"))
}

/// Compile only (DuckDB `prepare` never executes). `Some(message)` = rejected.
pub fn check_sql(db: &Connection, sql: &str) -> Option<String> {
    db.prepare(sql).err().map(err)
}

/// DuckDB-only read forms: `FROM t` (FROM-first) and `SUMMARIZE t` also return rows.
fn returns_rows(sql: &str) -> bool {
    let l = sql.trim_start().to_ascii_lowercase();
    is_result_query(sql) || l.starts_with("from") || l.starts_with("summarize") || l.starts_with("call")
}

fn col_names(rows: &::duckdb::Rows<'_>) -> Vec<String> {
    rows.as_ref().map(|s| s.column_names()).unwrap_or_default()
}

pub fn run_sql(db: &Connection, sql: &str) -> Result<QueryResult, String> {
    let mut stmt = db.prepare(sql).map_err(err)?;
    if returns_rows(sql) {
        let mut rows = stmt.query([]).map_err(err)?;
        let columns = col_names(&rows);
        let rows = collect_rows(&mut rows, columns.len())?;
        Ok(QueryResult { columns, rows, rows_affected: None })
    } else {
        let affected = stmt.execute([]).map_err(err)? as u64;
        Ok(QueryResult {
            columns: vec!["rows_affected".into()],
            rows: vec![vec![serde_json::json!(affected)]],
            rows_affected: Some(affected),
        })
    }
}

/// Rows are pushed to `sink`; note DuckDB materialises the result before the first row is
/// read, so the sink caps bound the IPC volume, not engine memory.
pub fn stream(db: &Connection, sql: &str, sink: &mut Sink) -> Result<End, String> {
    let mut stmt = db.prepare(sql).map_err(err)?;
    let mut rows = match stmt.query([]) {
        Ok(r) => r,
        Err(e) if is_interrupt(&e.to_string()) => return Ok(End::Interrupted),
        Err(e) => return Err(err(e)),
    };
    let cols = col_names(&rows);
    let n = cols.len();
    sink.columns(cols)?;
    loop {
        match rows.next() {
            Ok(Some(r)) => {
                let vals = (0..n)
                    .map(|i| r.get_ref(i).map(|v| to_json(Value::from(v))).map_err(err))
                    .collect::<Result<Vec<_>, _>>()?;
                if !sink.push(vals)? {
                    return Ok(End::Done);
                }
            }
            Ok(None) => return Ok(End::Done),
            Err(e) if is_interrupt(&e.to_string()) => return Ok(End::Interrupted),
            Err(e) => return Err(err(e)),
        }
    }
}

fn collect_rows(rows: &mut ::duckdb::Rows<'_>, ncols: usize) -> Result<Vec<Vec<serde_json::Value>>, String> {
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        let mut vals = Vec::with_capacity(ncols);
        for i in 0..ncols {
            vals.push(to_json(Value::from(row.get_ref(i).map_err(err)?)));
        }
        out.push(vals);
    }
    Ok(out)
}

const MAX_SAFE: i64 = 1 << 53;

fn int(i: i64) -> serde_json::Value {
    if (-MAX_SAFE..=MAX_SAFE).contains(&i) { serde_json::json!(i) } else { i.to_string().into() }
}

fn float(f: f64) -> serde_json::Value {
    serde_json::Number::from_f64(f).map(Into::into).unwrap_or_else(|| f.to_string().into())
}

/// Owned DuckDB value -> JSON (see plan 11 §3.2 value mapping).
pub(crate) fn to_json(v: Value) -> serde_json::Value {
    use chrono::{DateTime, NaiveDate, NaiveTime};
    use serde_json::Value as J;
    match v {
        Value::Null => J::Null,
        Value::Boolean(b) => J::Bool(b),
        Value::TinyInt(i) => int(i.into()),
        Value::SmallInt(i) => int(i.into()),
        Value::Int(i) => int(i.into()),
        Value::BigInt(i) => int(i),
        Value::UTinyInt(i) => int(i.into()),
        Value::USmallInt(i) => int(i.into()),
        Value::UInt(i) => int(i.into()),
        Value::UBigInt(i) => i64::try_from(i).map(int).unwrap_or_else(|_| i.to_string().into()),
        Value::HugeInt(i) => i.to_string().into(),
        Value::UHugeInt(i) => i.to_string().into(),
        Value::Float(f) => float(f.into()),
        Value::Double(f) => float(f),
        Value::Decimal(d) => d.to_string().into(),
        Value::Text(s) | Value::Enum(s) => J::String(s),
        Value::Blob(b) | Value::Geometry(b) => super::blob_to_text(&b).into(),
        Value::Timestamp(u, t) => DateTime::from_timestamp_micros(u.to_micros(t))
            .map(|d| d.naive_utc().format("%Y-%m-%d %H:%M:%S%.f").to_string())
            .unwrap_or_else(|| format!("{t} ({u:?})"))
            .into(),
        Value::Date32(d) => NaiveDate::from_ymd_opt(1970, 1, 1)
            .and_then(|e| e.checked_add_signed(chrono::Duration::days(d.into())))
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| d.to_string())
            .into(),
        Value::Time64(u, t) => {
            let us = u.to_micros(t);
            NaiveTime::from_num_seconds_from_midnight_opt((us / 1_000_000) as u32, ((us % 1_000_000) * 1000) as u32)
                .map(|d| d.format("%H:%M:%S%.f").to_string())
                .unwrap_or_else(|| us.to_string())
                .into()
        }
        Value::Interval { months, days, nanos } => format!("{months} months {days} days {nanos} ns").into(),
        Value::List(v) | Value::Array(v) => J::Array(v.into_iter().map(to_json).collect()),
        Value::Struct(m) => J::Object(m.iter().map(|(k, v)| (k.clone(), to_json(v.clone()))).collect()),
        Value::Map(m) => J::Object(
            m.iter()
                .map(|(k, v)| {
                    let k = match to_json(k.clone()) {
                        J::String(s) => s,
                        o => o.to_string(),
                    };
                    (k, to_json(v.clone()))
                })
                .collect(),
        ),
        Value::Union(b) => to_json(*b),
        other => format!("{other:?}").into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::permissions::{assert_sql_allowed, Permissions};

    fn mem() -> Connection {
        open(&ConnectionConfig::default(), false, false).unwrap()
    }

    fn one(db: &Connection, sql: &str) -> serde_json::Value {
        run_sql(db, sql).unwrap().rows[0][0].clone()
    }

    #[test]
    fn schema_describe_preview() {
        let db = mem();
        db.execute_batch(
            "CREATE TABLE p(id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, n INTEGER DEFAULT 5);
             CREATE TABLE c(id INTEGER PRIMARY KEY, pid INTEGER REFERENCES p(id));
             CREATE INDEX p_name ON p(name);
             CREATE VIEW v AS SELECT * FROM p;
             INSERT INTO p SELECT i, 'n' || i, i % 3 FROM range(1, 11) t(i);",
        )
        .unwrap();
        let s = list_schema(&db).unwrap();
        assert_eq!(s[0].name, "main");
        let kinds: Vec<_> = s[0].children.iter().map(|c| (c.name.as_str(), c.kind.as_str())).collect();
        assert_eq!(kinds, [("c", "table"), ("p", "table"), ("v", "view")]);

        let d = describe_table(&db, "c").unwrap();
        assert!(d.columns[0].is_pk && !d.columns[1].is_pk);
        assert_eq!(d.foreign_keys.len(), 1);
        assert_eq!(d.foreign_keys[0].ref_table, "p");
        assert_eq!(d.foreign_keys[0].columns, ["pid"]);
        let d = describe_table(&db, "main.p").unwrap();
        assert!(!d.columns[1].nullable && d.columns[2].default_value.as_deref() == Some("5"));
        assert_eq!(d.indexes[0].name, "p_name");
        assert_eq!(d.indexes[0].columns, ["name"]);
        assert!(create_sql(&db, "p").unwrap().contains("CREATE TABLE p"));

        let f = |column: &str, op: &str, value: &str| TableFilter {
            column: column.into(),
            op: op.into(),
            value: Some(value.into()),
            join: None,
        };
        let sort = TableSort { column: "id".into(), desc: true };
        let r = preview_table(&db, "p", 3, 1, &[f("n", "eq", "1")], Some(&sort)).unwrap();
        assert_eq!(r.columns, ["id", "name", "n"]);
        // n = 1 for ids 1,4,7,10 -> desc 10,7,4,1 -> offset 1, limit 3
        let ids: Vec<_> = r.rows.iter().map(|r| r[0].clone()).collect();
        assert_eq!(ids, [7, 4, 1]);
    }

    #[test]
    fn value_mapping() {
        let db = mem();
        assert_eq!(one(&db, "SELECT 42"), 42);
        assert_eq!(one(&db, "SELECT 170141183460469231731687303715884105727::HUGEINT"), "170141183460469231731687303715884105727");
        assert_eq!(one(&db, "SELECT 9007199254740993::BIGINT"), "9007199254740993");
        assert_eq!(one(&db, "SELECT 12.345::DECIMAL(18,3)"), "12.345");
        assert_eq!(one(&db, "SELECT TIMESTAMP '2024-02-03 04:05:06'"), "2024-02-03 04:05:06");
        assert_eq!(one(&db, "SELECT DATE '2024-02-03'"), "2024-02-03");
        assert_eq!(one(&db, "SELECT [1,2,3]"), serde_json::json!([1, 2, 3]));
        assert_eq!(one(&db, "SELECT {'a': 1, 'b': 'x'}"), serde_json::json!({"a": 1, "b": "x"}));
        assert_eq!(one(&db, "SELECT MAP {'k': 1}"), serde_json::json!({"k": 1}));
        assert_eq!(one(&db, "SELECT '\\xAB\\x01'::BLOB"), "\\xab01");
        assert_eq!(one(&db, "SELECT 'NaN'::DOUBLE"), "NaN");
        assert_eq!(one(&db, "SELECT NULL"), serde_json::Value::Null);
        assert_eq!(one(&db, "SELECT 1.5::DOUBLE"), 1.5);
    }

    #[test]
    fn from_first_and_dml() {
        let db = mem();
        run_sql(&db, "CREATE TABLE t(x INTEGER)").unwrap();
        let r = run_sql(&db, "INSERT INTO t VALUES (1),(2)").unwrap();
        assert_eq!(r.rows_affected, Some(2));
        assert_eq!(run_sql(&db, "FROM t").unwrap().rows.len(), 2);
        assert_eq!(run_sql(&db, "SUMMARIZE t").unwrap().rows.len(), 1);
        assert!(run_sql(&db, "SELEC 1").is_err());
        assert!(check_sql(&db, "SELEC 1").is_some() && check_sql(&db, "SELECT 1").is_none());
    }

    #[test]
    fn queries_csv_and_parquet_files() {
        let dir = std::env::temp_dir().join(format!("redbv-duck-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let csv = dir.join("a.csv");
        std::fs::write(&csv, "id,name\n1,a\n2,b\n3,c\n").unwrap();
        let db = mem();
        let p = csv.to_string_lossy().replace('\'', "''");
        assert_eq!(one(&db, &format!("SELECT count(*) FROM read_csv_auto('{p}')")), 3);
        assert_eq!(one(&db, &format!("SELECT count(*) FROM '{p}'")), 3);
        let pq = dir.join("a.parquet");
        let q = pq.to_string_lossy().replace('\'', "''");
        db.execute_batch(&format!("COPY (FROM read_csv_auto('{p}')) TO '{q}' (FORMAT parquet)")).unwrap();
        assert_eq!(one(&db, &format!("SELECT sum(id) FROM read_parquet('{q}')")), "6");
        let js = dir.join("a.json");
        std::fs::write(&js, "[{\"a\":1},{\"a\":2}]").unwrap();
        let j = js.to_string_lossy().replace('\'', "''");
        assert_eq!(one(&db, &format!("SELECT count(*) FROM read_json_auto('{j}')")), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_db_roundtrip_and_read_only() {
        let dir = std::env::temp_dir().join(format!("redbv-duckdb-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cfg = ConnectionConfig { path: Some(dir.join("x.duckdb").to_string_lossy().into()), ..Default::default() };
        {
            let db = open(&cfg, false, false).unwrap();
            run_sql(&db, "CREATE TABLE t(x INTEGER)").unwrap();
            run_sql(&db, "INSERT INTO t VALUES (7)").unwrap();
        }
        assert!(test(&cfg).unwrap().starts_with("ok (duckdb "));
        let ro = open(&cfg, true, false).unwrap();
        assert_eq!(one(&ro, "SELECT x FROM t"), 7);
        assert!(run_sql(&ro, "CREATE TABLE u(y INTEGER)").is_err());
        assert!(run_sql(&ro, "INSERT INTO t VALUES (8)").is_err());
        drop(ro);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_network_extension_autoload() {
        let db = mem();
        // httpfs is not bundled and autoinstall is off: must fail, not download.
        assert!(run_sql(&db, "SELECT * FROM read_csv('https://127.0.0.1:1/x.csv')").is_err());
    }

    #[test]
    fn permissions_gate_file_writes_and_from_first() {
        let sel = Permissions { allow_select: true, allow_insert: false, allow_update: false, allow_delete: false, allow_ddl: false };
        assert!(assert_sql_allowed(&sel, "FROM t").is_ok());
        assert!(assert_sql_allowed(&sel, "SUMMARIZE t").is_ok());
        assert!(assert_sql_allowed(&sel, "COPY t TO '/tmp/x.csv'").is_err());
        assert!(assert_sql_allowed(&sel, "INSTALL httpfs").is_err());
        assert!(assert_sql_allowed(&sel, "LOAD httpfs").is_err());
    }

    #[test]
    fn interrupt_cancels_long_query() {
        let db = mem();
        let h = interrupt_handle(&db);
        let t = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            h.interrupt();
        });
        let start = std::time::Instant::now();
        let r = run_sql(&db, "SELECT count(*) FROM range(10000000000) a, range(1000) b");
        t.join().unwrap();
        let e = r.unwrap_err();
        assert!(is_interrupt(&e), "{e}");
        assert!(start.elapsed() < std::time::Duration::from_secs(5));
        // connection still usable afterwards
        assert_eq!(one(&db, "SELECT 1"), 1);
    }
}

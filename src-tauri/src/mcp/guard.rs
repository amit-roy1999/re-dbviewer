//! Strict read-only guards for MCP tool input (plan 14, §3.6 and §3.5).
//!
//! Public items:
//! - [`check_select`]`(sql, engine) -> Result<(), String>`: one single read-only SQL statement.
//! - [`check_mongo_filter`]`(&Value) -> Result<(), String>`: Mongo `find` filter / sort / projection.
//! - [`check_pipeline`]`(&[Value]) -> Result<(), String>`: Mongo aggregation pipeline.
//!
//! The guard is one layer of several; the database-enforced read-only session is the backstop.

use crate::db::permissions::{classify_sql, code_readings, code_readings_keep_ident, code_words, SqlKind};
use serde_json::Value;

const MAX_SQL_CHARS: usize = 20_000;

const DENIED_WORDS: &[&str] = &[
    "insert", "update", "delete", "merge", "upsert", "truncate", "drop", "alter", "create",
    "grant", "revoke", "copy", "call", "exec", "execute", "do", "set", "reset", "lock", "unlock",
    "vacuum", "analyze", "attach", "detach", "install", "load", "into", "outfile", "dumpfile",
    "prepare", "deallocate", "listen", "notify", "kill", "waitfor", "openrowset",
    "opendatasource", "openquery", "bulk", "dbcc", "checkpoint",
];

const DENIED_FN_PREFIXES: &[&str] = &[
    "pg_read", "pg_ls_", "pg_stat_file", "pg_advisory", "pg_try_advisory", "pg_notify",
    "pg_sleep", "pg_terminate", "pg_cancel", "pg_reload", "pg_rotate", "pg_switch", "pg_create",
    "pg_drop", "pg_replication", "pg_logical", "pg_promote", "pg_file", "lo_", "dblink",
    "query_to_xml", "cursor_to_xml", "set_config", "nextval", "setval",
    "xp_", "sp_", "fn_get_audit_file", "fn_trace_gettable", "fn_xe_",
    "load_file", "sleep", "benchmark", "get_lock", "release_lock", "sys_exec", "sys_eval",
    "read_", "glob", "parquet_", "sniff_csv", "iceberg_", "delta_scan", "query", "query_table",
    "json_execute_serialized_sql",
    "load_extension", "readfile", "writefile", "edit", "fts3_tokenizer",
];

/// `engine` is accepted for future per-engine tuning; the lists are engine-agnostic on purpose.
pub fn check_select(sql: &str, _engine: &str) -> Result<(), String> {
    if sql.trim().is_empty() {
        return Err("empty SQL".into());
    }
    if sql.chars().count() > MAX_SQL_CHARS {
        return Err(format!("SQL longer than {MAX_SQL_CHARS} characters"));
    }
    if sql.contains('\0') {
        return Err("SQL contains a NUL byte".into());
    }
    const ONLY: &str = "only a single read-only statement is allowed";
    if classify_sql(sql).map_err(|_| ONLY.to_string())? != SqlKind::Select {
        return Err(ONLY.into());
    }
    for t in code_readings(sql) {
        if let Some((w, _)) = code_words(&t).into_iter().find(|(w, _)| DENIED_WORDS.contains(w)) {
            return Err(format!("`{w}` is not allowed in read-only queries"));
        }
    }
    for t in code_readings_keep_ident(sql) {
        if let Some((w, _)) = code_words(&t)
            .into_iter()
            .find(|(w, next)| *next == Some('(') && DENIED_FN_PREFIXES.iter().any(|p| w.starts_with(p)))
        {
            return Err(format!("function `{w}` is not allowed in read-only queries"));
        }
    }
    Ok(())
}

const MAX_JSON_BYTES: usize = 16 * 1024;
const MAX_DEPTH: usize = 20;
const MAX_STAGES: usize = 30;
const FILTER_DENY: &[&str] = &["$where", "$function", "$accumulator"];
const PIPELINE_DENY: &[&str] = &[
    "$out", "$merge", "$currentOp", "$listSessions", "$listLocalSessions", "$changeStream",
    "$changeStreamSplitLargeEvent", "$planCacheStats", "$where", "$function", "$accumulator",
];

fn walk(v: &Value, deny: &[&str], depth: usize) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err(format!("nesting deeper than {MAX_DEPTH}"));
    }
    match v {
        Value::Object(m) => m.iter().try_for_each(|(k, x)| {
            if deny.contains(&k.as_str()) {
                return Err(format!("`{k}` is not allowed"));
            }
            walk(x, deny, depth + 1)
        }),
        Value::Array(a) => a.iter().try_for_each(|x| walk(x, deny, depth + 1)),
        _ => Ok(()),
    }
}

fn check_size(v: &Value) -> Result<(), String> {
    if v.to_string().len() > MAX_JSON_BYTES {
        return Err("input larger than 16 KiB".into());
    }
    Ok(())
}

pub fn check_mongo_filter(v: &Value) -> Result<(), String> {
    check_size(v)?;
    walk(v, FILTER_DENY, 0)
}

pub fn check_pipeline(p: &[Value]) -> Result<(), String> {
    if p.len() > MAX_STAGES {
        return Err(format!("pipeline longer than {MAX_STAGES} stages"));
    }
    for s in p {
        match s.as_object() {
            Some(m) if m.len() == 1 => {}
            _ => return Err("each stage must be an object with exactly one key".into()),
        }
    }
    check_size(&Value::Array(p.to_vec()))?;
    p.iter().try_for_each(|s| walk(s, PIPELINE_DENY, 0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sql_attack_corpus_rejected() {
        let long = format!("SELECT '{}'", "a".repeat(20_001));
        let attacks: Vec<&str> = vec![
            "SELECT 1; DROP TABLE t", "SELECT 1;/**/DELETE FROM t", "SELECT ';' ; DELETE FROM t",
            "SELECT 1 -- x\n; DELETE FROM t",
            "/* */DELETE FROM t", "SEL/**/ECT 1",
            "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x",
            "WITH x AS (UPDATE t SET a=1 RETURNING *) SELECT 1",
            "WITH x AS (INSERT INTO t VALUES (1) RETURNING *) SELECT 1",
            "SELECT * INTO t2 FROM t", "SELECT * FROM t INTO OUTFILE '/tmp/x'",
            "SELECT LOAD_FILE('/etc/passwd')", "SELECT 1 INTO @v",
            "COPY t TO PROGRAM 'id'", "SELECT pg_read_file('/etc/passwd')",
            "SELECT \"pg_read_file\"('x')", "SELECT `pg_read_file`('x')", "SELECT pg_ls_dir('.')",
            "SELECT pg_terminate_backend(1)", "SELECT pg_sleep(30)", "SELECT pg_catalog.pg_sleep (30)",
            "SELECT query_to_xml('delete from t', true, true, '')", "SELECT dblink_exec('x')",
            "SELECT lo_import('/etc/passwd')", "SELECT set_config('x','y',false)",
            "SELECT nextval('s')",
            "SELECT * FROM t FOR UPDATE", "EXPLAIN ANALYZE DELETE FROM t", "EXPLAIN ANALYZE SELECT 1",
            "SELECT SLEEP(10)", "SELECT BENCHMARK(1e9, MD5('a'))", "SELECT GET_LOCK('x', 10)",
            "EXEC xp_cmdshell 'dir'", "SELECT * FROM OPENROWSET(BULK 'c:\\x', SINGLE_CLOB) a",
            "SELECT 1; WAITFOR DELAY '0:0:5'", "DECLARE @x int",
            "SELECT * FROM read_csv('/etc/passwd')", "SELECT * FROM read_text('/etc/passwd')",
            "SELECT * FROM glob('/home/*')", "ATTACH '/tmp/x.db'", "INSTALL httpfs", "LOAD httpfs",
            "SET enable_external_access=true", "PRAGMA x=1",
            "SELECT * FROM url('http://169.254.169.254/', CSV)", "SELECT * FROM file('/etc/passwd')",
            "SELECT * FROM remote('h', db.t)", "SELECT * FROM s3('x')",
            "SELECT load_extension('x')", "SELECT readfile('/etc/passwd')",
            "SELECT\u{0}1", "", "   ", &long,
        ];
        for q in attacks {
            assert!(check_select(q, "x").is_err(), "must reject: {q:?}");
        }
    }

    #[test]
    fn sql_legit_queries_accepted() {
        for q in [
            "SELECT updated_at, \"update\" FROM t", "SELECT replace(name,'a','b') FROM t",
            "WITH a AS (SELECT 1) SELECT * FROM a", "SELECT * FROM app_demo_copy.users",
            "EXPLAIN SELECT 1", "SHOW TABLES", "PRAGMA table_info(t)",
            "SELECT 1 SETTINGS max_threads=1", "SELECT 'delete; drop' AS s -- set x\n",
            // DuckDB replacement scan passes the guard; the engine (external access off) rejects it.
            "SELECT * FROM '/etc/passwd'",
        ] {
            assert!(check_select(q, "x").is_ok(), "must accept: {q:?}: {:?}", check_select(q, "x"));
        }
    }

    #[test]
    fn mongo_guards() {
        assert!(check_mongo_filter(&json!({"$where": "1"})).is_err());
        assert!(check_mongo_filter(&json!({"a": {"$function": {}}})).is_err());
        assert!(check_mongo_filter(&json!({"$and": [{"x": {"$or": [{"$accumulator": 1}]}}]})).is_err());
        assert!(check_mongo_filter(&json!({"a": {"$gt": 1}})).is_ok());
        let mut deep = json!(1);
        for _ in 0..25 {
            deep = json!({ "a": deep });
        }
        assert!(check_mongo_filter(&deep).is_err());
        assert!(check_mongo_filter(&json!({"a": "x".repeat(17_000)})).is_err());

        for p in [
            json!([{"$out": "x"}]), json!([{"$merge": "x"}]),
            json!([{"$facet": {"a": [{"$out": "x"}]}}]),
            json!([{"$lookup": {"from": "x", "pipeline": [{"$merge": "y"}], "as": "z"}}]),
            json!([{"$unionWith": {"coll": "x", "pipeline": [{"$out": "y"}]}}]),
            json!([{"$currentOp": {}}]), json!([{"$changeStream": {}}]),
            json!([{"$match": {}, "$limit": 1}]), json!(["x"]),
        ] {
            assert!(check_pipeline(p.as_array().unwrap()).is_err(), "{p}");
        }
        let many: Vec<Value> = (0..31).map(|_| json!({"$match": {}})).collect();
        assert!(check_pipeline(&many).is_err());
        assert!(check_pipeline(&many[..30]).is_ok());
        assert!(check_pipeline(&[json!({"$match": {}}), json!({"$group": {"_id": "$a"}})]).is_ok());
    }
}

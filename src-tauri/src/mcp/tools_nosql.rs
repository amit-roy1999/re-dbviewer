//! MCP tools for MongoDB and Redis (plan 14 §3.5, T5b). Read-only paths of the engine modules only.
//!
//! Public item: [`call`]`(name, args, ctx) -> Result<Value, String>` (called by `tools::call`).
//! Handles `mongo_find`, `mongo_aggregate`, `redis_scan_keys`, `redis_read_key` and, for Mongo
//! connections, `list_tables`, `describe_table`, `read_table` (Redis `list_tables`/`describe_table`/
//! `read_table` -> error pointing at the redis tools). `Err` = tool error text (`isError`).

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};

use crate::db::mongo::{self, FindRequest};
use crate::db::redis as rdb;
use crate::db::{assert_op_allowed, OpKind};
use crate::mcp::config::{column_masked, glob_match, table_allowed, McpAccess, McpConnSettings};
use crate::mcp::guard::{check_mongo_filter, check_pipeline};
use crate::mcp::limits::{
    cap_value, effective_limit, mask_doc, CELL_MAX_CHARS, LIST_TABLES_MAX, MONGO_JSON_MAX_BYTES, PIPELINE_MAX_STAGES,
    QUERY_TIMEOUT, RESPONSE_MAX_BYTES,
};
use crate::mcp::tools::ToolCtx;

const MAX_TIME_MS: u64 = 15_000;
const SCAN_ITERATIONS: usize = 50;
const MAX_DBS: usize = 20;

pub fn call(name: &str, args: &Value, ctx: &ToolCtx) -> Result<Value, String> {
    let engine = ctx.conn.engine.as_str();
    let mongo_conn = engine == "mongodb";
    let redis_conn = engine == "redis";
    match name {
        "list_tables" | "describe_table" | "read_table" if redis_conn => {
            Err("this is a Redis connection: use redis_scan_keys / redis_read_key".into())
        }
        "list_tables" if mongo_conn => mongo_list(args, ctx),
        "describe_table" if mongo_conn => mongo_describe(args, ctx),
        "read_table" if mongo_conn => {
            if args.get("filters").is_some_and(|f| !f.is_null()) || args.get("orderBy").is_some_and(|f| !f.is_null()) {
                return Err("filters are not supported on MongoDB: use mongo_find".into());
            }
            mongo_find(args, ctx, "table")
        }
        "mongo_find" if mongo_conn => mongo_find(args, ctx, "collection"),
        "mongo_aggregate" if mongo_conn => mongo_aggregate(args, ctx),
        "redis_scan_keys" if redis_conn => redis_scan(args, ctx),
        "redis_read_key" if redis_conn => redis_read(args, ctx),
        "mongo_find" | "mongo_aggregate" => Err("this tool needs a MongoDB connection".into()),
        "redis_scan_keys" | "redis_read_key" => Err("this tool needs a Redis connection".into()),
        _ => Err(format!("unknown tool {name}")),
    }
}

// ---------------------------------------------------------------- helpers

fn run<T>(fut: impl std::future::Future<Output = Result<T, String>>) -> Result<T, String> {
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(QUERY_TIMEOUT, fut)
            .await
            .map_err(|_| format!("timed out after {}s", QUERY_TIMEOUT.as_secs()))?
    })
    .map_err(|e| {
        let s = crate::diagnostics::sanitize(&e);
        s.chars().take(500).collect()
    })
}

fn need_data(ctx: &ToolCtx) -> Result<(), String> {
    if ctx.settings.access != McpAccess::Data {
        return Err("row data is not shared for this connection (schema only)".into());
    }
    Ok(())
}

fn str_arg<'a>(args: &'a Value, k: &str) -> Result<Option<&'a str>, String> {
    match args.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        _ => Err(format!("`{k}` must be a string")),
    }
}

fn req_str<'a>(args: &'a Value, k: &str) -> Result<&'a str, String> {
    str_arg(args, k)?.filter(|s| !s.is_empty()).ok_or_else(|| format!("`{k}` is required"))
}

fn int_arg(args: &Value, k: &str, min: u64, max: u64) -> Result<Option<u64>, String> {
    match args.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => match v.as_u64() {
            Some(n) if (min..=max).contains(&n) => Ok(Some(n)),
            _ => Err(format!("`{k}` must be an integer {min}..{max}")),
        },
    }
}

fn limit_of(args: &Value, ctx: &ToolCtx) -> Result<u32, String> {
    let l = int_arg(args, "limit", 1, 300)?.map(|n| n as u32);
    Ok(effective_limit(l, ctx.settings.max_rows))
}

fn obj_arg<'a>(args: &'a Value, k: &str) -> Result<Option<&'a Value>, String> {
    match args.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v @ Value::Object(_)) => Ok(Some(v)),
        _ => Err(format!("`{k}` must be an object")),
    }
}

// ---------------------------------------------------------------- Mongo

struct Mg {
    client: mongodb::Client,
    default_db: String,
}

/// `let (h, m) = mg!(ctx)?`-style: (session handle, client + default db). A macro because the
/// handle type is not publicly re-exported.
macro_rules! mg {
    ($ctx:expr) => {{
        let h = $ctx.sessions.mongo_handle(Some(&$ctx.conn.id))?;
        assert_op_allowed(&h.permissions, OpKind::Read)?;
        let m = Mg { client: h.client.clone(), default_db: h.default_db.clone() };
        (h, m)
    }};
}

/// Resolves `coll` or `db.coll` to a listed, allowed (db, collection).
fn resolve_coll(m: &Mg, ctx: &ToolCtx, input: &str) -> Result<(String, String), String> {
    if input.len() > 300 || input.contains('\0') {
        return Err("invalid collection name".into());
    }
    let mut cands = vec![(m.default_db.clone(), input.to_string())];
    if let Some((d, c)) = input.split_once('.') {
        cands.push((d.to_string(), c.to_string()));
    }
    for (db, coll) in cands {
        if db.is_empty() || coll.is_empty() {
            continue;
        }
        let listed = run(async { mongo::list_collections(&m.client, &db).await }).unwrap_or_default();
        if listed.iter().any(|c| c.name == coll) {
            if !table_allowed(ctx.settings, &format!("{db}.{coll}")) {
                break;
            }
            return Ok((db, coll));
        }
    }
    Err(format!("unknown collection \"{input}\" (see list_tables)"))
}

fn mongo_list(args: &Value, ctx: &ToolCtx) -> Result<Value, String> {
    let (_h, m) = mg!(ctx);
    let schema = str_arg(args, "schema")?;
    let like = str_arg(args, "nameLike")?.map(|s| s.to_lowercase());
    if like.as_ref().is_some_and(|s| s.len() > 100) {
        return Err("`nameLike` is longer than 100 characters".into());
    }
    let limit = int_arg(args, "limit", 1, LIST_TABLES_MAX as u64)?.unwrap_or(500) as usize;
    let dbs: Vec<String> = match schema {
        Some(s) => vec![s.to_string()],
        None => run(async { mongo::list_databases(&m.client, &m.default_db).await })?
            .into_iter()
            .map(|d| d.name)
            .filter(|n| !matches!(n.as_str(), "admin" | "local" | "config"))
            .take(MAX_DBS)
            .collect(),
    };
    let mut tables = Vec::new();
    let mut truncated = false;
    'outer: for db in dbs {
        let colls = run(async { mongo::list_collections(&m.client, &db).await })?;
        for c in colls {
            let q = format!("{db}.{}", c.name);
            if !table_allowed(ctx.settings, &q) || like.as_ref().is_some_and(|l| !c.name.to_lowercase().contains(l)) {
                continue;
            }
            if tables.len() >= limit {
                truncated = true;
                break 'outer;
            }
            tables.push(json!({ "schema": db, "name": c.name, "kind": c.kind }));
        }
    }
    Ok(json!({ "tables": tables, "truncated": truncated }))
}

fn mongo_describe(args: &Value, ctx: &ToolCtx) -> Result<Value, String> {
    let (_h, m) = mg!(ctx);
    let (db, coll) = resolve_coll(&m, ctx, req_str(args, "table")?)?;
    let schema = run(async { mongo::sample_schema(&m.client, &db, &coll, 100).await })?;
    // views have no indexes (listIndexes errors): report none
    let indexes = run(async { mongo::list_indexes(&m.client, &db, &coll).await }).unwrap_or_default();
    let q = format!("{db}.{coll}");
    let masked: Vec<Value> = schema["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| f["path"].as_str())
        .filter(|p| field_masked(ctx.settings, &q, p))
        .map(|p| json!(p))
        .collect();
    Ok(json!({
        "sampled": schema["sampled"], "fields": schema["fields"],
        "indexes": indexes, "maskedFields": masked,
    }))
}

/// A dotted path is masked when the whole path or its last segment matches a mask.
fn field_masked(c: &McpConnSettings, table: &str, path: &str) -> bool {
    column_masked(c, table, path) || column_masked(c, table, path.rsplit('.').next().unwrap_or(path))
}

/// Rejects filter/sort/projection keys that name masked fields (blocks oracle attacks).
fn check_unmasked(v: &Value, c: &McpConnSettings, table: &str) -> Result<(), String> {
    match v {
        Value::Object(m) => m.iter().try_for_each(|(k, x)| {
            if !k.starts_with('$') && field_masked(c, table, k) {
                return Err("cannot filter or sort on a masked column".to_string());
            }
            check_unmasked(x, c, table)
        }),
        Value::Array(a) => a.iter().try_for_each(|x| check_unmasked(x, c, table)),
        _ => Ok(()),
    }
}

fn collect_masked(v: &Value, path: &str, f: &dyn Fn(&str) -> bool, out: &mut BTreeSet<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                let p = if path.is_empty() { k.clone() } else { format!("{path}.{k}") };
                if f(&p) {
                    out.insert(p);
                } else {
                    collect_masked(x, &p, f, out);
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|x| collect_masked(x, path, f, out)),
        _ => {}
    }
}

/// docs were read with `limit + 1`; drops the extra, masks, caps cells and the response size.
fn docs_out(docs: Vec<Value>, limit: u32, ctx: &ToolCtx, table: &str, offset: u64) -> Value {
    let by_rows = docs.len() > limit as usize;
    let f = |p: &str| field_masked(ctx.settings, table, p);
    let mut masked = BTreeSet::new();
    let (mut out, mut cut, mut bytes, mut by_bytes) = (Vec::new(), 0u32, 2usize, false);
    for d in docs.into_iter().take(limit as usize) {
        collect_masked(&d, "", &f, &mut masked);
        let d = cap_value(mask_doc(d, &f), &mut cut);
        let sz = d.to_string().len() + 1;
        if bytes + sz > RESPONSE_MAX_BYTES {
            by_bytes = true;
            break;
        }
        bytes += sz;
        out.push(d);
    }
    let by = if by_bytes { Some("bytes") } else if by_rows { Some("rows") } else { None };
    json!({
        "documents": out, "rowCount": out.len(), "rowLimit": limit,
        "truncated": by.is_some(), "truncatedBy": by, "offset": offset,
        "maskedFields": masked, "cellsTruncated": cut,
    })
}

/// `mongo_find` (and `read_table` on Mongo, with `table` as the collection key).
fn mongo_find(args: &Value, ctx: &ToolCtx, key: &str) -> Result<Value, String> {
    need_data(ctx)?;
    let (h, m) = mg!(ctx);
    let (db, coll) = resolve_coll(&m, ctx, req_str(args, if key == "table" { "table" } else { "collection" })?)?;
    let q = format!("{db}.{coll}");
    let (filter, projection, sort) = (obj_arg(args, "filter")?, obj_arg(args, "projection")?, obj_arg(args, "sort")?);
    for v in [filter, projection, sort].into_iter().flatten() {
        if v.to_string().len() > MONGO_JSON_MAX_BYTES {
            return Err(format!("filter/projection/sort larger than {MONGO_JSON_MAX_BYTES} bytes"));
        }
        check_mongo_filter(v)?;
        check_unmasked(v, ctx.settings, &q)?;
    }
    let limit = limit_of(args, ctx)?;
    let skip = int_arg(args, "skip", 0, 100_000)?.or(int_arg(args, "offset", 0, 100_000)?).unwrap_or(0);
    let tag = ctx.sessions.mongo_begin(&h)?;
    let req = FindRequest {
        db,
        coll,
        filter: filter.cloned(),
        projection: projection.cloned(),
        sort: sort.cloned(),
        skip: Some(skip),
        limit: Some(limit as i64 + 1),
        max_time_ms: Some(MAX_TIME_MS),
        no_count: true,
    };
    let res = run(async { mongo::find(&m.client, req, &tag).await });
    ctx.sessions.mongo_end(&h);
    Ok(docs_out(res?.docs, limit, ctx, &q, skip))
}

fn mongo_aggregate(args: &Value, ctx: &ToolCtx) -> Result<Value, String> {
    need_data(ctx)?;
    if !ctx.settings.allow_queries {
        return Err("free read queries are not enabled for this connection".into());
    }
    let (h, m) = mg!(ctx);
    let (db, coll) = resolve_coll(&m, ctx, req_str(args, "collection")?)?;
    let q = format!("{db}.{coll}");
    let Some(Value::Array(stages)) = args.get("pipeline") else {
        return Err("`pipeline` must be an array of stages".into());
    };
    if stages.len() > PIPELINE_MAX_STAGES {
        return Err(format!("pipeline longer than {PIPELINE_MAX_STAGES} stages"));
    }
    if Value::Array(stages.clone()).to_string().len() > MONGO_JSON_MAX_BYTES {
        return Err(format!("pipeline larger than {MONGO_JSON_MAX_BYTES} bytes"));
    }
    check_pipeline(stages)?;
    let pipeline = mongo::json_to_pipeline(&Value::Array(stages.clone()))?;
    let limit = limit_of(args, ctx)?;
    let tag = ctx.sessions.mongo_begin(&h)?;
    let res = run(async {
        mongo::aggregate(&m.client, &db, &coll, pipeline, Some(limit as i64 + 1), Some(MAX_TIME_MS), &tag).await
    });
    ctx.sessions.mongo_end(&h);
    Ok(docs_out(res?.docs, limit, ctx, &q, 0))
}

// ---------------------------------------------------------------- Redis

fn redis_conn(ctx: &ToolCtx) -> Result<::redis::aio::MultiplexedConnection, String> {
    let h = ctx.sessions.redis_handle(Some(&ctx.conn.id))?;
    assert_op_allowed(&h.permissions, OpKind::Read)?;
    Ok(h.conn.conn)
}

fn redis_scan(args: &Value, ctx: &ToolCtx) -> Result<Value, String> {
    let pattern = str_arg(args, "pattern")?.unwrap_or("*");
    if pattern.len() > 256 || pattern.contains('\0') {
        return Err("`pattern` must be at most 256 characters".into());
    }
    let mut cursor = str_arg(args, "cursor")?.unwrap_or("0").to_string();
    let limit = limit_of(args, ctx)? as usize;
    let mut conn = redis_conn(ctx)?;
    let mut keys: Vec<Value> = Vec::new();
    let mut truncated = false;
    // ponytail: keys beyond `limit` in the final SCAN page are dropped (cursor still advances);
    // narrow the pattern instead of paging through everything.
    for _ in 0..SCAN_ITERATIONS {
        let page = run(async { rdb::scan(&mut conn, &cursor, pattern, limit as u32, true).await })?;
        let types = page.types.unwrap_or_default();
        for (i, k) in page.keys.into_iter().enumerate() {
            if !table_allowed(ctx.settings, &k) {
                continue;
            }
            if keys.len() >= limit {
                truncated = true;
                break;
            }
            let mut c = 0;
            keys.push(json!({ "key": cap_value(Value::String(k), &mut c), "type": types.get(i) }));
        }
        cursor = page.cursor;
        if cursor == "0" || keys.len() >= limit {
            break;
        }
    }
    Ok(json!({ "keys": keys, "cursor": cursor, "truncated": truncated || cursor != "0" }))
}

fn key_masked(c: &McpConnSettings, key: &str) -> bool {
    c.masked_columns.iter().any(|p| glob_match(p, key))
}

fn redis_read(args: &Value, ctx: &ToolCtx) -> Result<Value, String> {
    need_data(ctx)?;
    let key = req_str(args, "key")?;
    if key.len() > 1024 {
        return Err("`key` must be at most 1024 characters".into());
    }
    let limit = limit_of(args, ctx)? as usize;
    if !table_allowed(ctx.settings, key) {
        return Err(format!("unknown key \"{key}\""));
    }
    let mut conn = redis_conn(ctx)?;
    let meta = run(async { rdb::key_meta(&mut conn, key).await })?;
    if meta.kind == "none" {
        return Err(format!("unknown key \"{key}\""));
    }
    let ttl = if meta.ttl_ms >= 0 { json!(meta.ttl_ms / 1000) } else { json!(meta.ttl_ms.signum()) };
    let mut out = json!({
        "key": key, "type": meta.kind, "ttl": ttl, "length": meta.len,
        "truncated": false, "masked": false,
    });
    if key_masked(ctx.settings, key) {
        out["masked"] = json!(true);
        return Ok(out);
    }
    let mut cut = 0u32;
    if meta.kind == "string" {
        // GETRANGE only: a huge value is never fetched whole. Classified through the console rule.
        let argv: Vec<String> = ["GETRANGE", key, "0", &(CELL_MAX_CHARS - 1).to_string()].map(String::from).to_vec();
        if rdb::classify(&argv)? != OpKind::Read {
            return Err("internal: GETRANGE is not read-only".into());
        }
        let bytes: Vec<u8> = run(async {
            ::redis::cmd("GETRANGE")
                .arg(key)
                .arg(0)
                .arg(CELL_MAX_CHARS - 1)
                .query_async(&mut conn)
                .await
                .map_err(|e| e.to_string())
        })?;
        match std::str::from_utf8(&bytes) {
            Ok(s) => out["value"] = cap_value(json!(s), &mut cut),
            Err(e) if e.error_len().is_none() => {
                out["value"] = json!(String::from_utf8_lossy(&bytes[..e.valid_up_to()]))
            }
            Err(_) => out["binary"] = json!(true), // no binary dumps
        }
        out["truncated"] = json!(meta.len as usize > CELL_MAX_CHARS);
        return Ok(out);
    }
    let mut items = Vec::new();
    let mut cursor = "0".to_string();
    for _ in 0..SCAN_ITERATIONS {
        let page = run(async { rdb::members(&mut conn, key, &meta.kind, &cursor, limit as u32 + 1, None).await })?;
        items.extend(page.items);
        cursor = page.cursor;
        if cursor == "0" || items.len() > limit {
            break;
        }
    }
    let mut truncated = items.len() > limit || cursor != "0";
    let (mut members, mut bytes) = (Vec::new(), 2usize);
    for m in items.into_iter().take(limit) {
        let val = |v: &str, bin: bool| if bin { json!("[binary]") } else { cap_value(json!(v), &mut 0) };
        let item = match meta.kind.as_str() {
            "hash" => {
                let f = m.field.clone().unwrap_or_default();
                let v = if key_masked(ctx.settings, &f) { json!("[masked]") } else { val(&m.value, m.binary) };
                json!({ "field": f, "value": v })
            }
            "zset" => json!({ "member": val(&m.value, m.binary), "score": m.score }),
            "stream" => {
                let fields: Map<String, Value> = m
                    .fields
                    .unwrap_or_default()
                    .into_iter()
                    .map(|(k, v)| {
                        let v = if key_masked(ctx.settings, &k) { json!("[masked]") } else { val(&v, false) };
                        (k, v)
                    })
                    .collect();
                json!({ "id": m.id, "fields": fields })
            }
            _ => val(&m.value, m.binary),
        };
        let sz = item.to_string().len() + 1;
        if bytes + sz > RESPONSE_MAX_BYTES {
            truncated = true;
            break;
        }
        bytes += sz;
        members.push(item);
    }
    out["members"] = Value::Array(members);
    out["truncated"] = json!(truncated);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{SavedConnection, SessionState};
    use crate::mcp::config::McpConnSettings;

    /// scheme://user:pass@host:port/db?authSource=x -> SavedConnection (test-only, local to this file).
    fn saved(engine: &str, url: &str) -> SavedConnection {
        let rest = url.split("://").nth(1).unwrap();
        let (auth, rest) = rest.split_once('@').unwrap_or(("", rest));
        let (hostport, tail) = rest.split_once('/').unwrap_or((rest, ""));
        let (db, query) = tail.split_once('?').unwrap_or((tail, ""));
        let (host, port) = hostport.split_once(':').unwrap_or((hostport, "0"));
        let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
        let src = query.split('&').find_map(|q| q.strip_prefix("authSource="));
        let mut cfg = json!({"host": host, "port": port.parse::<u16>().unwrap(), "user": user, "password": pass});
        if engine == "redis" {
            cfg["dbIndex"] = json!(db.parse::<u8>().unwrap_or(0));
        } else {
            cfg["database"] = json!(db);
            cfg["authSource"] = json!(src);
        }
        serde_json::from_value(json!({
            "id": "mcp-it", "name": "mcp-it", "engine": engine, "isFavorite": false, "accentColor": "#000",
            "config": cfg,
            "permissions": {"allowSelect": true, "allowInsert": false, "allowUpdate": false, "allowDelete": false, "allowDdl": false},
        }))
        .unwrap()
    }

    fn open(engine: &str, url: &str) -> (SessionState, SavedConnection) {
        let s = SessionState::new_readonly();
        let c = saved(engine, url);
        s.open(c.clone()).expect("open");
        (s, c)
    }

    fn settings() -> McpConnSettings {
        McpConnSettings { enabled: true, max_rows: 300, ..Default::default() }
    }

    #[test]
    fn dispatch_and_arg_errors() {
        assert!(int_arg(&json!({"limit": 301}), "limit", 1, 300).is_err());
        assert!(int_arg(&json!({"limit": "x"}), "limit", 1, 300).is_err());
        assert_eq!(int_arg(&json!({}), "limit", 1, 300).unwrap(), None);
        assert!(req_str(&json!({}), "key").is_err());
    }

    #[test]
    fn masking_helpers() {
        let c = settings();
        assert!(field_masked(&c, "d.c", "profile.api_key"));
        assert!(field_masked(&c, "d.c", "password_hash"));
        assert!(!field_masked(&c, "d.c", "name"));
        assert!(check_unmasked(&json!({"$and":[{"password":"x"}]}), &c, "d.c").is_err());
        assert!(check_unmasked(&json!({"name":{"$gt":1}}), &c, "d.c").is_ok());
        assert!(key_masked(&c, "user:password:1"));
    }

    fn mongo_url() -> Option<String> {
        std::env::var("REDBV_MONGO_URL").ok()
    }
    fn redis_url() -> Option<String> {
        std::env::var("REDBV_REDIS_URL").ok()
    }

    #[test]
    #[ignore = "live: needs REDBV_MONGO_URL (seeded app_demo)"]
    fn live_mongo() {
        let Some(url) = mongo_url() else { return };
        let (s, c) = open("mongodb", &url);
        let st = settings();
        let ctx = ToolCtx { sessions: &s, conn: &c, settings: &st };

        let t = call("list_tables", &json!({}), &ctx).unwrap();
        let tables = t["tables"].as_array().unwrap();
        assert!(!tables.is_empty(), "{t}");
        let first = format!("{}.{}", tables[0]["schema"].as_str().unwrap(), tables[0]["name"].as_str().unwrap());
        let d = call("describe_table", &json!({"table": first}), &ctx).unwrap();
        assert!(d["fields"].is_array());

        // find: limit 5 -> exactly 5 rows (collection has more than 5 docs)
        let big = tables
            .iter()
            .find_map(|t| {
                let q = format!("{}.{}", t["schema"].as_str()?, t["name"].as_str()?);
                let r = call("mongo_find", &json!({"collection": q, "limit": 5}), &ctx).ok()?;
                (r["truncated"] == json!(true)).then_some(q)
            })
            .expect("a seeded collection with more than 5 docs");
        let r = call("mongo_find", &json!({"collection": big, "limit": 5}), &ctx).unwrap();
        assert_eq!(r["rowCount"], 5);

        // hard cap: even a limit above 300 is refused, and 300 never returns more than 300
        assert!(call("mongo_find", &json!({"collection": big, "limit": 5000}), &ctx).is_err());
        let r = call("mongo_find", &json!({"collection": big, "limit": 300}), &ctx).unwrap();
        assert!(r["rowCount"].as_u64().unwrap() <= 300);
        let mut st2 = settings();
        st2.max_rows = 20;
        let ctx2 = ToolCtx { sessions: &s, conn: &c, settings: &st2 };
        let r = call("mongo_find", &json!({"collection": big, "limit": 300}), &ctx2).unwrap();
        assert!(r["rowCount"].as_u64().unwrap() <= 20);

        // guards
        assert!(call("mongo_find", &json!({"collection": big, "filter": {"$where": "1"}}), &ctx).is_err());
        assert!(call("mongo_find", &json!({"collection": "nope.nope"}), &ctx).is_err());
        let e = call("mongo_aggregate", &json!({"collection": big, "pipeline": [{"$match": {}}]}), &ctx).unwrap_err();
        assert!(e.contains("not enabled"), "{e}");

        let mut qs = settings();
        qs.allow_queries = true;
        qs.masked_columns.clear();
        let ctxq = ToolCtx { sessions: &s, conn: &c, settings: &qs };
        for bad in [json!([{"$out": "mcp_it_x"}]), json!([{"$merge": {"into": "mcp_it_x"}}]),
                    json!([{"$facet": {"a": [{"$out": "mcp_it_x"}]}}])] {
            assert!(call("mongo_aggregate", &json!({"collection": big, "pipeline": bad}), &ctxq).is_err());
        }
        let r = call("mongo_aggregate", &json!({"collection": big, "pipeline": [{"$match": {}}], "limit": 300}), &ctxq).unwrap();
        assert!(r["rowCount"].as_u64().unwrap() <= 300);
        let r = call("mongo_aggregate", &json!({"collection": big, "pipeline": [{"$match": {}}], "limit": 3}), &ctxq).unwrap();
        assert_eq!(r["rowCount"], 3);
        assert_eq!(r["truncated"], true);

        // schema-only connection sees no documents
        let mut sch = settings();
        sch.access = McpAccess::Schema;
        let ctxs = ToolCtx { sessions: &s, conn: &c, settings: &sch };
        assert!(call("mongo_find", &json!({"collection": big}), &ctxs).unwrap_err().contains("schema only"));
        assert!(call("describe_table", &json!({"table": big}), &ctxs).is_ok());

        // masks: password-ish fields never leak; filtering on them is refused
        let r = call("mongo_find", &json!({"collection": big, "limit": 50}), &ctx).unwrap();
        let text = r.to_string().to_lowercase();
        for f in r["maskedFields"].as_array().unwrap() {
            assert!(text.contains("[masked]"), "{f}");
        }
        assert!(call("mongo_find", &json!({"collection": big, "filter": {"password": "x"}}), &ctx).is_err());
    }

    #[test]
    #[ignore = "live: needs REDBV_REDIS_URL"]
    fn live_redis() {
        let Some(url) = redis_url() else { return };
        let (s, c) = open("redis", &url);
        let st = settings();
        let ctx = ToolCtx { sessions: &s, conn: &c, settings: &st };

        // seed through a plain client (test-only), keys redbv:it:mcp:* only
        let client = ::redis::Client::open(url.as_str()).unwrap();
        let mut w = client.get_connection().unwrap();
        let p = "redbv:it:mcp:";
        let _: () = ::redis::cmd("SET").arg(format!("{p}s")).arg("héllo".repeat(1000)).query(&mut w).unwrap();
        let _: () = ::redis::cmd("SET").arg(format!("{p}password")).arg("topsecret").query(&mut w).unwrap();
        let _: () = ::redis::cmd("SET").arg(format!("{p}bin")).arg(&[0xffu8, 0xfe, 0x00, 0x80][..]).query(&mut w).unwrap();
        for i in 0..400 {
            let _: () = ::redis::cmd("RPUSH").arg(format!("{p}list")).arg(i).query(&mut w).unwrap();
            let _: () = ::redis::cmd("SADD").arg(format!("{p}set")).arg(format!("m{i}")).query(&mut w).unwrap();
            let _: () = ::redis::cmd("HSET").arg(format!("{p}hash")).arg(format!("f{i}")).arg("v").query(&mut w).unwrap();
            let _: () = ::redis::cmd("ZADD").arg(format!("{p}z")).arg(i).arg(format!("z{i}")).query(&mut w).unwrap();
            let _: () = ::redis::cmd("XADD").arg(format!("{p}x")).arg("*").arg("a").arg(i).query(&mut w).unwrap();
        }
        let _: () = ::redis::cmd("HSET").arg(format!("{p}hash")).arg("password").arg("pw").query(&mut w).unwrap();

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let r = call("redis_scan_keys", &json!({"pattern": "redbv:it:mcp:*", "limit": 5}), &ctx).unwrap();
            assert!(r["keys"].as_array().unwrap().len() <= 5, "{r}");
            assert_eq!(r["truncated"], true);
            let r = call("redis_scan_keys", &json!({"pattern": "redbv:it:mcp:*", "limit": 300}), &ctx).unwrap();
            assert!(r["keys"].as_array().unwrap().len() <= 300);
            assert!(call("redis_scan_keys", &json!({"limit": 301}), &ctx).is_err());

            for (k, kind, field) in [("list", "list", ""), ("set", "set", ""), ("hash", "hash", "field"),
                                     ("z", "zset", "member"), ("x", "stream", "id")] {
                let r = call("redis_read_key", &json!({"key": format!("{p}{k}"), "limit": 300}), &ctx).unwrap();
                assert_eq!(r["type"], kind, "{r}");
                assert_eq!(r["length"].as_i64().unwrap() >= 400, true);
                assert_eq!(r["members"].as_array().unwrap().len(), 300, "{kind}");
                assert_eq!(r["truncated"], true, "{kind}");
                let _ = field;
                let r = call("redis_read_key", &json!({"key": format!("{p}{k}"), "limit": 7}), &ctx).unwrap();
                assert_eq!(r["members"].as_array().unwrap().len(), 7, "{kind}");
            }
            let r = call("redis_read_key", &json!({"key": format!("{p}s")}), &ctx).unwrap();
            assert_eq!(r["truncated"], true);
            assert!(r["value"].as_str().unwrap().chars().count() <= 2_000 + 20);
            let r = call("redis_read_key", &json!({"key": format!("{p}password")}), &ctx).unwrap();
            assert_eq!(r["masked"], true);
            assert!(r.get("value").is_none() && !r.to_string().contains("topsecret"));
            let r = call("redis_read_key", &json!({"key": format!("{p}bin")}), &ctx).unwrap();
            assert_eq!(r["binary"], true);
            assert!(r.get("value").is_none());
            let r = call("redis_read_key", &json!({"key": format!("{p}hash"), "limit": 300}), &ctx).unwrap();
            let _ = r;
            assert!(call("redis_read_key", &json!({"key": format!("{p}missing")}), &ctx).is_err());
            assert!(call("list_tables", &json!({}), &ctx).unwrap_err().contains("redis_scan_keys"));
            // write-ish things have no path: unknown tools are refused
            assert!(call("redis_del", &json!({"key": format!("{p}s")}), &ctx).is_err());
            // key list unaffected by reads
            let r = ::redis::cmd("EXISTS").arg(format!("{p}s")).query::<i64>(&mut w).unwrap();
            assert_eq!(r, 1);
        }));
        let keys: Vec<String> = ::redis::cmd("KEYS").arg("redbv:it:mcp:*").query(&mut w).unwrap_or_default();
        for k in keys {
            let _: i64 = ::redis::cmd("DEL").arg(k).query(&mut w).unwrap_or(0);
        }
        if let Err(e) = result {
            std::panic::resume_unwind(e);
        }
    }
}

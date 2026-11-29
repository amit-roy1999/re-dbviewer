//! MongoDB engine: connection, Extended JSON conversion, and the operations behind `mongo_*`.
//!
//! Documents cross the IPC boundary as Relaxed Extended JSON (`{"$oid": …}`, `{"$date": …}`),
//! and incoming JSON is parsed as Extended JSON so the UI can round-trip any BSON value.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use futures_util::TryStreamExt;
use mongodb::bson::{doc, spec::ElementType, Bson, Document};
use mongodb::options::{AggregateOptions, ClientOptions, CountOptions, FindOptions};
use mongodb::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::db::config::ConnectionConfig;
use crate::db::permissions::OpKind;
use crate::db::transfer::{parse_csv, rows_to_csv, EXPORT_ROW_CAP, IMPORT_BYTES_CAP};
use crate::db::types::QueryResult;

pub struct MongoConn {
    pub client: Client,
    pub default_db: String,
}

/// Max documents a single find / aggregate / console call returns to the UI.
pub const DOC_CAP: i64 = 5_000;
const IMPORT_BATCH: usize = 1_000;
const SEARCH_COLLS: usize = 20;
const SEARCH_DOCS: i64 = 5;

// ---------- connection ----------

fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Builds a `mongodb://` or `mongodb+srv://` URI from the saved form fields.
pub fn build_uri(cfg: &ConnectionConfig) -> String {
    let scheme = if cfg.srv { "mongodb+srv" } else { "mongodb" };
    let mut uri = format!("{scheme}://");
    let user = cfg.user.as_deref().unwrap_or("").trim();
    if !user.is_empty() {
        uri.push_str(&enc(user));
        let pw = cfg.password_or();
        if !pw.is_empty() {
            uri.push(':');
            uri.push_str(&enc(pw));
        }
        uri.push('@');
    }
    let host = cfg.host_or("localhost").trim();
    if cfg.srv || host.contains(',') || host.contains(':') {
        uri.push_str(host);
    } else {
        uri.push_str(&format!("{host}:{}", cfg.port.unwrap_or(27017)));
    }
    uri.push('/');
    if let Some(db) = cfg.database.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        uri.push_str(&enc(db));
    }
    let mut params: Vec<String> = Vec::new();
    if let Some(a) = cfg.auth_source_opt() {
        params.push(format!("authSource={}", enc(a)));
    }
    if let Some(r) = cfg.replica_set_opt() {
        params.push(format!("replicaSet={}", enc(r)));
    }
    if cfg.direct_connection && !cfg.srv {
        params.push("directConnection=true".into());
    }
    if cfg.ssl_enabled() || cfg.tls_allow_invalid {
        params.push("tls=true".into());
    }
    if let Some(ca) = cfg.ssl_ca_path() {
        params.push(format!("tlsCAFile={}", enc(ca)));
    }
    if let Some(cert) = cfg.ssl_cert_path() {
        params.push(format!("tlsCertificateKeyFile={}", enc(cert)));
    }
    if cfg.tls_allow_invalid {
        params.push("tlsAllowInvalidCertificates=true".into());
    }
    if !params.is_empty() {
        uri.push('?');
        uri.push_str(&params.join("&"));
    }
    uri
}

pub fn default_db(cfg: &ConnectionConfig) -> String {
    cfg.database
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .unwrap_or("test")
        .to_string()
}

pub async fn connect(cfg: &ConnectionConfig) -> Result<MongoConn, String> {
    let mut opts = ClientOptions::parse(build_uri(cfg))
        .await
        .map_err(|e| e.to_string())?;
    opts.app_name = Some("re-dbviewer".into());
    opts.connect_timeout.get_or_insert(Duration::from_secs(10));
    opts.server_selection_timeout
        .get_or_insert(Duration::from_secs(10));
    let client = Client::with_options(opts).map_err(|e| e.to_string())?;
    client
        .database("admin")
        .run_command(doc! { "ping": 1 })
        .await
        .map_err(|e| e.to_string())?;
    Ok(MongoConn {
        client,
        default_db: default_db(cfg),
    })
}

pub async fn test(cfg: &ConnectionConfig) -> Result<String, String> {
    let conn = connect(cfg).await?;
    let info = conn
        .client
        .database("admin")
        .run_command(doc! { "buildInfo": 1 })
        .await
        .map_err(|e| e.to_string())?;
    let v = info.get_str("version").unwrap_or("?");
    Ok(format!("ok (MongoDB {v})"))
}

pub async fn ping(client: &Client) -> Result<(), String> {
    client
        .database("admin")
        .run_command(doc! { "ping": 1 })
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

// ---------- Extended JSON ----------

pub fn to_json(b: Bson) -> Value {
    b.into_relaxed_extjson()
}

pub fn doc_to_json(d: Document) -> Value {
    Bson::Document(d).into_relaxed_extjson()
}

pub fn json_to_bson(v: Value) -> Result<Bson, String> {
    Bson::try_from(v).map_err(|e| format!("invalid Extended JSON: {e}"))
}

/// `null` / missing becomes an empty document.
pub fn json_to_doc(v: Option<&Value>) -> Result<Document, String> {
    match v {
        None | Some(Value::Null) => Ok(Document::new()),
        Some(v @ Value::Object(_)) => match json_to_bson(v.clone())? {
            Bson::Document(d) => Ok(d),
            other => Err(format!("expected a document, got {:?}", other.element_type())),
        },
        Some(_) => Err("expected a JSON object".into()),
    }
}

fn opt_doc(v: Option<&Value>) -> Result<Option<Document>, String> {
    let d = json_to_doc(v)?;
    Ok(if d.is_empty() { None } else { Some(d) })
}

pub fn json_to_pipeline(v: &Value) -> Result<Vec<Document>, String> {
    let Value::Array(stages) = v else {
        return Err("pipeline must be an array of stages".into());
    };
    stages.iter().map(|s| json_to_doc(Some(s))).collect()
}

fn max_time(ms: Option<u64>) -> Option<Duration> {
    ms.filter(|m| *m > 0).map(Duration::from_millis)
}

fn tag_bson(tag: &str) -> Bson {
    Bson::String(tag.to_string())
}

pub fn bson_type_name(b: &Bson) -> &'static str {
    match b.element_type() {
        ElementType::Double => "double",
        ElementType::String => "string",
        ElementType::EmbeddedDocument => "object",
        ElementType::Array => "array",
        ElementType::Binary => "binData",
        ElementType::Undefined => "undefined",
        ElementType::ObjectId => "objectId",
        ElementType::Boolean => "bool",
        ElementType::DateTime => "date",
        ElementType::Null => "null",
        ElementType::RegularExpression => "regex",
        ElementType::DbPointer => "dbPointer",
        ElementType::JavaScriptCode => "javascript",
        ElementType::Symbol => "symbol",
        ElementType::JavaScriptCodeWithScope => "javascriptWithScope",
        ElementType::Int32 => "int",
        ElementType::Timestamp => "timestamp",
        ElementType::Int64 => "long",
        ElementType::Decimal128 => "decimal",
        ElementType::MaxKey => "maxKey",
        ElementType::MinKey => "minKey",
    }
}

// ---------- permissions ----------

const READ_COMMANDS: &[&str] = &[
    "find", "count", "distinct", "listCollections", "listIndexes", "listDatabases", "dbStats",
    "collStats", "serverStatus", "buildInfo", "hello", "isMaster", "ismaster", "ping", "explain",
    "currentOp", "usersInfo", "rolesInfo", "replSetGetStatus", "getParameter", "hostInfo",
    "connectionStatus", "dataSize", "getLog", "top", "getCmdLineOpts", "validate",
];

fn pipeline_writes(pipeline: &[Document]) -> bool {
    pipeline
        .iter()
        .any(|s| s.contains_key("$out") || s.contains_key("$merge"))
}

/// Permission bucket for a `runCommand` document, keyed by its first field.
pub fn command_op_kind(cmd: &Document) -> OpKind {
    let Some(name) = cmd.keys().next() else {
        return OpKind::Read;
    };
    match name.as_str() {
        "insert" => OpKind::Insert,
        "update" | "findAndModify" | "findandmodify" => OpKind::Update,
        "delete" => OpKind::Delete,
        "aggregate" => {
            let writes = cmd
                .get_array("pipeline")
                .map(|p| {
                    p.iter()
                        .filter_map(Bson::as_document)
                        .any(|s| s.contains_key("$out") || s.contains_key("$merge"))
                })
                .unwrap_or(false);
            if writes {
                OpKind::Insert
            } else {
                OpKind::Read
            }
        }
        n if READ_COMMANDS.contains(&n) => OpKind::Read,
        _ => OpKind::Ddl,
    }
}

/// Permission bucket for a console request.
pub fn shell_op_kind(req: &ShellRequest) -> Result<OpKind, String> {
    Ok(match req.op.as_str() {
        "find" | "findOne" | "countDocuments" | "estimatedDocumentCount" | "distinct"
        | "getIndexes" | "getCollectionNames" | "stats" | "explain" => OpKind::Read,
        "aggregate" => {
            let p = req.args.first().map(json_to_pipeline).transpose()?.unwrap_or_default();
            if pipeline_writes(&p) {
                OpKind::Insert
            } else {
                OpKind::Read
            }
        }
        "insertOne" | "insertMany" => OpKind::Insert,
        "updateOne" | "updateMany" | "replaceOne" => OpKind::Update,
        "deleteOne" | "deleteMany" => OpKind::Delete,
        "createIndex" | "dropIndex" | "drop" | "createCollection" | "renameCollection" => {
            OpKind::Ddl
        }
        "runCommand" | "adminCommand" => {
            command_op_kind(&json_to_doc(req.args.first())?)
        }
        other => return Err(format!("unsupported operation: {other}")),
    })
}

// ---------- browse ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    pub name: String,
    pub size_on_disk: u64,
    pub empty: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionInfo {
    pub name: String,
    /// `collection`, `view`, or `timeseries`.
    pub kind: String,
    pub estimated_count: Option<u64>,
    /// Part of a GridFS bucket (`<bucket>.files` / `<bucket>.chunks`).
    pub gridfs: bool,
}

pub async fn list_databases(client: &Client, default_db: &str) -> Result<Vec<DatabaseInfo>, String> {
    match client.list_databases().authorized_databases(true).await {
        Ok(specs) => Ok(specs
            .into_iter()
            .map(|s| DatabaseInfo {
                name: s.name,
                size_on_disk: s.size_on_disk,
                empty: s.empty,
            })
            .collect()),
        // Users without listDatabases still see the database they connected to.
        Err(_) => Ok(vec![DatabaseInfo {
            name: default_db.to_string(),
            size_on_disk: 0,
            empty: false,
        }]),
    }
}

pub async fn list_collections(client: &Client, db: &str) -> Result<Vec<CollectionInfo>, String> {
    let database = client.database(db);
    let specs: Vec<_> = database
        .list_collections()
        .authorized_collections(true)
        .await
        .map_err(|e| e.to_string())?
        .try_collect()
        .await
        .map_err(|e| e.to_string())?;
    let with_counts = specs.len() <= 200;
    let mut out = Vec::with_capacity(specs.len());
    for s in specs {
        if s.name.starts_with("system.") {
            continue;
        }
        let kind = match s.collection_type {
            mongodb::results::CollectionType::View => "view",
            mongodb::results::CollectionType::Timeseries => "timeseries",
            _ => "collection",
        };
        let estimated_count = if with_counts && kind != "view" {
            database
                .collection::<Document>(&s.name)
                .estimated_document_count()
                .await
                .ok()
        } else {
            None
        };
        out.push(CollectionInfo {
            gridfs: s.name.ends_with(".files") || s.name.ends_with(".chunks"),
            name: s.name,
            kind: kind.into(),
            estimated_count,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

// ---------- documents ----------

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindRequest {
    pub db: String,
    pub coll: String,
    #[serde(default)]
    pub filter: Option<Value>,
    #[serde(default)]
    pub projection: Option<Value>,
    #[serde(default)]
    pub sort: Option<Value>,
    #[serde(default)]
    pub skip: Option<u64>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub max_time_ms: Option<u64>,
    /// Skip the (possibly slow) countDocuments for the pager.
    #[serde(default)]
    pub no_count: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocsResult {
    pub docs: Vec<Value>,
    pub total: Option<u64>,
    pub elapsed_ms: u64,
    /// Write summary, e.g. `{"insertedCount": 1}`.
    pub summary: Option<Value>,
}

fn clamp_limit(limit: Option<i64>, default: i64) -> i64 {
    limit.filter(|l| *l > 0).unwrap_or(default).min(DOC_CAP)
}

pub async fn find(client: &Client, req: FindRequest, tag: &str) -> Result<DocsResult, String> {
    let started = Instant::now();
    let coll = client.database(&req.db).collection::<Document>(&req.coll);
    let filter = json_to_doc(req.filter.as_ref())?;
    let mut opts = FindOptions::default();
    opts.projection = opt_doc(req.projection.as_ref())?;
    opts.sort = opt_doc(req.sort.as_ref())?;
    opts.skip = req.skip;
    opts.limit = Some(clamp_limit(req.limit, 50));
    opts.max_time = max_time(req.max_time_ms);
    opts.comment = Some(tag_bson(tag));
    let cursor = coll
        .find(filter.clone())
        .with_options(opts)
        .await
        .map_err(|e| e.to_string())?;
    let docs: Vec<Document> = cursor.try_collect().await.map_err(|e| e.to_string())?;
    let total = if req.no_count {
        None
    } else if filter.is_empty() {
        coll.estimated_document_count().await.ok()
    } else {
        let mut opts = CountOptions::default();
        opts.max_time = max_time(req.max_time_ms);
        opts.comment = Some(tag_bson(tag));
        coll.count_documents(filter).with_options(opts).await.ok()
    };
    Ok(DocsResult {
        docs: docs.into_iter().map(doc_to_json).collect(),
        total,
        elapsed_ms: started.elapsed().as_millis() as u64,
        summary: None,
    })
}

pub async fn insert(client: &Client, db: &str, coll: &str, docs: Vec<Value>) -> Result<Value, String> {
    if docs.is_empty() {
        return Err("nothing to insert".into());
    }
    let docs = docs
        .iter()
        .map(|d| json_to_doc(Some(d)))
        .collect::<Result<Vec<_>, _>>()?;
    let res = client
        .database(db)
        .collection::<Document>(coll)
        .insert_many(docs)
        .await
        .map_err(|e| e.to_string())?;
    let mut ids: Vec<(usize, Bson)> = res.inserted_ids.into_iter().collect();
    ids.sort_by_key(|(i, _)| *i);
    Ok(json!({
        "insertedCount": ids.len(),
        "insertedIds": ids.into_iter().map(|(_, id)| to_json(id)).collect::<Vec<_>>(),
    }))
}

/// Replaces the document whose `_id` matches `doc._id`.
pub async fn replace_by_id(client: &Client, db: &str, coll: &str, doc: Value) -> Result<Value, String> {
    let d = json_to_doc(Some(&doc))?;
    let id = d.get("_id").cloned().ok_or("document has no _id")?;
    let res = client
        .database(db)
        .collection::<Document>(coll)
        .replace_one(doc! { "_id": id }, d)
        .await
        .map_err(|e| e.to_string())?;
    if res.matched_count == 0 {
        return Err("no document with that _id (it may have been deleted)".into());
    }
    Ok(json!({ "matchedCount": res.matched_count, "modifiedCount": res.modified_count }))
}

pub async fn delete_by_ids(client: &Client, db: &str, coll: &str, ids: Vec<Value>) -> Result<Value, String> {
    if ids.is_empty() {
        return Err("no _id values given".into());
    }
    let ids = ids
        .into_iter()
        .map(json_to_bson)
        .collect::<Result<Vec<_>, _>>()?;
    let res = client
        .database(db)
        .collection::<Document>(coll)
        .delete_many(doc! { "_id": { "$in": ids } })
        .await
        .map_err(|e| e.to_string())?;
    Ok(json!({ "deletedCount": res.deleted_count }))
}

pub async fn count(client: &Client, db: &str, coll: &str, filter: Option<Value>) -> Result<u64, String> {
    let filter = json_to_doc(filter.as_ref())?;
    let c = client.database(db).collection::<Document>(coll);
    if filter.is_empty() {
        c.estimated_document_count().await
    } else {
        c.count_documents(filter).await
    }
    .map_err(|e| e.to_string())
}

// ---------- aggregate / explain ----------

pub async fn aggregate(
    client: &Client,
    db: &str,
    coll: &str,
    pipeline: Vec<Document>,
    limit: Option<i64>,
    max_time_ms: Option<u64>,
    tag: &str,
) -> Result<DocsResult, String> {
    let started = Instant::now();
    let mut pipeline = pipeline;
    let cap = clamp_limit(limit, 100);
    let mut agg_opts = AggregateOptions::default();
    agg_opts.allow_disk_use = Some(true);
    agg_opts.max_time = max_time(max_time_ms);
    agg_opts.comment = Some(tag_bson(tag));
    if !pipeline_writes(&pipeline) {
        pipeline.push(doc! { "$limit": cap });
    }
    let cursor = client
        .database(db)
        .collection::<Document>(coll)
        .aggregate(pipeline)
        .with_options(agg_opts)
        .await
        .map_err(|e| e.to_string())?;
    let docs: Vec<Document> = cursor.try_collect().await.map_err(|e| e.to_string())?;
    Ok(DocsResult {
        docs: docs.into_iter().map(doc_to_json).collect(),
        total: None,
        elapsed_ms: started.elapsed().as_millis() as u64,
        summary: None,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainRequest {
    pub db: String,
    pub coll: String,
    /// `find` or `aggregate`.
    pub kind: String,
    #[serde(default)]
    pub filter: Option<Value>,
    #[serde(default)]
    pub projection: Option<Value>,
    #[serde(default)]
    pub sort: Option<Value>,
    #[serde(default)]
    pub pipeline: Option<Value>,
}

pub async fn explain(client: &Client, req: ExplainRequest) -> Result<Value, String> {
    let inner = match req.kind.as_str() {
        "find" => {
            let mut d = doc! { "find": &req.coll, "filter": json_to_doc(req.filter.as_ref())? };
            if let Some(p) = opt_doc(req.projection.as_ref())? {
                d.insert("projection", p);
            }
            if let Some(s) = opt_doc(req.sort.as_ref())? {
                d.insert("sort", s);
            }
            d
        }
        "aggregate" => {
            let p = req
                .pipeline
                .as_ref()
                .map(json_to_pipeline)
                .transpose()?
                .unwrap_or_default();
            doc! { "aggregate": &req.coll, "pipeline": p, "cursor": {} }
        }
        other => return Err(format!("cannot explain {other}")),
    };
    let res = client
        .database(&req.db)
        .run_command(doc! { "explain": inner, "verbosity": "executionStats" })
        .await
        .map_err(|e| e.to_string())?;
    Ok(doc_to_json(res))
}

// ---------- console ----------

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellRequest {
    pub db: String,
    pub op: String,
    #[serde(default)]
    pub coll: Option<String>,
    #[serde(default)]
    pub args: Vec<Value>,
    #[serde(default)]
    pub sort: Option<Value>,
    #[serde(default)]
    pub projection: Option<Value>,
    #[serde(default)]
    pub skip: Option<u64>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub max_time_ms: Option<u64>,
}

fn summary(v: Value) -> DocsResult {
    DocsResult {
        summary: Some(v),
        ..Default::default()
    }
}

pub async fn run_shell(client: &Client, req: ShellRequest, tag: &str) -> Result<DocsResult, String> {
    let started = Instant::now();
    let database = client.database(&req.db);
    let arg = |i: usize| req.args.get(i);
    let need_coll = || {
        req.coll
            .clone()
            .ok_or_else(|| format!("{} needs a collection (db.<name>.{}(…))", req.op, req.op))
    };
    let mut out = match req.op.as_str() {
        "find" | "findOne" => {
            let one = req.op == "findOne";
            let mut r = find(
                client,
                FindRequest {
                    db: req.db.clone(),
                    coll: need_coll()?,
                    filter: arg(0).cloned(),
                    projection: req.projection.clone().or_else(|| arg(1).cloned()),
                    sort: req.sort.clone(),
                    skip: req.skip,
                    limit: if one { Some(1) } else { req.limit.or(Some(100)) },
                    max_time_ms: req.max_time_ms,
                    no_count: one,
                },
                tag,
            )
            .await?;
            if one {
                r.total = Some(r.docs.len() as u64);
            }
            r
        }
        "aggregate" => {
            let p = arg(0).map(json_to_pipeline).transpose()?.unwrap_or_default();
            aggregate(client, &req.db, &need_coll()?, p, req.limit, req.max_time_ms, tag).await?
        }
        "countDocuments" | "estimatedDocumentCount" => {
            let n = count(client, &req.db, &need_coll()?, arg(0).cloned()).await?;
            summary(json!({ "count": n }))
        }
        "distinct" => {
            let field = arg(0).and_then(Value::as_str).ok_or("distinct needs a field name")?;
            let vals = database
                .collection::<Document>(&need_coll()?)
                .distinct(field, json_to_doc(arg(1))?)
                .comment(tag_bson(tag))
                .await
                .map_err(|e| e.to_string())?;
            DocsResult {
                docs: vals.into_iter().map(|v| json!({ "value": to_json(v) })).collect(),
                ..Default::default()
            }
        }
        "insertOne" => {
            let d = arg(0).cloned().ok_or("insertOne needs a document")?;
            summary(insert(client, &req.db, &need_coll()?, vec![d]).await?)
        }
        "insertMany" => {
            let Some(Value::Array(docs)) = arg(0) else {
                return Err("insertMany needs an array of documents".into());
            };
            summary(insert(client, &req.db, &need_coll()?, docs.clone()).await?)
        }
        "updateOne" | "updateMany" | "replaceOne" => {
            let c = database.collection::<Document>(&need_coll()?);
            let filter = json_to_doc(arg(0))?;
            let res = match req.op.as_str() {
                "replaceOne" => c.replace_one(filter, json_to_doc(arg(1))?).await,
                op => {
                    let update = match arg(1) {
                        Some(v @ Value::Array(_)) => {
                            mongodb::options::UpdateModifications::Pipeline(json_to_pipeline(v)?)
                        }
                        v => mongodb::options::UpdateModifications::Document(json_to_doc(v)?),
                    };
                    if op == "updateOne" {
                        c.update_one(filter, update).await
                    } else {
                        c.update_many(filter, update).await
                    }
                }
            }
            .map_err(|e| e.to_string())?;
            summary(json!({
                "matchedCount": res.matched_count,
                "modifiedCount": res.modified_count,
                "upsertedId": res.upserted_id.map(to_json),
            }))
        }
        "deleteOne" | "deleteMany" => {
            let c = database.collection::<Document>(&need_coll()?);
            let filter = json_to_doc(arg(0))?;
            let res = if req.op == "deleteOne" {
                c.delete_one(filter).await
            } else {
                c.delete_many(filter).await
            }
            .map_err(|e| e.to_string())?;
            summary(json!({ "deletedCount": res.deleted_count }))
        }
        "getIndexes" => DocsResult {
            docs: list_indexes(client, &req.db, &need_coll()?).await?,
            ..Default::default()
        },
        "createIndex" => {
            let keys = arg(0).cloned().ok_or("createIndex needs a key document")?;
            let opts: IndexSpec = match arg(1) {
                Some(o) => serde_json::from_value(o.clone()).map_err(|e| e.to_string())?,
                None => IndexSpec::default(),
            };
            let name = create_index(client, &req.db, &need_coll()?, IndexSpec { keys, ..opts }).await?;
            summary(json!({ "createdIndex": name }))
        }
        "dropIndex" => {
            let name = arg(0).and_then(Value::as_str).ok_or("dropIndex needs an index name")?;
            drop_index(client, &req.db, &need_coll()?, name).await?;
            summary(json!({ "ok": 1 }))
        }
        "drop" => {
            drop_collection(client, &req.db, &need_coll()?).await?;
            summary(json!({ "ok": 1 }))
        }
        "stats" => summary(coll_stats(client, &req.db, &need_coll()?).await?),
        "createCollection" => {
            let name = arg(0).and_then(Value::as_str).ok_or("createCollection needs a name")?;
            create_collection(client, &req.db, name, None).await?;
            summary(json!({ "ok": 1 }))
        }
        "getCollectionNames" => DocsResult {
            docs: list_collections(client, &req.db)
                .await?
                .into_iter()
                .map(|c| json!({ "name": c.name, "type": c.kind }))
                .collect(),
            ..Default::default()
        },
        "runCommand" | "adminCommand" => {
            let target = if req.op == "adminCommand" { "admin" } else { req.db.as_str() };
            summary(run_command(client, target, json_to_doc(arg(0))?).await?)
        }
        other => return Err(format!("unsupported operation: {other}")),
    };
    out.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(out)
}

pub async fn run_command(client: &Client, db: &str, cmd: Document) -> Result<Value, String> {
    if cmd.is_empty() {
        return Err("empty command".into());
    }
    client
        .database(db)
        .run_command(cmd)
        .await
        .map(doc_to_json)
        .map_err(|e| e.to_string())
}

// ---------- schema sample ----------

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FieldStat {
    pub path: String,
    /// Fraction of sampled documents that contain the field (0..1).
    pub presence: f64,
    /// Type name to fraction of occurrences (0..1).
    pub types: BTreeMap<String, f64>,
}

#[derive(Default)]
struct FieldAcc {
    docs: u64,
    total: u64,
    types: BTreeMap<String, u64>,
}

fn walk(prefix: &str, d: &Document, acc: &mut BTreeMap<String, FieldAcc>, seen: &mut Vec<String>, depth: u8) {
    for (k, v) in d {
        let path = if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") };
        record(&path, v, acc, seen, depth);
    }
}

fn record(path: &str, v: &Bson, acc: &mut BTreeMap<String, FieldAcc>, seen: &mut Vec<String>, depth: u8) {
    let e = acc.entry(path.to_string()).or_default();
    if !seen.iter().any(|s| s == path) {
        e.docs += 1;
        seen.push(path.to_string());
    }
    e.total += 1;
    *e.types.entry(bson_type_name(v).into()).or_default() += 1;
    if depth >= 8 {
        return;
    }
    match v {
        Bson::Document(sub) => walk(path, sub, acc, seen, depth + 1),
        Bson::Array(items) => {
            for item in items.iter().take(50) {
                if let Bson::Document(sub) = item {
                    walk(path, sub, acc, seen, depth + 1);
                }
            }
        }
        _ => {}
    }
}

/// Field paths with presence and type mix, Compass-style. Array element documents are
/// folded into the array's path (`items.sku`).
pub fn analyze_schema(docs: &[Document]) -> Vec<FieldStat> {
    let mut acc: BTreeMap<String, FieldAcc> = BTreeMap::new();
    for d in docs {
        let mut seen = Vec::new();
        walk("", d, &mut acc, &mut seen, 0);
    }
    let n = docs.len().max(1) as f64;
    acc.into_iter()
        .map(|(path, a)| FieldStat {
            path,
            presence: a.docs as f64 / n,
            types: a
                .types
                .into_iter()
                .map(|(t, c)| (t, c as f64 / a.total.max(1) as f64))
                .collect(),
        })
        .collect()
}

pub async fn sample_schema(client: &Client, db: &str, coll: &str, sample: i64) -> Result<Value, String> {
    let size = sample.clamp(1, 10_000);
    let docs: Vec<Document> = client
        .database(db)
        .collection::<Document>(coll)
        .aggregate(vec![doc! { "$sample": { "size": size } }])
        .await
        .map_err(|e| e.to_string())?
        .try_collect()
        .await
        .map_err(|e| e.to_string())?;
    Ok(json!({ "sampled": docs.len(), "fields": analyze_schema(&docs) }))
}

// ---------- indexes / validation / DDL ----------

pub async fn list_indexes(client: &Client, db: &str, coll: &str) -> Result<Vec<Value>, String> {
    let res = client
        .database(db)
        .run_command(doc! { "listIndexes": coll })
        .await
        .map_err(|e| e.to_string())?;
    let batch = res
        .get_document("cursor")
        .and_then(|c| c.get_array("firstBatch"))
        .map_err(|e| e.to_string())?;
    Ok(batch.iter().cloned().map(to_json).collect())
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexSpec {
    #[serde(default)]
    pub keys: Value,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub unique: bool,
    #[serde(default)]
    pub sparse: bool,
    #[serde(default, alias = "expireAfterSeconds")]
    pub ttl_seconds: Option<i64>,
}

/// Default index name, matching the server's `field_1_other_-1` convention.
pub fn index_name(keys: &Document) -> String {
    keys.iter()
        .map(|(k, v)| {
            let dir = match v {
                Bson::String(s) => s.clone(),
                Bson::Int32(i) => i.to_string(),
                Bson::Int64(i) => i.to_string(),
                Bson::Double(f) => (*f as i64).to_string(),
                other => format!("{other}"),
            };
            format!("{k}_{dir}")
        })
        .collect::<Vec<_>>()
        .join("_")
}

pub async fn create_index(client: &Client, db: &str, coll: &str, spec: IndexSpec) -> Result<String, String> {
    let keys = json_to_doc(Some(&spec.keys))?;
    if keys.is_empty() {
        return Err("index needs at least one key".into());
    }
    let name = spec
        .name
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| index_name(&keys));
    let mut index = doc! { "key": keys, "name": &name };
    if spec.unique {
        index.insert("unique", true);
    }
    if spec.sparse {
        index.insert("sparse", true);
    }
    if let Some(ttl) = spec.ttl_seconds {
        index.insert("expireAfterSeconds", ttl);
    }
    client
        .database(db)
        .run_command(doc! { "createIndexes": coll, "indexes": [index] })
        .await
        .map_err(|e| e.to_string())?;
    Ok(name)
}

pub async fn drop_index(client: &Client, db: &str, coll: &str, name: &str) -> Result<(), String> {
    if name == "_id_" {
        return Err("the _id index cannot be dropped".into());
    }
    client
        .database(db)
        .run_command(doc! { "dropIndexes": coll, "index": name })
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub async fn get_validator(client: &Client, db: &str, coll: &str) -> Result<Value, String> {
    let res = client
        .database(db)
        .run_command(doc! { "listCollections": 1, "filter": { "name": coll } })
        .await
        .map_err(|e| e.to_string())?;
    let opts = res
        .get_document("cursor")
        .and_then(|c| c.get_array("firstBatch"))
        .ok()
        .and_then(|b| b.first())
        .and_then(Bson::as_document)
        .and_then(|d| d.get_document("options").ok())
        .cloned()
        .unwrap_or_default();
    Ok(json!({
        "validator": opts.get("validator").cloned().map(to_json).unwrap_or(json!({})),
        "validationLevel": opts.get_str("validationLevel").unwrap_or("strict"),
        "validationAction": opts.get_str("validationAction").unwrap_or("error"),
    }))
}

pub async fn set_validator(
    client: &Client,
    db: &str,
    coll: &str,
    validator: Value,
    level: &str,
    action: &str,
) -> Result<(), String> {
    if !["off", "strict", "moderate"].contains(&level) {
        return Err(format!("invalid validationLevel: {level}"));
    }
    if !["error", "warn"].contains(&action) {
        return Err(format!("invalid validationAction: {action}"));
    }
    client
        .database(db)
        .run_command(doc! {
            "collMod": coll,
            "validator": json_to_doc(Some(&validator))?,
            "validationLevel": level,
            "validationAction": action,
        })
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Options for `create_collection` (plan 12 §3.3). `None` = plain collection.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum CreateCollectionOptions {
    #[serde(rename_all = "camelCase")]
    Capped { size_bytes: u64, max_docs: Option<u64> },
    #[serde(rename_all = "camelCase")]
    Timeseries {
        time_field: String,
        meta_field: Option<String>,
        granularity: Option<String>,
        expire_after_seconds: Option<u64>,
    },
}

fn check_field(label: &str, f: &str) -> Result<(), String> {
    if f.trim().is_empty() || f.contains('$') || f.contains('\0') {
        return Err(format!("{label} must be a non-empty field name without '$'"));
    }
    Ok(())
}

impl CreateCollectionOptions {
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Self::Capped { size_bytes, max_docs } => {
                if *size_bytes < 4096 {
                    return Err("capped size must be at least 4096 bytes".into());
                }
                if *max_docs == Some(0) {
                    return Err("max documents must be positive".into());
                }
            }
            Self::Timeseries { time_field, meta_field, granularity, expire_after_seconds } => {
                check_field("timeField", time_field)?;
                if let Some(m) = meta_field {
                    check_field("metaField", m)?;
                    if m == time_field || m == "_id" {
                        return Err("metaField must differ from timeField and _id".into());
                    }
                }
                if let Some(g) = granularity {
                    if !["seconds", "minutes", "hours"].contains(&g.as_str()) {
                        return Err("granularity must be seconds, minutes or hours".into());
                    }
                }
                if *expire_after_seconds == Some(0) {
                    return Err("expireAfterSeconds must be positive".into());
                }
            }
        }
        Ok(())
    }
}

pub async fn create_collection(
    client: &Client,
    db: &str,
    name: &str,
    options: Option<&CreateCollectionOptions>,
) -> Result<(), String> {
    use mongodb::options::{TimeseriesGranularity, TimeseriesOptions};
    if name.trim().is_empty() {
        return Err("collection name is required".into());
    }
    let d = client.database(db);
    let act = d.create_collection(name.trim());
    let res = match options {
        None => act.await,
        Some(o) => {
            o.validate()?;
            match o {
                CreateCollectionOptions::Capped { size_bytes, max_docs } => {
                    let a = act.capped(true).size(*size_bytes);
                    match max_docs {
                        Some(m) => a.max(*m).await,
                        None => a.await,
                    }
                }
                CreateCollectionOptions::Timeseries { time_field, meta_field, granularity, expire_after_seconds } => {
                    let g = granularity.as_deref().map(|g| match g {
                        "minutes" => TimeseriesGranularity::Minutes,
                        "hours" => TimeseriesGranularity::Hours,
                        _ => TimeseriesGranularity::Seconds,
                    });
                    let ts = TimeseriesOptions::builder()
                        .time_field(time_field.clone())
                        .meta_field(meta_field.clone())
                        .granularity(g)
                        .build();
                    let a = act.timeseries(ts);
                    match expire_after_seconds {
                        Some(e) => a.expire_after_seconds(Duration::from_secs(*e)).await,
                        None => a.await,
                    }
                }
            }
        }
    };
    res.map_err(|e| e.to_string())
}

pub async fn drop_collection(client: &Client, db: &str, coll: &str) -> Result<(), String> {
    client
        .database(db)
        .collection::<Document>(coll)
        .drop()
        .await
        .map_err(|e| e.to_string())
}

pub async fn rename_collection(client: &Client, db: &str, from: &str, to: &str) -> Result<(), String> {
    if to.trim().is_empty() {
        return Err("new name is required".into());
    }
    client
        .database("admin")
        .run_command(doc! {
            "renameCollection": format!("{db}.{from}"),
            "to": format!("{db}.{}", to.trim()),
        })
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub async fn drop_database(client: &Client, db: &str) -> Result<(), String> {
    if ["admin", "local", "config"].contains(&db) {
        return Err(format!("refusing to drop the {db} system database"));
    }
    client.database(db).drop().await.map_err(|e| e.to_string())
}

// ---------- import / export ----------

fn docs_to_table(docs: &[Value]) -> QueryResult {
    let mut columns: Vec<String> = Vec::new();
    for d in docs {
        if let Value::Object(m) = d {
            for k in m.keys() {
                if !columns.contains(k) {
                    columns.push(k.clone());
                }
            }
        }
    }
    let rows = docs
        .iter()
        .map(|d| {
            columns
                .iter()
                .map(|c| match d.get(c) {
                    None => Value::Null,
                    Some(Value::String(s)) => Value::String(s.clone()),
                    Some(v @ (Value::Number(_) | Value::Bool(_) | Value::Null)) => v.clone(),
                    Some(v) => Value::String(v.to_string()),
                })
                .collect()
        })
        .collect();
    QueryResult {
        columns,
        rows,
        rows_affected: None,
    }
}

pub fn format_export(docs: &[Value], format: &str) -> Result<String, String> {
    match format {
        "json" => serde_json::to_string_pretty(docs).map_err(|e| e.to_string()),
        "ndjson" => Ok(docs
            .iter()
            .map(|d| d.to_string())
            .collect::<Vec<_>>()
            .join("\n")),
        "csv" => Ok(rows_to_csv(&docs_to_table(docs))),
        other => Err(format!("unknown export format: {other}")),
    }
}

fn csv_cell(s: &str) -> Value {
    let t = s.trim();
    if t == "true" || t == "false" || t.starts_with('{') || t.starts_with('[') {
        if let Ok(v) = serde_json::from_str::<Value>(t) {
            return v;
        }
    }
    if let Ok(i) = t.parse::<i64>() {
        return json!(i);
    }
    if let Ok(f) = t.parse::<f64>() {
        if f.is_finite() && !t.is_empty() {
            return json!(f);
        }
    }
    Value::String(s.to_string())
}

/// Parses import text into Extended JSON documents.
pub fn parse_import(data: &str, format: &str) -> Result<Vec<Value>, String> {
    if data.len() > IMPORT_BYTES_CAP {
        return Err("import exceeds 50MB limit".into());
    }
    match format {
        "json" => match serde_json::from_str::<Value>(data).map_err(|e| e.to_string())? {
            Value::Array(items) => Ok(items),
            v @ Value::Object(_) => Ok(vec![v]),
            _ => Err("JSON import must be an array of documents or one document".into()),
        },
        "ndjson" => data
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .enumerate()
            .map(|(i, l)| serde_json::from_str(l).map_err(|e| format!("line {}: {e}", i + 1)))
            .collect(),
        "csv" => {
            let (header, rows) = parse_csv(data)?;
            Ok(rows
                .into_iter()
                .filter(|r| r.iter().any(Option::is_some))
                .map(|r| {
                    let mut m = serde_json::Map::new();
                    for (i, h) in header.iter().enumerate() {
                        if let Some(Some(cell)) = r.get(i) {
                            m.insert(h.clone(), csv_cell(cell));
                        }
                    }
                    Value::Object(m)
                })
                .collect())
        }
        other => Err(format!("unknown import format: {other}")),
    }
}

pub async fn export(
    client: &Client,
    db: &str,
    coll: &str,
    filter: Option<Value>,
    sort: Option<Value>,
    format: &str,
) -> Result<String, String> {
    let mut export_opts = FindOptions::default();
    export_opts.sort = opt_doc(sort.as_ref())?;
    export_opts.limit = Some(EXPORT_ROW_CAP as i64);
    let docs: Vec<Document> = client
        .database(db)
        .collection::<Document>(coll)
        .find(json_to_doc(filter.as_ref())?)
        .with_options(export_opts)
        .await
        .map_err(|e| e.to_string())?
        .try_collect()
        .await
        .map_err(|e| e.to_string())?;
    let docs: Vec<Value> = docs.into_iter().map(doc_to_json).collect();
    format_export(&docs, format)
}

pub async fn import(client: &Client, db: &str, coll: &str, docs: Vec<Value>, replace: bool) -> Result<u64, String> {
    let docs = docs
        .iter()
        .map(|d| json_to_doc(Some(d)))
        .collect::<Result<Vec<_>, _>>()?;
    let c = client.database(db).collection::<Document>(coll);
    if replace {
        c.delete_many(doc! {}).await.map_err(|e| e.to_string())?;
    }
    let mut inserted = 0u64;
    for chunk in docs.chunks(IMPORT_BATCH) {
        let res = c.insert_many(chunk).await.map_err(|e| e.to_string())?;
        inserted += res.inserted_ids.len() as u64;
    }
    Ok(inserted)
}

// ---------- admin ----------

pub async fn coll_stats(client: &Client, db: &str, coll: &str) -> Result<Value, String> {
    let database = client.database(db);
    match database.run_command(doc! { "collStats": coll }).await {
        Ok(d) => Ok(doc_to_json(d)),
        Err(_) => {
            let docs: Vec<Document> = database
                .collection::<Document>(coll)
                .aggregate(vec![doc! { "$collStats": { "storageStats": {} } }])
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            let storage = docs
                .into_iter()
                .next()
                .and_then(|d| d.get_document("storageStats").ok().cloned())
                .unwrap_or_default();
            Ok(doc_to_json(storage))
        }
    }
}

/// Kills operations tagged with `comment` (best-effort cancel).
pub async fn kill_tagged(client: &Client, comment: &str) -> Result<String, String> {
    let admin = client.database("admin");
    let res = admin
        .run_command(doc! { "currentOp": true, "command.comment": comment })
        .await
        .map_err(|e| e.to_string())?;
    let ops = res.get_array("inprog").map_err(|e| e.to_string())?;
    let mut killed = 0;
    for op in ops.iter().filter_map(Bson::as_document) {
        if let Some(id) = op.get("opid") {
            if admin
                .run_command(doc! { "killOp": 1, "op": id.clone() })
                .await
                .is_ok()
            {
                killed += 1;
            }
        }
    }
    Ok(if killed == 0 {
        "No running MongoDB operation to cancel".into()
    } else {
        format!("Sent killOp to {killed} MongoDB operation(s)")
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub db: String,
    pub coll: String,
    pub docs: Vec<Value>,
}

fn regex_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if "\\^$.|?*+()[]{}/".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn string_paths(docs: &[Document]) -> Vec<String> {
    analyze_schema(docs)
        .into_iter()
        .filter(|f| f.types.contains_key("string"))
        .map(|f| f.path)
        .take(40)
        .collect()
}

/// Case-insensitive substring search over string fields, capped like SQL Search Data.
pub async fn search(client: &Client, db: &str, term: &str) -> Result<Vec<SearchHit>, String> {
    let term = term.trim();
    if term.is_empty() {
        return Err("search term is required".into());
    }
    let pattern = regex_escape(term);
    let colls = list_collections(client, db).await?;
    let mut hits = Vec::new();
    for c in colls.into_iter().filter(|c| c.kind != "view" && !c.gridfs).take(SEARCH_COLLS) {
        let coll = client.database(db).collection::<Document>(&c.name);
        let sample: Vec<Document> = match coll.find(doc! {}).limit(50).await {
            Ok(cur) => cur.try_collect().await.unwrap_or_default(),
            Err(_) => continue,
        };
        let paths = string_paths(&sample);
        if paths.is_empty() {
            continue;
        }
        let or: Vec<Document> = paths
            .iter()
            .map(|p| doc! { p: { "$regex": &pattern, "$options": "i" } })
            .collect();
        let found: Vec<Document> = match coll
            .find(doc! { "$or": or })
            .limit(SEARCH_DOCS)
            .max_time(Duration::from_secs(5))
            .await
        {
            Ok(cur) => cur.try_collect().await.unwrap_or_default(),
            Err(_) => continue,
        };
        if !found.is_empty() {
            hits.push(SearchHit {
                db: db.to_string(),
                coll: c.name,
                docs: found.into_iter().map(doc_to_json).collect(),
            });
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use mongodb::bson::{oid::ObjectId, Binary, DateTime, Decimal128};

    #[test]
    fn uri_from_fields() {
        let cfg = ConnectionConfig {
            host: Some("db.local".into()),
            port: Some(27018),
            user: Some("app user".into()),
            password: Some("p@ss:w/rd".into()),
            database: Some("shop".into()),
            auth_source: Some("admin".into()),
            replica_set: Some("rs0".into()),
            direct_connection: true,
            ..Default::default()
        };
        assert_eq!(
            build_uri(&cfg),
            "mongodb://app%20user:p%40ss%3Aw%2Frd@db.local:27018/shop?authSource=admin&replicaSet=rs0&directConnection=true"
        );
    }

    #[test]
    fn uri_srv_tls() {
        let cfg = ConnectionConfig {
            host: Some("cluster0.abc.mongodb.net".into()),
            port: Some(27017),
            srv: true,
            ssl_mode: Some("require".into()),
            tls_allow_invalid: true,
            direct_connection: true,
            ..Default::default()
        };
        assert_eq!(
            build_uri(&cfg),
            "mongodb+srv://cluster0.abc.mongodb.net/?tls=true&tlsAllowInvalidCertificates=true"
        );
    }

    #[test]
    fn uri_defaults_and_seed_list() {
        assert_eq!(build_uri(&ConnectionConfig::default()), "mongodb://localhost:27017/");
        let cfg = ConnectionConfig {
            host: Some("a:1,b:2".into()),
            ..Default::default()
        };
        assert_eq!(build_uri(&cfg), "mongodb://a:1,b:2/");
        assert_eq!(default_db(&ConnectionConfig::default()), "test");
    }

    #[test]
    fn extjson_round_trip() {
        let oid = ObjectId::parse_str("65a1b2c3d4e5f60718293a4b").unwrap();
        let d = doc! {
            "_id": oid,
            "at": DateTime::from_millis(1_700_000_000_000),
            "price": Decimal128::from_bytes([1; 16]),
            "bin": Binary { subtype: mongodb::bson::spec::BinarySubtype::Generic, bytes: vec![1, 2, 3] },
            "n": 5_i32,
            "big": 9_000_000_000_i64,
            "nested": { "tags": ["a", "b"], "ok": true, "none": Bson::Null },
        };
        let j = doc_to_json(d.clone());
        assert_eq!(j["_id"], json!({ "$oid": "65a1b2c3d4e5f60718293a4b" }));
        assert!(j["at"]["$date"].is_string());
        assert!(j["price"]["$numberDecimal"].is_string());
        assert_eq!(j["n"], json!(5));
        assert_eq!(json_to_doc(Some(&j)).unwrap(), d);
    }

    #[test]
    fn json_to_doc_rejects_non_objects() {
        assert!(json_to_doc(None).unwrap().is_empty());
        assert!(json_to_doc(Some(&json!(null))).unwrap().is_empty());
        assert!(json_to_doc(Some(&json!([1]))).is_err());
        assert!(json_to_pipeline(&json!({})).is_err());
        assert_eq!(json_to_pipeline(&json!([{ "$match": {} }])).unwrap().len(), 1);
    }

    #[test]
    fn command_kinds() {
        assert_eq!(command_op_kind(&doc! { "ping": 1 }), OpKind::Read);
        assert_eq!(command_op_kind(&doc! { "dbStats": 1 }), OpKind::Read);
        assert_eq!(command_op_kind(&doc! { "insert": "x" }), OpKind::Insert);
        assert_eq!(command_op_kind(&doc! { "findAndModify": "x" }), OpKind::Update);
        assert_eq!(command_op_kind(&doc! { "delete": "x" }), OpKind::Delete);
        assert_eq!(command_op_kind(&doc! { "drop": "x" }), OpKind::Ddl);
        assert_eq!(command_op_kind(&doc! { "killOp": 1 }), OpKind::Ddl);
        assert_eq!(
            command_op_kind(&doc! { "aggregate": "x", "pipeline": [{ "$out": "y" }] }),
            OpKind::Insert
        );
        assert_eq!(
            command_op_kind(&doc! { "aggregate": "x", "pipeline": [{ "$match": {} }] }),
            OpKind::Read
        );
    }

    #[test]
    fn shell_kinds() {
        let req = |op: &str, args: Vec<Value>| ShellRequest {
            op: op.into(),
            args,
            ..Default::default()
        };
        assert_eq!(shell_op_kind(&req("find", vec![])).unwrap(), OpKind::Read);
        assert_eq!(shell_op_kind(&req("insertMany", vec![])).unwrap(), OpKind::Insert);
        assert_eq!(shell_op_kind(&req("updateMany", vec![])).unwrap(), OpKind::Update);
        assert_eq!(shell_op_kind(&req("deleteOne", vec![])).unwrap(), OpKind::Delete);
        assert_eq!(shell_op_kind(&req("dropIndex", vec![])).unwrap(), OpKind::Ddl);
        assert_eq!(
            shell_op_kind(&req("aggregate", vec![json!([{ "$merge": "y" }])])).unwrap(),
            OpKind::Insert
        );
        assert_eq!(
            shell_op_kind(&req("runCommand", vec![json!({ "drop": "x" })])).unwrap(),
            OpKind::Ddl
        );
        assert!(shell_op_kind(&req("eval", vec![])).is_err());
    }

    #[test]
    fn schema_analysis() {
        let docs = vec![
            doc! { "a": 1, "b": { "c": "x" }, "items": [{ "sku": "s1" }, { "sku": "s2" }] },
            doc! { "a": "two", "items": [] },
        ];
        let stats = analyze_schema(&docs);
        let get = |p: &str| stats.iter().find(|f| f.path == p).unwrap();
        assert_eq!(get("a").presence, 1.0);
        assert_eq!(get("a").types.get("int"), Some(&0.5));
        assert_eq!(get("a").types.get("string"), Some(&0.5));
        assert_eq!(get("b").presence, 0.5);
        assert_eq!(get("b.c").types.get("string"), Some(&1.0));
        assert_eq!(get("items.sku").presence, 0.5);
        assert_eq!(get("items").types.get("array"), Some(&1.0));
    }

    #[test]
    fn index_names() {
        assert_eq!(index_name(&doc! { "a": 1, "b": -1 }), "a_1_b_-1");
        assert_eq!(index_name(&doc! { "t": "text" }), "t_text");
    }

    #[test]
    fn export_formats_and_import_parse() {
        let docs = vec![
            json!({ "_id": 1, "name": "a", "tags": ["x"] }),
            json!({ "_id": 2, "extra": true }),
        ];
        let nd = format_export(&docs, "ndjson").unwrap();
        assert_eq!(parse_import(&nd, "ndjson").unwrap(), docs);
        let arr = format_export(&docs, "json").unwrap();
        assert_eq!(parse_import(&arr, "json").unwrap(), docs);
        let csv = format_export(&docs, "csv").unwrap();
        assert!(csv.starts_with("_id,name,tags,extra\n"));
        let back = parse_import(&csv, "csv").unwrap();
        assert_eq!(back[0], json!({ "_id": 1, "name": "a", "tags": ["x"] }));
        assert_eq!(back[1], json!({ "_id": 2, "extra": true }));
        assert!(format_export(&docs, "xml").is_err());
        assert!(parse_import("[1]", "json").is_ok());
        assert!(parse_import("3", "json").is_err());
    }

    #[test]
    fn regex_escaping() {
        assert_eq!(regex_escape("a.b*(c)"), "a\\.b\\*\\(c\\)");
    }
}

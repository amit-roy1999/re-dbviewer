use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::app_store::SavedConnection;
use super::config::ConnectionConfig;
#[cfg(feature = "engine-duckdb")]
use super::engines::duckdb as duck;
use super::engines::{clickhouse as ch, mongo, mssql, mysql, postgres, redis, sqlite};
use super::permissions::{assert_sql_allowed, Permissions};
use super::tunnel::{maybe_tunnel, Tunnel};
use super::transfer::{
    rows_to_csv, rows_to_inserts, split_sql_statements, synthesize_create,
    EXPORT_CHUNK, EXPORT_ROW_CAP, IMPORT_BYTES_CAP,
};
use super::stream::{self, StreamEvent, StreamSummary};
use super::types::{is_result_query, QueryResult, SchemaNode, TableDetails, TableFilter, TableSort};

enum LiveDb {
    Sqlite(rusqlite::Connection),
    #[cfg(feature = "engine-duckdb")]
    Duckdb(::duckdb::Connection),
    Postgres(tokio_postgres::Client),
    Mysql(mysql_async::Conn),
    Mssql(mssql::MssqlClient),
    Mongo(mongo::MongoConn),
    Redis(redis::RedisConn),
    ClickHouse(ch::ChConn),
}

const CHECK_SQL_MAX_CHARS: usize = 20_000;

/// A server-side syntax/semantic error found by `check_sql`; message may end in
/// ` (at character N)` (PostgreSQL) or ` (at offset N)` (SQLite).
#[derive(serde::Serialize)]
pub struct SqlCheck {
    pub message: String,
}

const NOT_SQL: &str = "this operation needs a SQL connection";

/// What a `mongo_*` command needs: a cheap client clone so the session lock is not held
/// across network calls.
pub struct MongoHandle {
    pub key: String,
    pub client: mongodb::Client,
    pub default_db: String,
    pub permissions: Permissions,
}

pub struct RedisHandle {
    pub conn: redis::RedisConn,
    pub permissions: Permissions,
}

struct OpenSession {
    connection: SavedConnection,
    // field order matters: db drops before the tunnel it rides on
    db: LiveDb,
    _tunnel: Option<Tunnel>,
}

/// How to interrupt a running statement without waiting on the session mutex.
enum CancelToken {
    Sqlite(rusqlite::InterruptHandle),
    #[cfg(feature = "engine-duckdb")]
    Duckdb(Arc<::duckdb::InterruptHandle>),
    /// Separate short-lived connection runs KILL / pg_cancel_backend / KILL session.
    Server {
        engine: String,
        backend_id: u32,
        config: ConnectionConfig,
    },
    /// MongoDB ops carry `comment: tag`; cancel finds them via currentOp and runs killOp.
    Mongo { client: mongodb::Client, tag: String },
    /// KILL QUERY WHERE query_id = … over HTTP.
    ClickHouse { conn: ch::ChConn, query_id: String },
}

/// Several open connections keyed by saved-connection id; one is "active" and is what
/// commands without an explicit `connection_id` operate on.
pub struct SessionState {
    sessions: Mutex<HashMap<String, Arc<Mutex<OpenSession>>>>,
    active: Mutex<Option<String>>,
    /// Per-connection cancel token while a query is in flight.
    running: Mutex<HashMap<String, CancelToken>>,
    /// MCP sessions (§3.9): permissions forced read-only on open, engines hardened.
    hardened: bool,
}

impl SessionState {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            active: Mutex::new(None),
            running: Mutex::new(HashMap::new()),
            hardened: false,
        }
    }

    /// MCP sessions: write permissions forced off on `open`, engines opened read-only / locked down.
    pub fn new_readonly() -> Self {
        Self { hardened: true, ..Self::new() }
    }

    /// Opens (or re-opens) a connection and makes it active.
    pub fn open(&self, mut connection: SavedConnection) -> Result<(), String> {
        if self.hardened {
            connection.permissions = Permissions {
                allow_select: connection.permissions.allow_select,
                allow_insert: false,
                allow_update: false,
                allow_delete: false,
                allow_ddl: false,
            };
        }
        // Cloud token is fetched for the real host, before the tunnel rewrites it.
        let authed = super::cloud_auth::resolve_auth(&connection.engine, &connection.config)?;
        let (cfg, tunnel) = maybe_tunnel(&connection.engine, &authed)?;
        // read-only = no write permission of any kind (DuckDB opens the file read-only)
        let p = &connection.permissions;
        let read_only = !(p.allow_insert || p.allow_update || p.allow_delete || p.allow_ddl);
        let db = open_engine(&connection.engine, &cfg, read_only, self.hardened)?;
        let id = connection.id.clone();
        let sess = Arc::new(Mutex::new(OpenSession {
            connection,
            db,
            _tunnel: tunnel,
        }));
        self.sessions
            .lock()
            .map_err(|e| e.to_string())?
            .insert(id.clone(), sess);
        *self.active.lock().map_err(|e| e.to_string())? = Some(id);
        Ok(())
    }

    /// Closes the given connection, or the active one when `id` is None.
    pub fn close_id(&self, id: Option<&str>) -> Result<(), String> {
        let target = match id {
            Some(i) => Some(i.to_string()),
            None => self.active.lock().map_err(|e| e.to_string())?.clone(),
        };
        let Some(target) = target else { return Ok(()) };
        let mut map = self.sessions.lock().map_err(|e| e.to_string())?;
        map.remove(&target);
        let mut active = self.active.lock().map_err(|e| e.to_string())?;
        if active.as_deref() == Some(target.as_str()) {
            *active = map.keys().next().cloned();
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn close(&self) -> Result<(), String> {
        self.close_id(None)
    }

    pub fn set_active(&self, id: &str) -> Result<(), String> {
        if !self
            .sessions
            .lock()
            .map_err(|e| e.to_string())?
            .contains_key(id)
        {
            return Err(format!("connection {id} is not open"));
        }
        *self.active.lock().map_err(|e| e.to_string())? = Some(id.to_string());
        Ok(())
    }

    pub fn open_ids(&self) -> Vec<String> {
        self.sessions
            .lock()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default()
    }

    fn resolve_key(&self, id: Option<&str>) -> Result<String, String> {
        match id {
            Some(i) => Ok(i.to_string()),
            None => self
                .active
                .lock()
                .map_err(|e| e.to_string())?
                .clone()
                .ok_or_else(|| "no connection open".to_string()),
        }
    }

    fn with_target<T>(
        &self,
        id: Option<&str>,
        f: impl FnOnce(&SavedConnection, &mut LiveDb) -> Result<T, String>,
    ) -> Result<T, String> {
        let key = self.resolve_key(id)?;
        let arc = self
            .sessions
            .lock()
            .map_err(|e| e.to_string())?
            .get(&key)
            .cloned()
            .ok_or_else(|| format!("connection {key} is not open"))?;
        let mut session = arc.lock().map_err(|e| e.to_string())?;
        let OpenSession { connection, db, .. } = &mut *session;
        f(connection, db)
    }

    /// Like `with_target`, but registers a cancel token for the duration of `f`.
    fn with_target_cancellable<T>(
        &self,
        id: Option<&str>,
        f: impl FnOnce(&SavedConnection, &mut LiveDb) -> Result<T, String>,
    ) -> Result<T, String> {
        let key = self.resolve_key(id)?;
        let arc = self
            .sessions
            .lock()
            .map_err(|e| e.to_string())?
            .get(&key)
            .cloned()
            .ok_or_else(|| format!("connection {key} is not open"))?;
        let mut session = arc.lock().map_err(|e| e.to_string())?;
        let OpenSession {
            connection, db, ..
        } = &mut *session;
        let token = begin_cancel_token(connection, db)?;
        {
            let mut running = self.running.lock().map_err(|e| e.to_string())?;
            running.insert(key.clone(), token);
        }
        let result = f(connection, db);
        {
            let mut running = self.running.lock().map_err(|e| e.to_string())?;
            running.remove(&key);
        }
        result
    }

    /// Like `with_target`, but returns `Ok(None)` instead of waiting when the session is busy.
    fn try_with_target<T>(
        &self,
        id: Option<&str>,
        f: impl FnOnce(&SavedConnection, &mut LiveDb) -> Result<T, String>,
    ) -> Result<Option<T>, String> {
        let key = self.resolve_key(id)?;
        let arc = self
            .sessions
            .lock()
            .map_err(|e| e.to_string())?
            .get(&key)
            .cloned()
            .ok_or_else(|| format!("connection {key} is not open"))?;
        let mut session = match arc.try_lock() {
            Ok(s) => s,
            Err(std::sync::TryLockError::WouldBlock) => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let OpenSession { connection, db, .. } = &mut *session;
        f(connection, db).map(Some)
    }

    fn with_mut<T>(
        &self,
        f: impl FnOnce(&SavedConnection, &mut LiveDb) -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_target(None, f)
    }

    pub fn list_schema_on(&self, id: Option<&str>) -> Result<Vec<SchemaNode>, String> {
        self.with_target(id, |_, db| match db {
            #[cfg(feature = "engine-duckdb")]
            LiveDb::Duckdb(c) => duck::list_schema(c),
            LiveDb::Sqlite(c) => sqlite::list_schema(c),
            LiveDb::Postgres(c) => block_on(postgres::list_schema(c)),
            LiveDb::Mysql(c) => block_on(mysql::list_schema(c)),
            LiveDb::Mssql(c) => block_on(mssql::list_schema(c)),
            LiveDb::ClickHouse(c) => block_on(ch::list_schema(c)),
            LiveDb::Mongo(_) | LiveDb::Redis(_) => Err(NOT_SQL.into()),
        })
    }

    pub fn describe_table_on(&self, id: Option<&str>, table: &str) -> Result<TableDetails, String> {
        self.with_target(id, |conn, db| {
            assert_sql_allowed(&conn.permissions, "SELECT 1")?;
            describe_table_inner(db, table)
        })
    }

    pub fn preview_table(
        &self,
        table: &str,
        limit: u32,
        offset: u32,
        filters: &[TableFilter],
        sort: Option<&TableSort>,
    ) -> Result<QueryResult, String> {
        self.with_mut(|conn, db| {
            assert_sql_allowed(&conn.permissions, "SELECT 1")?;
            preview_table_inner(db, table, limit, offset, filters, sort)
        })
    }

    /// `preview_table` for an explicit connection id (MCP never relies on the active session).
    pub fn preview_table_on(
        &self,
        id: &str,
        table: &str,
        limit: u32,
        offset: u32,
        filters: &[TableFilter],
        sort: Option<&TableSort>,
    ) -> Result<QueryResult, String> {
        self.with_target(Some(id), |conn, db| {
            assert_sql_allowed(&conn.permissions, "SELECT 1")?;
            preview_table_inner(db, table, limit, offset, filters, sort)
        })
    }

    /// One read statement for MCP: read-only transaction (PG/MySQL/MariaDB/MSSQL, always rolled
    /// back), server-side statement timeout, rows read through a `Sink` that stops at `max_rows`
    /// (pass limit+1 to detect truncation), and a watchdog that cancels after `timeout`.
    /// Errs unless `self` was built with `new_readonly()`.
    pub fn run_readonly_capped_on(
        &self,
        id: &str,
        sql: &str,
        max_rows: u64,
        timeout: std::time::Duration,
    ) -> Result<QueryResult, String> {
        if !self.hardened {
            return Err("run_readonly_capped_on needs a read-only session".into());
        }
        let sql = sql.trim();
        if sql.is_empty() {
            return Err("empty SQL".into());
        }
        let fired = std::sync::atomic::AtomicBool::new(false);
        let secs = timeout.as_secs().max(1);
        let res = std::thread::scope(|sc| {
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            let fired = &fired;
            sc.spawn(move || {
                if rx.recv_timeout(timeout) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
                    fired.store(true, std::sync::atomic::Ordering::SeqCst);
                    let _ = self.cancel_query_on(Some(id));
                }
            });
            let r = self.with_target_cancellable(Some(id), |conn, db| {
                assert_sql_allowed(&conn.permissions, sql)?;
                readonly_capped(self, id, db, sql, max_rows, secs)
            });
            drop(tx);
            r
        });
        let timed_out = fired.load(std::sync::atomic::Ordering::SeqCst);
        match res {
            Ok((_, true)) => Err(format!("query cancelled after {secs}s timeout")),
            Ok((r, false)) if timed_out && r.rows.is_empty() => {
                Err(format!("query cancelled after {secs}s timeout"))
            }
            Ok((r, _)) => Ok(r),
            Err(_) if timed_out => Err(format!("query cancelled after {secs}s timeout")),
            Err(e) => Err(e),
        }
    }

    pub fn run_sql_on(&self, id: Option<&str>, sql: &str) -> Result<QueryResult, String> {
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Err("empty SQL".into());
        }
        self.with_target_cancellable(id, |conn, db| {
            assert_sql_allowed(&conn.permissions, trimmed)?;
            run_sql_inner(db, trimmed)
        })
    }

    /// Streamed variant of `run_sql_on` (plan 06 §3.2). Rows go to `emit` in chunks; the cancel
    /// token is registered like `run_sql_on`, so `cancel_query_on` works unchanged.
    pub fn run_sql_stream_on(
        &self,
        id: Option<&str>,
        sql: &str,
        stream_id: &str,
        lim: stream::Limits,
        emit: impl FnMut(StreamEvent) -> Result<(), String>,
    ) -> Result<StreamSummary, String> {
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Err("empty SQL".into());
        }
        let guard = stream::StreamGuard::new(stream_id)?;
        let key = self.resolve_key(id)?;
        self.with_target_cancellable(Some(&key), |conn, db| {
            assert_sql_allowed(&conn.permissions, trimmed)?;
            if !is_result_query(trimmed) {
                let r = run_sql_inner(db, trimmed)?;
                return Ok(StreamSummary { rows_affected: r.rows_affected, ..Default::default() });
            }
            // KILL QUERY / pg_cancel_backend use block_on, so run them off the runtime thread.
            let stop = || {
                std::thread::scope(|s| {
                    s.spawn(|| {
                        let _ = self.cancel_query_on(Some(&key));
                    });
                });
            };
            let mut sink = stream::Sink::new(lim, Some(guard.ack.clone()), emit);
            let res = match db {
                #[cfg(feature = "engine-duckdb")]
                LiveDb::Duckdb(c) => duck::stream(c, trimmed, &mut sink),
                LiveDb::Sqlite(c) => stream::sqlite_stream(c, trimmed, &mut sink),
                LiveDb::Postgres(c) => block_on(stream::pg_stream(c, trimmed, &mut sink, &stop)),
                LiveDb::Mysql(c) => block_on(stream::mysql_stream(c, trimmed, &mut sink, &stop)),
                LiveDb::Mssql(c) => block_on(stream::mssql_stream(c, trimmed, &mut sink)),
                LiveDb::ClickHouse(c) => block_on(ch::stream(c, trimmed, &mut sink)),
                LiveDb::Mongo(_) | LiveDb::Redis(_) => Err(NOT_SQL.into()),
            };
            sink.finish(res)
        })
    }

    /// SQL Server showplan XML (one string per statement). Estimated never executes;
    /// actual runs a SELECT/WITH inside a rolled-back transaction.
    pub fn mssql_showplan_on(
        &self,
        id: Option<&str>,
        sql: &str,
        actual: bool,
    ) -> Result<Vec<String>, String> {
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Err("empty SQL".into());
        }
        if trimmed.len() > 1_000_000 {
            return Err("SQL too large".into());
        }
        self.with_target_cancellable(id, |conn, db| {
            let LiveDb::Mssql(c) = db else {
                return Err("showplan is SQL Server only".into());
            };
            assert_sql_allowed(&conn.permissions, "SELECT 1")?;
            if actual {
                // classify_sql only sees the first keyword; the ROLLBACK covers anything hidden after it.
                if crate::db::permissions::classify_sql(trimmed)?
                    != crate::db::permissions::SqlKind::Select
                {
                    return Err("An actual plan is only available for SELECT / WITH queries".into());
                }
                assert_sql_allowed(&conn.permissions, trimmed)?;
            }
            block_on(mssql::showplan(c, trimmed, actual))
        })
    }

    /// Parse-only syntax check; never executes `sql`. `Ok(None)` = fine, or skipped (busy session,
    /// unsupported engine, empty / too long / multi-statement text, no read permission).
    pub fn check_sql_on(&self, id: Option<&str>, sql: &str) -> Result<Option<SqlCheck>, String> {
        let trimmed = sql.trim();
        if trimmed.is_empty()
            || trimmed.chars().count() > CHECK_SQL_MAX_CHARS
            || split_sql_statements(trimmed).len() != 1
        {
            return Ok(None);
        }
        let msg = self.try_with_target(id, |conn, db| {
            if !conn.permissions.allow_select {
                return Ok(None);
            }
            match db {
                #[cfg(feature = "engine-duckdb")]
                LiveDb::Duckdb(c) => Ok(duck::check_sql(c, trimmed)),
                LiveDb::Sqlite(c) => Ok(sqlite::check_sql(c, trimmed)),
                LiveDb::Postgres(c) => block_on(postgres::check_sql(c, trimmed)),
                LiveDb::Mysql(c) => block_on(mysql::check_sql(c, trimmed)),
                LiveDb::Mssql(_) | LiveDb::ClickHouse(_) => Ok(None),
                LiveDb::Mongo(_) | LiveDb::Redis(_) => Err(NOT_SQL.into()),
            }
        })?;
        Ok(msg.flatten().map(|message| SqlCheck { message }))
    }

    /// Best-effort cancel of the in-flight query on `id` (or active). Safe to call from
    /// another thread while `run_sql` holds the session lock.
    pub fn cancel_query_on(&self, id: Option<&str>) -> Result<String, String> {
        let key = match id {
            Some(i) => i.to_string(),
            None => self
                .active
                .lock()
                .map_err(|e| e.to_string())?
                .clone()
                .ok_or_else(|| "no connection open".to_string())?,
        };
        let running = self.running.lock().map_err(|e| e.to_string())?;
        let Some(token) = running.get(&key) else {
            return Ok("No running query to cancel".into());
        };
        match token {
            #[cfg(feature = "engine-duckdb")]
            CancelToken::Duckdb(handle) => {
                handle.interrupt();
                Ok("Interrupted DuckDB statement".into())
            }
            CancelToken::Sqlite(handle) => {
                handle.interrupt();
                Ok("Interrupted SQLite statement".into())
            }
            CancelToken::Server {
                engine,
                backend_id,
                config,
            } => {
                let engine = engine.clone();
                let backend_id = *backend_id;
                let config = config.clone();
                drop(running);
                cancel_via_side_connection(&engine, backend_id, &config)
            }
            CancelToken::ClickHouse { conn, query_id } => {
                let (conn, query_id) = (conn.clone(), query_id.clone());
                drop(running);
                block_on(ch::kill(&conn, &query_id, true))
            }
            CancelToken::Mongo { client, tag } => {
                let (client, tag) = (client.clone(), tag.clone());
                drop(running);
                block_on(mongo::kill_tagged(&client, &tag))
            }
        }
    }

    pub fn export_table_csv(
        &self,
        table: &str,
        filters: &[TableFilter],
        sort: Option<&TableSort>,
    ) -> Result<String, String> {
        let result = self.fetch_all(table, filters, sort)?;
        Ok(rows_to_csv(&result))
    }

    #[cfg(test)]
    pub fn export_table_sql(
        &self,
        table: &str,
        include_schema: bool,
        include_data: bool,
        filters: &[TableFilter],
        sort: Option<&TableSort>,
    ) -> Result<String, String> {
        self.export_table_sql_on(None, table, include_schema, include_data, filters, sort)
    }

    pub fn export_table_sql_on(
        &self,
        id: Option<&str>,
        table: &str,
        include_schema: bool,
        include_data: bool,
        filters: &[TableFilter],
        sort: Option<&TableSort>,
    ) -> Result<String, String> {
        if !include_schema && !include_data {
            return Err("include_schema or include_data required".into());
        }
        self.with_target(id, |conn, db| {
            assert_sql_allowed(&conn.permissions, "SELECT 1")?;
            let mysql_style = matches!(db, LiveDb::Mysql(_) | LiveDb::ClickHouse(_));
            let mut out = String::new();
            if include_schema {
                let ddl = match db {
                    #[cfg(feature = "engine-duckdb")]
                    LiveDb::Duckdb(c) => duck::create_sql(c, table)?,
                    LiveDb::Sqlite(c) => sqlite::create_sql(c, table)?,
                    LiveDb::Mysql(c) => block_on(mysql::create_sql(c, table))?,
                    LiveDb::ClickHouse(c) => block_on(ch::create_sql(c, table))?,
                    LiveDb::Postgres(_) | LiveDb::Mssql(_) => {
                        let details = describe_table_inner(db, table)?;
                        synthesize_create(table, &details, false)?
                    }
                    LiveDb::Mongo(_) | LiveDb::Redis(_) => return Err(NOT_SQL.into()),
                };
                out.push_str(ddl.trim_end_matches(';'));
                out.push_str(";\n\n");
            }
            if include_data {
                let data = fetch_all_inner(db, table, filters, sort)?;
                out.push_str(&rows_to_inserts(table, &data, mysql_style)?);
            }
            Ok(out)
        })
    }

    pub fn generate_fake_data_on(
        &self,
        id: Option<&str>,
        plan: super::fake_data::FakeDataPlan,
    ) -> Result<super::fake_data::FakeDataResult, String> {
        use super::fake_data::{
            build_batch_insert, topo_sort_tables, truncate_sql, validate_plan, FakeWriteMode,
            BATCH_SIZE,
        };
        use rand::rngs::StdRng;
        use rand::SeedableRng;
        use std::collections::HashMap;

        self.with_target(id, |conn, db| {
            let engine = conn.engine.as_str();
            let mut plan = plan;
            let mut log = Vec::new();
            auto_expand_unique_fk_parents(
                db,
                engine,
                &conn.permissions,
                &mut plan,
                &mut log,
            )?;
            validate_plan(&plan, &conn.permissions)?;
            let order = topo_sort_tables(&plan.tables)?;
            let by_name: HashMap<String, _> = plan
                .tables
                .iter()
                .map(|t| (t.table.clone(), t))
                .collect();

            let mut rng = match plan.seed {
                Some(s) => StdRng::seed_from_u64(s),
                None => StdRng::from_entropy(),
            };
            let mut pools: HashMap<String, Vec<String>> = HashMap::new();
            let mut total_rows = 0u64;

            if matches!(plan.mode, FakeWriteMode::TruncateFill) {
                // Children first when truncating
                for name in order.iter().rev() {
                    let sql = truncate_sql(engine, name)?;
                    assert_sql_allowed(&conn.permissions, &sql)?;
                    run_sql_inner(db, &sql)?;
                    log.push(format!("cleared {name}"));
                }
            }

            let append = matches!(plan.mode, FakeWriteMode::Append);

            for name in &order {
                let spec = by_name
                    .get(name)
                    .ok_or_else(|| format!("missing table spec: {name}"))?;
                let mut active_cols: Vec<_> = spec
                    .columns
                    .iter()
                    .filter(|c| c.kind != "skip")
                    .cloned()
                    .collect();
                if active_cols.is_empty() {
                    return Err(format!("{name}: no insertable columns"));
                }

                // Append: continue sequences after MAX so PKs don't collide with existing rows.
                if append {
                    for col in active_cols.iter_mut() {
                        if super::fake_data::effective_kind(col) != "sequence" {
                            continue;
                        }
                        let sql = super::fake_data::max_column_sql(engine, name, &col.name)?;
                        assert_sql_allowed(&conn.permissions, &sql)?;
                        let res = run_sql_inner(db, &sql)?;
                        let max = res
                            .rows
                            .first()
                            .and_then(|r| r.first())
                            .and_then(super::fake_data::parse_max_cell);
                        let before = col.start.unwrap_or(1);
                        super::fake_data::bump_sequence_start(col, max);
                        if col.start.unwrap_or(1) != before {
                            log.push(format!(
                                "{name}.{}: sequence start → {}",
                                col.name,
                                col.start.unwrap_or(1)
                            ));
                        }
                    }
                }

                // Seed FK pools from existing parent rows when parent isn't in this plan.
                for col in &active_cols {
                    if super::fake_data::effective_kind(col) != "fk" {
                        continue;
                    }
                    let Some(rt) = col.ref_table.as_deref() else {
                        continue;
                    };
                    let Some(rc) = col.ref_column.as_deref() else {
                        continue;
                    };
                    if super::fake_data::find_pool(&pools, name, rt, rc).is_some() {
                        continue;
                    }
                    let qualified = super::fake_data::resolve_ref_table(name, rt);
                    let mut loaded = false;
                    for parent in [qualified.as_str(), rt] {
                        let sql = super::fake_data::sample_column_sql(
                            engine,
                            parent,
                            rc,
                            super::fake_data::FK_SAMPLE_LIMIT,
                        )?;
                        assert_sql_allowed(&conn.permissions, &sql)?;
                        match run_sql_inner(db, &sql) {
                            Ok(res) => {
                                let mut n = 0usize;
                                for row in &res.rows {
                                    if let Some(cell) = row.first() {
                                        if let Some(raw) =
                                            super::fake_data::json_cell_to_raw(cell)
                                        {
                                            super::fake_data::pool_push(
                                                &mut pools, parent, rc, raw,
                                            );
                                            n += 1;
                                        }
                                    }
                                }
                                if n > 0 {
                                    log.push(format!(
                                        "using {n} existing {parent}.{rc} value(s) for FKs"
                                    ));
                                    loaded = true;
                                    break;
                                }
                            }
                            Err(_) => continue,
                        }
                    }
                    if !loaded {
                        return Err(format!(
                            "no values for FK {rt}.{rc} — add “{qualified}” to the plan (or + related), or ensure that table already has rows"
                        ));
                    }
                }

                // UNIQUE FK columns: assign each parent key at most once (skip values
                // already present in the child when appending).
                let mut unique_fk: HashMap<String, std::collections::VecDeque<String>> =
                    HashMap::new();
                for col in &active_cols {
                    if !col.unique || super::fake_data::effective_kind(col) != "fk" {
                        continue;
                    }
                    let Some(rt) = col.ref_table.as_deref() else {
                        continue;
                    };
                    let Some(rc) = col.ref_column.as_deref() else {
                        continue;
                    };
                    let mut used = std::collections::HashSet::new();
                    if append {
                        used = load_column_raw_set(db, engine, &conn.permissions, name, &col.name)?;
                    }
                    // Merge existing parent keys into the pool (plus any generated this run).
                    let qualified = super::fake_data::resolve_ref_table(name, rt);
                    for parent in [qualified.as_str(), rt] {
                        if let Ok(keys) =
                            load_column_raw_set(db, engine, &conn.permissions, parent, rc)
                        {
                            for raw in keys {
                                super::fake_data::pool_push(&mut pools, parent, rc, raw);
                            }
                            break;
                        }
                    }
                    let pool = super::fake_data::find_pool(&pools, name, rt, rc)
                        .ok_or_else(|| format!("no FK pool for unique {}.{}", name, col.name))?;
                    let need = spec.row_count as usize;
                    match super::fake_data::reserve_unique_values(pool, &used, need, &mut rng) {
                        Ok(q) => {
                            log.push(format!(
                                "{name}.{}: unique FK — reserved {need} unused parent key(s)",
                                col.name
                            ));
                            unique_fk.insert(col.name.clone(), q);
                        }
                        Err((have, need)) => {
                            return Err(format!(
                                "{name}.{} is UNIQUE, but only {have} unused {rt}.{rc} value(s) (need {need}). Add more parent rows (or include the parent table), or lower the row count.",
                                col.name
                            ));
                        }
                    }
                }

                let col_names: Vec<String> = active_cols.iter().map(|c| c.name.clone()).collect();

                assert_sql_allowed(
                    &conn.permissions,
                    &format!("INSERT INTO {name} DEFAULT VALUES"),
                )?;

                let mut inserted = 0u64;
                let mut batch: Vec<Vec<String>> = Vec::new();
                let mut batch_raw: Vec<Vec<String>> = Vec::new();

                let flush = |db: &mut LiveDb,
                             batch: &mut Vec<Vec<String>>,
                             batch_raw: &mut Vec<Vec<String>>,
                             pools: &mut HashMap<String, Vec<String>>,
                             inserted: &mut u64|
                 -> Result<(), String> {
                    if batch.is_empty() {
                        return Ok(());
                    }
                    let sql = build_batch_insert(engine, name, &col_names, batch)?;
                    run_sql_inner(db, &sql)?;
                    for raw_row in batch_raw.iter() {
                        for (i, col) in active_cols.iter().enumerate() {
                            super::fake_data::pool_push(
                                pools,
                                name,
                                &col.name,
                                raw_row[i].clone(),
                            );
                        }
                    }
                    *inserted += batch.len() as u64;
                    batch.clear();
                    batch_raw.clear();
                    Ok(())
                };

                for row_i in 0..spec.row_count as usize {
                    let mut sql_vals = Vec::with_capacity(active_cols.len());
                    let mut raw_vals = Vec::with_capacity(active_cols.len());
                    for col in &active_cols {
                        let sql_v = if let Some(q) = unique_fk.get_mut(&col.name) {
                            let raw = q.pop_front().ok_or_else(|| {
                                format!("internal: unique FK queue empty for {}", col.name)
                            })?;
                            super::fake_data::sql_from_raw(engine, &raw)
                        } else {
                            super::fake_data::gen_cell(
                                col, row_i, engine, &mut rng, &pools, name,
                            )?
                        };
                        raw_vals.push(super::fake_data::raw_for_pool(&sql_v));
                        sql_vals.push(sql_v);
                    }
                    batch.push(sql_vals);
                    batch_raw.push(raw_vals);
                    if batch.len() >= BATCH_SIZE {
                        flush(db, &mut batch, &mut batch_raw, &mut pools, &mut inserted)?;
                    }
                }
                flush(db, &mut batch, &mut batch_raw, &mut pools, &mut inserted)?;
                total_rows += inserted;
                log.push(format!("inserted {inserted} row(s) into {name}"));
            }

            Ok(super::fake_data::FakeDataResult {
                tables: order.len() as u32,
                rows: total_rows,
                log,
            })
        })
    }

    pub fn run_sql_script_on(&self, id: Option<&str>, sql: &str) -> Result<u64, String> {
        if sql.len() > IMPORT_BYTES_CAP {
            return Err("SQL script exceeds 50MB limit".into());
        }
        let stmts = split_sql_statements(sql);
        if stmts.is_empty() {
            return Err("SQL script is empty".into());
        }
        let mut ran = 0u64;
        for stmt in stmts {
            self.run_sql_on(id, &stmt)?;
            ran += 1;
        }
        Ok(ran)
    }

    pub fn mongo_handle(&self, id: Option<&str>) -> Result<MongoHandle, String> {
        let key = self.resolve_key(id)?;
        self.with_target(Some(&key), |conn, db| match db {
            LiveDb::Mongo(m) => Ok(MongoHandle {
                key: key.clone(),
                client: m.client.clone(),
                default_db: m.default_db.clone(),
                permissions: conn.permissions.clone(),
            }),
            _ => Err("not a MongoDB connection".into()),
        })
    }

    /// Registers a cancellable MongoDB op and returns the comment tag to attach to it.
    pub fn mongo_begin(&self, h: &MongoHandle) -> Result<String, String> {
        let tag = format!("redbv:{}", uuid::Uuid::new_v4());
        self.running.lock().map_err(|e| e.to_string())?.insert(
            h.key.clone(),
            CancelToken::Mongo {
                client: h.client.clone(),
                tag: tag.clone(),
            },
        );
        Ok(tag)
    }

    pub fn mongo_end(&self, h: &MongoHandle) {
        if let Ok(mut running) = self.running.lock() {
            running.remove(&h.key);
        }
    }

    pub fn redis_handle(&self, id: Option<&str>) -> Result<RedisHandle, String> {
        self.with_target(id, |conn, db| match db {
            LiveDb::Redis(r) => Ok(RedisHandle {
                conn: r.clone(),
                permissions: conn.permissions.clone(),
            }),
            _ => Err("not a Redis connection".into()),
        })
    }

    fn fetch_all(
        &self,
        table: &str,
        filters: &[TableFilter],
        sort: Option<&TableSort>,
    ) -> Result<QueryResult, String> {
        self.with_mut(|conn, db| {
            assert_sql_allowed(&conn.permissions, "SELECT 1")?;
            fetch_all_inner(db, table, filters, sort)
        })
    }
}

fn describe_table_inner(db: &mut LiveDb, table: &str) -> Result<TableDetails, String> {
    match db {
        #[cfg(feature = "engine-duckdb")]
        LiveDb::Duckdb(c) => duck::describe_table(c, table),
        LiveDb::Sqlite(c) => sqlite::describe_table(c, table),
        LiveDb::Postgres(c) => block_on(postgres::describe_table(c, table)),
        LiveDb::Mysql(c) => block_on(mysql::describe_table(c, table)),
        LiveDb::Mssql(c) => block_on(mssql::describe_table(c, table)),
        LiveDb::ClickHouse(c) => block_on(ch::describe_table(c, table)),
        LiveDb::Mongo(_) | LiveDb::Redis(_) => Err(NOT_SQL.into()),
    }
}

fn load_column_raw_set(
    db: &mut LiveDb,
    engine: &str,
    perms: &Permissions,
    table: &str,
    column: &str,
) -> Result<std::collections::HashSet<String>, String> {
    use super::fake_data::{json_cell_to_raw, sample_column_sql, FK_SAMPLE_LIMIT};
    let sql = sample_column_sql(engine, table, column, FK_SAMPLE_LIMIT)?;
    assert_sql_allowed(perms, &sql)?;
    let mut out = std::collections::HashSet::new();
    match run_sql_inner(db, &sql) {
        Ok(res) => {
            for row in &res.rows {
                if let Some(cell) = row.first() {
                    if let Some(raw) = json_cell_to_raw(cell) {
                        out.insert(raw);
                    }
                }
            }
        }
        Err(_) => {}
    }
    Ok(out)
}

/// Ensure UNIQUE FK children have enough unused parent keys by auto-adding / bumping parents.
fn auto_expand_unique_fk_parents(
    db: &mut LiveDb,
    engine: &str,
    perms: &Permissions,
    plan: &mut super::fake_data::FakeDataPlan,
    log: &mut Vec<String>,
) -> Result<(), String> {
    use super::fake_data::{
        default_columns_from_details, effective_kind, match_plan_table, parent_rows_needed,
        resolve_ref_table, FakeTableSpec, FakeWriteMode,
    };
    use std::collections::HashSet;

    let append = matches!(plan.mode, FakeWriteMode::Append);

    for _pass in 0..6 {
        let snapshot: Vec<(String, u32, Vec<_>)> = plan
            .tables
            .iter()
            .map(|t| (t.table.clone(), t.row_count, t.columns.clone()))
            .collect();
        let names: HashSet<String> = snapshot.iter().map(|(t, _, _)| t.clone()).collect();
        let mut changed = false;

        for (child, child_rows, columns) in &snapshot {
            for col in columns {
                if !col.unique || effective_kind(col) != "fk" {
                    continue;
                }
                let Some(rt) = col.ref_table.as_deref() else {
                    continue;
                };
                let Some(rc) = col.ref_column.as_deref() else {
                    continue;
                };
                let parent = resolve_ref_table(child, rt);
                let parent_in_plan = match_plan_table(&names, child, rt);

                // Truncating a parent wipes existing keys; only leftover unused keys help on append
                // when the parent stays out of the plan (or we keep its rows).
                let unused = if !append && parent_in_plan.is_some() {
                    0
                } else {
                    let parents = load_column_raw_set(db, engine, perms, &parent, rc).or_else(
                        |_| load_column_raw_set(db, engine, perms, rt, rc),
                    )?;
                    let used = load_column_raw_set(db, engine, perms, child, &col.name)?;
                    parents.difference(&used).count()
                };

                let planned_new = parent_in_plan
                    .as_ref()
                    .and_then(|p| {
                        plan.tables
                            .iter()
                            .find(|t| &t.table == p)
                            .map(|t| t.row_count)
                    })
                    .unwrap_or(0);
                // Need unused + new_parent_rows >= child_rows
                let need_new = parent_rows_needed(*child_rows, unused);
                if planned_new >= need_new {
                    continue;
                }

                if let Some(pref) = parent_in_plan {
                    if let Some(t) = plan.tables.iter_mut().find(|t| t.table == pref) {
                        log.push(format!(
                            "auto-bumped {pref} to {need_new} rows (unique FK {child}.{})",
                            col.name
                        ));
                        t.row_count = need_new;
                        changed = true;
                    }
                } else {
                    let details = describe_table_inner(db, &parent)
                        .or_else(|_| describe_table_inner(db, rt))?;
                    let mut columns = default_columns_from_details(&details);
                    // Qualify FK refs on the new parent using its table name.
                    for c in &mut columns {
                        if let Some(ref_t) = c.ref_table.as_mut() {
                            if !ref_t.contains('.') {
                                *ref_t = resolve_ref_table(&parent, ref_t);
                            }
                        }
                    }
                    log.push(format!(
                        "auto-added {parent} ({need_new} rows) for unique FK {child}.{}",
                        col.name
                    ));
                    plan.tables.push(FakeTableSpec {
                        table: parent.clone(),
                        row_count: need_new,
                        columns,
                    });
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    Ok(())
}

fn preview_table_inner(
    db: &mut LiveDb,
    table: &str,
    limit: u32,
    offset: u32,
    filters: &[TableFilter],
    sort: Option<&TableSort>,
) -> Result<QueryResult, String> {
    match db {
        #[cfg(feature = "engine-duckdb")]
        LiveDb::Duckdb(c) => duck::preview_table(c, table, limit, offset, filters, sort),
        LiveDb::Sqlite(c) => sqlite::preview_table(c, table, limit, offset, filters, sort),
        LiveDb::Postgres(c) => {
            block_on(postgres::preview_table(c, table, limit, offset, filters, sort))
        }
        LiveDb::Mysql(c) => block_on(mysql::preview_table(c, table, limit, offset, filters, sort)),
        LiveDb::Mssql(c) => block_on(mssql::preview_table(c, table, limit, offset, filters, sort)),
        LiveDb::ClickHouse(c) => block_on(ch::preview_table(c, table, limit, offset, filters, sort)),
        LiveDb::Mongo(_) | LiveDb::Redis(_) => Err(NOT_SQL.into()),
    }
}

fn run_sql_inner(db: &mut LiveDb, sql: &str) -> Result<QueryResult, String> {
    match db {
        #[cfg(feature = "engine-duckdb")]
        LiveDb::Duckdb(c) => duck::run_sql(c, sql),
        LiveDb::Sqlite(c) => sqlite::run_sql(c, sql),
        LiveDb::Postgres(c) => block_on(postgres::run_sql(c, sql)),
        LiveDb::Mysql(c) => block_on(mysql::run_sql(c, sql)),
        LiveDb::Mssql(c) => block_on(mssql::run_sql(c, sql)),
        LiveDb::ClickHouse(c) => block_on(ch::run_sql(c, sql)),
        LiveDb::Mongo(_) | LiveDb::Redis(_) => Err(NOT_SQL.into()),
    }
}

fn begin_cancel_token(
    connection: &SavedConnection,
    db: &mut LiveDb,
) -> Result<CancelToken, String> {
    match db {
        #[cfg(feature = "engine-duckdb")]
        LiveDb::Duckdb(c) => Ok(CancelToken::Duckdb(duck::interrupt_handle(c))),
        LiveDb::Sqlite(c) => Ok(CancelToken::Sqlite(c.get_interrupt_handle())),
        LiveDb::Postgres(c) => {
            let row = block_on(c.query_one("SELECT pg_backend_pid()", &[]))
                .map_err(|e| e.to_string())?;
            let pid: i32 = row.get(0);
            Ok(CancelToken::Server {
                engine: connection.engine.clone(),
                backend_id: pid as u32,
                config: connection.config.clone(),
            })
        }
        LiveDb::Mysql(c) => {
            let id = block_on(async {
                use mysql_async::prelude::Queryable;
                let row: Option<(u32,)> = c
                    .query_first("SELECT CONNECTION_ID()")
                    .await
                    .map_err(|e| e.to_string())?;
                row.map(|r| r.0)
                    .ok_or_else(|| "CONNECTION_ID() returned no row".to_string())
            })?;
            Ok(CancelToken::Server {
                engine: connection.engine.clone(),
                backend_id: id,
                config: connection.config.clone(),
            })
        }
        LiveDb::Mssql(c) => {
            let id = block_on(mssql::session_spid(c))?;
            Ok(CancelToken::Server {
                engine: connection.engine.clone(),
                backend_id: id,
                config: connection.config.clone(),
            })
        }
        LiveDb::ClickHouse(c) => Ok(CancelToken::ClickHouse { conn: c.clone(), query_id: c.begin() }),
        LiveDb::Mongo(_) | LiveDb::Redis(_) => Err(NOT_SQL.into()),
    }
}

fn cancel_via_side_connection(
    engine: &str,
    backend_id: u32,
    config: &ConnectionConfig,
) -> Result<String, String> {
    // Fresh token: the stored config may hold an expired one.
    let authed = super::cloud_auth::resolve_auth(engine, config)?;
    let (cfg, _tunnel) = maybe_tunnel(engine, &authed)?;
    match engine {
        "postgres" => {
            let client = block_on(postgres::open(&cfg))?;
            let sql = format!("SELECT pg_cancel_backend({backend_id})");
            block_on(client.execute(&sql, &[])).map_err(|e| e.to_string())?;
            Ok(format!("Sent pg_cancel_backend({backend_id})"))
        }
        "mysql" | "mariadb" => {
            let mut conn = block_on(mysql::open(&cfg))?;
            block_on(async {
                use mysql_async::prelude::Queryable;
                conn.query_drop(format!("KILL QUERY {backend_id}"))
                    .await
                    .map_err(|e| e.to_string())
            })?;
            Ok(format!("Sent KILL QUERY {backend_id}"))
        }
        "mssql" => {
            // KILL ends the whole session (best-effort); no per-query cancel API.
            let mut client = block_on(mssql::connect(&cfg))?;
            block_on(async {
                client
                    .simple_query(format!("KILL {backend_id}"))
                    .await
                    .map_err(|e| e.to_string())?;
                Ok::<(), String>(())
            })?;
            Ok(format!("Sent KILL {backend_id} (session)"))
        }
        other => Err(format!("cancel not supported for engine {other}")),
    }
}

fn fetch_all_inner(
    db: &mut LiveDb,
    table: &str,
    filters: &[TableFilter],
    sort: Option<&TableSort>,
) -> Result<QueryResult, String> {
    let mut offset = 0u32;
    let mut columns = Vec::new();
    let mut rows = Vec::new();
    loop {
        let page = preview_table_inner(db, table, EXPORT_CHUNK, offset, filters, sort)?;
        if columns.is_empty() {
            columns = page.columns;
        }
        let n = page.rows.len();
        rows.extend(page.rows);
        if rows.len() >= EXPORT_ROW_CAP {
            rows.truncate(EXPORT_ROW_CAP);
            break;
        }
        if n < EXPORT_CHUNK as usize {
            break;
        }
        offset += EXPORT_CHUNK;
    }
    Ok(QueryResult {
        columns,
        rows,
        rows_affected: None,
    })
}

/// Returns the rows (<= max_rows) and whether the statement was interrupted.
fn readonly_capped(
    sess: &SessionState,
    id: &str,
    db: &mut LiveDb,
    sql: &str,
    max_rows: u64,
    secs: u64,
) -> Result<(QueryResult, bool), String> {
    let mut columns: Vec<String> = Vec::new();
    let mut rows: Vec<Vec<serde_json::Value>> = Vec::new();
    let lim = stream::Limits { max_rows: max_rows.max(1), max_bytes: 64 << 20, chunk_rows: 500 };
    let mut sink = stream::Sink::new(lim, None, |e| {
        match e {
            StreamEvent::Columns { columns: c } => columns = c,
            StreamEvent::Rows { rows: r, .. } => rows.extend(r),
        }
        Ok(())
    });
    let stop = || {
        std::thread::scope(|s| {
            s.spawn(|| {
                let _ = sess.cancel_query_on(Some(id));
            });
        });
    };
    let res = match db {
        #[cfg(feature = "engine-duckdb")]
        LiveDb::Duckdb(c) => duck::stream(c, sql, &mut sink),
        LiveDb::Sqlite(c) => stream::sqlite_stream(c, sql, &mut sink),
        LiveDb::ClickHouse(c) => block_on(ch::stream(c, sql, &mut sink)),
        LiveDb::Postgres(c) => block_on(async {
            c.batch_execute(&format!("BEGIN READ ONLY; SET LOCAL statement_timeout='{secs}s'"))
                .await
                .map_err(postgres::pg_err)?;
            let r = stream::pg_stream(c, sql, &mut sink, &stop).await;
            let _ = c.batch_execute("ROLLBACK").await;
            r
        }),
        LiveDb::Mysql(c) => block_on(async {
            use mysql_async::prelude::Queryable;
            let maria = c
                .query_first::<String, _>("SELECT VERSION()")
                .await
                .map_err(|e| e.to_string())?
                .is_some_and(|v| v.to_ascii_lowercase().contains("mariadb"));
            let set = if maria {
                format!("SET SESSION max_statement_time={secs}")
            } else {
                format!("SET SESSION max_execution_time={}", secs * 1000)
            };
            c.query_drop(set).await.map_err(|e| e.to_string())?;
            c.query_drop("START TRANSACTION READ ONLY").await.map_err(|e| e.to_string())?;
            let r = stream::mysql_stream(c, sql, &mut sink, &stop).await;
            let _ = c.query_drop("ROLLBACK").await;
            r
        }),
        LiveDb::Mssql(c) => block_on(async {
            // no read-only transactions in T-SQL: guard + rollback (docs recommend db_datareader)
            c.simple_query("SET LOCK_TIMEOUT 5000; BEGIN TRAN")
                .await
                .map_err(|e| e.to_string())?
                .into_results()
                .await
                .map_err(|e| e.to_string())?;
            let r = stream::mssql_stream(c, sql, &mut sink).await;
            if let Ok(s) = c.simple_query("IF @@TRANCOUNT>0 ROLLBACK TRAN").await {
                let _ = s.into_results().await;
            }
            r
        }),
        LiveDb::Mongo(_) | LiveDb::Redis(_) => Err(NOT_SQL.into()),
    };
    let sum = sink.finish(res)?;
    if let Some(e) = sum.error {
        return Err(e);
    }
    Ok((QueryResult { columns, rows, rows_affected: None }, sum.cancelled))
}

/// Shown when a saved DuckDB connection is used in a build without the `engine-duckdb` feature.
#[cfg(not(feature = "engine-duckdb"))]
const DUCKDB_MISSING: &str = "DuckDB is not included in this build (it is an optional feature because it makes the app much larger and slower to compile). Install a build that includes it, or rebuild with `--features engine-duckdb`.";

#[cfg_attr(not(feature = "engine-duckdb"), allow(unused_variables))]
fn open_engine(
    engine: &str,
    config: &ConnectionConfig,
    read_only: bool,
    hardened: bool,
) -> Result<LiveDb, String> {
    match engine {
        "sqlite" if hardened => Ok(LiveDb::Sqlite(sqlite::open_readonly(config)?)),
        "sqlite" => Ok(LiveDb::Sqlite(sqlite::open(config)?)),
        #[cfg(feature = "engine-duckdb")]
        "duckdb" => Ok(LiveDb::Duckdb(duck::open(config, read_only, hardened)?)),
        #[cfg(not(feature = "engine-duckdb"))]
        "duckdb" => Err(DUCKDB_MISSING.into()),
        "postgres" => Ok(LiveDb::Postgres(block_on(postgres::open(config))?)),
        "mysql" | "mariadb" => Ok(LiveDb::Mysql(block_on(mysql::open(config))?)),
        "mssql" => Ok(LiveDb::Mssql(block_on(mssql::connect(config))?)),
        "mongodb" => Ok(LiveDb::Mongo(block_on(mongo::connect(config))?)),
        "redis" => Ok(LiveDb::Redis(block_on(redis::connect(config))?)),
        "clickhouse" => Ok(LiveDb::ClickHouse(block_on(ch::connect(config, read_only))?)),
        other => Err(format!("unsupported engine: {other}")),
    }
}

pub fn test_engine(engine: &str, config: &ConnectionConfig) -> Result<String, String> {
    let authed = super::cloud_auth::resolve_auth(engine, config)?;
    let (config, _tunnel) = maybe_tunnel(engine, &authed)?;
    let config = &config;
    match engine {
        "sqlite" => sqlite::test(config),
        #[cfg(feature = "engine-duckdb")]
        "duckdb" => duck::test(config),
        #[cfg(not(feature = "engine-duckdb"))]
        "duckdb" => Err(DUCKDB_MISSING.into()),
        "postgres" => block_on(postgres::test(config)),
        "mysql" | "mariadb" => block_on(mysql::test(config)),
        "mssql" => block_on(mssql::test(config)),
        "mongodb" => block_on(mongo::test(config)),
        "redis" => block_on(redis::test(config)),
        "clickhouse" => block_on(ch::test(config)),
        other => Err(format!("unsupported engine: {other}")),
    }
}

fn block_on<T>(fut: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(fut)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::permissions::Permissions;
    use crate::db::app_store::SavedConnection;

    fn fake_conn(engine: &str, config: ConnectionConfig, perms: Permissions) -> SavedConnection {
        SavedConnection {
            id: "test".into(),
            name: "test".into(),
            engine: engine.into(),
            is_favorite: false,
            accent_color: "#2563eb".into(),
            config,
            permissions: perms,
        }
    }

    #[test]
    fn sqlite_check_sql_never_executes() {
        let dir = std::env::temp_dir().join(format!("re-dbviewer-check-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch("CREATE TABLE t(x INTEGER); INSERT INTO t VALUES (1);").unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let bad = session.check_sql_on(None, "SELECT * FORM t").unwrap().unwrap();
        assert!(bad.message.contains("(at offset 9)"), "{}", bad.message);
        assert!(session.check_sql_on(None, "SELECT 1").unwrap().is_none());
        assert!(session.check_sql_on(None, "DELETE FROM t").unwrap().is_none());
        let n = session.run_sql_on(None, "SELECT count(*) FROM t").unwrap();
        assert_eq!(n.rows[0][0], serde_json::json!(1));

        // busy session: hold the lock, check must return immediately with None
        let arc = session.sessions.lock().unwrap().get("test").cloned().unwrap();
        let _guard = arc.lock().unwrap();
        assert!(session.check_sql_on(None, "SELECT * FORM t").unwrap().is_none());
        drop(_guard);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_cancel_interrupts_long_query() {
        let dir = std::env::temp_dir().join(format!("re-dbviewer-cancel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE t(x INTEGER);
                 INSERT INTO t SELECT 1;",
            )
            .unwrap();
            // Recursive CTE that runs long enough to interrupt.
            let _ = c;
        }
        let session = Arc::new(SessionState::new());
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let sess = Arc::clone(&session);
        let handle = std::thread::spawn(move || {
            sess.run_sql_on(
                None,
                "WITH RECURSIVE r(n) AS (
                   SELECT 1
                   UNION ALL
                   SELECT n+1 FROM r WHERE n < 5000000
                 )
                 SELECT COUNT(*) FROM r",
            )
        });
        std::thread::sleep(std::time::Duration::from_millis(50));
        let msg = session.cancel_query_on(None).unwrap();
        assert!(msg.to_lowercase().contains("interrupt"), "{msg}");
        let err = handle.join().unwrap().unwrap_err();
        assert!(
            err.to_lowercase().contains("interrupt")
                || err.to_lowercase().contains("cancelled")
                || err.contains("SQLITE_INTERRUPT")
                || err.to_lowercase().contains("abort"),
            "unexpected error: {err}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_csv_sql_roundtrip_and_perm_deny() {
        let dir = std::env::temp_dir().join(format!("re-dbviewer-io-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
                 INSERT INTO users VALUES (1, 'ada@example.com');",
            )
            .unwrap();
        }

        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let csv = session.export_table_csv("users", &[], None).unwrap();
        assert!(csv.contains("email"));
        assert!(csv.contains("ada@example.com"));

        let ddl = session.export_table_sql("users", true, true, &[], None).unwrap();
        assert!(ddl.to_uppercase().contains("CREATE TABLE"));
        assert!(ddl.contains("INSERT INTO"));

        let preview = session.preview_table("users", 10, 0, &[], None).unwrap();
        assert_eq!(preview.rows.len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_inserts_with_fk_order() {
        use crate::db::fake_data::{FakeColumnSpec, FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
                 CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), total INTEGER);",
            )
            .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: Some(42),
            tables: vec![
                FakeTableSpec {
                    table: "orders".into(),
                    row_count: 3,
                    columns: vec![
                        FakeColumnSpec {
                            name: "id".into(),
                            kind: "sequence".into(),
                            value: None,
                            min: None,
                            max: None,
                            len: None,
                            values: None,
                            ref_table: None,
                            ref_column: None,
                            start: Some(1),
                            step: Some(1),
                            data_type: None,
                            unique: false,
                        },
                        FakeColumnSpec {
                            name: "user_id".into(),
                            kind: "fk".into(),
                            value: None,
                            min: None,
                            max: None,
                            len: None,
                            values: None,
                            ref_table: Some("users".into()),
                            ref_column: Some("id".into()),
                            start: None,
                            step: None,
                            data_type: None,
                            unique: false,
                        },
                        FakeColumnSpec {
                            name: "total".into(),
                            kind: "int".into(),
                            value: None,
                            min: Some(10.0),
                            max: Some(99.0),
                            len: None,
                            values: None,
                            ref_table: None,
                            ref_column: None,
                            start: None,
                            step: None,
                            data_type: None,
                            unique: false,
                        },
                    ],
                },
                FakeTableSpec {
                    table: "users".into(),
                    row_count: 2,
                    columns: vec![
                        FakeColumnSpec {
                            name: "id".into(),
                            kind: "sequence".into(),
                            value: None,
                            min: None,
                            max: None,
                            len: None,
                            values: None,
                            ref_table: None,
                            ref_column: None,
                            start: Some(1),
                            step: Some(1),
                            data_type: None,
                            unique: false,
                        },
                        FakeColumnSpec {
                            name: "email".into(),
                            kind: "email".into(),
                            value: None,
                            min: None,
                            max: None,
                            len: None,
                            values: None,
                            ref_table: None,
                            ref_column: None,
                            start: None,
                            step: None,
                            data_type: None,
                            unique: false,
                        },
                    ],
                },
            ],
        };
        let res = session.generate_fake_data_on(None, plan).unwrap();
        assert_eq!(res.rows, 5);
        let preview = session.preview_table("orders", 10, 0, &[], None).unwrap();
        assert_eq!(preview.rows.len(), 3);
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_auto_adds_parent_for_unique_fk() {
        use crate::db::fake_data::{FakeColumnSpec, FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-auto-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);
                 CREATE TABLE accounts (
                   id INTEGER PRIMARY KEY,
                   supplier_id INTEGER NOT NULL UNIQUE REFERENCES suppliers(id)
                 );
                 INSERT INTO suppliers (id, name) VALUES (1, 's');
                 INSERT INTO accounts (id, supplier_id) VALUES (1, 1);",
            )
            .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        // Only accounts — suppliers already fully used; factory should auto-add suppliers.
        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: Some(1),
            tables: vec![FakeTableSpec {
                table: "accounts".into(),
                row_count: 3,
                columns: vec![
                    FakeColumnSpec {
                        name: "id".into(),
                        kind: "sequence".into(),
                        value: None,
                        min: None,
                        max: None,
                        len: None,
                        values: None,
                        ref_table: None,
                        ref_column: None,
                        start: Some(1),
                        step: Some(1),
                        data_type: None,
                        unique: true,
                    },
                    FakeColumnSpec {
                        name: "supplier_id".into(),
                        kind: "fk".into(),
                        value: None,
                        min: None,
                        max: None,
                        len: None,
                        values: None,
                        ref_table: Some("suppliers".into()),
                        ref_column: Some("id".into()),
                        start: None,
                        step: None,
                        data_type: None,
                        unique: true,
                    },
                ],
            }],
        };
        let res = session.generate_fake_data_on(None, plan).unwrap();
        assert!(res.log.iter().any(|l| l.contains("auto-added suppliers")));
        assert_eq!(res.rows, 6); // 3 suppliers + 3 accounts
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_unique_fk_no_reuse() {
        use crate::db::fake_data::{FakeColumnSpec, FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-ufk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE suppliers (id INTEGER PRIMARY KEY);
                 CREATE TABLE accounts (
                   id INTEGER PRIMARY KEY,
                   supplier_id INTEGER NOT NULL UNIQUE REFERENCES suppliers(id)
                 );
                 INSERT INTO suppliers (id) VALUES (1),(2),(3),(4),(5);
                 INSERT INTO accounts (id, supplier_id) VALUES (1, 1);",
            )
            .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: Some(1),
            tables: vec![FakeTableSpec {
                table: "accounts".into(),
                row_count: 3,
                columns: vec![
                    FakeColumnSpec {
                        name: "id".into(),
                        kind: "sequence".into(),
                        value: None,
                        min: None,
                        max: None,
                        len: None,
                        values: None,
                        ref_table: None,
                        ref_column: None,
                        start: Some(1),
                        step: Some(1),
                        data_type: None,
                        unique: true,
                    },
                    FakeColumnSpec {
                        name: "supplier_id".into(),
                        kind: "fk".into(),
                        value: None,
                        min: None,
                        max: None,
                        len: None,
                        values: None,
                        ref_table: Some("suppliers".into()),
                        ref_column: Some("id".into()),
                        start: None,
                        step: None,
                        data_type: None,
                        unique: true,
                    },
                ],
            }],
        };
        let res = session.generate_fake_data_on(None, plan).unwrap();
        assert_eq!(res.rows, 3);
        let preview = session.preview_table("accounts", 10, 0, &[], None).unwrap();
        assert_eq!(preview.rows.len(), 4);
        let sids: Vec<_> = preview
            .rows
            .iter()
            .map(|r| r[1].to_string())
            .collect();
        let set: std::collections::HashSet<_> = sids.iter().cloned().collect();
        assert_eq!(set.len(), sids.len(), "supplier_id must stay unique: {sids:?}");
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_fk_uses_existing_parent_rows() {
        use crate::db::fake_data::{FakeColumnSpec, FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-fk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
                 CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id));
                 INSERT INTO users (id, email) VALUES (7, 'a@b.c'), (8, 'd@e.f');",
            )
            .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        // Only orders in the plan — user_id FK should sample existing users.
        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: Some(1),
            tables: vec![FakeTableSpec {
                table: "orders".into(),
                row_count: 3,
                columns: vec![
                    FakeColumnSpec {
                        name: "id".into(),
                        kind: "sequence".into(),
                        value: None,
                        min: None,
                        max: None,
                        len: None,
                        values: None,
                        ref_table: None,
                        ref_column: None,
                        start: Some(1),
                        step: Some(1),
                        data_type: None,
                        unique: false,
                    },
                    FakeColumnSpec {
                        name: "user_id".into(),
                        kind: "fk".into(),
                        value: None,
                        min: None,
                        max: None,
                        len: None,
                        values: None,
                        ref_table: Some("users".into()),
                        ref_column: Some("id".into()),
                        start: None,
                        step: None,
                        data_type: None,
                        unique: false,
                    },
                ],
            }],
        };
        let res = session.generate_fake_data_on(None, plan).unwrap();
        assert_eq!(res.rows, 3);
        assert!(res.log.iter().any(|l| l.contains("existing users.id")));
        let preview = session.preview_table("orders", 10, 0, &[], None).unwrap();
        assert_eq!(preview.rows.len(), 3);
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_append_bumps_pk_sequence() {
        use crate::db::fake_data::{FakeColumnSpec, FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-bump-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
                 INSERT INTO users (id, email) VALUES (100, 'a@b.c');",
            )
            .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: Some(1),
            tables: vec![FakeTableSpec {
                table: "users".into(),
                row_count: 2,
                columns: vec![
                    FakeColumnSpec {
                        name: "id".into(),
                        kind: "sequence".into(),
                        value: None,
                        min: None,
                        max: None,
                        len: None,
                        values: None,
                        ref_table: None,
                        ref_column: None,
                        start: Some(1),
                        step: Some(1),
                        data_type: None,
                        unique: false,
                    },
                    FakeColumnSpec {
                        name: "email".into(),
                        kind: "email".into(),
                        value: None,
                        min: None,
                        max: None,
                        len: None,
                        values: None,
                        ref_table: None,
                        ref_column: None,
                        start: None,
                        step: None,
                        data_type: None,
                        unique: false,
                    },
                ],
            }],
        };
        let res = session.generate_fake_data_on(None, plan).unwrap();
        assert_eq!(res.rows, 2);
        assert!(res.log.iter().any(|l| l.contains("sequence start → 101")));
        let preview = session.preview_table("users", 10, 0, &[], None).unwrap();
        assert_eq!(preview.rows.len(), 3);
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn fake_col(name: &str, kind: &str) -> crate::db::fake_data::FakeColumnSpec {
        crate::db::fake_data::FakeColumnSpec {
            name: name.into(),
            kind: kind.into(),
            value: None,
            min: None,
            max: None,
            len: None,
            values: None,
            ref_table: None,
            ref_column: None,
            start: Some(1),
            step: Some(1),
            data_type: None,
            unique: false,
        }
    }

    #[test]
    fn sqlite_fake_data_truncate_fill_clears_and_refills() {
        use crate::db::fake_data::{FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-trunc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT);
                 INSERT INTO items VALUES (1,'a'),(2,'b'),(3,'c');",
            )
            .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let plan = FakeDataPlan {
            mode: FakeWriteMode::TruncateFill,
            seed: Some(1),
            tables: vec![FakeTableSpec {
                table: "items".into(),
                row_count: 2,
                columns: vec![
                    {
                        let mut c = fake_col("id", "sequence");
                        c.unique = true;
                        c
                    },
                    fake_col("label", "string"),
                ],
            }],
        };
        let res = session.generate_fake_data_on(None, plan).unwrap();
        assert!(res.log.iter().any(|l| l.contains("cleared")));
        assert_eq!(res.rows, 2);
        let preview = session.preview_table("items", 10, 0, &[], None).unwrap();
        assert_eq!(preview.rows.len(), 2);
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_auto_bumps_parent_row_count() {
        use crate::db::fake_data::{FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-bump-p-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);
                 CREATE TABLE accounts (
                   id INTEGER PRIMARY KEY,
                   supplier_id INTEGER NOT NULL UNIQUE REFERENCES suppliers(id)
                 );",
            )
            .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let mut supplier_id = fake_col("supplier_id", "fk");
        supplier_id.ref_table = Some("suppliers".into());
        supplier_id.ref_column = Some("id".into());
        supplier_id.unique = true;

        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: Some(1),
            tables: vec![
                FakeTableSpec {
                    table: "suppliers".into(),
                    row_count: 1, // too few for 3 unique accounts
                    columns: vec![
                        {
                            let mut c = fake_col("id", "sequence");
                            c.unique = true;
                            c
                        },
                        fake_col("name", "string"),
                    ],
                },
                FakeTableSpec {
                    table: "accounts".into(),
                    row_count: 3,
                    columns: vec![
                        {
                            let mut c = fake_col("id", "sequence");
                            c.unique = true;
                            c
                        },
                        supplier_id,
                    ],
                },
            ],
        };
        let res = session.generate_fake_data_on(None, plan).unwrap();
        assert!(
            res.log.iter().any(|l| l.contains("auto-bumped suppliers")),
            "log={:?}",
            res.log
        );
        assert!(res.rows >= 6); // 3 suppliers + 3 accounts
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_batching_over_200_rows() {
        use crate::db::fake_data::{FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-batch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch("CREATE TABLE nums (id INTEGER PRIMARY KEY);")
                .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: Some(1),
            tables: vec![FakeTableSpec {
                table: "nums".into(),
                row_count: 250,
                columns: vec![{
                    let mut c = fake_col("id", "sequence");
                    c.unique = true;
                    c
                }],
            }],
        };
        let res = session.generate_fake_data_on(None, plan).unwrap();
        assert_eq!(res.rows, 250);
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_topo_cycle_surfaces_error() {
        use crate::db::fake_data::{FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-cycle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(
                "CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER);
                 CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER);",
            )
            .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions::default(),
            ))
            .unwrap();

        let mut a_fk = fake_col("b_id", "fk");
        a_fk.ref_table = Some("b".into());
        a_fk.ref_column = Some("id".into());
        let mut b_fk = fake_col("a_id", "fk");
        b_fk.ref_table = Some("a".into());
        b_fk.ref_column = Some("id".into());

        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: None,
            tables: vec![
                FakeTableSpec {
                    table: "a".into(),
                    row_count: 1,
                    columns: vec![fake_col("id", "sequence"), a_fk],
                },
                FakeTableSpec {
                    table: "b".into(),
                    row_count: 1,
                    columns: vec![fake_col("id", "sequence"), b_fk],
                },
            ],
        };
        let err = session.generate_fake_data_on(None, plan).unwrap_err();
        assert!(err.contains("circular"), "{err}");
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sqlite_fake_data_rejects_without_insert_permission() {
        use crate::db::fake_data::{FakeDataPlan, FakeTableSpec, FakeWriteMode};

        let dir = std::env::temp_dir().join(format!("re-dbviewer-fake-noperm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.sqlite");
        {
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch("CREATE TABLE t (id INTEGER PRIMARY KEY);")
                .unwrap();
        }
        let session = SessionState::new();
        session
            .open(fake_conn(
                "sqlite",
                ConnectionConfig::sqlite_path(path.to_string_lossy()),
                Permissions {
                    allow_insert: false,
                    ..Permissions::default()
                },
            ))
            .unwrap();

        let plan = FakeDataPlan {
            mode: FakeWriteMode::Append,
            seed: None,
            tables: vec![FakeTableSpec {
                table: "t".into(),
                row_count: 1,
                columns: vec![fake_col("id", "sequence")],
            }],
        };
        let err = session.generate_fake_data_on(None, plan).unwrap_err();
        assert!(err.to_lowercase().contains("insert"), "{err}");
        session.close().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn multi_session_active_and_scoped() {
        let dir = std::env::temp_dir().join(format!("re-dbviewer-multi-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mk = |name: &str, table: &str| {
            let path = dir.join(name);
            let c = rusqlite::Connection::open(&path).unwrap();
            c.execute_batch(&format!("CREATE TABLE {table} (id INTEGER);")).unwrap();
            let mut sc = fake_conn("sqlite", ConnectionConfig::sqlite_path(path.to_string_lossy()), Permissions::default());
            sc.id = name.into();
            sc
        };
        let session = SessionState::new();
        session.open(mk("a.sqlite", "ta")).unwrap();
        session.open(mk("b.sqlite", "tb")).unwrap();
        assert_eq!(session.open_ids().len(), 2);
        // b opened last => active
        let names = |id: Option<&str>| -> Vec<String> {
            session.list_schema_on(id).unwrap().iter().flat_map(|s| s.children.iter().map(|c| c.name.clone()).chain(std::iter::once(s.name.clone()))).collect()
        };
        assert!(names(None).iter().any(|n| n == "tb"));
        assert!(names(Some("a.sqlite")).iter().any(|n| n == "ta"));
        session.set_active("a.sqlite").unwrap();
        assert!(names(None).iter().any(|n| n == "ta"));
        session.close_id(Some("a.sqlite")).unwrap();
        // active falls back to remaining
        assert!(names(None).iter().any(|n| n == "tb"));
        assert!(session.set_active("a.sqlite").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mysql_export_import_smoke() {
        let session = SessionState::new();
        let opened = session.open(fake_conn(
            "mysql",
            ConnectionConfig {
                host: Some("127.0.0.1".into()),
                port: Some(3306),
                user: Some("root".into()),
                password: Some("redev".into()),
                database: Some("re_dbviewer".into()),
                ..Default::default()
            },
            Permissions::default(),
        ));
        if let Err(e) = opened {
            eprintln!("skip mysql smoke: {e}");
            return;
        }

        let csv = session.export_table_csv("users", &[], None).unwrap();
        assert!(csv.contains("email"));

        let sql = session.export_table_sql("users", true, true, &[], None).unwrap();
        assert!(sql.to_uppercase().contains("CREATE TABLE"));
        assert!(sql.contains("INSERT INTO"));
    }

    // ---- MCP read-only session (plan 14 §3.9) ----

    use std::time::Duration;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("redbv-ro-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn open_ro(engine: &str, cfg: ConnectionConfig) -> SessionState {
        let s = SessionState::new_readonly();
        // stored connection allows everything: the hardened open must override it
        s.open(fake_conn(engine, cfg, Permissions::default())).unwrap();
        s
    }

    fn url_cfg(url: &str, def_port: u16) -> ConnectionConfig {
        let rest = url.split_once("://").map_or(url, |(_, r)| r);
        let (auth, hostdb) = rest.rsplit_once('@').unwrap_or(("", rest));
        let (user, pass) = auth.split_once(':').unwrap_or((auth, ""));
        let (hostport, db) = hostdb.split_once('/').unwrap_or((hostdb, ""));
        let (host, port) = hostport.rsplit_once(':').unwrap_or((hostport, ""));
        ConnectionConfig {
            host: Some(host.into()),
            port: Some(port.parse().unwrap_or(def_port)),
            user: Some(user.into()),
            password: Some(pass.into()),
            database: Some(db.split('?').next().unwrap_or("").into()),
            ..Default::default()
        }
    }

    const T15: Duration = Duration::from_secs(15);

    #[test]
    fn readonly_requires_hardened_session() {
        let d = tmp("plain");
        let p = d.join("t.sqlite");
        rusqlite::Connection::open(&p).unwrap().execute_batch("CREATE TABLE t(x)").unwrap();
        let s = SessionState::new();
        s.open(fake_conn("sqlite", ConnectionConfig::sqlite_path(p.to_string_lossy()), Permissions::default())).unwrap();
        assert!(s.run_readonly_capped_on("test", "SELECT 1", 5, T15).is_err());
    }

    #[test]
    fn sqlite_readonly_session_blocks_writes_even_when_guard_bypassed() {
        let d = tmp("sqlite");
        let p = d.join("t.sqlite");
        rusqlite::Connection::open(&p)
            .unwrap()
            .execute_batch("CREATE TABLE t(x INTEGER); WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<1000) INSERT INTO t SELECT i FROM c;")
            .unwrap();
        let s = open_ro("sqlite", ConnectionConfig::sqlite_path(p.to_string_lossy()));
        // permissions were forced off
        let perms = s.with_target(Some("test"), |c, _| Ok(c.permissions.clone())).unwrap();
        assert!(perms.allow_select && !perms.allow_insert && !perms.allow_update && !perms.allow_delete && !perms.allow_ddl);
        assert!(s.run_sql_on(Some("test"), "UPDATE t SET x=0").is_err());
        // cap: reads max_rows rows, not 1000
        let r = s.run_readonly_capped_on("test", "SELECT x FROM t", 301, T15).unwrap();
        assert_eq!(r.rows.len(), 301);
        // guard bypassed: restore full permissions inside the session, the engine must still refuse
        let arc = s.sessions.lock().unwrap().get("test").cloned().unwrap();
        arc.lock().unwrap().connection.permissions = Permissions::default();
        for sql in ["UPDATE t SET x=0", "INSERT INTO t VALUES (1)", "DROP TABLE t", "CREATE TABLE u(a)"] {
            assert!(s.run_readonly_capped_on("test", sql, 5, T15).is_err(), "{sql}");
        }
        let n = rusqlite::Connection::open(&p).unwrap().query_row("SELECT count(*) FROM t", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(n, 1000);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn sqlite_readonly_timeout_cancels() {
        let d = tmp("sqlite-to");
        let p = d.join("t.sqlite");
        rusqlite::Connection::open(&p).unwrap().execute_batch("CREATE TABLE t(x)").unwrap();
        let s = open_ro("sqlite", ConnectionConfig::sqlite_path(p.to_string_lossy()));
        let t = std::time::Instant::now();
        let e = s
            .run_readonly_capped_on(
                "test",
                "WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c) SELECT count(*) FROM c",
                10,
                Duration::from_secs(1),
            )
            .unwrap_err();
        assert!(e.contains("timeout"), "{e}");
        assert!(t.elapsed() < Duration::from_secs(5));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(feature = "engine-duckdb")]
    #[test]
    fn duckdb_readonly_session_blocks_writes_and_file_reads() {
        let d = tmp("duck");
        let p = d.join("t.duckdb");
        {
            let c = ::duckdb::Connection::open(&p).unwrap();
            c.execute_batch("CREATE TABLE t AS SELECT * FROM range(1000) r(x)").unwrap();
        }
        let cfg = ConnectionConfig { path: Some(p.to_string_lossy().into()), ..Default::default() };
        let s = open_ro("duckdb", cfg);
        let r = s.run_readonly_capped_on("test", "SELECT x FROM t", 301, T15).unwrap();
        assert_eq!(r.rows.len(), 301);
        let arc = s.sessions.lock().unwrap().get("test").cloned().unwrap();
        arc.lock().unwrap().connection.permissions = Permissions::default();
        for sql in [
            "SELECT * FROM read_csv('/etc/hosts')",
            "SELECT * FROM read_text('/etc/hosts')",
            "SELECT * FROM '/etc/hosts'",
            "SELECT * FROM glob('/etc/*')",
            "INSERT INTO t VALUES (1)",
            "DROP TABLE t",
            "COPY t TO '/tmp/redbv-ro-out.csv'",
            "ATTACH '/tmp/redbv-ro-x.db'",
            "SET enable_external_access=true",
        ] {
            assert!(s.run_readonly_capped_on("test", sql, 5, T15).is_err(), "{sql}");
        }
        assert!(!std::path::Path::new("/tmp/redbv-ro-out.csv").exists());
        let n = s.run_readonly_capped_on("test", "SELECT count(*) FROM t", 5, T15).unwrap();
        assert_eq!(n.rows[0][0], serde_json::json!(1000));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    #[ignore]
    fn mcp_live_session_pg() {
        let Ok(url) = std::env::var("REDBV_PG_URL") else { return };
        let cfg = url_cfg(&url, 5432);
        let admin = SessionState::new();
        admin.open(fake_conn("postgres", cfg.clone(), Permissions::default())).unwrap();
        let _ = admin.run_sql_on(None, "DROP TABLE IF EXISTS public.mcp_x");
        admin.run_sql_on(None, "DROP TABLE IF EXISTS public.mcp_sentinel").unwrap();
        admin.run_sql_on(None, "CREATE TABLE public.mcp_sentinel(id int)").unwrap();
        admin.run_sql_on(None, "INSERT INTO public.mcp_sentinel VALUES (1),(2),(3)").unwrap();
        let s = open_ro("postgres", cfg);
        let t = std::time::Instant::now();
        let r = s.run_readonly_capped_on("test", "SELECT g FROM generate_series(1,10000000) g", 301, T15).unwrap();
        assert_eq!(r.rows.len(), 301);
        assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
        // session still usable after the early stop
        assert_eq!(s.run_readonly_capped_on("test", "SELECT 1", 5, T15).unwrap().rows.len(), 1);
        // bypass the guard
        let arc = s.sessions.lock().unwrap().get("test").cloned().unwrap();
        arc.lock().unwrap().connection.permissions = Permissions::default();
        let e = s
            .run_readonly_capped_on("test", "WITH d AS (DELETE FROM public.mcp_sentinel RETURNING *) SELECT * FROM d", 10, T15)
            .unwrap_err();
        assert!(e.contains("read-only transaction"), "{e}");
        assert!(s.run_readonly_capped_on("test", "SELECT * INTO public.mcp_x FROM public.mcp_sentinel", 10, T15).is_err());
        assert!(s.run_readonly_capped_on("test", "INSERT INTO public.mcp_sentinel VALUES (9)", 10, T15).is_err());
        let e = s.run_readonly_capped_on("test", "SELECT pg_sleep(5)", 10, Duration::from_secs(1)).unwrap_err();
        assert!(e.contains("cancel") || e.contains("timeout"), "{e}");
        let n = admin.run_sql_on(None, "SELECT count(*) FROM public.mcp_sentinel").unwrap();
        assert_eq!(n.rows[0][0], serde_json::json!(3));
        assert!(admin.run_sql_on(None, "SELECT * FROM public.mcp_x").is_err());
        admin.run_sql_on(None, "DROP TABLE public.mcp_sentinel").unwrap();
    }

    #[test]
    #[ignore]
    fn mcp_live_session_mysql() {
        let Ok(url) = std::env::var("REDBV_MYSQL_URL") else { return };
        let cfg = url_cfg(&url, 3306);
        let admin = SessionState::new();
        admin.open(fake_conn("mysql", cfg.clone(), Permissions::default())).unwrap();
        admin.run_sql_on(None, "DROP TABLE IF EXISTS mcp_sentinel").unwrap();
        admin.run_sql_on(None, "CREATE TABLE mcp_sentinel(id int)").unwrap();
        admin.run_sql_on(None, "INSERT INTO mcp_sentinel VALUES (1),(2),(3)").unwrap();
        let s = open_ro("mysql", cfg);
        let r = s
            .run_readonly_capped_on("test", "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c WHERE n<1000000) SELECT n FROM c", 301, T15);
        // recursion limit may reject this; the cap must hold when it works
        if let Ok(r) = r {
            assert_eq!(r.rows.len(), 301);
        }
        let arc = s.sessions.lock().unwrap().get("test").cloned().unwrap();
        arc.lock().unwrap().connection.permissions = Permissions::default();
        let e = s.run_readonly_capped_on("test", "UPDATE mcp_sentinel SET id=0", 10, T15).unwrap_err();
        assert!(e.contains("1792") || e.to_lowercase().contains("read only"), "{e}");
        assert!(s.run_readonly_capped_on("test", "DELETE FROM mcp_sentinel", 10, T15).is_err());
        let t = std::time::Instant::now();
        let _ = s.run_readonly_capped_on("test", "SELECT SLEEP(5)", 10, Duration::from_secs(1));
        assert!(t.elapsed() < Duration::from_secs(4), "{:?}", t.elapsed());
        let n = admin.run_sql_on(None, "SELECT count(*) FROM mcp_sentinel").unwrap();
        assert_eq!(n.rows[0][0].to_string().trim_matches('"'), "3");
        admin.run_sql_on(None, "DROP TABLE mcp_sentinel").unwrap();
    }

    #[test]
    #[ignore]
    fn mcp_live_session_clickhouse() {
        let Ok(url) = std::env::var("REDBV_CLICKHOUSE_URL") else { return };
        let cfg = url_cfg(&url, 8123);
        let admin = SessionState::new();
        admin.open(fake_conn("clickhouse", cfg.clone(), Permissions::default())).unwrap();
        admin.run_sql_on(None, "DROP TABLE IF EXISTS mcp_sentinel").unwrap();
        admin.run_sql_on(None, "CREATE TABLE mcp_sentinel(id Int32) ENGINE=Memory").unwrap();
        admin.run_sql_on(None, "INSERT INTO mcp_sentinel VALUES (1),(2),(3)").unwrap();
        let s = open_ro("clickhouse", cfg);
        let t = std::time::Instant::now();
        let r = s.run_readonly_capped_on("test", "SELECT number FROM numbers(100000000)", 301, T15).unwrap();
        assert_eq!(r.rows.len(), 301);
        assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
        let arc = s.sessions.lock().unwrap().get("test").cloned().unwrap();
        arc.lock().unwrap().connection.permissions = Permissions::default();
        let e = s.run_readonly_capped_on("test", "INSERT INTO mcp_sentinel VALUES (9)", 10, T15).unwrap_err();
        assert!(e.to_uppercase().contains("READONLY") || e.to_lowercase().contains("readonly"), "{e}");
        assert!(s.run_readonly_capped_on("test", "DROP TABLE mcp_sentinel", 10, T15).is_err());
        let n = admin.run_sql_on(None, "SELECT count() FROM mcp_sentinel").unwrap();
        assert_eq!(n.rows[0][0].to_string().trim_matches('"'), "3");
        admin.run_sql_on(None, "DROP TABLE mcp_sentinel").unwrap();
    }
}

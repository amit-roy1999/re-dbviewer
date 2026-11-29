// Pure SQL builders for PostgreSQL / MySQL admin views (plan 09 §3.5).
// Identifiers are quoted per part (a dot inside a name is part of the name, unlike dbApi.quoteIdent).

export const isMy = (engine: string) => engine === "mysql" || engine === "mariadb";

/** Quote ONE identifier part for the engine. */
export function qIdent(engine: string, ident: string): string {
  const q = isMy(engine) ? "`" : '"';
  return `${q}${ident.split(q).join(q + q)}${q}`;
}

/** schema.name (schema omitted when empty). */
export function qTable(engine: string, schema: string, name: string): string {
  return schema ? `${qIdent(engine, schema)}.${qIdent(engine, name)}` : qIdent(engine, name);
}

export type MaintOp =
  | "vacuum" | "vacuumAnalyze" | "vacuumFull" | "analyze" | "reindex" | "reindexConcurrently" // PG
  | "myAnalyze" | "myOptimize" | "myCheck"; // MySQL

const PG_OPS: Record<string, string> = {
  vacuum: "VACUUM",
  vacuumAnalyze: "VACUUM (ANALYZE)",
  vacuumFull: "VACUUM (FULL)",
  analyze: "ANALYZE",
  reindex: "REINDEX TABLE",
  reindexConcurrently: "REINDEX TABLE CONCURRENTLY",
};
const MY_OPS: Record<string, string> = {
  myAnalyze: "ANALYZE TABLE",
  myOptimize: "OPTIMIZE TABLE",
  myCheck: "CHECK TABLE",
};

export function maintenanceSql(engine: string, op: MaintOp, table: { schema: string; name: string }): string {
  const verbs = isMy(engine) ? MY_OPS : engine === "postgres" ? PG_OPS : null;
  const verb = verbs && Object.prototype.hasOwnProperty.call(verbs, op) ? verbs[op] : null;
  if (!verb) throw new Error(`Maintenance operation ${String(op)} is not supported for ${engine}`);
  if (!table.name) throw new Error("Table name required");
  return `${verb} ${qTable(engine, table.schema, table.name)}`;
}

export const MAINT_OPS: Record<string, { op: MaintOp; label: string; warn?: string }[]> = {
  postgres: [
    { op: "vacuum", label: "VACUUM" },
    { op: "vacuumAnalyze", label: "VACUUM ANALYZE" },
    { op: "vacuumFull", label: "VACUUM FULL", warn: "ACCESS EXCLUSIVE lock, rewrites table" },
    { op: "analyze", label: "ANALYZE" },
    { op: "reindex", label: "REINDEX", warn: "Locks writes on the table while indexes are rebuilt" },
    { op: "reindexConcurrently", label: "REINDEX CONCURRENTLY (PG 12+)" },
  ],
  mysql: [
    { op: "myAnalyze", label: "ANALYZE TABLE" },
    { op: "myOptimize", label: "OPTIMIZE TABLE", warn: "Rebuilds the table and locks it while running" },
    { op: "myCheck", label: "CHECK TABLE" },
  ],
};
MAINT_OPS.mariadb = MAINT_OPS.mysql;

// ---- Row-level security ----
export type PolicySpec = {
  schema: string; table: string; name: string; permissive: boolean;
  command: "ALL" | "SELECT" | "INSERT" | "UPDATE" | "DELETE";
  roles: string[]; using: string; withCheck: string;
};

const POLICY_CMDS = ["ALL", "SELECT", "INSERT", "UPDATE", "DELETE"];
const pg = (s: string) => qIdent("postgres", s);
const pgTable = (schema: string, table: string) => qTable("postgres", schema, table);

function roleList(roles: string[]): string {
  const r = roles.map((x) => x.trim()).filter(Boolean);
  if (!r.length) return "PUBLIC";
  return r.map((x) => (x.toLowerCase() === "public" ? "PUBLIC" : pg(x))).join(", ");
}
const usingApplies = (c: string) => c !== "INSERT";
const checkApplies = (c: string) => c === "ALL" || c === "INSERT" || c === "UPDATE";

function clauses(p: PolicySpec): string {
  let s = "";
  if (usingApplies(p.command) && p.using.trim()) s += ` USING (${p.using.trim()})`;
  if (checkApplies(p.command) && p.withCheck.trim()) s += ` WITH CHECK (${p.withCheck.trim()})`;
  return s;
}

export function createPolicySql(p: PolicySpec): string {
  if (!POLICY_CMDS.includes(p.command)) throw new Error(`Invalid policy command ${p.command}`);
  if (!p.name) throw new Error("Policy name required");
  return `CREATE POLICY ${pg(p.name)} ON ${pgTable(p.schema, p.table)} AS ${p.permissive ? "PERMISSIVE" : "RESTRICTIVE"} FOR ${p.command} TO ${roleList(p.roles)}${clauses(p)}`;
}

export function dropPolicySql(p: Pick<PolicySpec, "schema" | "table" | "name">): string {
  return `DROP POLICY ${pg(p.name)} ON ${pgTable(p.schema, p.table)}`;
}

/** ALTER POLICY when possible; DROP + CREATE (two lines joined by ";\n") when kind/command/target changed or a clause must be removed. */
export function alterPolicySql(old: PolicySpec, p: PolicySpec): string {
  const sameTarget =
    old.schema === p.schema && old.table === p.table && old.permissive === p.permissive && old.command === p.command;
  const dropsClause =
    (usingApplies(p.command) && !!old.using.trim() && !p.using.trim()) ||
    (checkApplies(p.command) && !!old.withCheck.trim() && !p.withCheck.trim());
  if (!sameTarget || dropsClause) return `${dropPolicySql(old)};\n${createPolicySql(p)}`;
  const target = pgTable(p.schema, p.table);
  const lines: string[] = [];
  if (old.name !== p.name) lines.push(`ALTER POLICY ${pg(old.name)} ON ${target} RENAME TO ${pg(p.name)}`);
  lines.push(`ALTER POLICY ${pg(p.name)} ON ${target} TO ${roleList(p.roles)}${clauses(p)}`);
  return lines.join(";\n");
}

const RLS_WHAT = {
  enable: "ENABLE ROW LEVEL SECURITY",
  disable: "DISABLE ROW LEVEL SECURITY",
  force: "FORCE ROW LEVEL SECURITY",
  noforce: "NO FORCE ROW LEVEL SECURITY",
} as const;

export function rlsToggleSql(schema: string, table: string, what: keyof typeof RLS_WHAT): string {
  const w = Object.prototype.hasOwnProperty.call(RLS_WHAT, what) ? RLS_WHAT[what] : null;
  if (!w) throw new Error(`Invalid RLS action ${String(what)}`);
  return `ALTER TABLE ${pgTable(schema, table)} ${w}`;
}

export function extensionSql(action: "install" | "update" | "drop", name: string, schema?: string, cascade?: boolean): string {
  const n = pg(name);
  const c = cascade ? " CASCADE" : "";
  if (action === "install") return `CREATE EXTENSION IF NOT EXISTS ${n}${schema ? ` SCHEMA ${pg(schema)}` : ""}${c}`;
  if (action === "update") return `ALTER EXTENSION ${n} UPDATE`;
  if (action === "drop") return `DROP EXTENSION ${n}${c}`;
  throw new Error(`Invalid extension action ${String(action)}`);
}

// ---- Locks (normalized columns: id, blocked_by, user, state, wait, duration, query) ----
const PG_LOCKS_SQL = `SELECT a.pid::text AS id, array_to_string(pg_blocking_pids(a.pid), ',') AS blocked_by, a.usename::text AS "user", a.state::text AS state, concat_ws(':', a.wait_event_type, a.wait_event) AS wait, (now() - a.query_start)::text AS duration, a.query::text AS query FROM pg_stat_activity a WHERE a.pid <> pg_backend_pid() AND (cardinality(pg_blocking_pids(a.pid)) > 0 OR a.pid IN (SELECT unnest(pg_blocking_pids(b.pid)) FROM pg_stat_activity b)) ORDER BY a.query_start`;

const MYSQL_WAITS = `performance_schema.data_lock_waits w JOIN performance_schema.threads rt ON rt.THREAD_ID = w.REQUESTING_THREAD_ID JOIN performance_schema.threads bt ON bt.THREAD_ID = w.BLOCKING_THREAD_ID`;
const MYSQL_LOCKS_SQL = `SELECT CAST(p.ID AS CHAR) AS id, COALESCE((SELECT GROUP_CONCAT(DISTINCT bt.PROCESSLIST_ID) FROM ${MYSQL_WAITS} WHERE rt.PROCESSLIST_ID = p.ID), '') AS blocked_by, p.USER AS \`user\`, p.STATE AS state, p.COMMAND AS wait, CAST(p.TIME AS CHAR) AS duration, p.INFO AS query FROM information_schema.PROCESSLIST p WHERE p.ID IN (SELECT rt.PROCESSLIST_ID FROM ${MYSQL_WAITS}) OR p.ID IN (SELECT bt.PROCESSLIST_ID FROM ${MYSQL_WAITS}) ORDER BY p.TIME DESC`;

const MARIA_WAITS = `information_schema.INNODB_LOCK_WAITS w`;
const MARIADB_LOCKS_SQL = `SELECT CAST(t.trx_mysql_thread_id AS CHAR) AS id, COALESCE((SELECT GROUP_CONCAT(DISTINCT bt.trx_mysql_thread_id) FROM ${MARIA_WAITS} JOIN information_schema.INNODB_TRX bt ON bt.trx_id = w.blocking_trx_id WHERE w.requesting_trx_id = t.trx_id), '') AS blocked_by, p.USER AS \`user\`, t.trx_state AS state, COALESCE(t.trx_operation_state, '') AS wait, CAST(p.TIME AS CHAR) AS duration, COALESCE(t.trx_query, p.INFO) AS query FROM information_schema.INNODB_TRX t LEFT JOIN information_schema.PROCESSLIST p ON p.ID = t.trx_mysql_thread_id WHERE t.trx_id IN (SELECT requesting_trx_id FROM ${MARIA_WAITS}) OR t.trx_id IN (SELECT blocking_trx_id FROM ${MARIA_WAITS}) ORDER BY p.TIME DESC`;

export function locksSql(engine: string): string {
  if (engine === "postgres") return PG_LOCKS_SQL;
  if (engine === "mysql") return MYSQL_LOCKS_SQL;
  if (engine === "mariadb") return MARIADB_LOCKS_SQL;
  throw new Error(`Locks view is not available for ${engine}`);
}

/** Terminate/kill statement for a validated numeric session id. */
export function terminateSql(engine: string, id: string): string {
  if (!/^\d+$/.test(id)) throw new Error("Invalid session id");
  return engine === "postgres" ? `SELECT pg_terminate_backend(${id})` : `KILL ${id}`;
}

// ---- Static catalog queries ----
export const PG_RLS_TABLES_SQL = `SELECT n.nspname::text AS schema, c.relname::text AS "table", c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' ORDER BY 1, 2`;

export const PG_POLICIES_SQL = `SELECT schemaname::text AS schema, tablename::text AS "table", policyname::text AS name, permissive::text AS permissive, array_to_string(roles, ',') AS roles, cmd::text AS command, qual::text AS "using", with_check::text AS with_check FROM pg_policies ORDER BY 1, 2, 3`;

export const PG_AVAILABLE_EXT_SQL = `SELECT name::text AS name, default_version::text AS default_version, installed_version::text AS installed_version, comment::text AS comment FROM pg_available_extensions ORDER BY (installed_version IS NULL), name`;

export const PG_TABLESPACES_SQL = `SELECT spcname::text AS name, pg_get_userbyid(spcowner)::text AS owner, COALESCE(NULLIF(pg_tablespace_location(oid), ''), '(data directory)') AS location, pg_size_pretty(pg_tablespace_size(oid)) AS size FROM pg_tablespace ORDER BY 1`;

export const PG_STATEMENTS_INSTALLED_SQL = `SELECT count(*)::int AS installed FROM pg_extension WHERE extname = 'pg_stat_statements'`;

export const PG_TOP_QUERIES_SQL = `SELECT query::text AS query, calls, round(total_exec_time::numeric, 2) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms, round(stddev_exec_time::numeric, 2) AS stddev_ms, rows, shared_blks_hit, shared_blks_read, round(100.0 * shared_blks_hit / NULLIF(shared_blks_hit + shared_blks_read, 0), 1) AS hit_pct FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 50`;

export const PG_STATEMENTS_RESET_SQL = `SELECT pg_stat_statements_reset()`;

export const MYSQL_TOP_QUERIES_SQL = `SELECT DIGEST_TEXT AS query, COUNT_STAR AS calls, ROUND(SUM_TIMER_WAIT / 1000000000, 2) AS total_ms, ROUND(AVG_TIMER_WAIT / 1000000000, 2) AS mean_ms, SUM_ROWS_EXAMINED AS rows_examined, SUM_ROWS_SENT AS rows_sent, SUM_NO_INDEX_USED AS no_index_used, SCHEMA_NAME AS \`schema\` FROM performance_schema.events_statements_summary_by_digest ORDER BY SUM_TIMER_WAIT DESC LIMIT 50`;

export const MYSQL_INNODB_STATUS_SQL = `SHOW ENGINE INNODB STATUS`;

/** Maintenance table checklist sources. */
export const PG_STAT_TABLES_SQL = `SELECT schemaname::text AS schema, relname::text AS "table", n_live_tup AS live_tuples, n_dead_tup AS dead_tuples, last_vacuum::text AS last_vacuum, last_autovacuum::text AS last_autovacuum, last_analyze::text AS last_analyze, last_autoanalyze::text AS last_autoanalyze FROM pg_stat_user_tables ORDER BY n_dead_tup DESC, 1, 2`;

export const MYSQL_MAINT_TABLES_SQL = `SELECT TABLE_SCHEMA AS \`schema\`, TABLE_NAME AS \`table\`, TABLE_ROWS AS table_rows, DATA_LENGTH AS data_length, DATA_FREE AS data_free, UPDATE_TIME AS update_time FROM information_schema.TABLES WHERE TABLE_TYPE = 'BASE TABLE' AND TABLE_SCHEMA = DATABASE() ORDER BY DATA_FREE DESC, 1, 2`;

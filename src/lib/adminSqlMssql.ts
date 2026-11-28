/** SQL Server admin queries. Every statement is ONE read-only SELECT (no `;`, no side-effect functions). */
import type { AdminTab } from "@/lib/adminSql";
import type { AdminViewId } from "@/lib/adminNav";

export type MssqlViewId =
  | "serverStatus"
  | "connections"
  | "queryMonitor"
  | "queryMonitorRunning"
  | "queryMonitorRecent"
  | "locks"
  | "users"
  | "variables"
  | "mssqlDatabases"
  | "mssqlJobs"
  | "mssqlIndexes"
  | "waitEvents"
  | "perfDashboard"
  | "replication";

export type MssqlSection = { label: string; sql: string; emptyText?: string };
export type MssqlView = {
  title: string;
  sections: MssqlSection[];
  /** Column holding the session id; when set the view shows a Kill button per row. */
  killColumn?: string;
};

/** Waits that are idle/housekeeping noise; excluded from Wait Events. `%` entries use LIKE. */
export const MSSQL_BENIGN_WAITS = [
  "SLEEP_%",
  "BROKER_%",
  "XE_%",
  "SQLTRACE_%",
  "HADR_%_SLEEP",
  "DIRTY_PAGE_POLL",
  "LAZYWRITER_SLEEP",
  "CHECKPOINT_QUEUE",
  "REQUEST_FOR_DEADLOCK_SEARCH",
  "LOGMGR_QUEUE",
  "FT_IFTS_SCHEDULER_IDLE_WAIT",
  "FT_IFTSHC_MUTEX",
  "WAITFOR",
  "WAIT_XTP_%",
  "SP_SERVER_DIAGNOSTICS_SLEEP",
  "CLR_AUTO_EVENT",
  "CLR_MANUAL_EVENT",
  "ONDEMAND_TASK_QUEUE",
  "QDS_%",
  "SOS_WORK_DISPATCHER",
  "PVS_PREALLOCATE",
  "PWAIT_ALL_COMPONENTS_INITIALIZED",
  "PREEMPTIVE_OS_FLUSHFILEBUFFERS",
  "DISPATCHER_QUEUE_SEMAPHORE",
  "PARALLEL_REDO_%",
  "REDO_THREAD_PENDING_WORK",
  "UCS_%",
];

const benignClause = MSSQL_BENIGN_WAITS.map((w) => `wait_type NOT LIKE '${w}'`).join(" AND ");

const SESSION_TEXT =
  "FROM sys.dm_exec_sessions s LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t";

export const MSSQL_VIEWS: Record<MssqlViewId, MssqlView> = {
  serverStatus: {
    title: "Server Status",
    sections: [
      {
        label: "Instance",
        sql: "SELECT @@SERVERNAME AS server_name, CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition, CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) AS product_version, CAST(SERVERPROPERTY('ProductLevel') AS nvarchar(64)) AS product_level, CAST(SERVERPROPERTY('EngineEdition') AS nvarchar(16)) AS engine_edition",
      },
      {
        label: "Resources",
        sql: "SELECT CAST(sqlserver_start_time AS nvarchar(30)) AS started, cpu_count, physical_memory_kb / 1024 AS physical_memory_mb FROM sys.dm_os_sys_info",
      },
      { label: "Version", sql: "SELECT @@VERSION AS version" },
    ],
  },
  connections: {
    title: "Client Connections",
    killColumn: "session_id",
    sections: [
      {
        label: "Sessions",
        sql: `SELECT s.session_id, s.login_name, s.host_name, s.program_name, DB_NAME(s.database_id) AS database_name, s.status, r.command, r.wait_type, s.cpu_time AS cpu_ms, LEFT(t.text, 300) AS query ${SESSION_TEXT} WHERE s.is_user_process = 1 AND s.session_id <> @@SPID ORDER BY s.session_id`,
        emptyText: "No other user sessions.",
      },
    ],
  },
  queryMonitorRunning: {
    title: "Query Monitor",
    killColumn: "session_id",
    sections: [
      {
        label: "Running now",
        sql: "SELECT r.session_id, s.login_name, DB_NAME(r.database_id) AS database_name, r.status, r.command, r.wait_type, r.wait_time AS wait_ms, r.cpu_time AS cpu_ms, r.total_elapsed_time AS elapsed_ms, r.blocking_session_id, LEFT(t.text, 300) AS query FROM sys.dm_exec_requests r JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t WHERE s.is_user_process = 1 AND r.session_id <> @@SPID ORDER BY r.total_elapsed_time DESC",
        emptyText: "No running queries right now.",
      },
    ],
  },
  queryMonitorRecent: {
    title: "Query Monitor",
    sections: [
      {
        label: "Top by elapsed time",
        sql: "SELECT TOP 50 qs.execution_count, qs.total_elapsed_time / 1000 AS total_ms, qs.total_elapsed_time / NULLIF(qs.execution_count, 0) / 1000 AS avg_ms, qs.total_worker_time / 1000 AS cpu_ms, qs.total_logical_reads, CAST(qs.last_execution_time AS nvarchar(30)) AS last_executed, LEFT(t.text, 300) AS query FROM sys.dm_exec_query_stats qs CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) t ORDER BY qs.total_elapsed_time DESC",
        emptyText: "No statement stats yet.",
      },
    ],
  },
  // Both panes; the view component shows one at a time. Not used for routing a single tab.
  queryMonitor: { title: "Query Monitor", sections: [] },
  locks: {
    title: "Locks / Blocking",
    killColumn: "id",
    sections: [
      {
        label: "Blocking chains",
        // Normalised columns: id, blocked_by, user, state, wait, duration (ms), query.
        sql: "SELECT r.session_id AS id, CAST(r.blocking_session_id AS nvarchar(10)) AS blocked_by, ISNULL(s.login_name, '') AS [user], CAST(r.status AS nvarchar(30)) AS state, ISNULL(r.wait_type, '') AS wait, CAST(r.total_elapsed_time AS bigint) AS duration, ISNULL(LEFT(t.text, 300), '') AS query FROM sys.dm_exec_requests r JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t WHERE r.blocking_session_id <> 0 UNION ALL SELECT s.session_id, '', ISNULL(s.login_name, ''), CAST(s.status AS nvarchar(30)), ISNULL(r.wait_type, ''), CAST(ISNULL(r.total_elapsed_time, 0) AS bigint), ISNULL(LEFT(t.text, 300), '') FROM sys.dm_exec_sessions s LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t WHERE s.session_id IN (SELECT blocking_session_id FROM sys.dm_exec_requests WHERE blocking_session_id <> 0) AND ISNULL(r.blocking_session_id, 0) = 0 ORDER BY id",
        emptyText: "No blocking right now.",
      },
    ],
  },
  users: {
    title: "Logins and Roles",
    sections: [
      {
        label: "Server logins and roles",
        sql: "SELECT name, type_desc, is_disabled, CAST(create_date AS nvarchar(30)) AS created, default_database_name FROM sys.server_principals WHERE type IN ('S', 'U', 'G', 'R') ORDER BY type_desc, name",
      },
      {
        label: "Server role members",
        sql: "SELECT r.name AS role, m.name AS member FROM sys.server_role_members rm JOIN sys.server_principals r ON r.principal_id = rm.role_principal_id JOIN sys.server_principals m ON m.principal_id = rm.member_principal_id ORDER BY r.name, m.name",
      },
      {
        label: "Database users and roles",
        sql: "SELECT name, type_desc, authentication_type_desc, default_schema_name FROM sys.database_principals WHERE type IN ('S', 'U', 'G', 'R', 'E', 'X') ORDER BY type_desc, name",
      },
      {
        label: "Database permissions (first 500)",
        sql: "SELECT TOP 500 pr.name AS principal, p.state_desc, p.permission_name, p.class_desc, CASE WHEN p.class = 1 THEN OBJECT_SCHEMA_NAME(p.major_id) + '.' + OBJECT_NAME(p.major_id) END AS object FROM sys.database_permissions p JOIN sys.database_principals pr ON pr.principal_id = p.grantee_principal_id ORDER BY pr.name, p.permission_name",
      },
    ],
  },
  variables: {
    title: "Server Configuration",
    sections: [
      {
        label: "sys.configurations",
        sql: "SELECT name, CAST(value AS nvarchar(60)) AS value, CAST(value_in_use AS nvarchar(60)) AS value_in_use, is_dynamic, is_advanced FROM sys.configurations ORDER BY name",
      },
    ],
  },
  mssqlDatabases: {
    title: "Databases and Files",
    sections: [
      {
        label: "Databases",
        sql: "SELECT name, state_desc, recovery_model_desc, compatibility_level, log_reuse_wait_desc, CAST(create_date AS nvarchar(30)) AS created FROM sys.databases ORDER BY name",
      },
      {
        label: "Files",
        sql: "SELECT DB_NAME(database_id) AS database_name, name AS logical_name, type_desc, CAST(size * 8 / 1024.0 AS decimal(18, 1)) AS size_mb, CASE WHEN is_percent_growth = 1 THEN CAST(growth AS nvarchar(10)) + ' %' ELSE CAST(growth * 8 / 1024 AS nvarchar(20)) + ' MB' END AS growth, physical_name FROM sys.master_files ORDER BY database_name, type_desc, name",
      },
    ],
  },
  mssqlJobs: {
    title: "Agent Jobs",
    sections: [
      {
        label: "Jobs",
        sql: "SELECT j.name AS job, j.enabled, c.name AS category, (SELECT TOP 1 CASE h.run_status WHEN 0 THEN 'Failed' WHEN 1 THEN 'Succeeded' WHEN 2 THEN 'Retry' WHEN 3 THEN 'Canceled' WHEN 4 THEN 'In progress' END FROM msdb.dbo.sysjobhistory h WHERE h.job_id = j.job_id AND h.step_id = 0 ORDER BY h.instance_id DESC) AS last_outcome, (SELECT TOP 1 CAST(h.run_date AS nvarchar(8)) + ' ' + RIGHT('000000' + CAST(h.run_time AS nvarchar(6)), 6) FROM msdb.dbo.sysjobhistory h WHERE h.job_id = j.job_id AND h.step_id = 0 ORDER BY h.instance_id DESC) AS last_run, (SELECT TOP 1 CAST(js.next_run_date AS nvarchar(8)) + ' ' + RIGHT('000000' + CAST(js.next_run_time AS nvarchar(6)), 6) FROM msdb.dbo.sysjobschedules js WHERE js.job_id = j.job_id AND js.next_run_date > 0 ORDER BY js.next_run_date, js.next_run_time) AS next_run FROM msdb.dbo.sysjobs j LEFT JOIN msdb.dbo.syscategories c ON c.category_id = j.category_id ORDER BY j.name",
        emptyText: "No Agent jobs defined.",
      },
    ],
  },
  mssqlIndexes: {
    title: "Index Usage and Missing Indexes",
    sections: [
      {
        label: "Index usage (current database, least used first)",
        sql: "SELECT TOP 200 OBJECT_SCHEMA_NAME(i.object_id) + '.' + OBJECT_NAME(i.object_id) AS table_name, i.name AS index_name, i.type_desc, ISNULL(u.user_seeks, 0) AS seeks, ISNULL(u.user_scans, 0) AS scans, ISNULL(u.user_lookups, 0) AS lookups, ISNULL(u.user_updates, 0) AS updates, CAST(u.last_user_seek AS nvarchar(30)) AS last_seek FROM sys.indexes i JOIN sys.objects o ON o.object_id = i.object_id AND o.type = 'U' AND o.is_ms_shipped = 0 LEFT JOIN sys.dm_db_index_usage_stats u ON u.object_id = i.object_id AND u.index_id = i.index_id AND u.database_id = DB_ID() WHERE i.name IS NOT NULL ORDER BY ISNULL(u.user_seeks, 0) + ISNULL(u.user_scans, 0) + ISNULL(u.user_lookups, 0), ISNULL(u.user_updates, 0) DESC",
      },
      {
        label: "Missing indexes (copy only, never auto-run)",
        sql: "SELECT TOP 50 CAST(gs.avg_total_user_cost * gs.avg_user_impact * (gs.user_seeks + gs.user_scans) AS decimal(38, 2)) AS improvement, gs.avg_user_impact AS impact_pct, gs.user_seeks, gs.user_scans, d.statement AS table_name, d.equality_columns, d.inequality_columns, d.included_columns, 'CREATE NONCLUSTERED INDEX [IX_missing_' + CAST(d.index_handle AS nvarchar(10)) + '] ON ' + d.statement + ' (' + ISNULL(d.equality_columns, '') + CASE WHEN d.equality_columns IS NOT NULL AND d.inequality_columns IS NOT NULL THEN ', ' ELSE '' END + ISNULL(d.inequality_columns, '') + ')' + ISNULL(' INCLUDE (' + d.included_columns + ')', '') AS create_index FROM sys.dm_db_missing_index_group_stats gs JOIN sys.dm_db_missing_index_groups g ON g.index_group_handle = gs.group_handle JOIN sys.dm_db_missing_index_details d ON d.index_handle = g.index_handle WHERE d.database_id = DB_ID() ORDER BY improvement DESC",
        emptyText: "No missing-index suggestions.",
      },
    ],
  },
  waitEvents: {
    title: "Wait Events",
    sections: [
      {
        label: "Top waits (idle/benign waits excluded)",
        sql: `SELECT TOP 40 wait_type, waiting_tasks_count, wait_time_ms, signal_wait_time_ms, max_wait_time_ms FROM sys.dm_os_wait_stats WHERE wait_time_ms > 0 AND ${benignClause} ORDER BY wait_time_ms DESC`,
      },
    ],
  },
  perfDashboard: {
    title: "Dashboard",
    sections: [
      {
        label: "Performance counters (Batch Requests/sec is cumulative since start)",
        sql: "SELECT RTRIM(counter_name) AS counter, RTRIM(instance_name) AS instance, cntr_value AS value FROM sys.dm_os_performance_counters WHERE (RTRIM(object_name) LIKE '%:SQL Statistics' AND RTRIM(counter_name) = 'Batch Requests/sec') OR (RTRIM(object_name) LIKE '%:General Statistics' AND RTRIM(counter_name) = 'User Connections') OR (RTRIM(object_name) LIKE '%:Buffer Manager' AND RTRIM(counter_name) IN ('Page life expectancy', 'Buffer cache hit ratio'))",
      },
    ],
  },
  replication: {
    title: "Replication / Availability Groups",
    sections: [
      {
        label: "Availability group replicas",
        sql: "SELECT ag.name AS availability_group, ar.replica_server_name, DB_NAME(rs.database_id) AS database_name, rs.is_local, rs.synchronization_state_desc, rs.synchronization_health_desc, rs.log_send_queue_size, rs.redo_queue_size FROM sys.dm_hadr_database_replica_states rs JOIN sys.availability_replicas ar ON ar.replica_id = rs.replica_id AND ar.group_id = rs.group_id JOIN sys.availability_groups ag ON ag.group_id = rs.group_id ORDER BY ag.name, ar.replica_server_name",
        emptyText: "No availability groups.",
      },
    ],
  },
};

/** Fragmentation scan; slow on big databases, so only run on explicit button click. */
export const MSSQL_FRAGMENTATION_SQL =
  "SELECT TOP 100 OBJECT_SCHEMA_NAME(ps.object_id) + '.' + OBJECT_NAME(ps.object_id) AS table_name, i.name AS index_name, ps.index_type_desc, CAST(ps.avg_fragmentation_in_percent AS decimal(5, 1)) AS fragmentation_pct, ps.page_count FROM sys.dm_db_index_physical_stats(DB_ID(), NULL, NULL, NULL, 'LIMITED') ps JOIN sys.indexes i ON i.object_id = ps.object_id AND i.index_id = ps.index_id WHERE ps.page_count > 100 AND ps.index_id > 0 ORDER BY ps.avg_fragmentation_in_percent DESC";

/** Legacy AdminTab names (used by adminSql routing) mapped to a view id. */
const TAB_TO_VIEW: Partial<Record<AdminTab, MssqlViewId>> = {
  processes: "connections",
  status: "serverStatus",
  serverStatus: "serverStatus",
  variables: "variables",
  users: "users",
  performance: "perfDashboard",
  queryMonitorRunning: "queryMonitorRunning",
  queryMonitorRecent: "queryMonitorRecent",
  waitEvents: "waitEvents",
  replication: "replication",
};

/** SQL statements for a nav view id or legacy tab; `[]` when the engine has no query for it. */
export function mssqlAdminSql(view: AdminViewId | AdminTab): string[] {
  if (view === "queryMonitor")
    return [...MSSQL_VIEWS.queryMonitorRunning.sections, ...MSSQL_VIEWS.queryMonitorRecent.sections].map(
      (s) => s.sql,
    );
  const id = (view in MSSQL_VIEWS ? view : TAB_TO_VIEW[view as AdminTab]) as MssqlViewId | undefined;
  return id ? MSSQL_VIEWS[id].sections.map((s) => s.sql) : [];
}

/** `KILL <id>`; the id must be digits only (it comes from a result cell). */
export function mssqlKillSql(id: unknown): string {
  const s = String(id ?? "").trim();
  if (!/^\d+$/.test(s)) throw new Error("Invalid session id");
  return `KILL ${s}`;
}

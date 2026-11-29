/** Workbench-shaped Administration navigation. */

export type AdminViewId =
  | "serverStatus"
  | "connections"
  | "queryMonitor"
  | "users"
  | "variables"
  | "dataExport"
  | "dataImport"
  | "pgCatalog"
  | "startupShutdown"
  | "logs"
  | "optionsFile"
  | "perfDashboard"
  | "perfReports"
  | "waitEvents"
  | "replication"
  | "perfSchemaSetup"
  | "locks"
  | "maintenance"
  | "rls"
  | "topQueries"
  | "innodbStatus"
  | "mssqlDatabases"
  | "mssqlJobs"
  | "mssqlIndexes";

export type AdminEngine = "mysql" | "mariadb" | "postgres" | "mssql";
const MY_PG: AdminEngine[] = ["mysql", "mariadb", "postgres"];
const MY: AdminEngine[] = ["mysql", "mariadb"];

export type AdminNavItem = {
  id: AdminViewId;
  label: string;
  /** Omitted = mysql, mariadb, postgres (not mssql). */
  engines?: AdminEngine[];
};

export type AdminNavGroup = {
  id: string;
  label: string;
  items: AdminNavItem[];
};

export const ADMIN_NAV: AdminNavGroup[] = [
  {
    id: "management",
    label: "Management",
    items: [
      { id: "serverStatus", label: "Server Status", engines: [...MY_PG, "mssql"] },
      { id: "connections", label: "Client Connections", engines: [...MY_PG, "mssql"] },
      { id: "queryMonitor", label: "Query Monitor", engines: [...MY_PG, "mssql"] },
      { id: "locks", label: "Locks / Blocking", engines: [...MY_PG, "mssql"] },
      { id: "maintenance", label: "Maintenance", engines: MY_PG },
      { id: "users", label: "Users and Privileges", engines: [...MY_PG, "mssql"] },
      { id: "rls", label: "Row-Level Security", engines: ["postgres"] },
      { id: "variables", label: "Status and System Variables", engines: [...MY_PG, "mssql"] },
      { id: "mssqlDatabases", label: "Databases and Files", engines: ["mssql"] },
      { id: "mssqlJobs", label: "Agent Jobs", engines: ["mssql"] },
      { id: "dataExport", label: "Data Export", engines: [...MY_PG, "mssql"] },
      { id: "dataImport", label: "Data Import/Restore", engines: [...MY_PG, "mssql"] },
      { id: "pgCatalog", label: "PG Extensions / Sequences / Matviews" },
      { id: "innodbStatus", label: "InnoDB Status", engines: MY },
    ],
  },
  {
    id: "instance",
    label: "Instance",
    items: [
      { id: "startupShutdown", label: "Startup / Shutdown", engines: [...MY_PG, "mssql"] },
      { id: "logs", label: "Server Logs" },
      { id: "optionsFile", label: "Options File", engines: [...MY_PG, "mssql"] },
    ],
  },
  {
    id: "performance",
    label: "Performance",
    items: [
      { id: "perfDashboard", label: "Dashboard", engines: [...MY_PG, "mssql"] },
      { id: "perfReports", label: "Performance Reports" },
      { id: "waitEvents", label: "Wait Events", engines: [...MY_PG, "mssql"] },
      { id: "topQueries", label: "Top Queries", engines: ["postgres"] },
      { id: "mssqlIndexes", label: "Index Usage and Missing Indexes", engines: ["mssql"] },
      { id: "replication", label: "Replication / Topology", engines: [...MY_PG, "mssql"] },
      { id: "perfSchemaSetup", label: "Performance Schema Setup" },
    ],
  },
];

const MSSQL_LABELS: Partial<Record<AdminViewId, string>> = {
  users: "Logins and Roles",
  variables: "Server Configuration",
  replication: "Replication / Availability Groups",
};

/** Nav for one engine: filtered items, empty groups dropped, mssql labels. */
export function adminNavFor(engine: string): AdminNavGroup[] {
  return ADMIN_NAV.map((g) => ({
    ...g,
    items: g.items
      .filter((i) => (i.engines ?? MY_PG).includes(engine as AdminEngine))
      .map((i) => ({
        ...i,
        label: (engine === "mssql" && MSSQL_LABELS[i.id]) || i.label,
      })),
  })).filter((g) => g.items.length > 0);
}

export const DEFAULT_ADMIN_VIEW: AdminViewId = "serverStatus";

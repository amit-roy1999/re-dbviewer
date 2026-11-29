import type { Engine } from "@/types";

export type EngineFamily = "sql" | "document" | "keyvalue";

export function engineFamily(engine: Engine | string | null | undefined): EngineFamily {
  if (engine === "mongodb") return "document";
  if (engine === "redis") return "keyvalue";
  return "sql";
}

export function isSqlEngine(engine: Engine | string | null | undefined): boolean {
  return engineFamily(engine) === "sql";
}

export function engineLabel(engine: Engine | string): string {
  switch (engine) {
    case "sqlite":
      return "SQLite";
    case "postgres":
      return "PostgreSQL";
    case "mysql":
      return "MySQL";
    case "mariadb":
      return "MariaDB";
    case "mssql":
      return "SQL Server";
    case "duckdb":
      return "DuckDB";
    case "clickhouse":
      return "ClickHouse";
    case "mongodb":
      return "MongoDB";
    case "redis":
      return "Redis";
    default:
      return String(engine);
  }
}

export type EngineCaps = {
  fileBased: boolean;
  explain: "json" | "text" | "none";
  explainAnalyze: boolean;
  transactions: boolean;
  ddlEditor: boolean;
  fakeData: boolean;
  migrationTarget: boolean;
  sshTunnel: boolean;
};

const SQL_DEFAULT: EngineCaps = {
  fileBased: false,
  explain: "json",
  explainAnalyze: true,
  transactions: true,
  ddlEditor: true,
  fakeData: true,
  migrationTarget: true,
  sshTunnel: true,
};

const NONE: EngineCaps = {
  ...SQL_DEFAULT,
  explain: "none",
  explainAnalyze: false,
  transactions: false,
  ddlEditor: false,
  fakeData: false,
  migrationTarget: false,
};

/** Feature gates per engine. Existing engines keep today's behaviour. */
export function engineCaps(engine: Engine | string | null | undefined): EngineCaps {
  switch (engine) {
    case "sqlite":
      return { ...SQL_DEFAULT, fileBased: true, explainAnalyze: false, sshTunnel: false };
    case "duckdb":
      return {
        fileBased: true,
        explain: "text",
        explainAnalyze: true,
        transactions: true,
        ddlEditor: true,
        fakeData: false,
        migrationTarget: false,
        sshTunnel: false,
      };
    case "clickhouse":
      return {
        fileBased: false,
        explain: "text",
        explainAnalyze: false,
        transactions: false,
        ddlEditor: false,
        fakeData: false,
        migrationTarget: false,
        sshTunnel: true,
      };
    case "mongodb":
    case "redis":
      return NONE;
    default:
      return SQL_DEFAULT;
  }
}

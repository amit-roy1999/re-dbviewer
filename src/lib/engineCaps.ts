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
    case "mongodb":
      return "MongoDB";
    case "redis":
      return "Redis";
    default:
      return String(engine);
  }
}

import { invoke } from "@tauri-apps/api/core";

/** Estimated (`actual=false`) or actual showplan XML, one string per statement. */
export const mssqlShowplan = (sql: string, actual: boolean, connectionId?: string | null) =>
  invoke<string[]>("mssql_showplan", { sql, actual, connectionId });

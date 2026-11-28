import { describe, expect, it } from "vitest";
import { adminSql } from "@/lib/adminSql";
import {
  MSSQL_BENIGN_WAITS,
  MSSQL_FRAGMENTATION_SQL,
  MSSQL_VIEWS,
  mssqlAdminSql,
  mssqlKillSql,
} from "@/lib/adminSqlMssql";

const allSql = [
  ...Object.values(MSSQL_VIEWS).flatMap((v) => v.sections.map((s) => s.sql)),
  MSSQL_FRAGMENTATION_SQL,
];

describe("adminSqlMssql", () => {
  it("has SQL for every populated view", () => {
    expect(allSql.length).toBeGreaterThan(15);
  });

  it("every statement is a single SELECT/WITH", () => {
    for (const sql of allSql) {
      expect(sql).toMatch(/^(SELECT|WITH)\b/);
      expect(sql).not.toContain(";");
    }
  });

  it("never uses Postgres functions or side-effect calls", () => {
    for (const sql of allSql) {
      expect(sql.replace(/'[^']*'/g, "")).not.toMatch(/pg_|::|\bEXEC\b|\bxp_|\bsp_|\bKILL\b/i);
    }
  });

  it("excludes benign waits", () => {
    const sql = MSSQL_VIEWS.waitEvents.sections[0].sql;
    expect(MSSQL_BENIGN_WAITS).toContain("SLEEP_%");
    expect(MSSQL_BENIGN_WAITS).toContain("LAZYWRITER_SLEEP");
    expect(sql).toContain("wait_type NOT LIKE 'SLEEP_%'");
    expect(sql).toContain("wait_type NOT LIKE 'XE_%'");
  });

  it("locks view exposes normalised columns", () => {
    const sql = MSSQL_VIEWS.locks.sections[0].sql;
    for (const c of ["AS id", "AS blocked_by", "AS [user]", "AS state", "AS wait", "AS duration", "AS query"])
      expect(sql).toContain(c);
  });

  it("kill validates digits only", () => {
    expect(mssqlKillSql(55)).toBe("KILL 55");
    expect(mssqlKillSql("12")).toBe("KILL 12");
    for (const bad of ["1; DROP", "-1", "", "5 6", null, undefined, "1e3"])
      expect(() => mssqlKillSql(bad)).toThrow();
  });

  it("kill columns exist in their queries", () => {
    for (const v of Object.values(MSSQL_VIEWS))
      if (v.killColumn) expect(v.sections[0].sql).toContain(v.killColumn);
  });

  it("routes mssql through adminSql", () => {
    expect(adminSql("mssql", "processes")).toEqual(mssqlAdminSql("processes"));
    expect(adminSql("mssql", "processes")[0]).toContain("sys.dm_exec_sessions");
    expect(adminSql("mssql", "waitEvents")[0]).toContain("dm_os_wait_stats");
    expect(mssqlAdminSql("queryMonitor")).toHaveLength(2);
    expect(mssqlAdminSql("dataExport")).toEqual([]);
  });
});

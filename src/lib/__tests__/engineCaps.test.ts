import { describe, expect, it } from "vitest";
import { engineFamily, engineLabel, isSqlEngine } from "@/lib/engineCaps";

describe("engineCaps", () => {
  it("classifies engines", () => {
    for (const e of ["sqlite", "postgres", "mysql", "mariadb", "mssql", undefined, null]) {
      expect(engineFamily(e)).toBe("sql");
    }
    expect(engineFamily("mongodb")).toBe("document");
    expect(engineFamily("redis")).toBe("keyvalue");
    expect(isSqlEngine("mongodb")).toBe(false);
    expect(isSqlEngine("postgres")).toBe(true);
  });

  it("labels engines", () => {
    expect(engineLabel("mongodb")).toBe("MongoDB");
    expect(engineLabel("mssql")).toBe("SQL Server");
    expect(engineLabel("other")).toBe("other");
  });
});

import { engineCaps } from "@/lib/engineCaps";

describe("engineCaps table", () => {
  it("new engines", () => {
    expect(engineLabel("duckdb")).toBe("DuckDB");
    expect(engineLabel("clickhouse")).toBe("ClickHouse");
    expect(engineCaps("duckdb")).toMatchObject({ fileBased: true, explain: "text", explainAnalyze: true, sshTunnel: false, fakeData: false, migrationTarget: false });
    expect(engineCaps("clickhouse")).toMatchObject({ fileBased: false, explain: "text", transactions: false, ddlEditor: false, sshTunnel: true });
    expect(isSqlEngine("duckdb")).toBe(true);
  });
  it("existing engines", () => {
    expect(engineCaps("sqlite").fileBased).toBe(true);
    expect(engineCaps("postgres")).toMatchObject({ fileBased: false, explain: "json", transactions: true });
    expect(engineCaps("redis").explain).toBe("none");
  });
});

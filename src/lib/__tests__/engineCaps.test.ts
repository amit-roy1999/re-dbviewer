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

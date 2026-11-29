import { describe, expect, it } from "vitest";
import { sqlLiteral, quoteIdent } from "@/lib/dbApi";
import { columnsCatalogSql, fkCatalogSql } from "@/lib/sqlCatalog";
import { viewDefinitionSql, createSchemaSql } from "@/lib/objectDdl";

describe("duckdb / clickhouse sweep", () => {
  it("literals and quoting", () => {
    expect(sqlLiteral("a'b\\c", "clickhouse")).toBe("'a''b\\\\c'");
    expect(sqlLiteral("a\\c", "duckdb")).toBe("'a\\c'");
    expect(sqlLiteral(true, "duckdb")).toBe("TRUE");
    expect(quoteIdent("duckdb", "main.t")).toBe('"main"."t"');
  });
  it("catalog uses information_schema, not sqlite_master", () => {
    for (const e of ["duckdb", "clickhouse"]) {
      expect(columnsCatalogSql(e, "main")).toMatch(/information_schema\.columns/);
      expect(fkCatalogSql(e, "main")).toMatch(/WHERE 1 = 0/);
    }
  });
  it("view/schema ddl", () => {
    expect(viewDefinitionSql("duckdb", "main.v")).toMatch(/duckdb_views/);
    expect(viewDefinitionSql("clickhouse", "db.v")).toBe('SHOW CREATE VIEW "db"."v"');
    expect(createSchemaSql("clickhouse", "x")).toMatch(/CREATE DATABASE/);
  });
});

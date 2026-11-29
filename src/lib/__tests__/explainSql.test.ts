import { describe, expect, it } from "vitest";
import { buildExplainSql, isReadSql, stripTrailingSemi } from "@/lib/explainSql";

describe("explainSql", () => {
  it("detects read SQL", () => {
    expect(isReadSql("SELECT 1")).toBe(true);
    expect(isReadSql("WITH x AS (SELECT 1) SELECT * FROM x")).toBe(true);
    expect(isReadSql("DELETE FROM t")).toBe(false);
    expect(isReadSql("-- note\nSELECT 1")).toBe(true);
    expect(isReadSql("-- a\n/* b */\n-- c\nWITH x AS (SELECT 1) SELECT 1")).toBe(true);
    expect(isReadSql("-- select\nDELETE FROM t")).toBe(false);
    expect(isReadSql("DELETE FROM t WHERE a = '-- x' ")).toBe(false);
    expect(isReadSql("-- only a comment")).toBe(false);
  });

  it("builds engine explain SQL", () => {
    expect(buildExplainSql("sqlite", "SELECT 1", false)).toMatch(
      /EXPLAIN QUERY PLAN/,
    );
    expect(buildExplainSql("mysql", "SELECT 1", true)).toBe(
      "EXPLAIN ANALYZE SELECT 1",
    );
    expect(buildExplainSql("postgres", "SELECT 1", false)).toMatch(
      /FORMAT JSON/,
    );
    expect(() => buildExplainSql("mssql", "SELECT 1", false)).toThrow();
  });

  it("strips trailing semicolons", () => {
    expect(stripTrailingSemi("SELECT 1;;")).toBe("SELECT 1");
  });
});

import { buildExplainSql as bes } from "@/lib/explainSql";

describe("duckdb / clickhouse explain", () => {
  it("builds text explains", () => {
    expect(bes("duckdb", "select 1;", false)).toBe("EXPLAIN select 1");
    expect(bes("duckdb", "select 1", true)).toBe("EXPLAIN ANALYZE select 1");
    expect(bes("clickhouse", "select 1", true)).toBe("EXPLAIN indexes = 1 select 1");
  });
});

describe("engine sweep (duckdb/clickhouse/pg text plan)", () => {
  it("text plan for pg flavours", () => {
    expect(buildExplainSql("postgres", "SELECT 1", false, true)).toBe("EXPLAIN SELECT 1");
    expect(buildExplainSql("postgres", "SELECT 1", true, true)).toBe("EXPLAIN ANALYZE SELECT 1");
  });
});

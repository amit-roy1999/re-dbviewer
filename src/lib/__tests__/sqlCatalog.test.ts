import { describe, expect, it, vi } from "vitest";
import type { QueryResult } from "@/types";
import { buildCatalog, columnsCatalogSql, createCatalog, fkCatalogSql } from "@/lib/sqlCatalog";

const res = (rows: unknown[][]): QueryResult => ({ columns: [], rows, rowsAffected: null });
const COLS = res([
  ["users", "id", "integer"],
  ["users", "name", "text"],
  ["orders", "id", "integer"],
  ["orders", "user_id", "integer"],
]);
const FKS = res([["orders_user_fk", "orders", "user_id", "public", "users", "id"]]);

function runner(opts: { failFk?: boolean } = {}) {
  return vi.fn(async (sql: string) => {
    if (/pg_constraint|KEY_COLUMN_USAGE|foreign_key/i.test(sql)) {
      if (opts.failFk) throw new Error("denied");
      return FKS;
    }
    return COLS;
  });
}

describe("catalog SQL", () => {
  it.each(["postgres", "mysql", "mariadb", "mssql", "sqlite"])("builds queries for %s", (e) => {
    const c = columnsCatalogSql(e, "app'x");
    const f = fkCatalogSql(e, "app'x");
    expect(c).toMatch(/50000/);
    expect(f).toMatch(/50000|foreign_key_list/);
    if (e !== "sqlite") {
      expect(c).toContain("'app''x'");
      expect(f).toContain("'app''x'");
    }
  });
  it("uses engine specific catalogs", () => {
    expect(columnsCatalogSql("postgres", "public")).toContain("information_schema.columns");
    expect(columnsCatalogSql("mysql", "db")).toContain("information_schema.COLUMNS");
    expect(columnsCatalogSql("mssql", "dbo")).toContain("SELECT TOP 50000");
    expect(columnsCatalogSql("sqlite", "main")).toContain("pragma_table_info");
    expect(fkCatalogSql("mysql", "db")).toContain("REFERENCED_TABLE_NAME IS NOT NULL");
    expect(fkCatalogSql("mssql", "dbo")).toContain("sys.foreign_key_columns");
    expect(fkCatalogSql("sqlite", "main")).toContain("pragma_foreign_key_list");
  });
});

describe("buildCatalog", () => {
  it("groups columns by table ref and multi-column fks", () => {
    const fks = res([
      ["fk1", "t", "a", "public", "p", "x"],
      ["fk1", "t", "b", "public", "p", "y"],
    ]);
    const cat = buildCatalog("postgres", "public", COLS, fks, 5);
    expect(Object.keys(cat.columns).sort()).toEqual(["public.orders", "public.users"]);
    expect(cat.columns["public.users"].map((c) => c.name)).toEqual(["id", "name"]);
    expect(cat.fks).toEqual([
      { schema: "public", table: "t", columns: ["a", "b"], refSchema: "public", refTable: "p", refColumns: ["x", "y"] },
    ]);
    expect(cat.loadedAt).toBe(5);
  });
  it("uses bare table names for sqlite", () => {
    expect(Object.keys(buildCatalog("sqlite", "main", COLS, null).columns).sort()).toEqual(["orders", "users"]);
  });
});

describe("createCatalog", () => {
  it("caches, and de-duplicates concurrent loads", async () => {
    const run = runner();
    const cat = createCatalog(run, "postgres");
    expect(cat.get("public")).toBeUndefined();
    const [a, b] = await Promise.all([cat.load("public"), cat.load("public")]);
    expect(a).toBe(b);
    expect(run).toHaveBeenCalledTimes(2); // columns + fks, once
    await cat.load("public");
    expect(run).toHaveBeenCalledTimes(2);
    expect(cat.get("public")).toBe(a);
  });
  it("invalidate reloads (one schema or all)", async () => {
    const run = runner();
    const cat = createCatalog(run, "postgres");
    await cat.load("public");
    await cat.load("sales");
    cat.invalidate("public");
    expect(cat.get("public")).toBeUndefined();
    expect(cat.get("sales")).toBeDefined();
    await cat.load("public");
    expect(run).toHaveBeenCalledTimes(6);
    cat.invalidate();
    expect(cat.get("sales")).toBeUndefined();
  });
  it("does not cache a load that was invalidated while in flight", async () => {
    const cat = createCatalog(runner(), "postgres");
    const p = cat.load("public");
    cat.invalidate();
    await p;
    expect(cat.get("public")).toBeUndefined();
  });
  it("tolerates fk query failure and rejects (without caching) on column failure", async () => {
    const ok = await createCatalog(runner({ failFk: true }), "postgres").load("public");
    expect(ok.fks).toEqual([]);
    expect(Object.keys(ok.columns)).toHaveLength(2);
    const bad = createCatalog(async () => Promise.reject(new Error("boom")), "postgres");
    await expect(bad.load("public")).rejects.toThrow("boom");
    expect(bad.get("public")).toBeUndefined();
  });
});

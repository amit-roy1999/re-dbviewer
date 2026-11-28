import { describe, expect, it } from "vitest";
import {
  alterPolicySql,
  createPolicySql,
  dropPolicySql,
  extensionSql,
  locksSql,
  maintenanceSql,
  qIdent,
  rlsToggleSql,
  terminateSql,
  type PolicySpec,
} from "@/lib/adminSqlPg";

const pol: PolicySpec = {
  schema: "public", table: "docs", name: "own", permissive: true, command: "ALL",
  roles: [], using: "owner = current_user", withCheck: "owner = current_user",
};

describe("maintenanceSql", () => {
  const t = { schema: "public", name: "users" };
  it("builds PG statements", () => {
    expect(maintenanceSql("postgres", "vacuum", t)).toBe('VACUUM "public"."users"');
    expect(maintenanceSql("postgres", "vacuumAnalyze", t)).toBe('VACUUM (ANALYZE) "public"."users"');
    expect(maintenanceSql("postgres", "vacuumFull", t)).toBe('VACUUM (FULL) "public"."users"');
    expect(maintenanceSql("postgres", "analyze", t)).toBe('ANALYZE "public"."users"');
    expect(maintenanceSql("postgres", "reindex", t)).toBe('REINDEX TABLE "public"."users"');
    expect(maintenanceSql("postgres", "reindexConcurrently", t)).toBe('REINDEX TABLE CONCURRENTLY "public"."users"');
  });
  it("builds MySQL statements", () => {
    const m = { schema: "app", name: "t" };
    expect(maintenanceSql("mysql", "myAnalyze", m)).toBe("ANALYZE TABLE `app`.`t`");
    expect(maintenanceSql("mariadb", "myOptimize", m)).toBe("OPTIMIZE TABLE `app`.`t`");
    expect(maintenanceSql("mysql", "myCheck", m)).toBe("CHECK TABLE `app`.`t`");
  });
  it("quotes awkward names without splitting dots", () => {
    expect(maintenanceSql("postgres", "analyze", { schema: "s", name: 'Weird "Name"' })).toBe('ANALYZE "s"."Weird ""Name"""');
    expect(maintenanceSql("postgres", "vacuum", { schema: "", name: "order" })).toBe('VACUUM "order"');
    expect(qIdent("mysql", "a.b`c")).toBe("`a.b``c`");
  });
  it("rejects ops not valid for the engine", () => {
    expect(() => maintenanceSql("postgres", "myOptimize", t)).toThrow();
    expect(() => maintenanceSql("mysql", "vacuum", t)).toThrow();
    expect(() => maintenanceSql("postgres", "vacuum; DROP" as never, t)).toThrow();
    expect(() => maintenanceSql("postgres", "toString" as never, t)).toThrow();
    expect(() => maintenanceSql("sqlite", "vacuum", t)).toThrow();
  });
});

describe("policies", () => {
  it("creates with PUBLIC default and both clauses", () => {
    expect(createPolicySql(pol)).toBe(
      'CREATE POLICY "own" ON "public"."docs" AS PERMISSIVE FOR ALL TO PUBLIC USING (owner = current_user) WITH CHECK (owner = current_user)',
    );
  });
  it("omits clauses per command", () => {
    const sel = createPolicySql({ ...pol, command: "SELECT", permissive: false, roles: ["app user", "Public"] });
    expect(sel).toBe('CREATE POLICY "own" ON "public"."docs" AS RESTRICTIVE FOR SELECT TO "app user", PUBLIC USING (owner = current_user)');
    expect(createPolicySql({ ...pol, command: "DELETE" })).not.toContain("WITH CHECK");
    const ins = createPolicySql({ ...pol, command: "INSERT" });
    expect(ins).toContain("WITH CHECK");
    expect(ins).not.toContain("USING");
  });
  it("quotes weird names", () => {
    expect(createPolicySql({ ...pol, name: 'we"ird', table: "T", roles: ['r"x'], using: "", withCheck: "" })).toBe(
      'CREATE POLICY "we""ird" ON "public"."T" AS PERMISSIVE FOR ALL TO "r""x"',
    );
  });
  it("drops", () => {
    expect(dropPolicySql(pol)).toBe('DROP POLICY "own" ON "public"."docs"');
  });
  it("uses ALTER when only roles/clauses/name change", () => {
    expect(alterPolicySql(pol, { ...pol, roles: ["bob"], using: "true" })).toBe(
      'ALTER POLICY "own" ON "public"."docs" TO "bob" USING (true) WITH CHECK (owner = current_user)',
    );
    expect(alterPolicySql(pol, { ...pol, name: "mine" })).toBe(
      'ALTER POLICY "own" ON "public"."docs" RENAME TO "mine";\nALTER POLICY "mine" ON "public"."docs" TO PUBLIC USING (owner = current_user) WITH CHECK (owner = current_user)',
    );
  });
  it("uses DROP + CREATE when kind/command changes or a clause is removed", () => {
    const a = alterPolicySql(pol, { ...pol, command: "SELECT" });
    expect(a).toBe(`DROP POLICY "own" ON "public"."docs";\n${createPolicySql({ ...pol, command: "SELECT" })}`);
    expect(alterPolicySql(pol, { ...pol, permissive: false })).toMatch(/^DROP POLICY/);
    expect(alterPolicySql(pol, { ...pol, withCheck: "" })).toMatch(/^DROP POLICY/);
  });
});

describe("rls / extensions / locks", () => {
  it("toggles RLS", () => {
    expect(rlsToggleSql("public", "t", "enable")).toBe('ALTER TABLE "public"."t" ENABLE ROW LEVEL SECURITY');
    expect(rlsToggleSql("public", "t", "disable")).toBe('ALTER TABLE "public"."t" DISABLE ROW LEVEL SECURITY');
    expect(rlsToggleSql("public", "t", "force")).toBe('ALTER TABLE "public"."t" FORCE ROW LEVEL SECURITY');
    expect(rlsToggleSql("public", "t", "noforce")).toBe('ALTER TABLE "public"."t" NO FORCE ROW LEVEL SECURITY');
    expect(() => rlsToggleSql("p", "t", "x; DROP" as never)).toThrow();
  });
  it("builds extension statements", () => {
    expect(extensionSql("install", "pg_stat_statements")).toBe('CREATE EXTENSION IF NOT EXISTS "pg_stat_statements"');
    expect(extensionSql("install", "postgis", "gis", true)).toBe('CREATE EXTENSION IF NOT EXISTS "postgis" SCHEMA "gis" CASCADE');
    expect(extensionSql("update", 'we"ird')).toBe('ALTER EXTENSION "we""ird" UPDATE');
    expect(extensionSql("drop", "hstore")).toBe('DROP EXTENSION "hstore"');
    expect(extensionSql("drop", "hstore", undefined, true)).toBe('DROP EXTENSION "hstore" CASCADE');
  });
  it("locksSql exposes the normalized columns per engine", () => {
    for (const e of ["postgres", "mysql", "mariadb"]) {
      const sql = locksSql(e);
      expect(sql).toMatch(/^SELECT /);
      for (const c of ["id", "blocked_by", "state", "wait", "duration", "query"]) expect(sql).toContain(`AS ${c}`);
      expect(sql).not.toContain(";");
    }
    expect(locksSql("postgres")).toContain("pg_blocking_pids");
    expect(locksSql("mysql")).toContain("data_lock_waits");
    expect(locksSql("mariadb")).toContain("INNODB_LOCK_WAITS");
    expect(() => locksSql("sqlite")).toThrow();
  });
  it("terminateSql validates the id", () => {
    expect(terminateSql("postgres", "42")).toBe("SELECT pg_terminate_backend(42)");
    expect(terminateSql("mysql", "7")).toBe("KILL 7");
    expect(() => terminateSql("mysql", "7; DROP")).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { ADMIN_NAV, DEFAULT_ADMIN_VIEW, adminNavFor } from "@/lib/adminNav";

describe("adminNav", () => {
  it("defaults to serverStatus", () => {
    expect(DEFAULT_ADMIN_VIEW).toBe("serverStatus");
  });

  it("has Management, Instance, Performance groups", () => {
    expect(ADMIN_NAV.map((g) => g.id)).toEqual([
      "management",
      "instance",
      "performance",
    ]);
  });

  it("lists unique view ids", () => {
    const ids = ADMIN_NAV.flatMap((g) => g.items.map((i) => i.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("serverStatus");
    expect(ids).toContain("queryMonitor");
    expect(ids).toContain("optionsFile");
    expect(ids).toContain("perfSchemaSetup");
    expect(ids).toContain("pgCatalog");
    expect(ids).toContain("replication");
  });

  const ids = (e: string) => adminNavFor(e).flatMap((g) => g.items.map((i) => i.id));

  it("filters per engine", () => {
    const ms = ids("mssql");
    for (const id of ["mssqlJobs", "mssqlDatabases", "mssqlIndexes", "locks", "waitEvents"])
      expect(ms).toContain(id);
    for (const id of ["pgCatalog", "perfSchemaSetup", "maintenance", "rls", "topQueries", "innodbStatus", "logs"])
      expect(ms).not.toContain(id);
    const pg = ids("postgres");
    for (const id of ["rls", "maintenance", "locks", "topQueries", "pgCatalog"]) expect(pg).toContain(id);
    expect(pg).not.toContain("innodbStatus");
    expect(pg).not.toContain("mssqlJobs");
    for (const e of ["mysql", "mariadb"]) {
      expect(ids(e)).toEqual(expect.arrayContaining(["maintenance", "locks", "innodbStatus"]));
      expect(ids(e)).not.toContain("rls");
      expect(ids(e)).not.toContain("topQueries");
    }
    expect(adminNavFor("sqlite")).toEqual([]);
  });
});

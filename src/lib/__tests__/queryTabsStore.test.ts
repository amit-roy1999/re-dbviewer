import { beforeEach, describe, expect, it } from "vitest";
import { deleteStoredSqlTabs, loadStoredSqlTabs, saveStoredSqlTabs } from "@/lib/queryTabsStore";

describe("queryTabsStore", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips tabs, file path and schema per connection", () => {
    expect(
      saveStoredSqlTabs({
        connectionId: "c1",
        activeId: "t1",
        schema: "public",
        tabs: [{ id: "t1", sql: "SELECT 1", filePath: "/a.sql" }],
      }),
    ).toBe("ok");
    const p = loadStoredSqlTabs("c1")!;
    expect(p.tabs).toEqual([{ id: "t1", title: undefined, sql: "SELECT 1", filePath: "/a.sql" }]);
    expect(p.schema).toBe("public");
    expect(loadStoredSqlTabs("other")).toBeNull();
  });

  it("migrates v1 and removes the v1 entry on first v2 write", () => {
    localStorage.setItem(
      "re-dbviewer.query-tabs.v1",
      JSON.stringify({
        c1: { connectionId: "c1", activeId: "t1", tabs: [{ id: "t1", sql: "old" }] },
        c2: { connectionId: "c2", activeId: "x", tabs: [{ id: "x", sql: "keep" }] },
      }),
    );
    const p = loadStoredSqlTabs("c1")!;
    expect(p.tabs[0].sql).toBe("old");
    saveStoredSqlTabs({ connectionId: "c1", activeId: "t1", tabs: [{ id: "t1", sql: "new" }] });
    expect(loadStoredSqlTabs("c1")!.tabs[0].sql).toBe("new");
    expect(Object.keys(JSON.parse(localStorage.getItem("re-dbviewer.query-tabs.v1")!))).toEqual(["c2"]);
  });

  it("caps tabs, per-tab and total size (inactive oldest bodies dropped, titles kept)", () => {
    const big = "x".repeat(200_000);
    const tabs = Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, title: `T${i}`, sql: big }));
    const r = saveStoredSqlTabs({ connectionId: "c", activeId: "t19", tabs });
    expect(r).toBe("quota");
    const p = loadStoredSqlTabs("c")!;
    expect(p.tabs).toHaveLength(20);
    expect(p.tabs[0].sql).toBe("");
    expect(p.tabs[0].title).toBe("T0");
    expect(p.tabs[19].sql).toHaveLength(200_000);
    expect(p.tabs.reduce((n, t) => n + t.sql.length, 0)).toBeLessThanOrEqual(2_000_000);
  });

  it("returns null on corrupted JSON and quota on write failure", () => {
    localStorage.setItem("re-dbviewer.query-tabs.v2.c", "{nope");
    expect(loadStoredSqlTabs("c")).toBeNull();
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("quota");
    };
    try {
      expect(saveStoredSqlTabs({ connectionId: "c", activeId: null, tabs: [{ id: "a", sql: "s" }] })).toBe("quota");
    } finally {
      Storage.prototype.setItem = orig;
    }
  });

  it("deleteStoredSqlTabs clears v2 and v1 entries", () => {
    localStorage.setItem("re-dbviewer.query-tabs.v1", JSON.stringify({ c: { tabs: [{ id: "a", sql: "s" }] } }));
    saveStoredSqlTabs({ connectionId: "c", activeId: "a", tabs: [{ id: "a", sql: "s" }] });
    deleteStoredSqlTabs("c");
    expect(loadStoredSqlTabs("c")).toBeNull();
    expect(localStorage.getItem("re-dbviewer.query-tabs.v1")).toBeNull();
  });
});

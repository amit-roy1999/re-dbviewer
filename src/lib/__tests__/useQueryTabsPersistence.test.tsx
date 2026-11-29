import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadStoredSqlTabs } from "@/lib/queryTabsStore";
import { useQueryTabsPersistence } from "@/lib/useQueryTabsPersistence";

function setup() {
  const sqlRef = { current: { a: "SELECT 1" } as Record<string, string> };
  const hook = renderHook(() =>
    useQueryTabsPersistence({
      connectionId: "c",
      tabsRef: { current: [{ id: "a", kind: "sql", label: "Query 1", filePath: "/q.sql" }] },
      activeRef: { current: "a" },
      sqlRef,
      schemaRef: { current: "public" },
    }),
  );
  return { sqlRef, hook };
}

describe("useQueryTabsPersistence", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("debounces and saves the latest text", () => {
    const { sqlRef, hook } = setup();
    act(() => hook.result.current());
    sqlRef.current.a = "SELECT 2";
    act(() => {
      vi.advanceTimersByTime(300);
      hook.result.current();
      vi.advanceTimersByTime(300);
    });
    expect(loadStoredSqlTabs("c")).toBeNull();
    act(() => vi.advanceTimersByTime(300));
    const p = loadStoredSqlTabs("c")!;
    expect(p.tabs[0]).toMatchObject({ sql: "SELECT 2", filePath: "/q.sql" });
    expect(p.schema).toBe("public");
  });

  it("flushes on pagehide and unmount", () => {
    const { sqlRef, hook } = setup();
    act(() => hook.result.current());
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(loadStoredSqlTabs("c")!.tabs[0].sql).toBe("SELECT 1");
    sqlRef.current.a = "SELECT 3";
    act(() => hook.result.current());
    hook.unmount();
    expect(loadStoredSqlTabs("c")!.tabs[0].sql).toBe("SELECT 3");
  });
});

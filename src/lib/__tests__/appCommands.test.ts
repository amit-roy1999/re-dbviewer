import { describe, expect, it, vi } from "vitest";
import {
  buildAppCommands,
  commandAvailable,
  filterCommands,
  type CommandContext,
} from "@/lib/appCommands";

function ctx(partial: Partial<CommandContext> = {}): CommandContext {
  return {
    connected: false,
    actions: null,
    openPrefs: vi.fn(),
    openShortcuts: vi.fn(),
    openScheduler: vi.fn(),
    openMcp: vi.fn(),
    setTool: vi.fn(),
    toggleTheme: vi.fn(),
    bumpZoom: vi.fn(),
    resetZoom: vi.fn(),
    disconnect: vi.fn(),
    newWindow: vi.fn(),
    ...partial,
  };
}

describe("appCommands", () => {
  it("includes Preferences and Administration entries", () => {
    const all = buildAppCommands();
    expect(all.some((c) => c.id === "file.prefs")).toBe(true);
    expect(all.some((c) => c.id === "admin.queryMonitor")).toBe(true);
    expect(all.some((c) => c.id === "tools.visualize")).toBe(true);
    expect(all.some((c) => c.id === "tools.vqb")).toBe(true);
    expect(all.some((c) => c.id === "tools.data-compare")).toBe(true);
    expect(all.some((c) => c.id === "tools.schema-sync")).toBe(true);
    expect(all.some((c) => c.id === "tools.pivot")).toBe(true);
    expect(all.some((c) => c.id === "tools.notebook")).toBe(true);
    expect(all.some((c) => c.id === "tools.ai-sql")).toBe(true);
    expect(all.some((c) => c.id === "view.git-scripts")).toBe(true);
  });

  it("gates connected and adminEngine commands", () => {
    const prefs = buildAppCommands().find((c) => c.id === "file.prefs")!;
    const query = buildAppCommands().find((c) => c.id === "file.new-query")!;
    const admin = buildAppCommands().find((c) => c.id === "admin.serverStatus")!;

    expect(commandAvailable(prefs, ctx())).toBe(true);
    expect(commandAvailable(query, ctx())).toBe(false);
    expect(commandAvailable(query, ctx({ connected: true }))).toBe(true);
    expect(commandAvailable(admin, ctx({ connected: true, engine: "sqlite" }))).toBe(
      false,
    );
    expect(
      commandAvailable(admin, ctx({ connected: true, engine: "mysql" })),
    ).toBe(true);
  });

  it("filterCommands matches title and keywords", () => {
    const c = ctx({ connected: true, engine: "mysql" });
    const hits = filterCommands("prefer", c);
    expect(hits.some((x) => /prefer/i.test(x.title))).toBe(true);

    const qm = filterCommands("query monitor", c);
    expect(qm.some((x) => x.id === "admin.queryMonitor")).toBe(true);

    expect(filterCommands("zzzz-no-match", c)).toHaveLength(0);
  });

  it("empty query returns all available for context", () => {
    const home = filterCommands("", ctx());
    expect(home.every((c) => c.when === "always")).toBe(true);
    expect(home.length).toBeGreaterThan(3);
  });

  it("includes open-connection tables when query matches", () => {
    const c = ctx({
      connected: true,
      engine: "mysql",
      tables: [
        { ref: "demo.users", name: "users", kind: "table", schema: "demo" },
        { ref: "demo.orders", name: "orders", kind: "table", schema: "demo" },
      ],
    });
    expect(filterCommands("", c).some((x) => x.id.startsWith("table."))).toBe(
      false,
    );
    const hits = filterCommands("users", c);
    expect(hits.some((x) => x.id === "table.demo.users")).toBe(true);
    expect(hits.find((x) => x.id === "table.demo.users")?.group).toBe("Tables");
  });

  it("hides SQL-only commands for MongoDB and shows Mongo ones", () => {
    const all = buildAppCommands();
    const byId = (id: string) => all.find((c) => c.id === id)!;
    const mongo = ctx({ connected: true, engine: "mongodb" });
    const mysql = ctx({ connected: true, engine: "mysql" });
    for (const id of ["file.dump-schema", "query.begin", "edit.format", "tools.eer", "tools.vqb", "admin.serverStatus"]) {
      expect(commandAvailable(byId(id), mongo)).toBe(false);
      expect(commandAvailable(byId(id), mysql)).toBe(true);
    }
    for (const id of ["file.new-query", "query.stop", "tools.admin", "mongo.aggregation", "mongo.import-export"]) {
      expect(commandAvailable(byId(id), mongo)).toBe(true);
    }
    expect(commandAvailable(byId("mongo.aggregation"), mysql)).toBe(false);
    expect(commandAvailable(byId("mongo.aggregation"), ctx())).toBe(false);
  });

  it("registers the results pane toggle", () => {
    const cmd = buildAppCommands().find((c) => c.id === "view.results-pane")!;
    expect(cmd.title).toBe("Toggle results pane (bottom/right)");
    const toggleResultsPane = vi.fn();
    cmd.run(ctx({ actions: { toggleResultsPane } as never }));
    expect(toggleResultsPane).toHaveBeenCalled();
  });
});

describe("admin palette per engine", () => {
  const has = (engine: string, id: string) =>
    commandAvailable(
      buildAppCommands().find((c) => c.id === id)!,
      { connected: true, engine } as never,
    );
  it("gates admin.* by adminNavFor", () => {
    expect(has("mssql", "admin.mssqlJobs")).toBe(true);
    expect(has("mssql", "admin.pgCatalog")).toBe(false);
    expect(has("postgres", "admin.rls")).toBe(true);
    expect(has("postgres", "admin.mssqlJobs")).toBe(false);
    expect(has("mysql", "admin.innodbStatus")).toBe(true);
    expect(has("sqlite", "admin.locks")).toBe(false);
  });
});

describe("duckdb.query-file", () => {
  it("is available only for duckdb", async () => {
    const c = buildAppCommands().find((x) => x.id === "duckdb.query-file")!;
    expect(commandAvailable(c, ctx({ connected: true, engine: "duckdb" }))).toBe(true);
    expect(commandAvailable(c, ctx({ connected: true, engine: "postgres" }))).toBe(false);
  });
  it("picks reader by extension and escapes quotes", async () => {
    const { duckdbFileQuery } = await import("@/lib/appCommands");
    expect(duckdbFileQuery("/a/o'x.csv")).toBe("SELECT * FROM read_csv_auto('/a/o''x.csv') LIMIT 100;");
    expect(duckdbFileQuery("/a/b.json")).toContain("read_json_auto");
    expect(duckdbFileQuery("/a/b.parquet")).toContain("read_parquet");
  });
});

describe("tools.mcp", () => {
  it("is always available and opens MCP settings", () => {
    const c = buildAppCommands().find((x) => x.id === "tools.mcp")!;
    const cx = ctx();
    expect(commandAvailable(c, cx)).toBe(true);
    c.run(cx);
    expect(cx.openMcp).toHaveBeenCalled();
  });
});

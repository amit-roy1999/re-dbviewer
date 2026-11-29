import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import type { QueryResult } from "@/types";
import { buildCatalog } from "@/lib/sqlCatalog";
import {
  functionSource,
  joinSource,
  scopeColumnSource,
  snippetSource,
  type CompletionEnv,
} from "@/lib/sqlCompletions";
import { functionsFor } from "@/lib/sqlFunctions";

const res = (rows: unknown[][]): QueryResult => ({ columns: [], rows, rowsAffected: null });
const cat = buildCatalog(
  "postgres",
  "public",
  res([
    ["users", "id", "integer"],
    ["users", "name", "text"],
    ["users", "email", "text"],
    ["orders", "id", "integer"],
    ["orders", "user_id", "integer"],
    ["orders", "total", "numeric"],
  ]),
  res([["orders_user_fk", "orders", "user_id", "public", "users", "id"]]),
);
const tbl = (name: string) => ({ schema: "public", name, ref: `public.${name}`, kind: "table" });
const env: CompletionEnv = {
  engine: "postgres",
  connectionId: "c1",
  getSchema: () => "public",
  getCatalog: (s) => (s === "public" ? cat : undefined),
  getTables: () => [tbl("users"), tbl("orders")],
};

function run(src: CompletionSource, text: string, e: { explicit?: boolean } = {}) {
  const pos = text.indexOf("|");
  const state = EditorState.create({ doc: text.replace("|", "") });
  return src(new CompletionContext(state, pos, e.explicit ?? true)) as CompletionResult | null;
}
const labels = (r: CompletionResult | null) => (r?.options ?? []).map((o) => o.label);

describe("scopeColumnSource", () => {
  const src = scopeColumnSource(env);
  it("resolves alias columns", () => {
    const l = labels(run(src, "SELECT * FROM users u JOIN orders o ON u.|"));
    expect(l).toEqual(expect.arrayContaining(["id", "name", "email"]));
    expect(l).not.toContain("total");
  });
  it("resolves CTE columns and SELECT * CTEs", () => {
    expect(labels(run(src, "WITH t AS (SELECT id, name AS n FROM users) SELECT t.| FROM t"))).toEqual(["id", "n"]);
    expect(labels(run(src, "WITH t AS (SELECT * FROM users) SELECT t.| FROM t"))).toEqual(["id", "name", "email"]);
  });
  it("resolves subquery aliases", () => {
    expect(labels(run(src, "SELECT s.| FROM (SELECT name, email FROM users) s"))).toEqual(["name", "email"]);
  });
  it("handles schema-qualified names", () => {
    expect(labels(run(src, "SELECT public.users.| FROM public.users"))).toContain("email");
    expect(labels(run(src, "SELECT * FROM public.|"))).toEqual(expect.arrayContaining(["users", "orders"]));
  });
  it("offers in-scope columns for bare words, deduped, and tables in FROM", () => {
    const l = labels(run(src, "SELECT | FROM users u JOIN orders o ON u.id = o.user_id"));
    expect(l.filter((x) => x === "id")).toHaveLength(1);
    expect(l).toEqual(expect.arrayContaining(["name", "total", "u", "o"]));
    expect(labels(run(src, "SELECT * FROM |"))).toEqual(expect.arrayContaining(["public.users", "public.orders"]));
  });
  it("is quiet without a word unless explicit", () => {
    expect(run(src, "SELECT | FROM users", { explicit: false })).toBeNull();
  });
  it("stays fast on a large catalog", () => {
    const rows: unknown[][] = [];
    for (let t = 0; t < 3000; t++) for (let c = 0; c < 20; c++) rows.push([`t${t}`, `c${c}`, "text"]);
    const big = buildCatalog("postgres", "public", res(rows), null);
    const bigEnv: CompletionEnv = {
      ...env,
      getCatalog: () => big,
      getTables: () => Array.from({ length: 3000 }, (_, i) => tbl(`t${i}`)),
    };
    const t0 = performance.now();
    const r = run(scopeColumnSource(bigEnv), "SELECT x.| FROM t2999 x");
    run(scopeColumnSource(bigEnv), "SELECT x.| FROM t1 x");
    expect(labels(r)).toHaveLength(20);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe("joinSource", () => {
  const src = joinSource(env);
  it("suggests the FK condition after JOIN ... ON", () => {
    const r = run(src, "SELECT * FROM users u JOIN orders o ON |");
    expect(labels(r)).toEqual(["o.user_id = u.id"]);
    expect(r!.options[0].boost).toBe(2);
  });
  it("works in either FK direction", () => {
    expect(labels(run(src, "SELECT * FROM orders o JOIN users u ON |"))).toEqual(["o.user_id = u.id"]);
  });
  it("ranks FK-related tables first after JOIN", () => {
    const o = run(src, "SELECT * FROM orders o JOIN |")!.options;
    expect(o.find((x) => x.label === "public.users")).toMatchObject({ boost: 1, detail: expect.stringContaining("FK") });
    expect(o.find((x) => x.label === "public.orders")?.boost).toBe(0);
  });
  it("returns nothing outside JOIN/ON", () => {
    expect(run(src, "SELECT | FROM users")).toBeNull();
  });
});

describe("functions and snippets", () => {
  it("lists functions per engine", () => {
    const names = (e: string) => functionsFor(e).map((f) => f.name);
    expect(names("postgres")).toEqual(expect.arrayContaining(["coalesce", "date_trunc", "string_agg"]));
    expect(names("mysql")).toContain("group_concat");
    expect(names("mariadb")).toContain("group_concat");
    expect(names("sqlite")).toContain("strftime");
    expect(names("mssql")).toContain("dateadd");
    expect(names("sqlite")).not.toContain("date_trunc");
    expect(new Set(names("postgres")).size).toBe(names("postgres").length);
  });
  it("completes functions as name(", () => {
    const o = run(functionSource("postgres"), "SELECT coal|")!.options.find((x) => x.label === "coalesce")!;
    expect(o.apply).toBe("coalesce(");
    expect(o.info).toContain("coalesce(");
    expect(run(functionSource("postgres"), "SELECT u.co|")).toBeNull();
  });
  it("offers builtin snippets by trigger word", () => {
    const l = labels(run(snippetSource("c1"), "sel|"));
    expect(l).toEqual(expect.arrayContaining(["sel", "selw", "ins", "upd", "del", "cte", "join", "cnt"]));
    const sel = run(snippetSource("c1"), "sel|")!.options.find((x) => x.label === "sel")!;
    expect(typeof sel.apply).toBe("function");
  });
});

// Generates the SQL cases that src-tauri/tests/vqb_equivalence_it.rs runs on live engines.
// VQB_WRITE_FIXTURES=1 rewrites src-tauri/tests/fixtures/vqb_cases.json; otherwise the file must be current.
/// <reference types="node" />
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyGroup, emptyQuery, type CountOp, type HasStrategy, type RelationRef, type SqlEngine, type TableRef, type VirtualRelation, type VisualQuery } from "../model";
import { generateSql } from "../sqlgen";

type Case = { id: string; engine: string; group: string; sql: string; minRows?: number; rows?: number; countSql?: string };
const cases: Case[] = [];
const scalarTrue: { engine: string; sql: string }[] = [];
const complements: { engine: string; has: string; doesnt: string; total: string }[] = [];

const vref = (id: string): RelationRef => ({ source: "virtual", id });
const idSel = (): VisualQuery["select"] => [{ id: "i", kind: "column", ref: { step: "root", column: "id" } }];

function gen(engine: SqlEngine, q: VisualQuery, rels: VirtualRelation[]): string {
  const r = generateSql(q, { engine, relations: Object.fromEntries(rels.map((x) => [x.id, x])) });
  expect(r.errors, `${engine}`).toEqual([]);
  return r.sql.trim();
}
function hasQ(root: TableRef, relation: RelationRef, strategy: HasStrategy, op: CountOp, n: number, where?: VisualQuery["where"]): VisualQuery {
  const q = emptyQuery(root);
  q.select = idSel();
  q.where = { ...emptyGroup("w"), items: [{ id: "h", kind: "has", parent: "root", relation, count: { op, n }, strategy, where }] };
  return q;
}
const cmpWhere = (column: string, op: "like" | "eq", value: string) =>
  ({ ...emptyGroup("x"), items: [{ id: "c", kind: "compare" as const, left: { step: "root", column }, op, value }] });

/** One equality group: every strategy must return the same ids. */
function add(engine: SqlEngine, rels: VirtualRelation[], group: string, forms: [string, VisualQuery][], extra: Partial<Case> = {}) {
  for (const [name, q] of forms) cases.push({ id: `${engine}/${group}/${name}`, engine, group: `${engine}/${group}`, sql: gen(engine, q, rels), ...extra });
}

// ---- PostgreSQL + MySQL on the seeded app_demo ----
for (const engine of ["postgres", "mysql"] as const) {
  const sch = engine === "postgres" ? "public" : null;
  const T = (name: string, schema: string | null = sch): TableRef => ({ schema, name });
  const products = T("products"), comments = T("comments"), users = T("users");
  const rComments: VirtualRelation = { version: 1, id: "c", name: "comments", kind: "polymorphic-children", from: products, to: comments,
    keys: [{ from: "id", to: "commentable_id" }], morph: { typeColumn: "commentable_type", valueType: "string", value: "product", preset: "singular" } };
  const rTags: VirtualRelation = { version: 1, id: "t", name: "tags", kind: "many-to-many", from: products, to: T("tags"),
    via: { table: T("product_tags"), fromKeys: [{ from: "id", to: "product_id" }], toKeys: [{ from: "tag_id", to: "id" }] } };
  const rAudit: VirtualRelation = { version: 1, id: "a", name: "audit", kind: "polymorphic-children", from: users, to: T("audit_log", engine === "postgres" ? "audit" : null),
    keys: [{ from: "id", to: "row_id" }], morph: { typeColumn: "table_name", valueType: "string", value: "users", preset: "table-name" } };
  const rOwner: VirtualRelation = { version: 1, id: "o", name: "commentable", kind: "polymorphic-owner", from: comments,
    morph: { typeColumn: "commentable_type", valueType: "string", idColumns: ["commentable_id"],
      targets: [{ value: "product", table: products, keyColumns: ["id"] }, { value: "user", table: users, keyColumns: ["id"] }] } };
  const rels = [rComments, rTags, rAudit, rOwner];
  const form = (rel: string, op: CountOp, n: number, where?: VisualQuery["where"], root = products) =>
    (s: HasStrategy): [string, VisualQuery] => [s, hasQ(root, vref(rel), s, op, n, where)];

  add(engine, rels, "has", (["exists", "in", "join", "derived"] as const).map(form("c", ">=", 1)), { minRows: 1 });
  add(engine, rels, "not", (["exists", "in", "join", "derived"] as const).map(form("c", "=", 0)));
  add(engine, rels, "ge5", (["exists", "in", "derived"] as const).map(form("c", ">=", 5)), { minRows: 1 });
  add(engine, rels, "lt2", (["exists", "in", "derived"] as const).map(form("c", "<", 2)), { minRows: 1 });
  add(engine, rels, "tagsLike", (["exists", "in", "join"] as const).map(form("t", ">=", 1, cmpWhere("name", "like", "a%"))), { minRows: 1 });
  add(engine, rels, "audit", (["exists", "in", "join"] as const).map((s) =>
    [s, hasQ(users, vref("a"), s, ">=", 1)] as [string, VisualQuery]), { minRows: 1 });

  const total = emptyQuery(products); total.select = idSel();
  cases.push({ id: `${engine}/total`, engine, group: `${engine}/total`, sql: gen(engine, total, rels), minRows: 1 });
  complements.push({ engine, has: `${engine}/has/exists`, doesnt: `${engine}/not/exists`, total: `${engine}/total` });

  const own = emptyQuery(comments); own.select = idSel();
  own.steps = [{ id: "j1", parent: "root", relation: vref("o"), morphTarget: "*", join: "left" }];
  cases.push({ id: `${engine}/ownerAll`, engine, group: `${engine}/ownerAll`, sql: gen(engine, own, rels), minRows: 1, countSql: "SELECT COUNT(*) FROM comments" });

  // injection attempts must stay inert: 0 rows, no error
  for (const [i, v] of ["x' OR '1'='1", "'; DROP TABLE products; --", "\\' OR 1=1 --", "a\\", "%' OR 1=1 OR '"].entries()) {
    const q = emptyQuery(products); q.select = idSel();
    q.where = { ...emptyGroup("w"), items: [{ id: "c", kind: "compare", left: { step: "root", column: "name" }, op: "eq", value: v }] };
    cases.push({ id: `${engine}/inject${i}`, engine, group: `${engine}/inject${i}`, sql: gen(engine, q, rels), rows: 0 });
  }
  scalarTrue.push({ engine, sql: engine === "mysql"
    ? "SELECT 'App\\\\Models\\\\Post' = CONCAT('App', CHAR(92), 'Models', CHAR(92), 'Post')"
    : "SELECT 'App\\Models\\Post' = 'App' || chr(92) || 'Models' || chr(92) || 'Post'" });
  scalarTrue.push({ engine, sql: engine === "mysql" ? "SELECT 'O''Brien' = CONCAT('O', CHAR(39), 'Brien')" : "SELECT 'O''Brien' = 'O' || chr(39) || 'Brien'" });
}

// ---- ClickHouse users/orders ----
{
  const users: TableRef = { schema: "app_demo", name: "users" }, orders: TableRef = { schema: "app_demo", name: "orders" };
  const fk: RelationRef = { source: "fk", owner: orders, columns: ["user_id"], ref: users, refColumns: ["id"], direction: "in" };
  const f = (op: CountOp, n: number) => (s: HasStrategy): [string, VisualQuery] => [s, hasQ(users, fk, s, op, n)];
  add("clickhouse", [], "has", (["in", "derived", "join"] as const).map(f(">=", 1)), { minRows: 1 });
  add("clickhouse", [], "not", (["in", "derived", "join"] as const).map(f("=", 0)), { minRows: 1 });
  add("clickhouse", [], "ge5", (["in", "derived"] as const).map(f(">=", 5)), { minRows: 1 });
  const total = emptyQuery(users); total.select = idSel();
  cases.push({ id: "clickhouse/total", engine: "clickhouse", group: "clickhouse/total", sql: gen("clickhouse", total, []), minRows: 1 });
  complements.push({ engine: "clickhouse", has: "clickhouse/has/in", doesnt: "clickhouse/not/in", total: "clickhouse/total" });
  const q = emptyQuery(users); q.select = idSel();
  q.where = { ...emptyGroup("w"), items: [{ id: "c", kind: "compare", left: { step: "root", column: "name" }, op: "eq", value: "x' OR 1=1 --\\" }] };
  cases.push({ id: "clickhouse/inject0", engine: "clickhouse", group: "clickhouse/inject0", sql: gen("clickhouse", q, []), rows: 0 });
  scalarTrue.push({ engine: "clickhouse", sql: "SELECT 'App\\\\Models\\\\Post' = concat('App', char(92), 'Models', char(92), 'Post')" });
}

// ---- SQLite temp fixture (created by the Rust test) ----
{
  const T = (name: string): TableRef => ({ schema: null, name });
  const posts = T("posts"), videos = T("videos"), tags = T("tags");
  const mk = (id: string, from: TableRef, value: string): VirtualRelation => ({ version: 1, id, name: id, kind: "polymorphic-many-to-many", from, to: tags,
    via: { table: T("taggables"), fromKeys: [{ from: "id", to: "taggable_id" }], toKeys: [{ from: "tag_id", to: "id" }] },
    morph: { typeColumn: "taggable_type", valueType: "string", value, preset: "laravel-class" } });
  const rPost = mk("tp", posts, "App\\Models\\Post"), rVideo = mk("tv", videos, "App\\Models\\Video");
  const rNotes: VirtualRelation = { version: 1, id: "n", name: "notes", kind: "polymorphic-children", from: posts, to: T("notes"),
    keys: [{ from: "id", to: "object_id" }], morph: { typeColumn: "content_type_id", valueType: "number", value: "1", preset: "custom" } };
  const rels = [rPost, rVideo, rNotes];
  const f = (rel: string, root: TableRef, op: CountOp, n: number) => (s: HasStrategy): [string, VisualQuery] => [s, hasQ(root, vref(rel), s, op, n)];
  const S = ["exists", "in", "join", "derived"] as const;
  add("sqlite", rels, "postTags", S.map(f("tp", posts, ">=", 1)), { rows: 2 });
  add("sqlite", rels, "postNoTags", S.map(f("tp", posts, "=", 0)), { rows: 1 });
  add("sqlite", rels, "videoTags", S.map(f("tv", videos, ">=", 1)), { rows: 2 });
  add("sqlite", rels, "postNotes", S.map(f("n", posts, ">=", 1)), { rows: 2 });
  add("sqlite", rels, "postNotes2", (["exists", "in", "derived"] as const).map(f("n", posts, ">=", 2)), { rows: 1 });
  const total = emptyQuery(posts); total.select = idSel();
  cases.push({ id: "sqlite/total", engine: "sqlite", group: "sqlite/total", sql: gen("sqlite", total, rels), rows: 3 });
  complements.push({ engine: "sqlite", has: "sqlite/postTags/exists", doesnt: "sqlite/postNoTags/exists", total: "sqlite/total" });
  scalarTrue.push({ engine: "sqlite", sql: "SELECT 'App\\Models\\Post' = 'App' || char(92) || 'Models' || char(92) || 'Post'" });
}

const out = JSON.stringify({ version: 1, cases, scalarTrue, complements }, null, 2) + "\n";
const file = resolve(__dirname, "../../../../src-tauri/tests/fixtures/vqb_cases.json");

describe("vqb live cases fixture", () => {
  it("every id is unique", () => expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length));
  it("matches the committed fixture (VQB_WRITE_FIXTURES=1 to regenerate)", () => {
    if (process.env.VQB_WRITE_FIXTURES) writeFileSync(file, out);
    else {
      expect(existsSync(file), "run with VQB_WRITE_FIXTURES=1").toBe(true);
      expect(readFileSync(file, "utf8")).toBe(out);
    }
  });
});

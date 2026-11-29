import { describe, expect, it } from "vitest";
import { emptyGroup, emptyQuery, type CountOp, type HasCondition, type HasStrategy, type RelationRef, type SqlEngine, type TableRef, type VirtualRelation, type VisualQuery } from "../model";
import { defaultStrategy, distinctValuesSql, generateSql, qi, relationSampleSql, strategyOptions } from "../sqlgen";
import { comments, exampleQuery, products, relComments, relOwner, relTags, users } from "./fixtures";

const rels = (...r: VirtualRelation[]) => Object.fromEntries(r.map((x) => [x.id, x]));
const relCT: VirtualRelation = { version: 1, id: "rel-ct", name: "tags", kind: "many-to-many", from: comments,
  to: { schema: "public", name: "tags" },
  via: { table: { schema: "public", name: "comment_tags" }, fromKeys: [{ from: "id", to: "comment_id" }], toKeys: [{ from: "tag_id", to: "id" }] } };
const R = rels(relComments, relOwner, relTags, relCT);
const vref = (id: string): RelationRef => ({ source: "virtual", id });
const has = (o: Partial<HasCondition> & { relation: RelationRef }): HasCondition => ({
  id: "h1", kind: "has", parent: "root", count: { op: ">=", n: 1 }, strategy: "exists", ...o,
});
function mk(root: TableRef, ...items: HasCondition[]): VisualQuery {
  const q = emptyQuery(root);
  q.where = { ...emptyGroup("w"), items };
  return q;
}
const gen = (q: VisualQuery, engine: SqlEngine = "postgres", extra = {}) => generateSql(q, { engine, relations: R, ...extra });
const sql = (q: VisualQuery, engine: SqlEngine = "postgres", extra = {}) => {
  const r = gen(q, engine, extra);
  expect(r.errors).toEqual([]);
  return r.sql;
};
const P = "SELECT\n  t0.*\nFROM \"public\".\"products\" t0\n";
const hasC = (strategy: HasStrategy, op: CountOp = ">=", n = 1, relation = vref("rel-comments")) =>
  mk(products, has({ relation, strategy, count: { op, n } }));

describe("golden: PostgreSQL shapes A-H", () => {
  it("A has / exists", () => {
    expect(sql(hasC("exists"))).toBe(P + `WHERE EXISTS (
    SELECT 1
    FROM "public"."comments" s1
    WHERE s1."commentable_id" = t0."id"
      AND s1."commentable_type" = 'product'
  )
`);
  });
  it("B1 has / in", () => {
    expect(sql(hasC("in"))).toBe(P + `WHERE t0."id" IN (
    SELECT s1."commentable_id"
    FROM "public"."comments" s1
    WHERE s1."commentable_type" = 'product'
  )
`);
  });
  it("B2 has / join (to-many => DISTINCT + warning)", () => {
    const r = gen(hasC("join"));
    expect(r.sql).toBe(`SELECT DISTINCT
  t0.*
FROM "public"."products" t0
INNER JOIN "public"."comments" h1 ON h1."commentable_id" = t0."id" AND h1."commentable_type" = 'product'
`);
    expect(r.warnings).toHaveLength(1);
  });
  it("B3 has / derived", () => {
    expect(sql(hasC("derived"))).toBe(`SELECT
  t0.*
FROM "public"."products" t0
LEFT JOIN (
    SELECT d1."commentable_id" AS k0, COUNT(*) AS n
    FROM "public"."comments" d1
    WHERE d1."commentable_type" = 'product'
    GROUP BY d1."commentable_id"
  ) a1 ON a1.k0 = t0."id"
WHERE COALESCE(a1.n, 0) >= 1
`);
  });
  it("C doesn't have, four strategies", () => {
    expect(sql(hasC("exists", "=", 0))).toContain('WHERE NOT EXISTS (\n    SELECT 1\n');
    expect(sql(hasC("in", "=", 0))).toBe(P + `WHERE (t0."id" IS NULL OR t0."id" NOT IN (
    SELECT s1."commentable_id"
    FROM "public"."comments" s1
    WHERE s1."commentable_type" = 'product'
      AND s1."commentable_id" IS NOT NULL
  ))
`);
    expect(sql(hasC("join", "=", 0))).toBe(`SELECT
  t0.*
FROM "public"."products" t0
LEFT JOIN "public"."comments" h1 ON h1."commentable_id" = t0."id" AND h1."commentable_type" = 'product'
WHERE h1."commentable_id" IS NULL
`);
    expect(sql(hasC("derived", "=", 0))).toContain('WHERE COALESCE(a1.n, 0) = 0\n');
  });
  it("D count >= 5 exists / in", () => {
    expect(sql(hasC("exists", ">=", 5))).toBe(P + `WHERE (
    SELECT COUNT(*)
    FROM "public"."comments" s1
    WHERE s1."commentable_id" = t0."id"
      AND s1."commentable_type" = 'product'
  ) >= 5
`);
    expect(sql(hasC("in", ">=", 5))).toBe(P + `WHERE t0."id" IN (
    SELECT s1."commentable_id"
    FROM "public"."comments" s1
    WHERE s1."commentable_type" = 'product'
    GROUP BY s1."commentable_id"
    HAVING COUNT(*) >= 5
  )
`);
  });
  it("E count < 2 in: NULL-safe complement", () => {
    expect(sql(hasC("in", "<", 2))).toBe(P + `WHERE (t0."id" IS NULL OR t0."id" NOT IN (
    SELECT s1."commentable_id"
    FROM "public"."comments" s1
    WHERE s1."commentable_type" = 'product'
      AND s1."commentable_id" IS NOT NULL
    GROUP BY s1."commentable_id"
    HAVING COUNT(*) >= 2
  ))
`);
  });
  it("G whereHasMorph (owner, OR of two targets)", () => {
    const q = mk(comments);
    q.where.items = [{ id: "g", kind: "group", op: "or", items: [
      has({ id: "a", relation: vref("rel-owner"), morphTarget: "product",
        where: { ...emptyGroup("x"), items: [{ id: "c1", kind: "compare", left: { step: "root", column: "price" }, op: "gt", value: "100", valueType: "number" }] } }),
      has({ id: "b", relation: vref("rel-owner"), morphTarget: "user",
        where: { ...emptyGroup("y"), items: [{ id: "c2", kind: "compare", left: { step: "root", column: "email" }, op: "like", value: "%@example.com" }] } }),
    ] }];
    expect(sql(q)).toBe(`SELECT
  t0.*
FROM "public"."comments" t0
WHERE (
    (t0."commentable_type" = 'product' AND EXISTS (
        SELECT 1
        FROM "public"."products" s1
        WHERE s1."id" = t0."commentable_id"
          AND s1."price" > 100
      ))
    OR (t0."commentable_type" = 'user' AND EXISTS (
        SELECT 1
        FROM "public"."users" s2
        WHERE s2."id" = t0."commentable_id"
          AND s2."email" LIKE '%@example.com'
      ))
  )
`);
  });
  it("H many-to-many pivot, has with where, exists", () => {
    const q = mk(products, has({ relation: vref("rel-tags"), where: { ...emptyGroup("x"), items: [
      { id: "c", kind: "compare", left: { step: "root", column: "name" }, op: "like", value: "a%" }] } }));
    expect(sql(q)).toBe(P + `WHERE EXISTS (
    SELECT 1
    FROM "public"."product_tags" s1
    INNER JOIN "public"."tags" s2 ON s2."id" = s1."tag_id"
    WHERE s1."product_id" = t0."id"
      AND s1."deleted_at" IS NULL
      AND s2."name" LIKE 'a%'
  )
`);
  });
});

describe("golden: F / I / J", () => {
  it("F MySQL morph-owner step, all targets, label", () => {
    const q = emptyQuery(comments);
    q.steps = [{ id: "j1", parent: "root", relation: vref("rel-owner"), morphTarget: "*", join: "left", label: "commentable" }];
    q.select = [
      { id: "a", kind: "column", ref: { step: "root", column: "id" } },
      { id: "m", kind: "morphLabel", step: "j1", perTarget: { product: "name", user: "email" }, alias: "commentable_label" },
    ];
    q.limit = 100;
    expect(sql(q, "mysql")).toBe(`SELECT
  t0.\`id\`,
  COALESCE(CAST(t1.\`name\` AS CHAR), CAST(t2.\`email\` AS CHAR)) AS \`commentable_label\`
FROM \`public\`.\`comments\` t0
LEFT JOIN \`public\`.\`products\` t1 ON t0.\`commentable_type\` = 'product' AND t1.\`id\` = t0.\`commentable_id\`
LEFT JOIN \`public\`.\`users\` t2 ON t0.\`commentable_type\` = 'user' AND t2.\`id\` = t0.\`commentable_id\`
LIMIT 100
`);
  });
  it("morph step: single target, columns, INNER not allowed with *", () => {
    const q = emptyQuery(comments);
    q.steps = [{ id: "j1", parent: "root", relation: vref("rel-owner"), morphTarget: "user", join: "inner" }];
    q.select = [{ id: "a", kind: "column", ref: { step: "j1", column: "email" } }];
    expect(sql(q)).toContain('t1."email" AS "commentable[user].email"');
    q.steps[0] = { ...q.steps[0], morphTarget: "*" };
    expect(gen(q).errors[0].path).toBe("steps[0].join");
  });
  it("I SQL Server withCount + ORDER BY + TOP", () => {
    const q = emptyQuery(products);
    q.select = [
      { id: "a", kind: "column", ref: { step: "root", column: "id" } },
      { id: "n", kind: "relationAggregate", parent: "root", relation: vref("rel-comments"), fn: "count", strategy: "derived", alias: "comments_count" },
    ];
    q.orderBy = [{ by: { select: "n" }, dir: "desc" }];
    expect(sql(q, "mssql", { limitCap: 100 })).toBe(`SELECT TOP (100)
  t0."id",
  COALESCE(a1.n, 0) AS "comments_count"
FROM "public"."products" t0
LEFT JOIN (
    SELECT d1."commentable_id" AS k0, COUNT(*) AS n
    FROM "public"."comments" d1
    WHERE d1."commentable_type" = 'product'
    GROUP BY d1."commentable_id"
  ) a1 ON a1.k0 = t0."id"
ORDER BY "comments_count" DESC
`);
  });
  const orders: TableRef = { schema: "app_demo", name: "orders" };
  const fkOrders: RelationRef = { source: "fk", owner: orders, columns: ["user_id"], ref: { schema: "app_demo", name: "users" }, refColumns: ["id"], direction: "in" };
  const u: TableRef = { schema: "app_demo", name: "users" };
  it("J ClickHouse in + anti-join + SETTINGS", () => {
    const q = mk(u,
      has({ id: "a", relation: fkOrders, strategy: "in", count: { op: ">=", n: 5 } }),
      has({ id: "b", relation: fkOrders, strategy: "join", count: { op: "=", n: 0 } }));
    q.limit = 100;
    expect(sql(q, "clickhouse")).toBe(`SELECT
  t0.*
FROM "app_demo"."users" t0
LEFT JOIN "app_demo"."orders" h1 ON h1."user_id" = t0."id"
WHERE t0."id" IN (
    SELECT s1."user_id"
    FROM "app_demo"."orders" s1
    GROUP BY s1."user_id"
    HAVING COUNT(*) >= 5
  )
  AND h1."user_id" IS NULL
LIMIT 100
SETTINGS join_use_nulls = 1
`);
  });
  it("ClickHouse: no SETTINGS without LEFT JOIN; EXISTS and subquery aggregates are errors", () => {
    expect(sql(mk(u, has({ relation: fkOrders, strategy: "in" })), "clickhouse")).not.toContain("SETTINGS");
    const r = gen(mk(u, has({ relation: fkOrders, strategy: "exists" })), "clickhouse");
    expect(r.sql).toBe("");
    expect(r.errors[0].message).toMatch(/correlated/);
    const q = emptyQuery(u);
    q.select = [{ id: "n", kind: "relationAggregate", parent: "root", relation: fkOrders, fn: "count", strategy: "subquery", alias: "n" }];
    expect(gen(q, "clickhouse").errors).toHaveLength(1);
    expect(defaultStrategy("clickhouse")).toBe("in");
    expect(defaultStrategy("mysql")).toBe("exists");
  });
});

describe("strategy x mode matrix", () => {
  const modes: [CountOp, number][] = [[">=", 1], ["=", 0], [">=", 5], ["<", 2], ["=", 0], ["!=", 3]];
  const rs = ["rel-comments", "rel-tags"];
  it("every strategy/mode/relation yields a SELECT without ';' on every engine (where allowed)", () => {
    const engines: SqlEngine[] = ["sqlite", "postgres", "mysql", "mariadb", "mssql", "duckdb", "clickhouse"];
    for (const engine of engines) for (const r of rs) for (const s of ["exists", "in", "join", "derived"] as const) {
      for (const [op, n] of modes) {
        const res = gen(hasC(s, op, n, vref(r)), engine);
        if (res.errors.length) { expect(res.sql).toBe(""); continue; }
        expect(res.sql.startsWith("SELECT")).toBe(true);
        expect(res.sql).not.toContain(";");
        expect(res.sql.endsWith("\n")).toBe(true);
      }
    }
  });
  it("count != 3 / = 0 / < 2 across strategies (pg, 1 hop)", () => {
    expect(sql(hasC("exists", "!=", 3))).toContain(") <> 3\n");
    expect(sql(hasC("derived", "!=", 3))).toContain("WHERE COALESCE(a1.n, 0) <> 3\n");
    expect(sql(hasC("in", "!=", 3))).toContain("(t0.\"id\" IS NULL OR t0.\"id\" NOT IN (");
    expect(sql(hasC("in", "!=", 3))).toContain("HAVING COUNT(*) = 3");
    expect(sql(hasC("in", "<", 2))).toContain("HAVING COUNT(*) >= 2");
    expect(sql(hasC("in", "<=", 4))).toContain("HAVING COUNT(*) > 4");
    expect(sql(hasC("in", "=", 3))).toContain("HAVING COUNT(*) = 3");
    expect(sql(hasC("in", ">", 0))).not.toContain("HAVING");   // normalised to has
    expect(sql(hasC("in", "<", 1))).toContain("NOT IN");        // normalised to doesn't have
    expect(sql(hasC("derived", ">=", 0))).toContain("COALESCE(a1.n, 0) >= 0");
    expect(sql(hasC("in", ">=", 0))).toContain("HAVING COUNT(*) < 0"); // satisfied by 0 => complement
  });
  it("2-hop (pivot): exists, in, derived, join", () => {
    expect(sql(hasC("in", ">=", 3, vref("rel-tags")))).toBe(P + `WHERE t0."id" IN (
    SELECT s1."product_id"
    FROM "public"."product_tags" s1
    INNER JOIN "public"."tags" s2 ON s2."id" = s1."tag_id"
    WHERE s1."deleted_at" IS NULL
    GROUP BY s1."product_id"
    HAVING COUNT(*) >= 3
  )
`);
    expect(sql(hasC("derived", "=", 0, vref("rel-tags")))).toBe(`SELECT
  t0.*
FROM "public"."products" t0
LEFT JOIN (
    SELECT d1."product_id" AS k0, COUNT(*) AS n
    FROM "public"."product_tags" d1
    INNER JOIN "public"."tags" d2 ON d2."id" = d1."tag_id"
    WHERE d1."deleted_at" IS NULL
    GROUP BY d1."product_id"
  ) a1 ON a1.k0 = t0."id"
WHERE COALESCE(a1.n, 0) = 0
`);
    expect(sql(hasC("join", ">=", 1, vref("rel-tags")))).toContain(
      'INNER JOIN "public"."product_tags" h1 ON h1."product_id" = t0."id" AND h1."deleted_at" IS NULL\nINNER JOIN "public"."tags" h2 ON h2."id" = h1."tag_id"');
    const r = gen(hasC("join", "=", 0, vref("rel-tags")));
    expect(r.sql).toContain("LEFT JOIN (");           // fallback to derived
    expect(r.warnings).toHaveLength(1);
  });
});

describe("polymorphic engines", () => {
  const engines: SqlEngine[] = ["sqlite", "postgres", "mysql", "mariadb", "mssql", "duckdb"];
  it.each(engines)("A / B1 / C / D on %s", (engine) => {
    const c = engine === "mysql" || engine === "mariadb" ? "`" : '"';
    const t = (s: string) => s.split("`").join(c);
    const base = t("SELECT\n  t0.*\nFROM `public`.`products` t0\n");
    const body = t("    FROM `public`.`comments` s1\n");
    expect(sql(hasC("exists"), engine)).toBe(base + t("WHERE EXISTS (\n    SELECT 1\n") + body +
      t("    WHERE s1.`commentable_id` = t0.`id`\n      AND s1.`commentable_type` = 'product'\n  )\n"));
    expect(sql(hasC("in"), engine)).toBe(base + t("WHERE t0.`id` IN (\n    SELECT s1.`commentable_id`\n") + body +
      t("    WHERE s1.`commentable_type` = 'product'\n  )\n"));
    expect(sql(hasC("exists", "=", 0), engine)).toBe(base + t("WHERE NOT EXISTS (\n    SELECT 1\n") + body +
      t("    WHERE s1.`commentable_id` = t0.`id`\n      AND s1.`commentable_type` = 'product'\n  )\n"));
    expect(sql(hasC("exists", ">=", 5), engine)).toBe(base + t("WHERE (\n    SELECT COUNT(*)\n") + body +
      t("    WHERE s1.`commentable_id` = t0.`id`\n      AND s1.`commentable_type` = 'product'\n  ) >= 5\n"));
  });
  it("mssql TOP + DISTINCT", () => {
    const q = hasC("join");
    q.limit = 10;
    expect(sql(q, "mssql")).toContain('SELECT DISTINCT TOP (10)\n  t0.*\nFROM "public"."products" t0');
    expect(sql(q, "mssql")).not.toContain("LIMIT");
    expect(sql(q, "duckdb")).toContain("LIMIT 10\n");
  });
});

describe("nested has: compares keyed by the has id", () => {
  it("compare + nested has resolve against the related table", () => {
    const inner = has({ id: "hi", parent: "ho", relation: vref("rel-ct"), strategy: "exists", where: { ...emptyGroup("hi-w"), items: [
      { id: "c2", kind: "compare", left: { step: "hi", column: "name" }, op: "eq", value: "x" }] } });
    const q = mk(products, has({ id: "ho", relation: vref("rel-comments"), strategy: "in", where: { ...emptyGroup("ho-w"), items: [
      { id: "c1", kind: "compare", left: { step: "ho", column: "body" }, op: "like", value: "%a%" }, inner] } }));
    expect(sql(q)).toBe(P + `WHERE t0."id" IN (
    SELECT s1."commentable_id"
    FROM "public"."comments" s1
    WHERE s1."commentable_type" = 'product'
      AND s1."body" LIKE '%a%'
      AND EXISTS (
          SELECT 1
          FROM "public"."comment_tags" s2
          INNER JOIN "public"."tags" s3 ON s3."id" = s2."tag_id"
          WHERE s2."comment_id" = s1."id"
            AND s3."name" = 'x'
        )
  )
`);
  });
  it("derived and join scopes", () => {
    const w = (id: string) => ({ ...emptyGroup(id + "-w"), items: [{ id: "c", kind: "compare" as const, left: { step: id, column: "body" }, op: "eq" as const, value: "z" }] });
    expect(sql(mk(products, has({ id: "hd", relation: vref("rel-comments"), strategy: "derived", where: w("hd") })))).toContain(`AND d1."body" = 'z'`);
    expect(sql(mk(products, has({ id: "hj", relation: vref("rel-comments"), strategy: "join", where: w("hj") })))).toContain(`AND h1."body" = 'z'`);
    expect(strategyOptions(mk(products, has({ id: "ho", relation: vref("rel-comments"), where: { ...emptyGroup("ho-w"), items: [has({ id: "hi", parent: "ho", relation: vref("rel-ct") })] } })),
      "where.items[0].where.items[0]", { engine: "postgres", relations: R })[0].enabled).toBe(true);
  });
});

describe("polymorphic owner / nested / composite", () => {
  it("owner: doesn't have per target; count rejected on to-one", () => {
    const q = mk(comments, has({ relation: vref("rel-owner"), morphTarget: "product", count: { op: "=", n: 0 } }));
    expect(sql(q)).toContain(`WHERE (t0."commentable_type" = 'product' AND NOT EXISTS (`);
    const bad = mk(comments, has({ relation: vref("rel-owner"), morphTarget: "product", count: { op: ">=", n: 3 } }));
    expect(gen(bad).errors[0].path).toBe("where.items[0].count");
    expect(gen(mk(comments, has({ relation: vref("rel-owner") }))).errors[0].path).toBe("where.items[0].morphTarget");
  });
  it("owner: in / derived / join keep the type check", () => {
    const m = (s: HasStrategy) => mk(comments, has({ relation: vref("rel-owner"), morphTarget: "user", strategy: s }));
    expect(sql(m("in"))).toContain(`(t0."commentable_type" = 'user' AND t0."commentable_id" IN (`);
    expect(gen(m("derived")).errors[0].message).toMatch(/to-many/);
    expect(sql(m("join"))).toContain(`INNER JOIN "public"."users" h1 ON h1."id" = t0."commentable_id" AND t0."commentable_type" = 'user'`);
  });
  it("nested has inside has uses s1 / s2", () => {
    const inner = has({ id: "i", relation: vref("rel-ct"), strategy: "in" });
    const q = mk(products, has({ relation: vref("rel-comments"), where: { ...emptyGroup("x"), items: [inner] } }));
    const s = sql(q);
    expect(s).toContain("FROM \"public\".\"comments\" s1");
    expect(s).toContain("FROM \"public\".\"comment_tags\" s");
  });
  it("composite keys: row-value IN, NULL checks, mssql disabled", () => {
    const rel: VirtualRelation = { version: 1, id: "c", name: "items", kind: "one-to-many", from: { schema: null, name: "a" },
      to: { schema: null, name: "b" }, keys: [{ from: "x", to: "ax" }, { from: "y", to: "ay" }] };
    const q = mk(rel.from, has({ relation: vref("c"), strategy: "in" }));
    const g = (e: SqlEngine, qq = q) => generateSql(qq, { engine: e, relations: { c: rel } });
    expect(g("postgres").sql).toBe(`SELECT
  t0.*
FROM "a" t0
WHERE (t0."x", t0."y") IN (
    SELECT s1."ax", s1."ay"
    FROM "b" s1
  )
`);
    const neg = { ...q, where: { ...q.where, items: [{ ...q.where.items[0], count: { op: "=" as CountOp, n: 0 } }] } };
    expect(g("postgres", neg).sql).toContain('(t0."x" IS NULL OR t0."y" IS NULL OR (t0."x", t0."y") NOT IN (');
    expect(g("postgres", neg).sql).toContain('s1."ax" IS NOT NULL\n      AND s1."ay" IS NOT NULL');
    expect(g("mssql").errors[0].message).toMatch(/row-value/);
    expect(g("postgres", { ...q, where: { ...q.where, items: [{ ...(q.where.items[0] as HasCondition), strategy: "derived" as const }] } }).sql)
      .toContain("a1.k0 = t0.\"x\" AND a1.k1 = t0.\"y\"");
    expect(strategyOptions(q, "where.items[0]", { engine: "mssql", relations: { c: rel } })[1]).toMatchObject({ strategy: "in", enabled: false });
  });
  it("constants: in / ne / numeric", () => {
    const rel: VirtualRelation = { ...relComments, id: "k", constraints: [
      { on: "to", column: "kind", op: "in", values: ["a", "b'c"] },
      { on: "to", column: "rank", op: "ne", value: "3", valueType: "number" }] };
    const g = generateSql(mk(products, has({ relation: vref("k") })), { engine: "postgres", relations: { k: rel } });
    expect(g.sql).toContain(`AND s1."kind" IN ('a', 'b''c')\n      AND s1."rank" <> 3`);
  });
});

describe("steps, select, group, having, order, limit", () => {
  it("FK steps: nested LEFT/INNER, aliases, default column aliases", () => {
    const orders: TableRef = { schema: null, name: "orders" };
    const items: TableRef = { schema: null, name: "items" };
    const u: TableRef = { schema: null, name: "users" };
    const q = emptyQuery(u);
    q.steps = [
      { id: "j1", parent: "root", join: "left", relation: { source: "fk", owner: orders, columns: ["user_id"], ref: u, refColumns: ["id"], direction: "in", name: "orders" } },
      { id: "j2", parent: "j1", join: "inner", relation: { source: "fk", owner: items, columns: ["order_id"], ref: orders, refColumns: ["id"], direction: "in", name: "items" } },
    ];
    q.select = [
      { id: "a", kind: "column", ref: { step: "root", column: "name" } },
      { id: "b", kind: "column", ref: { step: "j1", column: "total" } },
      { id: "c", kind: "column", ref: { step: "j2", column: "qty" }, agg: "sum" },
    ];
    q.orderBy = [{ by: { step: "root", column: "name" }, dir: "asc" }];
    q.limit = 20;
    expect(sql(q, "sqlite")).toBe(`SELECT
  t0."name",
  t1."total" AS "orders.total",
  SUM(t2."qty") AS "sum_qty"
FROM "users" t0
LEFT JOIN "orders" t1 ON t1."user_id" = t0."id"
INNER JOIN "items" t2 ON t2."order_id" = t1."id"
GROUP BY t0."name", t1."total"
ORDER BY t0."name" ASC
LIMIT 20
`);
  });
  it("HAVING emits the expression, ORDER BY the alias; alias clashes get _2", () => {
    const q = emptyQuery(products);
    q.select = [
      { id: "a", kind: "column", ref: { step: "root", column: "kind" } },
      { id: "b", kind: "column", ref: { step: "root", column: "id" }, agg: "count", alias: "n" },
      { id: "c", kind: "column", ref: { step: "root", column: "price" }, agg: "count_distinct", alias: "n" },
    ];
    q.having = { ...emptyGroup("h"), items: [{ id: "x", kind: "compare", left: { select: "b" }, op: "gt", value: "3", valueType: "number" }] };
    q.orderBy = [{ by: { select: "b" }, dir: "desc" }];
    expect(sql(q)).toBe(`SELECT
  t0."kind",
  COUNT(t0."id") AS "n",
  COUNT(DISTINCT t0."price") AS "n_2"
FROM "public"."products" t0
GROUP BY t0."kind"
HAVING COUNT(t0."id") > 3
ORDER BY "n" DESC
`);
    q.autoGroupBy = false;
    q.groupBy = [{ step: "root", column: "kind" }, { step: "root", column: "price" }];
    expect(sql(q)).toContain('GROUP BY t0."kind", t0."price"');
  });
  it("relation aggregate: subquery (sum) and join+aggregate rejected", () => {
    const q = emptyQuery(products);
    q.select = [{ id: "s", kind: "relationAggregate", parent: "root", relation: vref("rel-comments"), fn: "sum", column: "votes", strategy: "subquery", alias: "v" }];
    expect(sql(q)).toBe(`SELECT
  (
      SELECT SUM(s1."votes")
      FROM "public"."comments" s1
      WHERE s1."commentable_id" = t0."id"
        AND s1."commentable_type" = 'product'
    ) AS "v"
FROM "public"."products" t0
`);
    q.where.items = [has({ relation: vref("rel-comments"), strategy: "join" })];
    expect(gen(q).errors[0].message).toMatch(/multiply/);
    q.select = [{ id: "s", kind: "relationAggregate", parent: "root", relation: vref("rel-comments"), fn: "avg", strategy: "derived", alias: "v" }];
    expect(gen(q).errors.some((e) => e.path === "select[0].column")).toBe(true);
  });
  it("limitCap = min(limit, cap); DISTINCT; preview cap", () => {
    const q = emptyQuery(products);
    q.limit = 500;
    expect(sql(q, "postgres", { limitCap: 100 })).toMatch(/LIMIT 100\n$/);
    q.limit = 7;
    expect(sql(q, "postgres", { limitCap: 100 })).toMatch(/LIMIT 7\n$/);
    q.limit = null; q.distinct = true;
    expect(sql(q, "mssql", { limitCap: 100 })).toMatch(/^SELECT DISTINCT TOP \(100\)\n/);
    expect(gen({ ...q, limit: 0 }).errors[0].path).toBe("limit");
  });
  it("compare operators, lists, NOT groups, OR at top level", () => {
    const q = emptyQuery(products);
    q.where = { ...emptyGroup("w"), items: [
      { id: "a", kind: "compare", left: { step: "root", column: "a" }, op: "in", values: ["x", "y"] },
      { id: "g", kind: "group", op: "or", not: true, items: [
        { id: "b", kind: "compare", left: { step: "root", column: "b" }, op: "is_null" },
        { id: "c", kind: "compare", left: { step: "root", column: "c" }, op: "ne", value: "1", valueType: "number" }] },
      { id: "d", kind: "compare", left: { step: "root", column: "d" }, op: "not_like", value: "z%" }] };
    expect(sql(q)).toBe(P + `WHERE t0."a" IN ('x', 'y')
  AND NOT (t0."b" IS NULL OR t0."c" <> 1)
  AND t0."d" NOT LIKE 'z%'
`);
    q.where = { ...q.where, op: "or", items: q.where.items.slice(0, 1).concat(q.where.items.slice(2)) };
    expect(sql(q)).toBe(P + `WHERE (t0."a" IN ('x', 'y') OR t0."d" NOT LIKE 'z%')\n`);
  });
});

describe("escaping and injection", () => {
  const cmp = (value: string, vt?: "number" | "string"): VisualQuery => {
    const q = emptyQuery(products);
    q.where = { ...emptyGroup("w"), items: [{ id: "a", kind: "compare", left: { step: "root", column: "name" }, op: "eq", value, valueType: vt }] };
    return q;
  };
  it("quotes", () => {
    expect(sql(cmp("O'Brien'); DROP TABLE x;--")))
      .toContain(`t0."name" = 'O''Brien''); DROP TABLE x;--'`);
  });
  it("backslashes per dialect (Laravel class)", () => {
    const v = "App\\Models\\Post";
    expect(sql(cmp(v), "mysql")).toContain("= 'App\\\\Models\\\\Post'");
    expect(sql(cmp(v), "mariadb")).toContain("= 'App\\\\Models\\\\Post'");
    expect(sql(cmp(v), "clickhouse")).toContain("= 'App\\\\Models\\\\Post'");
    expect(sql(cmp(v), "postgres")).toContain("= 'App\\Models\\Post'");
    expect(sql(cmp(v), "sqlite")).toContain("= 'App\\Models\\Post'");
  });
  it("laravel-class morph constant through a relation", () => {
    const rel: VirtualRelation = { ...relComments, id: "lv", morph: { ...relComments.morph!, value: "App\\Models\\Post", preset: "laravel-class" } };
    const gm = (e: SqlEngine) => generateSql(mk(products, has({ relation: vref("lv") })), { engine: e, relations: { lv: rel } }).sql;
    expect(gm("mysql")).toContain("= 'App\\\\Models\\\\Post'");
    expect(gm("postgres")).toContain("= 'App\\Models\\Post'");
  });
  it("unicode: N prefix on mssql only", () => {
    expect(sql(cmp("Zoë 日本"), "mssql")).toContain("= N'Zoë 日本'");
    expect(sql(cmp("Zoë 日本"), "postgres")).toContain("= 'Zoë 日本'");
    expect(sql(cmp("plain"), "mssql")).toContain("= 'plain'");
  });
  it("identifiers are quoted per part and never split on dots", () => {
    expect(qi("postgres", 'we"ird')).toBe('"we""ird"');
    expect(qi("mysql", "we`ird")).toBe("`we``ird`");
    expect(qi("mssql", "a.b")).toBe('"a.b"');
    const q = emptyQuery({ schema: "s.x", name: 't"b' });
    q.select = [{ id: "a", kind: "column", ref: { step: "root", column: "a.b" } }];
    q.orderBy = [{ by: { step: "root", column: 'c"d' }, dir: "asc" }];
    expect(sql(q)).toBe('SELECT\n  t0."a.b"\nFROM "s.x"."t""b" t0\nORDER BY t0."c""d" ASC\n');
    expect(sql(q, "mysql")).toContain("t0.`a.b`");
  });
  it("aliases are quoted and escaped", () => {
    const q = emptyQuery(products);
    q.select = [{ id: "a", kind: "column", ref: { step: "root", column: "id" }, alias: 'x"; DROP' }];
    expect(sql(q)).toContain('t0."id" AS "x""; DROP"');
  });
  it("valueType number rejects injection; lists and counts too", () => {
    const r = gen(cmp("1 OR 1=1", "number"));
    expect(r.sql).toBe("");
    expect(r.errors[0]).toEqual({ path: "where.items[0].value", message: "not a number" });
    expect(sql(cmp("-1.5e3", "number"))).toContain("= -1.5e3");
    const q = emptyQuery(products);
    q.where.items = [{ id: "a", kind: "compare", left: { step: "root", column: "n" }, op: "in", values: ["1", "2) OR (1"], valueType: "number" }];
    expect(gen(q).sql).toBe("");
    expect(gen(hasC("exists", ">=", -1)).errors[0].path).toBe("where.items[0].count.n");
    expect(gen(hasC("exists", ">=", 1.5)).sql).toBe("");
    const k: VirtualRelation = { ...relComments, id: "k", constraints: [{ on: "to", column: "rank", op: "eq", value: "1; DROP", valueType: "number" }] };
    expect(generateSql(mk(products, has({ relation: vref("k") })), { engine: "postgres", relations: { k } }).sql).toBe("");
  });
  it("empty IN list and select refs outside HAVING are errors", () => {
    const q = emptyQuery(products);
    q.where.items = [{ id: "a", kind: "compare", left: { step: "root", column: "n" }, op: "in", values: [] }];
    expect(gen(q).errors).toHaveLength(1);
    q.where.items = [{ id: "a", kind: "compare", left: { select: "zz" }, op: "is_null" }];
    expect(gen(q).errors[0].message).toMatch(/HAVING/);
  });
  it("all generated SQL starts with SELECT and has no semicolon", () => {
    for (const s of [sql(hasC("exists")), sql(exampleQuery()), sql(emptyQuery(products))]) {
      expect(s.startsWith("SELECT")).toBe(true);
      expect(s).not.toContain(";");
    }
  });
});

describe("strategyOptions", () => {
  const ctx = (engine: SqlEngine) => ({ engine, relations: R });
  const by = (o: ReturnType<typeof strategyOptions>, s: HasStrategy) => o.find((x) => x.strategy === s)!;
  it("all enabled for a top-level has on a to-many relation (pg)", () => {
    const o = strategyOptions(hasC("exists"), "where.items[0]", ctx("postgres"));
    expect(o.map((x) => x.enabled)).toEqual([true, true, true, true]);
  });
  it("join disabled under OR / NOT / nested; reason given", () => {
    const q = emptyQuery(products);
    q.where.items = [{ id: "g", kind: "group", op: "or", items: [has({ relation: vref("rel-comments") })] }];
    expect(by(strategyOptions(q, "where.items[0].items[0]", ctx("postgres")), "join")).toMatchObject({ enabled: false, reason: expect.stringMatching(/top-level/) });
    q.where.items = [has({ relation: vref("rel-comments"), where: { ...emptyGroup("x"), items: [has({ id: "n", parent: "h1", relation: vref("rel-ct") })] } })];
    const o = strategyOptions(q, "where.items[0].where.items[0]", ctx("postgres"));
    expect(by(o, "join").enabled).toBe(false);
    expect(by(o, "derived")).toMatchObject({ enabled: false, reason: expect.stringMatching(/subquery/) });
    expect(by(o, "exists").enabled).toBe(true);
    expect(by(strategyOptions(q, "where.items[0]", ctx("postgres")), "join").enabled).toBe(true);
  });
  it("top-level OR group disables join", () => {
    const q = hasC("exists");
    q.where.op = "or";
    expect(by(strategyOptions(q, "where.items[0]", ctx("postgres")), "join").enabled).toBe(false);
  });
  it("join + aggregates, count mode", () => {
    const q = hasC("exists");
    q.select = [{ id: "a", kind: "column", ref: { step: "root", column: "id" }, agg: "count" }];
    expect(by(strategyOptions(q, "where.items[0]", ctx("postgres")), "join").reason).toMatch(/multiply/);
    const c = hasC("exists", ">=", 5);
    expect(by(strategyOptions(c, "where.items[0]", ctx("postgres")), "join").reason).toMatch(/derived/);
  });
  it("clickhouse: exists off; mssql composite in off; to-one derived off", () => {
    expect(by(strategyOptions(hasC("in"), "where.items[0]", ctx("clickhouse")), "exists").reason).toMatch(/ClickHouse/);
    const o = strategyOptions(mk(comments, has({ relation: vref("rel-owner"), morphTarget: "user" })), "where.items[0]", ctx("postgres"));
    expect(by(o, "derived").enabled).toBe(false);
    expect(strategyOptions(hasC("in"), "nope", ctx("postgres")).every((x) => !x.enabled)).toBe(true);
  });
});

describe("helpers", () => {
  it("distinctValuesSql", () => {
    expect(distinctValuesSql(products, "commentable_type", "postgres"))
      .toBe('SELECT DISTINCT "commentable_type"\nFROM "public"."products"\nORDER BY 1\nLIMIT 50\n');
    expect(distinctValuesSql({ schema: null, name: "t" }, "c", "mssql"))
      .toBe('SELECT DISTINCT TOP (50) "c"\nFROM "t"\nORDER BY 1\n');
    expect(distinctValuesSql({ schema: "d", name: "t" }, "c", "mysql")).toContain("`d`.`t`");
  });
  it("relationSampleSql", () => {
    expect(relationSampleSql(relComments, "postgres")).toBe(`SELECT
  t0.*,
  t1.*
FROM "public"."products" t0
INNER JOIN "public"."comments" t1 ON t1."commentable_id" = t0."id" AND t1."commentable_type" = 'product'
LIMIT 5
`);
    expect(relationSampleSql(relOwner, "mssql", 3)).toContain("SELECT TOP (3)");
    expect(relationSampleSql(relOwner, "mssql", 3)).toContain("LEFT JOIN");
    expect(users.name).toBe("users");
  });
});

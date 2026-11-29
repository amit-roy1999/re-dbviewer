import { describe, expect, it } from "vitest";
import { aggAlias, aggEncoding, buildAggSql, bucketExpr, defaultAgg, finishAgg, foldTopN, niceWidth, supportsAgg } from "@/lib/visualizeAgg";
import { buildVegaLiteSpec } from "@/lib/visualizeSpec";

const f = { x: "region", y: "total", color: null as string | null };
const base = "SELECT * FROM orders";
const a = (p: Partial<ReturnType<typeof defaultAgg>>) => ({ ...defaultAgg(), ...p });

describe("buildAggSql", () => {
  it("returns null when not aggregating or unsupported", () => {
    expect(buildAggSql(base, "mysql", "bar", f, defaultAgg())).toBeNull();
    expect(buildAggSql(base, "mysql", "point", f, a({ y: "sum" }))).toBeNull();
    expect(buildAggSql(base, "mysql", "bar", { ...f, y: null }, a({ y: "sum" }))).toBeNull();
    expect(buildAggSql(base, "mysql", "bar", { ...f, x: null }, a({ y: "count" }))).toBeNull();
    expect(supportsAgg("rect")).toBe(false);
  });
  it("groups, aggregates and sorts (mysql)", () => {
    const sql = buildAggSql(`${base};`, "mysql", "bar", f, a({ y: "sum", sort: "y-desc", topN: 10 }))!;
    expect(sql).toBe(
      "SELECT _v.`region` AS `region`, SUM(_v.`total`) AS `sum(total)`\nFROM (\nSELECT * FROM orders\n) AS _v\nGROUP BY _v.`region`\nORDER BY `sum(total)` DESC\nLIMIT 10",
    );
  });
  it("count without a measure column, color series, no topN with color", () => {
    const sql = buildAggSql(base, "postgres", "bar", { x: "region", y: null, color: "status" }, a({ y: "count", topN: 5 }))!;
    expect(sql).toContain('COUNT(*) AS "count"');
    expect(sql).toContain('GROUP BY _v."region", _v."status"');
    expect(sql).toContain('ORDER BY _v."region" ASC');
    expect(sql).toContain("LIMIT 5000"); // topN ignored with a color series
  });
  it("distinct, avg, min and max map to the right function", () => {
    expect(buildAggSql(base, "sqlite", "line", f, a({ y: "distinct" }))).toContain('COUNT(DISTINCT _v."total")');
    expect(buildAggSql(base, "sqlite", "line", f, a({ y: "avg" }))).toContain('AVG(_v."total")');
    expect(buildAggSql(base, "sqlite", "line", f, a({ y: "max" }))).toContain('MAX(_v."total")');
  });
  it("mssql uses TOP and repeats expressions in ORDER BY", () => {
    const sql = buildAggSql(base, "mssql", "bar", f, a({ y: "sum", sort: "y-desc" }))!;
    expect(sql).toMatch(/^SELECT TOP \(5000\) /);
    expect(sql).toContain('ORDER BY SUM(_v."total") DESC');
    expect(sql).not.toContain("LIMIT");
  });
  it("buckets dates per engine", () => {
    for (const e of ["postgres", "mysql", "sqlite", "mssql", "clickhouse", "duckdb"]) {
      for (const u of ["day", "week", "month", "quarter", "year"] as const) expect(bucketExpr(e, "c", u)).toContain("c");
    }
    expect(bucketExpr("postgres", "c", "month")).toBe("to_char(date_trunc('month', CAST(c AS timestamp)), 'YYYY-MM-DD')");
    const sql = buildAggSql(base, "mysql", "line", { x: "created", y: null, color: null }, a({ y: "count", xBucket: "month" }))!;
    expect(sql).toContain("DATE_FORMAT(_v.`created`, '%Y-%m-01') AS `created`");
    expect(sql).toContain("GROUP BY DATE_FORMAT(_v.`created`, '%Y-%m-01')");
  });
  it("histogram needs bin stats", () => {
    const s = { x: "total", y: null, color: null };
    expect(buildAggSql(base, "mysql", "bar", s, a({ y: "count", xBucket: "bin" }))).toBeNull();
    expect(buildAggSql(base, "postgres", "bar", s, a({ y: "count", xBucket: "bin" }), { binMin: 0, binWidth: 5 })).toContain('FLOOR((_v."total" - 0) * 1.0 / 5) * 5 + 0');
    expect(buildAggSql(base, "sqlite", "bar", s, a({ y: "count", xBucket: "bin" }), { binMin: 10, binWidth: 2 })).toContain("CAST((_v.\"total\" - 10) * 1.0 / 2 AS INTEGER) * 2 + 10");
    expect(niceWidth(0.13)).toBe(0.2);
    expect(niceWidth(37)).toBe(50);
    expect(niceWidth(0)).toBe(1);
  });
  it("second series adds a measure unless it equals the first", () => {
    const o = { series2: { y: "qty", fn: "avg" as const } };
    expect(buildAggSql(base, "mysql", "bar", f, a({ y: "sum" }), o)).toContain("AVG(_v.`qty`) AS `avg(qty)`");
    expect(buildAggSql(base, "mysql", "bar", f, a({ y: "sum" }), { series2: { y: "total", fn: "sum" } })!.match(/SUM\(/g)).toHaveLength(1);
  });
  it("quotes hostile identifiers", () => {
    const sql = buildAggSql(base, "mysql", "bar", { x: "a`b", y: null, color: null }, a({ y: "count" }))!;
    expect(sql).toContain("`a``b`");
  });
});

describe("finishAgg / foldTopN", () => {
  const rows = [{ r: "a", "sum(t)": 10 }, { r: "b", "sum(t)": 5 }, { r: "c", "sum(t)": 3 }, { r: "d", "sum(t)": 2 }];
  it("folds the tail into Other for sums only", () => {
    expect(foldTopN(rows, "r", "sum(t)", 2)).toEqual([rows[0], rows[1], { r: "Other", "sum(t)": 5 }]);
    const ff = { x: "r", y: "t", color: null };
    expect(finishAgg(rows, "bar", ff, a({ y: "sum", topN: 2, other: true }))).toHaveLength(3);
    expect(finishAgg(rows, "bar", ff, a({ y: "avg", topN: 2, other: true }))).toHaveLength(4);
    expect(finishAgg(rows, "bar", { ...ff, color: "s" }, a({ y: "sum", topN: 2, other: true }))).toHaveLength(4);
  });
});

describe("spec for aggregated data", () => {
  const rows = [{ region: "N", "sum(total)": 10 }, { region: "S", "sum(total)": 4 }];
  it("uses aliases, no extra aggregate and a value sort", () => {
    expect(aggAlias("sum", "total")).toBe("sum(total)");
    expect(aggEncoding("bar", f, a({ y: "sum" }))).toEqual({ x: "region", y: "sum(total)", color: null, size: null });
    const spec = buildVegaLiteSpec({ mark: "bar", encoding: { x: "region", y: "total", color: null, size: null }, agg: a({ y: "sum", sort: "y-desc" }) }, rows)!;
    const enc = spec.encoding as Record<string, any>;
    expect(enc.y.field).toBe("sum(total)");
    expect(enc.y.aggregate).toBeUndefined();
    expect(enc.y.type).toBe("quantitative");
    expect(enc.x.sort).toEqual({ field: "sum(total)", order: "descending" });
  });
  it("applies options: stack, log, titles, legend, second series", () => {
    const rows2 = [{ r: "N", s: "x", v: 3, w: 1 }];
    const opt = { stack: "grouped" as const, logY: true, title: "T", xTitle: "XT", yTitle: "YT", legend: false, series2: { y: "w", fn: "none" as const } };
    const spec = buildVegaLiteSpec({ mark: "bar", encoding: { x: "r", y: "v", color: "s", size: null }, options: opt }, rows2)!;
    expect(spec.title).toBe("T");
    const layer = (spec.layer as any[])[0].encoding;
    expect(layer.xOffset).toEqual({ field: "s" });
    expect(layer.y.scale).toEqual({ type: "log" });
    expect(layer.x.title).toBe("XT");
    expect(layer.y.title).toBe("YT");
    expect(layer.color.legend).toBeNull();
    expect((spec.layer as any[])[1].encoding.y.axis.orient).toBe("right");
    expect((spec.resolve as any).scale.y).toBe("independent");
  });
  it("histogram uses binned x with a computed x2", () => {
    const spec = buildVegaLiteSpec({ mark: "bar", encoding: { x: "total", y: null, color: null, size: null }, agg: a({ y: "count", xBucket: "bin" }) }, [{ total: 0, count: 3 }], { binWidth: 5 })!;
    const enc = spec.encoding as Record<string, any>;
    expect(enc.x.bin).toEqual({ binned: true, step: 5 });
    expect(enc.x2).toEqual({ field: "__x2" });
    expect((spec.transform as any[])[0].as).toBe("__x2");
  });
});

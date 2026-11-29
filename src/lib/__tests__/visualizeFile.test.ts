import { describe, expect, it } from "vitest";
import {
  parseVisualizeFile,
  serializeVisualizeFile,
  sqlWithLimit,
  VISUALIZE_FORMAT,
  VISUALIZE_VERSION,
  type VisualizeFile,
} from "@/lib/visualizeFile";

const sample: VisualizeFile = {
  format: VISUALIZE_FORMAT,
  version: VISUALIZE_VERSION,
  connectionHint: { name: "Demo MySQL", engine: "mysql" },
  source: "builder",
  limit: 2000,
  query: {
    root: "demo.users",
    joinType: "LEFT",
    selected: { "demo.users": ["id", "name"] },
    filters: [],
    graph: {
      rootId: "demo.users",
      nodes: [
        {
          id: "demo.users",
          ref: "demo.users",
          name: "users",
          details: null,
          included: true,
          expanded: true,
          isRoot: true,
          x: 0,
          y: 0,
          w: 200,
          h: 40,
        },
      ],
      edges: [],
    },
    limit: 2000,
  },
  chart: {
    mark: "bar",
    encoding: { x: "name", y: "id", color: null, size: null },
  },
};

describe("visualizeFile", () => {
  it("round-trips serialize and parse", () => {
    const text = serializeVisualizeFile(sample);
    const doc = parseVisualizeFile(text);
    expect(doc.format).toBe(VISUALIZE_FORMAT);
    expect(doc.version).toBe(VISUALIZE_VERSION);
    expect(doc.connectionHint).toEqual(sample.connectionHint);
    expect(doc.query?.root).toBe("demo.users");
    expect(doc.query?.limit).toBe(2000);
    expect(doc.chart.mark).toBe("bar");
    expect(doc.chart.encoding.x).toBe("name");
  });

  it("rejects bad format / version / missing fields", () => {
    expect(() => parseVisualizeFile("{")).toThrow(/valid JSON/i);
    expect(() =>
      parseVisualizeFile(JSON.stringify({ format: "other", version: 1 })),
    ).toThrow(/Unsupported format/);
    expect(() =>
      parseVisualizeFile(
        JSON.stringify({ ...sample, version: 99 }),
      ),
    ).toThrow(/Unsupported version/);
    expect(() =>
      parseVisualizeFile(
        JSON.stringify({
          format: VISUALIZE_FORMAT,
          version: 1,
          connectionHint: { name: "x", engine: "mysql" },
        }),
      ),
    ).toThrow(/Missing query/);
  });

  it("loads a v1 file as a builder source", () => {
    const { source: _s, limit: _l, ...rest } = sample;
    void _s; void _l;
    const doc = parseVisualizeFile(JSON.stringify({ ...rest, version: 1 }));
    expect(doc.version).toBe(2);
    expect(doc.source).toBe("builder");
    expect(doc.limit).toBe(2000);
    expect(doc.chart.agg).toBeUndefined();
  });

  it("round-trips an SQL source with agg and options, sanitising bad values", () => {
    const doc: VisualizeFile = {
      format: VISUALIZE_FORMAT, version: VISUALIZE_VERSION,
      connectionHint: { name: "c", engine: "postgres", id: "conn-1" },
      source: "sql", sql: "select 1", limit: 500,
      chart: {
        mark: "bar", encoding: { x: "a", y: "b", color: null, size: null },
        agg: { y: "sum", xBucket: "month", binCount: 20, sort: "y-desc", topN: 10, other: true },
        options: { stack: "grouped", logY: true, title: "T", xTitle: "", yTitle: "", legend: false, series2: { y: "c", fn: "avg" } },
      },
    };
    const back = parseVisualizeFile(serializeVisualizeFile(doc));
    expect(back).toEqual(doc);
    const bad = JSON.parse(serializeVisualizeFile(doc));
    bad.chart.agg = { y: "evil", xBucket: "x", binCount: -4, sort: "zz", topN: -1, other: 1 };
    bad.chart.options.stack = "weird";
    const fixed = parseVisualizeFile(JSON.stringify(bad));
    expect(fixed.chart.agg).toEqual({ y: "none", xBucket: "none", binCount: 20, sort: "none", topN: null, other: true });
    expect(fixed.chart.options?.stack).toBe("stacked");
    expect(() => parseVisualizeFile(JSON.stringify({ ...bad, sql: " " }))).toThrow(/Missing sql/);
  });

  it("sqlWithLimit wraps SELECT for mysql and mssql", () => {
    const sql = "SELECT id FROM t";
    expect(sqlWithLimit(sql, "mysql", 100)).toBe(
      "SELECT id FROM t\nLIMIT 100",
    );
    expect(sqlWithLimit(sql + ";", "postgres", 50)).toContain("LIMIT 50");
    expect(sqlWithLimit(sql, "mssql", 10)).toMatch(
      /SELECT TOP \(10\) \* FROM \(/,
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPORT_OPTIONS as D,
  buildExportText,
  capSql,
  extForFormat,
  isReadOnlySelect,
  planPages,
  previewSql,
  selectColumns,
  type ExportOptions,
} from "@/lib/exportData";
import type { QueryResult } from "@/types";

const r: QueryResult = {
  columns: ["id", "name", "note"],
  rows: [
    [1, "Ann, Jr.", null],
    [2, 'say "hi"', "line1\nline2"],
    [3, "Zoë 日本", "it's"],
  ],
  rowsAffected: null,
};
const ctx = { engine: "postgres" };
const csvOpts = (o: Partial<ExportOptions["csv"]>): ExportOptions => ({ ...D, csv: { ...D.csv, ...o } });

describe("buildExportText", () => {
  it("csv default quoting", () => {
    expect(buildExportText("csv", r, D, ctx)).toBe(
      'id,name,note\n1,"Ann, Jr.",\n2,"say ""hi""","line1\nline2"\n3,Zoë 日本,it\'s',
    );
  });
  it("csv options", () => {
    const out = buildExportText(
      "csv",
      r,
      csvOpts({ delimiter: ";", quote: "'", header: false, nullText: "NULL", lineEnding: "crlf" }),
      ctx,
    );
    expect(out).toBe("1;Ann, Jr.;NULL\r\n2;say \"hi\";'line1\nline2'\r\n3;Zoë 日本;'it''s'");
  });
  it("tsv forces tab", () => {
    expect(buildExportText("tsv", r, D, ctx).split("\n")[0]).toBe("id\tname\tnote");
  });
  it("json objects pretty / compact / arrays", () => {
    const pretty = buildExportText("json", r, D, ctx);
    expect(pretty).toContain('\n  {\n    "id": 1,');
    expect(JSON.parse(pretty)[0]).toEqual({ id: 1, name: "Ann, Jr.", note: null });
    const compact = buildExportText("json", r, { ...D, json: { layout: "objects", pretty: false } }, ctx);
    expect(compact.startsWith('[{"id":1,')).toBe(true);
    const arr = JSON.parse(buildExportText("json", r, { ...D, json: { layout: "arrays", pretty: false } }, ctx));
    expect(arr[0]).toEqual(["id", "name", "note"]);
    expect(arr[1]).toEqual([1, "Ann, Jr.", null]);
  });
  it("jsonl", () => {
    const lines = buildExportText("jsonl", r, D, ctx).split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[2])).toEqual({ id: 3, name: "Zoë 日本", note: "it's" });
  });
  it("markdown / html / xml", () => {
    expect(buildExportText("markdown", r, D, ctx)).toContain("| id | name | note |");
    expect(buildExportText("html", r, D, ctx)).toContain("<th>name</th>");
    expect(buildExportText("xml", r, D, ctx)).toContain("<row>");
  });
  it("inserts batching and quoting", () => {
    const o = { ...D, inserts: { table: "public.users", rowsPerInsert: 2 } };
    // a value contains a newline, so split on statement boundaries (";" + newline + next INSERT), not on every newline
    const pg = buildExportText("inserts", r, o, ctx).split(/(?<=;)\n(?=INSERT)/);
    expect(pg).toHaveLength(2);
    expect(pg[0]).toBe(
      `INSERT INTO "public"."users" ("id", "name", "note") VALUES (1, 'Ann, Jr.', NULL), (2, 'say "hi"', 'line1\nline2');`,
    );
    expect(pg[1]).toContain(`'it''s'`);
    const my = buildExportText("inserts", r, o, { engine: "mysql" });
    expect(my.startsWith("INSERT INTO `public`.`users` (`id`")).toBe(true);
  });
  it("throws for xlsx", () => {
    expect(() => buildExportText("xlsx", r, D, ctx)).toThrow();
  });
});

describe("selectColumns", () => {
  it("keeps names order and ignores unknown", () => {
    const s = selectColumns(r, ["note", "nope", "id"]);
    expect(s.columns).toEqual(["note", "id"]);
    expect(s.rows[0]).toEqual([null, 1]);
  });
});

describe("isReadOnlySelect", () => {
  it.each([
    "SELECT 1",
    "  select * from t;",
    "-- hi\nSELECT 1",
    "/* c */ WITH a AS (SELECT 1) SELECT * FROM a",
    "(SELECT 1) UNION (SELECT 2)",
    "VALUES (1)",
    "SELECT 'a;b; DROP TABLE x' AS s",
    'SELECT "update" FROM t',
  ])("accepts %s", (s) => expect(isReadOnlySelect(s).ok).toBe(true));
  it.each([
    "DELETE FROM t",
    "SELECT 1; DROP TABLE x",
    "INSERT INTO t VALUES (1)",
    "SELECT * FROM t INTO OUTFILE '/tmp/x'",
    "SELECT * INTO newt FROM t",
    "",
    "UPDATE t SET a=1",
  ])("rejects %s", (s) => expect(isReadOnlySelect(s).ok).toBe(false));
});

describe("capSql / previewSql", () => {
  it("wraps with LIMIT for non-mssql", () => {
    for (const e of ["mysql", "mariadb", "postgres", "sqlite"]) {
      const c = capSql(e, "SELECT 1;", 10);
      expect(c.clientTruncate).toBe(false);
      expect(c.sql).toMatch(/^SELECT \* FROM \(SELECT 1\s*\) AS _export LIMIT 11$/);
    }
  });
  it("mssql is raw + client truncate", () => {
    expect(capSql("mssql", "SELECT 1;", 10)).toEqual({ sql: "SELECT 1", clientTruncate: true });
  });
  it("previewSql", () => {
    expect(previewSql("sqlite", "SELECT 1")).toMatch(/LIMIT 20$/);
    expect(previewSql("mssql", "SELECT 1", 5)).toMatch(/^SELECT TOP 5 \* FROM \(SELECT 1/);
  });
  it("ext", () => {
    expect(extForFormat("markdown")).toBe("md");
    expect(extForFormat("sqldump")).toBe("sql");
  });
});

describe("planPages", () => {
  it("splits into pages with a short last page", () => {
    expect(planPages(45000, 20000)).toEqual([
      { offset: 0, limit: 20000 },
      { offset: 20000, limit: 20000 },
      { offset: 40000, limit: 5000 },
    ]);
  });
  it("total 0, below a page, and exact multiple", () => {
    expect(planPages(0, 20000)).toEqual([]);
    expect(planPages(5, 20000)).toEqual([{ offset: 0, limit: 5 }]);
    expect(planPages(40000, 20000)).toHaveLength(2);
  });
});

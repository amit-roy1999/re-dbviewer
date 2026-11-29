import { describe, expect, it } from "vitest";
import {
  splitStatements,
  sqlToExecute,
  statementAt,
  statementRanges,
} from "@/lib/sqlStatement";

describe("sqlStatement", () => {
  it("splits on semicolons outside quotes", () => {
    expect(splitStatements("SELECT 1; SELECT 2")).toEqual([
      "SELECT 1",
      "SELECT 2",
    ]);
    expect(splitStatements("SELECT ';';")).toEqual(["SELECT ';'"]);
  });

  it("sqlToExecute prefers selection", () => {
    expect(sqlToExecute("SELECT 1; SELECT 2", "SELECT 2", 0)).toBe("SELECT 2");
    expect(sqlToExecute("SELECT 1", "", 0)).toBe("SELECT 1");
  });

  it("sqlToExecute picks statement at cursor", () => {
    const s = "SELECT 1;\nSELECT 2;";
    expect(sqlToExecute(s, "", 3)).toBe("SELECT 1");
    expect(sqlToExecute(s, "", 12)).toBe("SELECT 2");
    expect(sqlToExecute(s, "", s.length)).toBe("SELECT 2");
    expect(sqlToExecute("SELECT 1;;  ", "", 0)).toBe("SELECT 1");
  });
});

describe("statementRanges", () => {
  it("returns offsets of trimmed text without the semicolon", () => {
    const s = "  SELECT 1 ;\n\nSELECT 2;";
    const r = statementRanges(s);
    expect(r).toEqual([
      { from: 2, to: 10, text: "SELECT 1" },
      { from: 14, to: 22, text: "SELECT 2" },
    ]);
    for (const x of r) expect(s.slice(x.from, x.to)).toBe(x.text);
  });

  it("ignores semicolons in quotes, quoted identifiers and comments", () => {
    const s = `SELECT ';', "a;b" -- c;d\n, 1 /* ; */; SELECT 2`;
    const r = statementRanges(s);
    expect(r).toHaveLength(2);
    expect(r[0].text).toContain("/* ; */");
    expect(r[1].text).toBe("SELECT 2");
  });

  it("keeps leading comments in the statement text", () => {
    const s = "-- hello\nSELECT 1; SELECT 2";
    const r = statementRanges(s);
    expect(r[0]).toEqual({ from: 0, to: 17, text: "-- hello\nSELECT 1" });
    expect(statementAt(s, 20, 20, 20).text).toBe("SELECT 2");
  });

  it("handles CRLF", () => {
    const s = "SELECT 1;\r\nSELECT 2;\r\n";
    const r = statementRanges(s);
    expect(r.map((x) => x.text)).toEqual(["SELECT 1", "SELECT 2"]);
    expect(r[1].from).toBe(11);
  });

  it("offsets are UTF-16 indexes with multi-byte characters", () => {
    const s = "SELECT 'é😀'; SELECT 2";
    const r = statementRanges(s);
    expect(r[1].text).toBe("SELECT 2");
    expect(s.slice(r[1].from, r[1].to)).toBe("SELECT 2");
  });

  it("handles postgres dollar quotes only for postgres", () => {
    const s = "DO $$ BEGIN; END $$; SELECT 1";
    expect(statementRanges(s, "postgres").map((x) => x.text)).toEqual([
      "DO $$ BEGIN; END $$",
      "SELECT 1",
    ]);
    expect(statementRanges(s).length).toBe(3);
    const tagged = "SELECT $f$ a; b $f$; SELECT 2";
    expect(statementRanges(tagged, "postgres")).toHaveLength(2);
  });

  it("handles mysql backticks, # comments and backslash escapes", () => {
    const s = "SELECT `a;b`; # x;y\nSELECT 2";
    expect(statementRanges(s, "mysql").map((x) => x.text)).toEqual([
      "SELECT `a;b`",
      "# x;y\nSELECT 2",
    ]);
    expect(statementRanges("SELECT 'a\\';b'; SELECT 2", "mysql")).toHaveLength(2);
  });

  it("handles mssql brackets", () => {
    const s = "SELECT [a;b]; SELECT 2";
    expect(statementRanges(s, "mssql").map((x) => x.text)).toEqual([
      "SELECT [a;b]",
      "SELECT 2",
    ]);
  });

  it("returns empty for blank input", () => {
    expect(statementRanges("  \n ; ;")).toEqual([]);
    expect(statementAt("", 0, 0, 0)).toEqual({ from: 0, to: 0, text: "" });
  });
});

describe("statementAt", () => {
  const s = "SELECT 1; SELECT 2";
  it("uses a non-empty selection, stripping trailing semicolon", () => {
    expect(statementAt(s, 10, 18, 0)).toEqual({
      from: 10,
      to: 18,
      text: "SELECT 2",
    });
    expect(statementAt(s, 0, 9, 0)).toEqual({ from: 0, to: 8, text: "SELECT 1" });
    expect(statementAt(s, 9, 0, 0).text).toBe("SELECT 1");
  });
  it("picks the statement under the cursor, right after ';', or before the next", () => {
    expect(statementAt(s, 3, 3, 3).text).toBe("SELECT 1");
    expect(statementAt(s, 9, 9, 9).text).toBe("SELECT 1");
    expect(statementAt(s, 10, 10, 10).text).toBe("SELECT 2");
    expect(statementAt(s, 18, 18, 18).text).toBe("SELECT 2");
  });
  it("falls back to the last statement when cursor is past the end", () => {
    expect(statementAt("SELECT 1;  \n\n", 12, 12, 12).text).toBe("SELECT 1");
  });
});

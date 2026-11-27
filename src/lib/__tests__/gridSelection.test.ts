import { describe, expect, it } from "vitest";
import type { QueryResult } from "@/types";
import {
  bounds,
  clampPos,
  inRange,
  moveActive,
  rangeStats,
  rangeToResult,
  rangeToText,
  rangeToTsv,
} from "@/lib/gridSelection";

const q = (columns: string[], rows: unknown[][]): QueryResult => ({ columns, rows, rowsAffected: null });
const none = { ctrl: false, shift: false };

describe("bounds / inRange / clampPos", () => {
  it("normalizes a reversed drag", () => {
    const b = bounds({ anchor: { row: 5, col: 3 }, focus: { row: 2, col: 1 } });
    expect(b).toEqual({ r0: 2, r1: 5, c0: 1, c1: 3 });
    expect(inRange(b, 2, 1)).toBe(true);
    expect(inRange(b, 5, 3)).toBe(true);
    expect(inRange(b, 6, 3)).toBe(false);
    expect(inRange(b, 3, 0)).toBe(false);
  });
  it("single cell", () => {
    const b = bounds({ anchor: { row: 1, col: 1 }, focus: { row: 1, col: 1 } });
    expect(inRange(b, 1, 1)).toBe(true);
    expect(inRange(b, 1, 2)).toBe(false);
  });
  it("clamps", () => {
    expect(clampPos({ row: -3, col: 99 }, 4, 3)).toEqual({ row: 0, col: 2 });
  });
});

describe("moveActive", () => {
  it("arrows clamp at edges", () => {
    expect(moveActive({ row: 0, col: 0 }, "ArrowUp", none, 3, 3)).toEqual({ row: 0, col: 0 });
    expect(moveActive({ row: 0, col: 0 }, "ArrowLeft", none, 3, 3)).toEqual({ row: 0, col: 0 });
    expect(moveActive({ row: 2, col: 2 }, "ArrowDown", none, 3, 3)).toEqual({ row: 2, col: 2 });
    expect(moveActive({ row: 2, col: 2 }, "ArrowRight", none, 3, 3)).toEqual({ row: 2, col: 2 });
    expect(moveActive({ row: 1, col: 1 }, "ArrowDown", none, 3, 3)).toEqual({ row: 2, col: 1 });
  });
  it("Home / End / Ctrl+Home / Ctrl+End", () => {
    expect(moveActive({ row: 1, col: 2 }, "Home", none, 5, 4)).toEqual({ row: 1, col: 0 });
    expect(moveActive({ row: 1, col: 2 }, "End", none, 5, 4)).toEqual({ row: 1, col: 3 });
    expect(moveActive({ row: 1, col: 2 }, "Home", { ctrl: true, shift: false }, 5, 4)).toEqual({ row: 0, col: 0 });
    expect(moveActive({ row: 1, col: 2 }, "End", { ctrl: true, shift: false }, 5, 4)).toEqual({ row: 4, col: 3 });
  });
  it("PageDown / PageUp move 20 and clamp", () => {
    expect(moveActive({ row: 0, col: 1 }, "PageDown", none, 100, 3)).toEqual({ row: 20, col: 1 });
    expect(moveActive({ row: 90, col: 1 }, "PageDown", none, 100, 3)).toEqual({ row: 99, col: 1 });
    expect(moveActive({ row: 30, col: 1 }, "PageUp", none, 100, 3)).toEqual({ row: 10, col: 1 });
    expect(moveActive({ row: 5, col: 1 }, "PageUp", none, 100, 3)).toEqual({ row: 0, col: 1 });
  });
  it("Tab wraps to next row and leaves at the last cell", () => {
    expect(moveActive({ row: 0, col: 1 }, "Tab", none, 2, 3)).toEqual({ row: 0, col: 2 });
    expect(moveActive({ row: 0, col: 2 }, "Tab", none, 2, 3)).toEqual({ row: 1, col: 0 });
    expect(moveActive({ row: 1, col: 2 }, "Tab", none, 2, 3)).toBeNull();
  });
  it("Shift+Tab mirrors Tab", () => {
    const s = { ctrl: false, shift: true };
    expect(moveActive({ row: 0, col: 2 }, "Tab", s, 2, 3)).toEqual({ row: 0, col: 1 });
    expect(moveActive({ row: 1, col: 0 }, "Tab", s, 2, 3)).toEqual({ row: 0, col: 2 });
    expect(moveActive({ row: 0, col: 0 }, "Tab", s, 2, 3)).toBeNull();
  });
  it("empty grid", () => {
    expect(moveActive({ row: 0, col: 0 }, "Tab", none, 0, 0)).toBeNull();
    expect(moveActive({ row: 0, col: 0 }, "ArrowDown", none, 0, 0)).toEqual({ row: 0, col: 0 });
  });
});

describe("rangeToResult / rangeToTsv / rangeToText", () => {
  const result = q(["id", "secret", "name"], [
    [1, "s1", "Ada"],
    [2, "s2", "Gra\tce"],
    [3, "s3", null],
  ]);
  // "secret" is hidden: visible = id, name
  const vis = [
    { name: "id", index: 0 },
    { name: "name", index: 2 },
  ];
  it("uses visible columns only", () => {
    const sub = rangeToResult(result, vis, { r0: 0, r1: 1, c0: 0, c1: 1 });
    expect(sub.columns).toEqual(["id", "name"]);
    expect(sub.rows).toEqual([[1, "Ada"], [2, "Gra\tce"]]);
  });
  it("single cell and reversed rectangle via bounds", () => {
    const b = bounds({ anchor: { row: 2, col: 1 }, focus: { row: 1, col: 1 } });
    expect(rangeToResult(result, vis, b).rows).toEqual([["Gra\tce"], [null]]);
  });
  it("tsv with and without header, escaping tabs, NULL empty", () => {
    const sub = rangeToResult(result, vis, { r0: 1, r1: 2, c0: 0, c1: 1 });
    expect(rangeToTsv(sub, true)).toBe("id\tname\n2\tGra ce\n3\t");
    expect(rangeToTsv(sub, false)).toBe("2\tGra ce\n3\t");
  });
  it("no-header tsv of zero rows is empty", () => {
    expect(rangeToTsv(q(["a"], []), false)).toBe("");
  });
  it("csv / json / markdown", () => {
    const sub = q(["a", "b"], [[1, 'x,"y"']]);
    expect(rangeToText(sub, "csv")).toBe('a,b\n1,"x,""y"""');
    expect(JSON.parse(rangeToText(sub, "json"))).toEqual([{ a: 1, b: 'x,"y"' }]);
    expect(rangeToText(sub, "markdown")).toContain("| a | b |");
    expect(rangeToText(sub, "tsv", false)).toBe('1\tx,"y"');
  });
});

describe("rangeStats", () => {
  it("counts non-null and distinct (null is its own value)", () => {
    const s = rangeStats(q(["a", "b"], [[1, null], [1, 2], [null, null]]));
    expect(s.cells).toBe(6);
    expect(s.nonNull).toBe(3);
    expect(s.distinct).toBe(3); // 1, 2, null
  });
  it("numeric strings and numbers sum", () => {
    const s = rangeStats(q(["a", "b"], [["12.50", 7]]));
    expect(s.numeric).toBe(true);
    expect(s.sum).toBe(19.5);
    expect(s.avg).toBe(9.75);
    expect(s.min).toBe(7);
    expect(s.max).toBe(12.5);
  });
  it("exponent and negative strings", () => {
    const s = rangeStats(q(["a"], [["-1e2"], [-5], ["3"]]));
    expect(s.numeric).toBe(true);
    expect(s.min).toBe(-100);
    expect(s.max).toBe(3);
    expect(s.sum).toBe(-102);
  });
  it("nulls are skipped in numeric stats", () => {
    const s = rangeStats(q(["a"], [[10], [null], [20]]));
    expect(s.numeric).toBe(true);
    expect(s.avg).toBe(15);
    expect(s.nonNull).toBe(2);
  });
  it("any non-numeric value disables sum", () => {
    for (const bad of ["abc", "1,234", "", true, { a: 1 }]) {
      const s = rangeStats(q(["a"], [[1], [bad]]));
      expect(s.numeric).toBe(false);
      expect(s.sum).toBeUndefined();
      expect(s.min).toBeUndefined();
    }
  });
  it("all-null is not numeric", () => {
    const s = rangeStats(q(["a"], [[null], [undefined]]));
    expect(s.numeric).toBe(false);
    expect(s.nonNull).toBe(0);
    expect(s.distinct).toBe(1);
    expect(s.sum).toBeUndefined();
  });
  it("empty selection", () => {
    const s = rangeStats(q([], []));
    expect(s).toEqual({ cells: 0, nonNull: 0, distinct: 0, numeric: false });
  });
  it("distinct uses display text (1 and '1' collide)", () => {
    expect(rangeStats(q(["a"], [[1], ["1"], [2]])).distinct).toBe(2);
  });
  it("caps at 1,000,000 cells", () => {
    const row = Array.from({ length: 1000 }, () => 1);
    const rows = Array.from({ length: 1001 }, () => row);
    const s = rangeStats(q(row.map((_, i) => `c${i}`), rows));
    expect(s).toEqual({ cells: 1_001_000, nonNull: 0, distinct: 0, numeric: false });
  });
});

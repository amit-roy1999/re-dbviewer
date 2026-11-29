import { describe, expect, it } from "vitest";
import {
  cellValueToEditString,
  diffJsonEdits,
  formatResultJson,
  rowsToJson,
} from "@/lib/jsonResultEdit";
import type { QueryResult } from "@/types";

const sample: QueryResult = {
  columns: ["id", "name", "secret"],
  rows: [
    [1, "Ada", "x"],
    [2, "Alan", "y"],
  ],
  rowsAffected: null,
};

describe("jsonResultEdit", () => {
  it("rowsToJson hides columns and applies overrides", () => {
    const rows = rowsToJson(sample, ["secret"], (row, col) =>
      row === 0 && col === "name" ? "Ada Lovelace" : undefined,
    );
    expect(rows).toEqual([
      { id: 1, name: "Ada Lovelace" },
      { id: 2, name: "Alan" },
    ]);
  });

  it("formatResultJson pretty-prints", () => {
    expect(formatResultJson(sample, ["secret"])).toContain('"Ada"');
    expect(formatResultJson(sample, ["secret"])).not.toContain("secret");
  });

  it("cellValueToEditString matches grid conventions", () => {
    expect(cellValueToEditString(null)).toBe("");
    expect(cellValueToEditString(42)).toBe("42");
    expect(cellValueToEditString({ a: 1 })).toBe('{"a":1}');
  });

  it("diffJsonEdits returns cell changes", () => {
    const text = JSON.stringify(
      [
        { id: 1, name: "Ada2" },
        { id: 2, name: "Alan" },
      ],
      null,
      2,
    );
    const out = diffJsonEdits(text, sample, ["secret"]);
    expect(out).toEqual({
      edits: [{ rowIndex: 0, column: "name", value: "Ada2" }],
    });
  });

  it("diffJsonEdits rejects length mismatch and invalid JSON", () => {
    expect(diffJsonEdits("{}", sample)).toEqual({
      error: "JSON must be an array of row objects",
    });
    expect(diffJsonEdits("[]", sample)).toMatchObject({
      error: expect.stringMatching(/Expected 2/),
    });
    expect(diffJsonEdits("{", sample)).toMatchObject({
      error: expect.any(String),
    });
  });

  it("diffJsonEdits treats null as empty string", () => {
    const text = JSON.stringify([{ id: 1, name: null }, { id: 2, name: "Alan" }]);
    const out = diffJsonEdits(text, sample, ["secret"]);
    expect(out).toEqual({
      edits: [{ rowIndex: 0, column: "name", value: "" }],
    });
  });
});

describe("jsonResultEdit JSON cells", () => {
  const r: QueryResult = {
    columns: ["id", "doc"],
    rows: [[1, '{"a": {"b": [1, 2]}, "c": "x"}']],
    rowsAffected: null,
  };
  it("parses JSON cells to nested objects", () => {
    expect(rowsToJson(r)[0].doc).toEqual({ a: { b: [1, 2] }, c: "x" });
  });
  it("untouched cells produce no edits", () => {
    expect(diffJsonEdits(formatResultJson(r), r)).toEqual({ edits: [] });
  });
  it("edited nested cell yields compact JSON", () => {
    const t = formatResultJson(r).replace("2", "3");
    expect(diffJsonEdits(t, r)).toEqual({
      edits: [{ rowIndex: 0, column: "doc", value: '{"a":{"b":[1,3]},"c":"x"}' }],
    });
  });
  it("2MB doc: no diff, fast", () => {
    const o = { items: Array.from({ length: 20000 }, (_, i) => ({ i, s: "x".repeat(60), n: { d: [i] } })) };
    const big: QueryResult = { columns: ["doc"], rows: [[JSON.stringify(o)]], rowsAffected: null };
    const t0 = performance.now();
    const text = formatResultJson(big);
    expect(text.length).toBeGreaterThan(2_000_000);
    expect(diffJsonEdits(text, big)).toEqual({ edits: [] });
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

import { describe, expect, it } from "vitest";
import { displayValue, docsToResult, idKey, isExtScalar, parseCellEdit, withoutId } from "@/lib/mongoDocs";

describe("docsToResult", () => {
  it("flattens top-level fields with _id first and fills gaps with null", () => {
    const r = docsToResult([
      { name: "Ada", _id: { $oid: "65a1b2c3d4e5f60718293a4b" }, tags: ["x"] },
      { _id: 2, extra: { nested: true } },
    ]);
    expect(r.columns).toEqual(["_id", "name", "tags", "extra"]);
    expect(r.rows[0]).toEqual(["ObjectId('65a1b2c3d4e5f60718293a4b')", "Ada", ["x"], null]);
    expect(r.rows[1]).toEqual([2, null, null, { nested: true }]);
  });

  it("is empty for no docs", () => {
    expect(docsToResult([])).toEqual({ columns: [], rows: [], rowsAffected: null });
  });
});

describe("displayValue", () => {
  it("renders wrappers readably and leaves plain values alone", () => {
    expect(displayValue({ $date: "2026-01-02T00:00:00Z" })).toBe("2026-01-02T00:00:00Z");
    expect(displayValue({ $numberDecimal: "1.5" })).toBe("1.5");
    expect(displayValue({ $regularExpression: { pattern: "a", options: "i" } })).toBe("/a/i");
    expect(displayValue({ a: 1 })).toEqual({ a: 1 });
    expect(displayValue(3)).toBe(3);
    expect(isExtScalar({ $oid: "x" })).toBe(true);
    expect(isExtScalar({ $match: {} })).toBe(false);
  });
});

describe("parseCellEdit", () => {
  it("keeps the original type when the text fits it", () => {
    expect(parseCellEdit(5, "7")).toBe(7);
    expect(parseCellEdit(true, "false")).toBe(false);
    expect(parseCellEdit("old", "123")).toBe("123");
    expect(parseCellEdit({ $oid: "65a1b2c3d4e5f60718293a4b" }, "65A1B2C3D4E5F60718293A4C")).toEqual({
      $oid: "65a1b2c3d4e5f60718293a4c",
    });
    expect(parseCellEdit({ $date: "2026-01-01T00:00:00Z" }, "2026-02-01")).toEqual({
      $date: "2026-02-01T00:00:00.000Z",
    });
    expect(parseCellEdit({ $numberLong: "1" }, "42")).toEqual({ $numberLong: "42" });
  });

  it("parses mongosh literals for objects and untyped cells", () => {
    expect(parseCellEdit({ a: 1 }, "{ a: 2 }")).toEqual({ a: 2 });
    expect(parseCellEdit(null, "ISODate('2026-01-01')")).toEqual({ $date: "2026-01-01T00:00:00.000Z" });
    expect(parseCellEdit(null, "null")).toBeNull();
    expect(parseCellEdit(null, "plain words")).toBe("plain words");
  });
});

describe("helpers", () => {
  it("idKey and withoutId", () => {
    expect(idKey({ $oid: "a" })).toBe('{"$oid":"a"}');
    expect(withoutId({ _id: 1, a: 2 })).toEqual({ a: 2 });
  });
});

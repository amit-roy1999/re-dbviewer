import { describe, expect, it } from "vitest";
import { isJsonColumn, isJsonType, parseJsonCell } from "@/lib/jsonCell";

describe("jsonCell", () => {
  it("isJsonType", () => {
    expect(isJsonType("JSON")).toBe(true);
    expect(isJsonType("jsonb")).toBe(true);
    expect(isJsonType("text")).toBe(false);
    expect(isJsonType(null)).toBe(false);
  });
  it("parseJsonCell", () => {
    expect(parseJsonCell({ a: 1 })).toEqual({ a: 1 });
    expect(parseJsonCell(' {"a":[1]} ')).toEqual({ a: [1] });
    expect(parseJsonCell("[1,2]")).toEqual([1, 2]);
    expect(parseJsonCell("123")).toBeUndefined();
    expect(parseJsonCell('"abc"')).toBeUndefined();
    expect(parseJsonCell("{bad")).toBeUndefined();
    expect(parseJsonCell(null)).toBeUndefined();
    expect(parseJsonCell(5)).toBeUndefined();
    expect(parseJsonCell('{"a":1}', 3)).toBeUndefined();
  });
  it("isJsonColumn", () => {
    const rows = [[1, null, "x", '{"a":1}'], [2, "hi", "y", null]];
    expect(isJsonColumn("c", 3, rows)).toBe(true);
    expect(isJsonColumn("c", 2, rows)).toBe(false);
    expect(isJsonColumn("c", 0, rows)).toBe(false);
    expect(isJsonColumn("c", 2, rows, [{ name: "c", dataType: "JSON" }])).toBe(true);
    expect(isJsonColumn("c", 1, rows, [{ name: "d", dataType: "json" }])).toBe(false);
  });
});

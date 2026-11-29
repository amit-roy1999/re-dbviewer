import { describe, expect, it } from "vitest";
import { suggestIndex, type ExplainSummary } from "../mongoExplain";

const base: ExplainSummary = { stages: ["COLLSCAN"], indexes: [], nReturned: 1, keysExamined: 0, docsExamined: 9, ms: 1, collScan: true };

describe("suggestIndex", () => {
  it("orders equality, sort, range", () => {
    const r = suggestIndex(base, { filter: { age: { $gt: 3 }, st: "a", t: { $in: [1] } }, sort: { ts: -1 } });
    expect(Object.entries(r!)).toEqual([["st", 1], ["t", 1], ["ts", -1], ["age", 1]]);
  });
  it("null when indexed or _id only", () => {
    expect(suggestIndex({ ...base, stages: ["IXSCAN"], collScan: false }, { filter: { a: 1 } })).toBeNull();
    expect(suggestIndex(base, { filter: { _id: 1 } })).toBeNull();
  });
  it("skips $text and leading-wildcard regex", () => {
    expect(suggestIndex(base, { filter: { $text: { $search: "x" }, n: { $regex: ".*foo" } } })).toBeNull();
    expect(suggestIndex(base, { filter: { n: { $regex: "^foo" } } })).toEqual({ n: 1 });
  });
  it("suggests for in-memory SORT", () => {
    const s = { ...base, stages: ["SORT", "IXSCAN"], collScan: false };
    expect(suggestIndex(s, { sort: { a: 1 } })).toEqual({ a: 1 });
  });
});

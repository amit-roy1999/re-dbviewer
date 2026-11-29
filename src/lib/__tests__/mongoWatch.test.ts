import { describe, expect, it } from "vitest";
import { RingBuffer, summarizeChange } from "../mongoWatch";

describe("RingBuffer", () => {
  it("drops oldest and reports count", () => {
    const b = new RingBuffer<number>(3);
    expect(b.push([1, 2])).toBe(0);
    expect(b.push([3, 4, 5])).toBe(2);
    expect(b.toArray()).toEqual([3, 4, 5]);
    b.clear();
    expect(b.toArray()).toEqual([]);
  });
});

describe("summarizeChange", () => {
  it("summarizes an update", () => {
    const s = summarizeChange({
      operationType: "update",
      clusterTime: { $timestamp: { t: 1700000000, i: 1 } },
      documentKey: { _id: { $oid: "abc" } },
      ns: { db: "d", coll: "c" },
      updateDescription: { updatedFields: { a: 1 }, removedFields: ["b"] },
    });
    expect(s).toEqual({ time: "2023-11-14T22:13:20.000Z", op: "update", id: "abc", ns: "d.c", detail: "set a; unset b" });
  });
  it("tolerates garbage", () => {
    expect(summarizeChange(null).op).toBe("");
  });
});

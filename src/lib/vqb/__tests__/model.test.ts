import { describe, expect, it } from "vitest";
import {
  addStep, collectVirtualIds, emptyGroup, emptyQuery, migrate, refKey, removeAt, removeStep, tableRefOf,
  updateAt, validateQuery, validateRelation, type ConditionGroup, type RelationRef,
} from "../model";
import { comments, exampleQuery, products, relComments, relOwner, relTags } from "./fixtures";

const fkRel: RelationRef = { source: "fk", owner: comments, columns: ["p"], ref: products, refColumns: ["id"], direction: "out" };

describe("validate", () => {
  it("accepts the plan example and relations", () => {
    expect(validateQuery(exampleQuery()).ok).toBe(true);
    for (const r of [relComments, relOwner, relTags]) expect(validateRelation(r).ok).toBe(true);
  });
  it("rejects limits", () => {
    const bad = (f: (q: any) => void) => { const q: any = structuredClone(exampleQuery()); f(q); return validateQuery(q).ok; };
    expect(bad((q) => (q.where.items[0].count.n = -1))).toBe(false);
    expect(bad((q) => (q.limit = 0))).toBe(false);
    expect(bad((q) => (q.version = 2))).toBe(false);
    expect(bad((q) => q.where.items.push({ id: "x", kind: "compare", left: { step: "root", column: "a" }, op: "in", values: Array(1001).fill("a") }))).toBe(false);
    expect(bad((q) => q.where.items.push({ id: "x", kind: "compare", left: { step: "root", column: "a" }, op: "eq", value: "1 OR 1=1", valueType: "number" }))).toBe(false);
    expect(bad((q) => { let g = q.where; for (let i = 0; i < 7; i++) { const n = emptyGroup("g" + i); g.items.push(n); g = n; } })).toBe(false);
    expect(bad((q) => q.steps.push({ id: "j1" }))).toBe(false);
  });
  it("rejects bad relations", () => {
    expect(validateRelation({ ...relComments, name: " x" }).ok).toBe(false);
    expect(validateRelation({ ...relOwner, morph: { ...relOwner.morph!, valueType: "number" } }).ok).toBe(false);
    expect(validateRelation({ ...relTags, via: undefined }).ok).toBe(false);
  });
  it("migrate", () => {
    expect(migrate({ version: 1 })).toEqual({ version: 1 });
    expect(() => migrate({ version: 2 })).toThrow("saved by a newer version of re-dbviewer");
    expect(validateQuery({ version: 2 })).toEqual({ ok: false, errors: ["saved by a newer version of re-dbviewer"] });
  });
});

describe("helpers", () => {
  it("tableRefOf / refKey", () => {
    expect(tableRefOf({ schema: "main", name: "t", ref: "t", kind: "table" })).toEqual({ schema: null, name: "t" });
    expect(refKey(tableRefOf({ schema: "s", name: "t", ref: "s.t", kind: "table" }))).toBe("s.t");
  });
  it("collectVirtualIds", () => expect(collectVirtualIds(exampleQuery())).toEqual(["rel-comments"]));
  it("removeStep cascades", () => {
    let q = emptyQuery(products);
    q = addStep(q, { parent: "root", relation: fkRel, join: "left" });
    q = addStep(q, { parent: "j1", relation: fkRel, join: "left" });
    q.select = [{ id: "s1", kind: "column", ref: { step: "j2", column: "x" }, agg: "count" }, { id: "s2", kind: "star", step: "root" }];
    q.where.items = [{ id: "c", kind: "compare", left: { step: "j1", column: "x" }, op: "eq", value: "1" },
      { id: "k", kind: "compare", left: { step: "root", column: "x" }, op: "eq", value: "1" }];
    q.having.items = [{ id: "hv", kind: "compare", left: { select: "s1" }, op: "gt", value: "1" }];
    q.orderBy = [{ by: { step: "j2", column: "x" }, dir: "asc" }, { by: { select: "s1" }, dir: "asc" }];
    const r = removeStep(q, "j1");
    expect(r.steps).toEqual([]);
    expect(r.select.map((s) => s.id)).toEqual(["s2"]);
    expect(r.where.items.map((c) => c.id)).toEqual(["k"]);
    expect(r.having.items).toEqual([]);
    expect(r.orderBy).toEqual([]);
  });
  it("updateAt / removeAt reach nested has.where", () => {
    const w: ConditionGroup = { ...emptyGroup("w"), items: [{ id: "h", kind: "has", parent: "root", relation: fkRel, count: { op: ">=", n: 1 }, strategy: "exists",
      where: { ...emptyGroup("g"), items: [{ id: "c", kind: "compare", left: { step: "root", column: "a" }, op: "eq", value: "1" }] } }] };
    const u = updateAt(w, "c", (c) => ({ ...c, id: "c2" }));
    expect((u.items[0] as any).where.items[0].id).toBe("c2");
    expect((removeAt(w, "c").items[0] as any).where.items).toEqual([]);
    expect(removeAt(w, "h").items).toEqual([]);
  });
});

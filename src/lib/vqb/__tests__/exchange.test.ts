import { describe, expect, it } from "vitest";
import { buildExchange, importExchange, parseExchange, serializeExchange } from "../exchange";
import type { SavedQuery } from "../model";
import { exampleQuery, relComments, relTags } from "./fixtures";

const sq = (name: string): SavedQuery => ({ id: "q1", connectionId: "c", name, engine: "postgres", model: exampleQuery(), sqlSnapshot: "SELECT 1", createdAt: 1, updatedAt: 2 });
const text = (e: object) => JSON.stringify(e);

describe("exchange", () => {
  it("round trip; single export carries only referenced relations", () => {
    const ex = buildExchange("postgres", [sq("A")], [relComments, relTags]);
    expect(ex.relations.map((r) => r.id)).toEqual(["rel-comments"]);
    expect(ex.queries[0]).not.toHaveProperty("connectionId");
    const p = parseExchange(serializeExchange(ex));
    expect(p).toEqual({ ok: true, value: ex });
    expect(buildExchange("postgres", [sq("A")], [relComments, relTags], true).relations).toHaveLength(2);
  });
  it("rejects wrong format / version / size / invalid items", () => {
    const ex = buildExchange("postgres", [sq("A")], [relComments]);
    expect(parseExchange(text({ ...ex, format: "x" })).ok).toBe(false);
    expect(parseExchange(text({ ...ex, version: 2 }))).toEqual({ ok: false, errors: ["saved by a newer version of re-dbviewer"] });
    expect(parseExchange("{")).toMatchObject({ ok: false });
    expect(parseExchange(" ".repeat(5 * 1024 * 1024 + 1))).toMatchObject({ ok: false });
    const bad = structuredClone(ex); (bad.queries[0].model as any).limit = 0;
    expect(parseExchange(text(bad)).ok).toBe(false);
  });
  it("imports relations first, remaps ids, renames clashes", async () => {
    const ex = buildExchange("postgres", [sq("A"), sq("B")], [relComments]);
    const order: string[] = [];
    let n = 0;
    const saved: any[] = [];
    const res = await importExchange(ex, { relationNames: ["Comments"], queryNames: ["a"] }, {
      relation: async (r) => { order.push("rel"); expect(r.id).toBe(""); return { ...r, id: `new-${++n}` }; },
      query: async (q) => { order.push("q"); saved.push(q); },
    });
    expect(order).toEqual(["rel", "q", "q"]);
    expect(res).toEqual({ relations: 1, queries: 2, renamed: 2 });
    expect(saved.map((q) => q.name)).toEqual(["A (imported)", "B"]);
    expect(saved[0].id).toBe("");
    expect(saved[0].model.where.items[0].relation.id).toBe("new-1");
    expect(saved[0].model.select[1].relation.id).toBe("new-1");
    // repeated clash
    const r2 = await importExchange(ex, { relationNames: [], queryNames: ["A", "A (imported)"] }, { relation: async (r) => r, query: async (q) => saved.push(q) });
    expect(saved[saved.length - 2].name).toBe("A (imported 2)");
    expect(r2.renamed).toBe(1);
  });
});

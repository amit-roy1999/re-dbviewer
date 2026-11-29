import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { deleteItem, listRelations, listSavedQueries, saveQuery } from "@/lib/vqbApi";

const row = (o: object) => ({ id: "i1", connectionId: "c", kind: "query", name: "n", json: "{}", createdAt: 1, updatedAt: 2, ...o });

beforeEach(() => invoke.mockReset());

describe("vqbApi", () => {
  it("lists invalid rows as unreadable instead of throwing", async () => {
    invoke.mockResolvedValueOnce([row({ json: "not json" }), row({ id: "i2", json: '{"engine":"mysql","model":{}}' })]);
    const r = await listSavedQueries("c");
    expect(invoke).toHaveBeenCalledWith("builder_list", { connectionId: "c", kind: "query" });
    expect(r.items).toEqual([]);
    expect(r.unreadable.map((u) => u.id)).toEqual(["i1", "i2"]);
  });

  it("lists bad relations as unreadable", async () => {
    invoke.mockResolvedValueOnce([row({ kind: "relation", json: "[]" })]);
    const r = await listRelations("c");
    expect(r.items).toEqual([]);
    expect(r.unreadable).toHaveLength(1);
  });

  it("saveQuery wraps the model and returns server fields", async () => {
    invoke.mockImplementationOnce(async (_c, { item }) => ({ ...item, id: "new", createdAt: 5, updatedAt: 6 }));
    const q = { id: "", connectionId: "c", name: "Q", engine: "mysql", model: { version: 1 }, sqlSnapshot: "select 1", createdAt: 0, updatedAt: 0 } as never;
    const s = await saveQuery(q);
    const sent = invoke.mock.calls[0][1].item;
    expect(sent.kind).toBe("query");
    expect(JSON.parse(sent.json)).toMatchObject({ version: 1, engine: "mysql", sqlSnapshot: "select 1" });
    expect(s).toMatchObject({ id: "new", createdAt: 5, updatedAt: 6 });
  });

  it("deleteItem calls builder_delete", async () => {
    invoke.mockResolvedValueOnce(undefined);
    await deleteItem("x");
    expect(invoke).toHaveBeenCalledWith("builder_delete", { id: "x" });
  });
});

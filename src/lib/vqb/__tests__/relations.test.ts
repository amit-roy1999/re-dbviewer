import { describe, expect, it } from "vitest";
import type { TableDetails } from "@/types";
import type { RelationRef } from "../model";
import { fkRefsFor, invert, presetValue, relationOptionsFor, resolve, suggestPivots } from "../relations";
import { comments, products, relComments, relOwner, relTags, users } from "./fixtures";

const rels = Object.fromEntries([relComments, relOwner, relTags].map((r) => [r.id, r]));
const col = (name: string, isPk = false) => ({ name, dataType: "int", nullable: false, defaultValue: null, isPk });
const v = (id: string, extra = {}) => ({ source: "virtual", id, ...extra }) as any;

describe("resolve", () => {
  it("fk out/in", () => {
    const ref: RelationRef = { source: "fk", owner: comments, columns: ["p"], ref: products, refColumns: ["id"], direction: "out" };
    const o: any = resolve(ref, comments, rels);
    expect(o.toMany).toBe(false);
    expect(o.hops[0].table).toEqual(products);
    expect(o.hops[0].on).toEqual([{ left: "prev", leftCol: "p", rightCol: "id" }]);
    const i: any = resolve({ ...ref, direction: "in" }, products, rels);
    expect(i.toMany).toBe(true);
    expect(i.hops[0].on[0]).toEqual({ left: "prev", leftCol: "id", rightCol: "p" });
    expect(resolve(ref, products, rels)).toHaveProperty("error");
  });
  it("polymorphic-children adds type constant", () => {
    const r: any = resolve(v("rel-comments"), products, rels);
    expect(r.toMany).toBe(true);
    expect(r.hops[0].constants).toEqual([{ side: "this", c: { on: "to", column: "commentable_type", op: "eq", value: "product", valueType: "string" } }]);
  });
  it("owner → morph targets", () => {
    const r: any = resolve(v("rel-owner"), comments, rels);
    expect(r.kind).toBe("morph");
    expect(r.targets.map((t: any) => t.value)).toEqual(["product", "user"]);
    expect(r.targets[1].hop.table).toEqual(users);
    expect(r.targets[0].hop.constants[0]).toMatchObject({ side: "prev", c: { column: "commentable_type", value: "product" } });
  });
  it("many-to-many: two hops + constraint on via", () => {
    const r: any = resolve(v("rel-tags"), products, rels);
    expect(r.hops).toHaveLength(2);
    expect(r.hops[0].table.name).toBe("product_tags");
    expect(r.hops[0].constants).toEqual([{ side: "this", c: { on: "via", column: "deleted_at", op: "is_null" } }]);
    expect(r.hops[1].on).toEqual([{ left: "prev", leftCol: "tag_id", rightCol: "id" }]);
  });
  it("through, poly m2m, one-to-many constraints", () => {
    const through = { ...relTags, id: "t", kind: "through" as const, constraints: [{ on: "to" as const, column: "x", op: "eq" as const, value: "1" }] };
    const pm = { ...relTags, id: "pm", kind: "polymorphic-many-to-many" as const, morph: { typeColumn: "ty", valueType: "string" as const, value: "App\\Models\\Post" } };
    const o2m = { ...relTags, id: "o", kind: "one-to-many" as const, keys: [{ from: "id", to: "pid" }], via: undefined, constraints: [{ on: "from" as const, column: "a", op: "is_null" as const }] };
    const all = { ...rels, t: through, pm, o: o2m };
    expect((resolve(v("t"), products, all) as any).hops[1].constants).toHaveLength(1);
    expect((resolve(v("pm"), products, all) as any).hops[0].constants[0].c).toMatchObject({ on: "via", column: "ty", value: "App\\Models\\Post" });
    const o: any = resolve(v("o"), products, all);
    expect(o.toMany).toBe(true);
    expect(o.hops[0].constants[0].side).toBe("prev");
  });
  it("errors", () => {
    expect(resolve(v("nope"), products, rels)).toEqual({ error: "relation nope not found" });
    expect(resolve(v("rel-owner", { inverse: true, inverseTarget: "zzz" }), products, rels)).toHaveProperty("error");
  });
  it("inverse of owner walks target → children", () => {
    const r: any = resolve(v("rel-owner", { inverse: true, inverseTarget: "user" }), users, rels);
    expect(r.toMany).toBe(true);
    expect(r.hops[0].table).toEqual(comments);
    expect(r.hops[0].on).toEqual([{ left: "prev", leftCol: "id", rightCol: "commentable_id" }]);
    expect(r.hops[0].constants[0].c.value).toBe("user");
  });
});

describe("invert", () => {
  it("kinds", () => {
    const m2o = { ...relTags, kind: "many-to-one" as const, via: undefined, to: users, keys: [{ from: "uid", to: "id" }], name: "author" };
    const i = invert(m2o);
    expect(i).toMatchObject({ kind: "one-to-many", from: users, to: products, name: "products", keys: [{ from: "id", to: "uid" }] });
    expect(invert({ ...m2o, kind: "one-to-one" }).kind).toBe("many-to-one");
    const mm = invert(relTags);
    expect(mm.via!.fromKeys).toEqual([{ from: "id", to: "tag_id" }]);
    expect(mm.constraints![0].on).toBe("via");
    expect(invert(relTags).from.name).toBe("tags");
    const c = invert(relComments);
    expect(c.kind).toBe("polymorphic-owner");
    expect(c.morph!.targets![0]).toEqual({ value: "product", table: products, keyColumns: ["id"] });
    expect(invert(relOwner, "user")).toMatchObject({ kind: "polymorphic-children", from: users, to: comments, name: "comments", morph: { value: "user" } });
    expect(() => invert(relOwner, "x")).toThrow();
  });
});

describe("presetValue", () => {
  const oi = { schema: "sales", name: "order_items" };
  it("table", () => {
    expect(presetValue("laravel-class", products)).toBe("App\\Models\\Product");
    expect(presetValue("laravel-class", oi)).toBe("App\\Models\\OrderItem");
    expect(presetValue("laravel-class", oi, "X\\")).toBe("X\\OrderItem");
    expect(presetValue("singular", products)).toBe("product");
    expect(presetValue("singular", oi)).toBe("order_item");
    expect(presetValue("table-name", products)).toBe("products");
    expect(presetValue("qualified-table-name", oi)).toBe("sales.order_items");
    expect(presetValue("custom", oi)).toBe("");
  });
  it("singular rules", () => {
    const s = (n: string) => presetValue("singular", { schema: null, name: n });
    expect([s("categories"), s("boxes"), s("churches"), s("address"), s("statuses"), s("users")]).toEqual(["category", "box", "church", "address", "status", "user"]);
  });
});

describe("options", () => {
  const details: TableDetails = {
    columns: [col("id", true), col("user_id")], indexes: [],
    foreignKeys: [{ name: "a", columns: ["user_id"], refTable: "public.users", refColumns: ["id"] },
      { name: "b", columns: ["editor_id"], refTable: "users", refColumns: ["id"] }],
  };
  it("fk naming + dedupe + inbound + virtual + inverse", () => {
    const inbound = [{ name: "c", columns: ["order_id"], refTable: "orders", refColumns: ["id"], fromTable: "public.items" }];
    const orders = { schema: "public", name: "orders" };
    const opts = relationOptionsFor(orders, details, inbound, [relComments], (f) => f.columns[0] === "order_id");
    expect(opts.map((o) => o.label)).toEqual(["user → public.users", "editor → public.users", "items → public.items"]);
    expect(opts[2].kind).toBe("one-to-one");
    expect(opts[0].badge).toBe("FK");
    const same = relationOptionsFor(orders, { ...details, foreignKeys: [{ ...details.foreignKeys[0], columns: ["a"] }, { ...details.foreignKeys[0], columns: ["b"] }] }, [], []);
    expect(same.map((o) => o.label)).toEqual(["users (via a) → public.users", "users (via b) → public.users"]);
    expect(fkRefsFor(orders, details, inbound)).toHaveLength(3);
  });
  it("virtual forward, auto reverse, polymorphic owner → children", () => {
    const d: TableDetails = { columns: [], foreignKeys: [], indexes: [] };
    const fromProducts = relationOptionsFor(products, d, [], [relComments, relOwner, relTags]);
    expect(fromProducts.map((o) => o.key)).toEqual(["v:rel-comments", "v:rel-owner:inv:product", "v:rel-tags"]);
    expect(fromProducts[1].ref).toEqual({ source: "virtual", id: "rel-owner", inverse: true, inverseTarget: "product" });
    expect(fromProducts[1].hint).toBe("morphMany");
    const fromComments = relationOptionsFor(comments, d, [], [relOwner, relComments]);
    expect(fromComments[0]).toMatchObject({ kind: "polymorphic-owner", hint: "morphTo", target: null });
    expect(fromComments[0].morphTargets).toHaveLength(2);
    expect(fromComments[1].ref).toMatchObject({ inverse: true });
    const tags = relationOptionsFor(relTags.to!, d, [], [relTags]);
    expect(tags[0]).toMatchObject({ label: "products → public.products", hint: "belongsToMany" });
  });
});

describe("suggestPivots", () => {
  it("product_tags", () => {
    const pt = { schema: "public", name: "product_tags" };
    const out = suggestPivots([
      { ref: pt, details: { columns: [col("product_id", true), col("tag_id", true)], indexes: [],
        foreignKeys: [{ name: "x", columns: ["product_id"], refTable: "public.products", refColumns: ["id"] }, { name: "y", columns: ["tag_id"], refTable: "tags", refColumns: ["id"] }] } },
      { ref: products, details: { columns: [col("id", true)], foreignKeys: [], indexes: [] } },
    ]);
    expect(out).toEqual([{ pivot: pt, a: products, b: { schema: "public", name: "tags" } }]);
  });
});

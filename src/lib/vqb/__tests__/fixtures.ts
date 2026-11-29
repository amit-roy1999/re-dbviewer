import { emptyGroup, emptyQuery, type VirtualRelation, type VisualQuery } from "../model";

export const products = { schema: "public", name: "products" };
export const comments = { schema: "public", name: "comments" };
export const users = { schema: "public", name: "users" };

export const relComments: VirtualRelation = {
  version: 1, id: "rel-comments", name: "comments", kind: "polymorphic-children",
  from: products, to: comments, keys: [{ from: "id", to: "commentable_id" }],
  morph: { typeColumn: "commentable_type", valueType: "string", value: "product", preset: "singular" },
};
export const relOwner: VirtualRelation = {
  version: 1, id: "rel-owner", name: "commentable", kind: "polymorphic-owner", from: comments,
  morph: { typeColumn: "commentable_type", valueType: "string", idColumns: ["commentable_id"],
    targets: [{ value: "product", table: products, keyColumns: ["id"] }, { value: "user", table: users, keyColumns: ["id"] }] },
};
export const relTags: VirtualRelation = {
  version: 1, id: "rel-tags", name: "tags", kind: "many-to-many", from: products,
  to: { schema: "public", name: "tags" },
  via: { table: { schema: "public", name: "product_tags" }, fromKeys: [{ from: "id", to: "product_id" }], toKeys: [{ from: "tag_id", to: "id" }] },
  constraints: [{ on: "via", column: "deleted_at", op: "is_null" }],
};

export function exampleQuery(): VisualQuery {
  const q = emptyQuery(products);
  q.select = [
    { id: "c1", kind: "column", ref: { step: "root", column: "id" } },
    { id: "c3", kind: "relationAggregate", parent: "root", relation: { source: "virtual", id: "rel-comments" }, fn: "count", strategy: "derived", alias: "n" },
  ];
  q.where = { ...emptyGroup("w"), items: [{ id: "h1", kind: "has", parent: "root", relation: { source: "virtual", id: "rel-comments" },
    count: { op: ">=", n: 5 }, strategy: "exists" }] };
  q.orderBy = [{ by: { select: "c3" }, dir: "desc" }];
  q.limit = 50;
  return q;
}

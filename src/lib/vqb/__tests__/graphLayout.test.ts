import { describe, expect, it } from "vitest";
import { layoutGraph } from "../graphLayout";

const col = (name: string) => ({ name, isPk: name === "id" }) as never;
const scope = [
  { step: "root", label: "users", table: { name: "users" }, columns: [col("id"), col("name")] },
  { step: "j1", label: "orders", table: { name: "orders" }, columns: Array.from({ length: 9 }, (_, i) => col(`c${i}`)) },
  { step: "j2", label: "items", table: { name: "items" }, columns: [col("id")] },
];
const rel = (v: boolean) => ({ source: v ? "virtual" : "fk" }) as never;

describe("layoutGraph", () => {
  const g = layoutGraph({
    scope,
    steps: [
      { id: "j1", parent: "root", relation: rel(false), join: "left", label: "orders" },
      { id: "j2", parent: "j1", relation: rel(true), join: "inner", label: "items" },
    ],
    ghosts: [{ parent: "root", key: "k", label: "comments", table: "comments", virtual: true }],
    broken: { j2: "gone" },
  });
  const by = (id: string) => g.nodes.find((n) => n.id === id)!;
  it("puts nodes in depth columns", () => {
    expect(by("root").x).toBeLessThan(by("j1").x);
    expect(by("j1").x).toBeLessThan(by("j2").x);
    expect(by("ghost:root:k").x).toBe(by("j1").x);
  });
  it("never overlaps nodes in a column", () => {
    for (const a of g.nodes) for (const b of g.nodes)
      if (a !== b && a.x === b.x) expect(a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
  });
  it("caps columns, flags dashed and broken", () => {
    expect(by("j1").columns).toHaveLength(6);
    expect(by("j1").more).toBe(3);
    expect(by("j2").dashed).toBe(true);
    expect(by("j2").broken).toBe("gone");
    expect(g.edges.find((e) => e.id === "j1")!.dashed).toBe(false);
  });
});

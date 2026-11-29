import { describe, expect, it } from "vitest";
import { addKeys, flattenVisible, newNode } from "../redisKeyTree";

describe("redisKeyTree", () => {
  it("builds folders, counts and dedupes", () => {
    const r = newNode();
    addKeys(r, ["a:b:c", "a:b", "a", "x"], ":");
    addKeys(r, ["a:b"], ":");
    expect(r.seen).toBe(4);
    const a = r.children.get("a")!;
    expect(a.seen).toBe(2);
    expect(a.children.get("b")!.keys).toEqual(["a:b:c"]);
    expect(a.keys).toEqual(["a:b"]);
    expect(r.keys).toEqual(["a", "x"]);
  });
  it("lazy prefix scan and complete flag", () => {
    const r = newNode();
    addKeys(r, ["user:1", "user:2"], ":");
    addKeys(r, ["user:3", "other"], ":", "user");
    const u = r.children.get("user")!;
    expect(u.seen).toBe(3);
    u.complete = true;
    expect(u.keys).toEqual(["user:1", "user:2", "user:3"]);
  });
  it("custom delimiter and flatten", () => {
    const r = newNode();
    addKeys(r, ["a/b/c", "a/d", "z"], "/");
    const rows = flattenVisible(r, new Set(["a"]), "/");
    expect(rows.map((x) => (x.type === "folder" ? `F:${x.node.path}` : `K:${x.name}`))).toEqual([
      "F:a", "F:a/b", "K:d", "K:z",
    ]);
    expect(rows[1]).toMatchObject({ depth: 1, expanded: false });
  });
});

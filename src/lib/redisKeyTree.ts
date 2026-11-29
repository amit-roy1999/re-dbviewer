export type KeyTreeNode = {
  name: string;
  /** folder path without trailing delimiter ("" for root) */
  path: string;
  /** keys that live directly at this node (leaf keys) */
  keys: string[];
  children: Map<string, KeyTreeNode>;
  /** distinct keys seen at or under this node */
  seen: number;
  /** true once the SCAN for this prefix returned cursor "0" */
  complete: boolean;
};

export type Row =
  | { type: "folder"; node: KeyTreeNode; depth: number; expanded: boolean }
  | { type: "key"; key: string; name: string; depth: number };

export const newNode = (name = "", path = ""): KeyTreeNode => ({
  name,
  path,
  keys: [],
  children: new Map(),
  seen: 0,
  complete: false,
});

const child = (parent: KeyTreeNode, seg: string, delimiter: string) => {
  let c = parent.children.get(seg);
  if (!c) {
    c = newNode(seg, parent.path ? parent.path + delimiter + seg : seg);
    parent.children.set(seg, c);
  }
  return c;
};

/** Insert scanned keys. `prefix` is the folder path they were scanned under ("" for root). Dedupes. */
export function addKeys(root: KeyTreeNode, keys: string[], delimiter: string, prefix = ""): void {
  const strip = prefix ? prefix + delimiter : "";
  const chain = [root];
  if (prefix) for (const seg of prefix.split(delimiter)) chain.push(child(chain[chain.length - 1], seg, delimiter));
  for (const key of keys) {
    if (strip && !key.startsWith(strip)) continue;
    const segs = (strip ? key.slice(strip.length) : key).split(delimiter);
    segs.pop(); // last segment is the leaf itself
    const path = [...chain];
    for (const s of segs) path.push(child(path[path.length - 1], s, delimiter));
    const node = path[path.length - 1];
    if (node.keys.includes(key)) continue; // ponytail: O(n) dedupe per folder; use a Set if folders hold >10k keys
    node.keys.push(key);
    for (const n of path) n.seen++;
  }
}

/** Flatten for a windowed render: folders (sorted) first, then leaf keys (sorted). `expanded` holds folder paths. */
export function flattenVisible(root: KeyTreeNode, expanded: Set<string>, delimiter = ":"): Row[] {
  const rows: Row[] = [];
  const walk = (n: KeyTreeNode, depth: number) => {
    for (const c of [...n.children.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const open = expanded.has(c.path);
      rows.push({ type: "folder", node: c, depth, expanded: open });
      if (open) walk(c, depth + 1);
    }
    const cut = n.path ? n.path.length + delimiter.length : 0;
    for (const k of [...n.keys].sort()) rows.push({ type: "key", key: k, name: k.slice(cut), depth });
  };
  walk(root, 0);
  return rows;
}

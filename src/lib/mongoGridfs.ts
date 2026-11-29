import type { MongoCollection } from "@/lib/mongoApi";
export { formatBytes as fmtBytes } from "@/lib/tableStats";

/** Pairs `<b>.files` + `<b>.chunks` into bucket names; everything else stays in `rest`. */
export function groupBuckets(colls: MongoCollection[]): { buckets: string[]; rest: MongoCollection[] } {
  const names = new Set(colls.map((c) => c.name));
  const buckets = new Set<string>();
  for (const n of names) {
    if (n.endsWith(".files") && names.has(`${n.slice(0, -6)}.chunks`)) buckets.add(n.slice(0, -6));
  }
  const rest = colls.filter((c) => {
    const m = /^(.+)\.(files|chunks)$/.exec(c.name);
    return !(m && buckets.has(m[1]));
  });
  return { buckets: [...buckets].sort(), rest };
}

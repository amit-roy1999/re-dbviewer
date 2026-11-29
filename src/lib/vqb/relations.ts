import type { ForeignKeyInfo, TableDetails } from "@/types";
import type { InboundFk } from "@/lib/relationInbound";
import {
  type Constant, type DiscriminatorPreset, type MorphTarget, type RelationKind, type RelationRef,
  type TableRef, type VirtualRelation, refKey,
} from "./model";

export type Hop = {
  table: TableRef;
  on: { left: "prev" | "this"; leftCol: string; rightCol: string }[]; // prev.leftCol = this.rightCol
  constants: { side: "prev" | "this"; c: Constant }[];
};
export type Resolved =
  | { kind: "chain"; toMany: boolean; hops: Hop[] }
  | { kind: "morph"; targets: { value: string; valueType: "string" | "number"; hop: Hop }[] };

export type RelationOption = {
  key: string; label: string; badge: "FK" | "virtual"; kind: RelationKind;
  hint: string; ref: RelationRef; target: TableRef | null; morphTargets?: MorphTarget[];
};

const sameTable = (a: TableRef, b: TableRef) => refKey(a) === refKey(b);
const swap = (k: { from: string; to: string }[]) => k.map((p) => ({ from: p.to, to: p.from }));
const flip = (c: Constant): Constant => ({ ...c, on: c.on === "from" ? "to" : c.on === "to" ? "from" : "via" });

/** Parse "schema.name" / "name" (as in ForeignKeyInfo.refTable); missing schema inherits `ctx`. */
function parseRef(s: string, ctx: TableRef): TableRef {
  const i = s.lastIndexOf(".");
  const schema = i < 0 ? ctx.schema : s.slice(0, i);
  return { schema: schema === "main" || schema === "dbo" ? null : schema, name: i < 0 ? s : s.slice(i + 1) };
}

export function resolve(
  ref: RelationRef, from: TableRef, rels: Record<string, VirtualRelation>,
): Resolved | { error: string } {
  if (ref.source === "fk") {
    const out = ref.direction === "out";
    const [src, dst] = out ? [ref.owner, ref.ref] : [ref.ref, ref.owner];
    if (!sameTable(src, from)) return { error: `relation starts at ${refKey(src)}, not ${refKey(from)}` };
    const [a, b] = out ? [ref.columns, ref.refColumns] : [ref.refColumns, ref.columns];
    return { kind: "chain", toMany: !out,
      hops: [{ table: dst, on: a.map((c, i) => ({ left: "prev", leftCol: c, rightCol: b[i] })), constants: [] }] };
  }
  let rel = rels[ref.id];
  if (!rel) return { error: `relation ${ref.id} not found` };
  if (ref.inverse) {
    if (rel.kind === "polymorphic-owner" && !rel.morph?.targets?.some((t) => t.value === ref.inverseTarget)) {
      return { error: `relation ${rel.name} has no target "${ref.inverseTarget ?? ""}"` };
    }
    rel = invert(rel, ref.inverseTarget);
  }
  if (!sameTable(rel.from, from)) return { error: `relation ${rel.name} starts at ${refKey(rel.from)}, not ${refKey(from)}` };

  const m = rel.morph;
  const typeConst = (on: "from" | "via" | "to"): Constant =>
    ({ on, column: m!.typeColumn, op: "eq", value: m!.value, valueType: m!.valueType });
  const consts = (on: Constant["on"], side: "prev" | "this") =>
    (rel!.constraints ?? []).filter((c) => c.on === on).map((c) => ({ side, c }));
  const hop = (table: TableRef, keys: { from: string; to: string }[], constants: Hop["constants"]): Hop =>
    ({ table, on: keys.map((k) => ({ left: "prev", leftCol: k.from, rightCol: k.to })), constants });

  switch (rel.kind) {
    case "many-to-one": case "one-to-one": case "one-to-many":
      if (!rel.to || !rel.keys) return { error: `relation ${rel.name} is incomplete` };
      return { kind: "chain", toMany: rel.kind === "one-to-many",
        hops: [hop(rel.to, rel.keys, [...consts("from", "prev"), ...consts("to", "this")])] };
    case "polymorphic-children":
      if (!rel.to || !rel.keys || !m) return { error: `relation ${rel.name} is incomplete` };
      return { kind: "chain", toMany: true,
        hops: [hop(rel.to, rel.keys, [{ side: "this", c: typeConst("to") }, ...consts("from", "prev"), ...consts("to", "this")])] };
    case "many-to-many": case "through": case "polymorphic-many-to-many": {
      if (!rel.to || !rel.via) return { error: `relation ${rel.name} is incomplete` };
      const poly = rel.kind === "polymorphic-many-to-many";
      if (poly && !m) return { error: `relation ${rel.name} is incomplete` };
      return { kind: "chain", toMany: true, hops: [
        hop(rel.via.table, rel.via.fromKeys, [...(poly ? [{ side: "this" as const, c: typeConst("via") }] : []), ...consts("from", "prev"), ...consts("via", "this")]),
        hop(rel.to, rel.via.toKeys, consts("to", "this")),
      ] };
    }
    case "polymorphic-owner": {
      if (!m?.targets?.length || !m.idColumns) return { error: `relation ${rel.name} is incomplete` };
      return { kind: "morph", targets: m.targets.map((t) => ({
        value: t.value, valueType: m.valueType,
        hop: hop(t.table, m.idColumns!.map((c, i) => ({ from: c, to: t.keyColumns[i] })), [
          { side: "prev", c: { on: "from", column: m.typeColumn, op: "eq", value: t.value, valueType: m.valueType } },
          ...consts("from", "prev"), ...consts("to", "this")]),
      })) };
    }
  }
}

/** The relation seen from the other side. Owner needs `target` (discriminator value). */
export function invert(rel: VirtualRelation, target?: string): VirtualRelation {
  const base = { ...rel, inverseName: rel.name, name: rel.inverseName ?? rel.from.name,
    constraints: rel.constraints?.map(flip) };
  switch (rel.kind) {
    case "many-to-one": case "one-to-one": case "one-to-many":
      return { ...base, kind: rel.kind === "many-to-one" ? "one-to-many" : "many-to-one",
        from: rel.to!, to: rel.from, keys: swap(rel.keys ?? []) };
    case "many-to-many": case "through": case "polymorphic-many-to-many":
      return { ...base, from: rel.to!, to: rel.from,
        via: rel.via && { table: rel.via.table, fromKeys: swap(rel.via.toKeys), toKeys: swap(rel.via.fromKeys) } };
    case "polymorphic-owner": {
      const t = rel.morph?.targets?.find((x) => x.value === target);
      if (!t) throw new Error(`polymorphic owner ${rel.name} has no target "${target ?? ""}"`);
      return { ...base, kind: "polymorphic-children", from: t.table, to: rel.from,
        keys: t.keyColumns.map((c, i) => ({ from: c, to: rel.morph!.idColumns![i] })),
        morph: { typeColumn: rel.morph!.typeColumn, valueType: rel.morph!.valueType, value: t.value,
          preset: rel.morph!.preset, namespace: rel.morph!.namespace } };
    }
    case "polymorphic-children": {
      const m = rel.morph!;
      return { ...base, kind: "polymorphic-owner", from: rel.to!, to: undefined, keys: undefined,
        morph: { typeColumn: m.typeColumn, valueType: m.valueType, idColumns: (rel.keys ?? []).map((k) => k.to),
          targets: [{ value: m.value ?? "", table: rel.from, keyColumns: (rel.keys ?? []).map((k) => k.from) }],
          preset: m.preset, namespace: m.namespace } };
    }
  }
}

function singular(w: string): string {
  if (w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.endsWith("ss")) return w;
  if (/(s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  return w.endsWith("s") ? w.slice(0, -1) : w;
}
const studly = (w: string) => w.split(/[_-]/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join("");

export function presetValue(p: DiscriminatorPreset, t: TableRef, ns = "App\\Models\\"): string {
  switch (p) {
    case "laravel-class": return ns + studly(singular(t.name));
    case "singular": return singular(t.name);
    case "table-name": return t.name;
    case "qualified-table-name": return refKey(t);
    default: return "";
  }
}

const HINT: Record<RelationKind, string> = {
  "many-to-one": "belongsTo", "one-to-one": "hasOne", "one-to-many": "hasMany",
  "many-to-many": "belongsToMany", through: "hasManyThrough", "polymorphic-owner": "morphTo",
  "polymorphic-children": "morphMany", "polymorphic-many-to-many": "morphToMany",
};

/** FK relation refs for `table`, outbound first. Names de-duplicated like relationOptionsFor. */
export function fkRefsFor(table: TableRef, details: TableDetails, inbound: InboundFk[]): RelationRef[] {
  return fkEntries(table, details, inbound).map((e) => e.ref);
}

function fkEntries(table: TableRef, details: TableDetails, inbound: InboundFk[]) {
  const raw: { name: string; ref: RelationRef; target: TableRef; one: boolean }[] = [];
  for (const fk of details.foreignKeys as ForeignKeyInfo[]) {
    const ref = parseRef(fk.refTable, table);
    const name = fk.columns.length === 1 && /.+_id$/i.test(fk.columns[0]) ? fk.columns[0].slice(0, -3) : ref.name;
    raw.push({ name, target: ref, one: false,
      ref: { source: "fk", owner: table, columns: fk.columns, ref, refColumns: fk.refColumns, direction: "out" } });
  }
  for (const fk of inbound) {
    const owner = parseRef(fk.fromTable, table);
    raw.push({ name: owner.name, target: owner, one: false,
      ref: { source: "fk", owner, columns: fk.columns, ref: table, refColumns: fk.refColumns, direction: "in" } });
  }
  const seen = new Map<string, number>();
  raw.forEach((r) => seen.set(r.name, (seen.get(r.name) ?? 0) + 1));
  return raw.map((r) => {
    const f = r.ref as Extract<RelationRef, { source: "fk" }>;
    const cols = (f.direction === "out" ? f.columns : f.columns).join(", ");
    const name = seen.get(r.name)! > 1 ? `${r.name} (via ${cols})` : r.name;
    return { ...r, name, ref: { ...f, name } as RelationRef };
  });
}

/**
 * All relations walkable from `table`. `isUniqueInbound` (optional) marks inbound FKs whose columns are
 * unique on the owner (PK or unique index) so they are labelled one-to-one.
 */
export function relationOptionsFor(
  table: TableRef, details: TableDetails, inbound: InboundFk[], rels: VirtualRelation[],
  isUniqueInbound?: (fk: InboundFk) => boolean,
): RelationOption[] {
  const out: RelationOption[] = [];
  const fks = fkEntries(table, details, inbound);
  const nOut = details.foreignKeys.length;
  fks.forEach((e, i) => {
    const kind: RelationKind = i < nOut ? "many-to-one"
      : isUniqueInbound?.(inbound[i - nOut]) ? "one-to-one" : "one-to-many";
    out.push({ key: `fk:${i}`, label: `${e.name} → ${refKey(e.target)}`, badge: "FK", kind,
      hint: HINT[kind], ref: e.ref, target: e.target });
  });
  for (const r of rels) {
    if (sameTable(r.from, table)) {
      const owner = r.kind === "polymorphic-owner";
      out.push({ key: `v:${r.id}`, label: `${r.name} → ${owner ? `${r.morph?.targets?.length ?? 0} targets` : r.to ? refKey(r.to) : "?"}`,
        badge: "virtual", kind: r.kind, hint: HINT[r.kind], ref: { source: "virtual", id: r.id },
        target: owner ? null : r.to ?? null, morphTargets: owner ? r.morph?.targets : undefined });
    }
    if (r.kind === "polymorphic-owner") {
      for (const t of r.morph?.targets ?? []) {
        if (!sameTable(t.table, table)) continue;
        out.push({ key: `v:${r.id}:inv:${t.value}`, label: `${r.inverseName ?? r.from.name} → ${refKey(r.from)}`,
          badge: "virtual", kind: "polymorphic-children", hint: HINT["polymorphic-children"],
          ref: { source: "virtual", id: r.id, inverse: true, inverseTarget: t.value }, target: r.from });
      }
    } else if (r.to && sameTable(r.to, table)) {
      const inv = invert(r);
      out.push({ key: `v:${r.id}:inv`, label: `${inv.name} → ${refKey(r.from)}`, badge: "virtual", kind: inv.kind,
        hint: r.kind === "polymorphic-many-to-many" ? "morphedByMany" : HINT[inv.kind],
        ref: { source: "virtual", id: r.id, inverse: true }, target: r.from });
    }
  }
  return out;
}

/** Tables whose PK is exactly two columns, each an outbound FK: one-click many-to-many suggestions. */
export function suggestPivots(
  tables: { ref: TableRef; details: TableDetails }[],
): { pivot: TableRef; a: TableRef; b: TableRef }[] {
  const res: { pivot: TableRef; a: TableRef; b: TableRef }[] = [];
  for (const { ref, details } of tables) {
    const pk = details.columns.filter((c) => c.isPk).map((c) => c.name);
    if (pk.length !== 2) continue;
    const owner = (col: string) => details.foreignKeys.find((f) => f.columns.length === 1 && f.columns[0] === col);
    const [fa, fb] = [owner(pk[0]), owner(pk[1])];
    if (fa && fb) res.push({ pivot: ref, a: parseRef(fa.refTable, ref), b: parseRef(fb.refTable, ref) });
  }
  return res;
}

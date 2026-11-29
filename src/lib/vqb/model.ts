import type { TableEntry } from "@/lib/dbApi";

export type SqlEngine = "sqlite" | "postgres" | "mysql" | "mariadb" | "mssql" | "duckdb" | "clickhouse";

/** schema null ⇔ dbApi.tableRef() would omit it (sqlite, "main", "dbo"). */
export type TableRef = { schema: string | null; name: string };
export type KeyPair = { from: string; to: string };

export type RelationKind =
  | "many-to-one" | "one-to-one" | "one-to-many"
  | "many-to-many"
  | "through"
  | "polymorphic-owner"
  | "polymorphic-children"
  | "polymorphic-many-to-many";

export type Constant = {
  on: "from" | "via" | "to";
  column: string;
  op: "eq" | "ne" | "is_null" | "is_not_null" | "in";
  value?: string;
  values?: string[];
  valueType?: "string" | "number";
};

export type MorphTarget = { value: string; table: TableRef; keyColumns: string[] };

export type DiscriminatorPreset = "laravel-class" | "table-name" | "qualified-table-name" | "singular" | "custom";

export type VirtualRelation = {
  version: 1;
  id: string;
  name: string;
  description?: string;
  kind: RelationKind;
  from: TableRef;
  to?: TableRef;
  keys?: KeyPair[];
  via?: { table: TableRef; fromKeys: KeyPair[]; toKeys: KeyPair[] };
  morph?: {
    typeColumn: string;
    valueType: "string" | "number";
    idColumns?: string[];
    targets?: MorphTarget[];
    value?: string;
    preset?: DiscriminatorPreset;
    namespace?: string;
  };
  constraints?: Constant[];
  inverseName?: string;
};

export type RelationRef =
  | { source: "fk"; owner: TableRef; columns: string[]; ref: TableRef; refColumns: string[];
      direction: "out" | "in"; name?: string }
  | { source: "virtual"; id: string; inverse?: boolean; inverseTarget?: string };

export type ColRef = { step: "root" | string; target?: string; column: string };
export type SelectRef = { select: string };

export type RelationStep = {
  id: string;
  parent: "root" | string;
  relation: RelationRef;
  morphTarget?: string | "*";
  join: "left" | "inner";
  label?: string;
};

export type Agg = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";

export type SelectItem =
  | { id: string; kind: "star"; step: "root" | string }
  | { id: string; kind: "column"; ref: ColRef; agg?: Agg; alias?: string }
  | { id: string; kind: "relationAggregate"; parent: "root" | string; relation: RelationRef;
      morphTarget?: string; fn: "count" | "sum" | "avg" | "min" | "max"; column?: string;
      where?: ConditionGroup; strategy: "derived" | "subquery"; alias: string }
  | { id: string; kind: "morphLabel"; step: string; perTarget: Record<string, string>; alias: string };

export type CountOp = ">=" | ">" | "=" | "!=" | "<=" | "<";
export type HasStrategy = "exists" | "join" | "in" | "derived";

export type ConditionGroup = { id: string; kind: "group"; op: "and" | "or"; not?: boolean; items: Condition[] };
export type CompareCondition = {
  id: string; kind: "compare";
  left: ColRef | SelectRef;
  op: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "like" | "not_like" | "in" | "not_in" | "is_null" | "is_not_null";
  value?: string; values?: string[];
  valueType?: "string" | "number";
};
export type HasCondition = {
  id: string; kind: "has";
  parent: "root" | string;
  relation: RelationRef;
  morphTarget?: string;
  count: { op: CountOp; n: number };
  where?: ConditionGroup;
  strategy: HasStrategy;
};
export type Condition = ConditionGroup | CompareCondition | HasCondition;

export type VisualQuery = {
  version: 1;
  root: TableRef;
  steps: RelationStep[];
  select: SelectItem[];
  distinct: boolean;
  where: ConditionGroup;
  autoGroupBy: boolean;
  groupBy: ColRef[];
  having: ConditionGroup;
  orderBy: { by: ColRef | SelectRef; dir: "asc" | "desc" }[];
  limit: number | null;
};

export type SavedQuery = {
  id: string; connectionId: string; name: string; description?: string;
  engine: SqlEngine;
  model: VisualQuery;
  sqlSnapshot: string;
  createdAt: number; updatedAt: number;
};

// ---------------------------------------------------------------- helpers

export const emptyGroup = (id: string): ConditionGroup => ({ id, kind: "group", op: "and", items: [] });

export function emptyQuery(root: TableRef): VisualQuery {
  return {
    version: 1, root, steps: [], select: [], distinct: false,
    where: emptyGroup("w"), autoGroupBy: true, groupBy: [], having: emptyGroup("h"),
    orderBy: [], limit: null,
  };
}

let seq = 0;
export function newId(prefix: string): string {
  const rnd =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rnd}${(seq++).toString(36)}`;
}

const NO_SCHEMA = new Set(["main", "dbo"]);
export function tableRefOf(entry: TableEntry): TableRef {
  const bare = entry.ref === entry.name; // dbApi.tableRef() omitted the schema
  return { schema: bare || NO_SCHEMA.has(entry.schema) ? null : entry.schema, name: entry.name };
}

export function refKey(t: TableRef): string {
  return t.schema ? `${t.schema}.${t.name}` : t.name;
}

/** Ids of every virtual relation a query references (steps, has, aggregates), deduped. */
export function collectVirtualIds(q: VisualQuery): string[] {
  const ids = new Set<string>();
  const rel = (r: RelationRef) => { if (r.source === "virtual") ids.add(r.id); };
  const walk = (g: ConditionGroup | undefined) => {
    if (!g) return;
    for (const c of g.items) {
      if (c.kind === "group") walk(c);
      else if (c.kind === "has") { rel(c.relation); walk(c.where); }
    }
  };
  q.steps.forEach((s) => rel(s.relation));
  q.select.forEach((s) => { if (s.kind === "relationAggregate") { rel(s.relation); walk(s.where); } });
  walk(q.where);
  return [...ids];
}

/** Rewrite every virtual relation id in a query (returns a new query). */
export function remapVirtualIds(q: VisualQuery, map: Record<string, string>): VisualQuery {
  const rel = (r: RelationRef): RelationRef =>
    r.source === "virtual" && map[r.id] ? { ...r, id: map[r.id] } : r;
  const grp = (g: ConditionGroup): ConditionGroup => ({
    ...g,
    items: g.items.map((c) =>
      c.kind === "group" ? grp(c)
      : c.kind === "has" ? { ...c, relation: rel(c.relation), where: c.where && grp(c.where) }
      : c),
  });
  return {
    ...q,
    steps: q.steps.map((s) => ({ ...s, relation: rel(s.relation) })),
    select: q.select.map((s) =>
      s.kind === "relationAggregate" ? { ...s, relation: rel(s.relation), where: s.where && grp(s.where) } : s),
    where: grp(q.where),
    having: grp(q.having),
  };
}

/** Add a step; assigns the next free "jN" id when `step.id` is empty. */
export function addStep(q: VisualQuery, step: Omit<RelationStep, "id"> & { id?: string }): VisualQuery {
  let id = step.id;
  if (!id) {
    let n = q.steps.length + 1;
    while (q.steps.some((s) => s.id === `j${n}`)) n++;
    id = `j${n}`;
  }
  return { ...q, steps: [...q.steps, { ...step, id }] };
}

/** Remove a step, its descendants, and everything that references them. */
export function removeStep(q: VisualQuery, stepId: string): VisualQuery {
  const gone = new Set([stepId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of q.steps) if (!gone.has(s.id) && gone.has(s.parent)) { gone.add(s.id); grew = true; }
  }
  const goneItems = new Set<string>();
  const refGone = (r: ColRef | SelectRef) => "step" in r && gone.has(r.step);
  const select = q.select.filter((s) => {
    const bad =
      (s.kind === "star" && gone.has(s.step)) ||
      (s.kind === "column" && refGone(s.ref)) ||
      (s.kind === "relationAggregate" && gone.has(s.parent)) ||
      (s.kind === "morphLabel" && gone.has(s.step));
    if (bad) goneItems.add(s.id);
    return !bad;
  });
  const condBad = (c: Condition): boolean =>
    c.kind === "compare" ? refGone(c.left) || ("select" in c.left && goneItems.has(c.left.select))
    : c.kind === "has" ? gone.has(c.parent) : false;
  const prune = (g: ConditionGroup): ConditionGroup => ({
    ...g,
    items: g.items.filter((c) => !condBad(c)).map((c) => (c.kind === "group" ? prune(c) : c)),
  });
  return {
    ...q,
    steps: q.steps.filter((s) => !gone.has(s.id)),
    select,
    where: prune(q.where),
    having: prune(q.having),
    groupBy: q.groupBy.filter((r) => !gone.has(r.step)),
    orderBy: q.orderBy.filter((o) => !refGone(o.by) && !("select" in o.by && goneItems.has(o.by.select))),
  };
}

/** Immutable update of the node with `id` anywhere under `group` (group itself included). */
export function updateAt(
  group: ConditionGroup, id: string, fn: (c: Condition) => Condition,
): ConditionGroup {
  if (group.id === id) return fn(group) as ConditionGroup;
  return {
    ...group,
    items: group.items.map((c) =>
      c.id === id ? fn(c)
      : c.kind === "group" ? updateAt(c, id, fn)
      : c.kind === "has" && c.where ? { ...c, where: updateAt(c.where, id, fn) }
      : c),
  };
}

/** Immutable removal of the node with `id` (never removes `group` itself). */
export function removeAt(group: ConditionGroup, id: string): ConditionGroup {
  return {
    ...group,
    items: group.items
      .filter((c) => c.id !== id)
      .map((c) =>
        c.kind === "group" ? removeAt(c, id)
        : c.kind === "has" && c.where ? { ...c, where: removeAt(c.where, id) }
        : c),
  };
}

// ------------------------------------------------------------- validation

export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const NUM_RE = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const KINDS: RelationKind[] = [
  "many-to-one", "one-to-one", "one-to-many", "many-to-many", "through",
  "polymorphic-owner", "polymorphic-children", "polymorphic-many-to-many",
];
const COMPARE_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "like", "not_like", "in", "not_in", "is_null", "is_not_null"];
const COUNT_OPS = [">=", ">", "=", "!=", "<=", "<"];
const AGGS = ["count", "count_distinct", "sum", "avg", "min", "max"];
const PRESETS = ["laravel-class", "table-name", "qualified-table-name", "singular", "custom"];

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

class Checker {
  errors: string[] = [];
  nodes = 0;
  err(path: string, msg: string) { if (this.errors.length < 50) this.errors.push(`${path}: ${msg}`); }
  str(v: unknown, path: string, min: number, max: number, nul = true): v is string {
    if (typeof v !== "string") { this.err(path, "must be a string"); return false; }
    if (nul && v.includes("\0")) { this.err(path, "must not contain NUL"); return false; }
    if (v.length < min || v.length > max) { this.err(path, `length must be ${min}..${max}`); return false; }
    return true;
  }
  ident(v: unknown, path: string) { return this.str(v, path, 1, 128); }
  name(v: unknown, path: string) {
    if (typeof v === "string" && v.trim() !== v) { this.err(path, "must be trimmed"); return false; }
    return this.str(v, path, 1, 120);
  }
  oneOf(v: unknown, set: readonly string[], path: string) {
    if (typeof v !== "string" || !set.includes(v)) { this.err(path, `must be one of ${set.join(", ")}`); return false; }
    return true;
  }
  table(v: unknown, path: string) {
    if (!isObj(v)) return this.err(path, "must be a table ref");
    if (v.schema !== null && !this.ident(v.schema, `${path}.schema`)) return;
    this.ident(v.name, `${path}.name`);
  }
  arr(v: unknown, path: string, max: number, min = 0): v is any[] {
    if (!Array.isArray(v)) { this.err(path, "must be an array"); return false; }
    if (v.length > max || v.length < min) { this.err(path, `must have ${min}..${max} items`); return false; }
    return true;
  }
  value(v: unknown, path: string, valueType: unknown) {
    if (!this.str(v, path, 0, 10_000, false)) return;
    if (valueType === "number" && !NUM_RE.test(v)) this.err(path, "not a number");
  }
  keyPairs(v: unknown, path: string) {
    if (!this.arr(v, path, 20, 1)) return;
    v.forEach((k, i) => { if (isObj(k)) { this.ident(k.from, `${path}[${i}].from`); this.ident(k.to, `${path}[${i}].to`); } else this.err(`${path}[${i}]`, "must be a key pair"); });
  }
  relRef(v: unknown, path: string) {
    if (!isObj(v)) return this.err(path, "must be a relation ref");
    if (v.source === "virtual") { this.str(v.id, `${path}.id`, 1, 128); return; }
    if (v.source !== "fk") return this.err(path, "source must be fk or virtual");
    this.table(v.owner, `${path}.owner`); this.table(v.ref, `${path}.ref`);
    for (const k of ["columns", "refColumns"]) {
      if (this.arr(v[k], `${path}.${k}`, 20, 1)) v[k].forEach((c: unknown, i: number) => this.ident(c, `${path}.${k}[${i}]`));
    }
    this.oneOf(v.direction, ["out", "in"], `${path}.direction`);
  }
  colRef(v: unknown, path: string, allowSelect: boolean) {
    if (!isObj(v)) return this.err(path, "must be a column ref");
    if ("select" in v) { if (!allowSelect) this.err(path, "select ref not allowed here"); this.str(v.select, `${path}.select`, 1, 128); return; }
    this.str(v.step, `${path}.step`, 1, 128); this.ident(v.column, `${path}.column`);
  }
  group(v: unknown, path: string, depth: number, allowSelect: boolean) {
    if (!isObj(v) || v.kind !== "group") return this.err(path, "must be a group");
    if (depth > 6) return this.err(path, "condition depth exceeds 6");
    this.str(v.id, `${path}.id`, 1, 128); this.oneOf(v.op, ["and", "or"], `${path}.op`);
    if (!this.arr(v.items, `${path}.items`, 300)) return;
    v.items.forEach((c: any, i: number) => {
      const p = `${path}.items[${i}]`;
      if (++this.nodes > 300) { if (this.nodes === 301) this.err(p, "more than 300 condition nodes"); return; }
      if (!isObj(c)) return this.err(p, "must be an object");
      this.str(c.id, `${p}.id`, 1, 128);
      if (c.kind === "group") this.group(c, p, depth + 1, allowSelect);
      else if (c.kind === "compare") {
        this.colRef(c.left, `${p}.left`, allowSelect); this.oneOf(c.op, COMPARE_OPS, `${p}.op`);
        if (c.valueType !== undefined) this.oneOf(c.valueType, ["string", "number"], `${p}.valueType`);
        if (c.value !== undefined) this.value(c.value, `${p}.value`, c.valueType);
        if (c.values !== undefined && this.arr(c.values, `${p}.values`, 1000)) c.values.forEach((x: unknown, j: number) => this.value(x, `${p}.values[${j}]`, c.valueType));
      } else if (c.kind === "has") {
        this.str(c.parent, `${p}.parent`, 1, 128); this.relRef(c.relation, `${p}.relation`);
        if (c.morphTarget !== undefined) this.str(c.morphTarget, `${p}.morphTarget`, 0, 255);
        this.oneOf(c.strategy, ["exists", "join", "in", "derived"], `${p}.strategy`);
        if (!isObj(c.count)) this.err(`${p}.count`, "required");
        else {
          this.oneOf(c.count.op, COUNT_OPS, `${p}.count.op`);
          if (!Number.isInteger(c.count.n) || c.count.n < 0 || c.count.n > 1e9) this.err(`${p}.count.n`, "must be an integer 0..1e9");
        }
        if (c.where !== undefined) this.group(c.where, `${p}.where`, depth + 1, false);
      } else this.err(p, "unknown condition kind");
    });
  }
}

export function migrate(raw: unknown): unknown {
  if (isObj(raw) && typeof raw.version === "number" && raw.version > 1) {
    throw new Error("saved by a newer version of re-dbviewer");
  }
  return raw; // v1 is the identity
}

function migrated(raw: unknown): Validated<never> | { raw: unknown } {
  try { return { raw: migrate(raw) }; } catch (e) { return { ok: false, errors: [(e as Error).message] }; }
}

export function validateQuery(input: unknown): Validated<VisualQuery> {
  const m = migrated(input);
  if ("ok" in m) return m;
  const raw = m.raw;
  const c = new Checker();
  if (!isObj(raw)) return { ok: false, errors: ["query must be an object"] };
  if (raw.version !== 1) c.err("version", "must be 1");
  c.table(raw.root, "root");
  if (c.arr(raw.steps, "steps", 50)) raw.steps.forEach((s: any, i: number) => {
    const p = `steps[${i}]`;
    if (!isObj(s)) return c.err(p, "must be an object");
    c.str(s.id, `${p}.id`, 1, 128); c.str(s.parent, `${p}.parent`, 1, 128); c.relRef(s.relation, `${p}.relation`);
    c.oneOf(s.join, ["left", "inner"], `${p}.join`);
    if (s.morphTarget !== undefined) c.str(s.morphTarget, `${p}.morphTarget`, 0, 255);
    if (s.label !== undefined) c.str(s.label, `${p}.label`, 1, 120);
  });
  if (c.arr(raw.select, "select", 200)) raw.select.forEach((s: any, i: number) => {
    const p = `select[${i}]`;
    if (!isObj(s)) return c.err(p, "must be an object");
    c.str(s.id, `${p}.id`, 1, 128);
    if (s.kind === "star") c.str(s.step, `${p}.step`, 1, 128);
    else if (s.kind === "column") {
      c.colRef(s.ref, `${p}.ref`, false);
      if (s.agg !== undefined) c.oneOf(s.agg, AGGS, `${p}.agg`);
      if (s.alias !== undefined) c.str(s.alias, `${p}.alias`, 1, 128);
    } else if (s.kind === "relationAggregate") {
      c.str(s.parent, `${p}.parent`, 1, 128); c.relRef(s.relation, `${p}.relation`);
      c.oneOf(s.fn, ["count", "sum", "avg", "min", "max"], `${p}.fn`);
      c.oneOf(s.strategy, ["derived", "subquery"], `${p}.strategy`); c.str(s.alias, `${p}.alias`, 1, 128);
      if (s.column !== undefined) c.ident(s.column, `${p}.column`);
      if (s.where !== undefined) c.group(s.where, `${p}.where`, 1, false);
    } else if (s.kind === "morphLabel") {
      c.str(s.step, `${p}.step`, 1, 128); c.str(s.alias, `${p}.alias`, 1, 128);
      if (!isObj(s.perTarget)) c.err(`${p}.perTarget`, "must be an object");
      else for (const [k, v] of Object.entries(s.perTarget)) { c.str(k, `${p}.perTarget key`, 0, 255); c.ident(v, `${p}.perTarget.${k}`); }
    } else c.err(p, "unknown select kind");
  });
  for (const k of ["distinct", "autoGroupBy"]) if (typeof raw[k] !== "boolean") c.err(k, "must be a boolean");
  c.nodes = 0;
  c.group(raw.where, "where", 1, false);
  c.group(raw.having, "having", 1, true);
  if (c.arr(raw.groupBy, "groupBy", 200)) raw.groupBy.forEach((r: unknown, i: number) => c.colRef(r, `groupBy[${i}]`, false));
  if (c.arr(raw.orderBy, "orderBy", 200)) raw.orderBy.forEach((o: any, i: number) => {
    if (!isObj(o)) return c.err(`orderBy[${i}]`, "must be an object");
    c.colRef(o.by, `orderBy[${i}].by`, true); c.oneOf(o.dir, ["asc", "desc"], `orderBy[${i}].dir`);
  });
  if (raw.limit !== null && (!Number.isInteger(raw.limit) || raw.limit < 1 || raw.limit > 1e6)) c.err("limit", "must be null or an integer 1..1e6");
  return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, value: raw as VisualQuery };
}

export function validateRelation(input: unknown): Validated<VirtualRelation> {
  const m = migrated(input);
  if ("ok" in m) return m;
  const raw = m.raw;
  const c = new Checker();
  if (!isObj(raw)) return { ok: false, errors: ["relation must be an object"] };
  if (raw.version !== 1) c.err("version", "must be 1");
  c.str(raw.id, "id", 1, 128); c.name(raw.name, "name");
  if (raw.description !== undefined) c.str(raw.description, "description", 0, 2000, false);
  if (raw.inverseName !== undefined) c.name(raw.inverseName, "inverseName");
  const kind = raw.kind;
  if (!c.oneOf(kind, KINDS, "kind")) return { ok: false, errors: c.errors };
  c.table(raw.from, "from");
  const owner = kind === "polymorphic-owner";
  if (!owner) c.table(raw.to, "to");
  if (["many-to-one", "one-to-one", "one-to-many", "polymorphic-children"].includes(kind)) c.keyPairs(raw.keys, "keys");
  if (["many-to-many", "through", "polymorphic-many-to-many"].includes(kind)) {
    if (!isObj(raw.via)) c.err("via", "required");
    else { c.table(raw.via.table, "via.table"); c.keyPairs(raw.via.fromKeys, "via.fromKeys"); c.keyPairs(raw.via.toKeys, "via.toKeys"); }
  }
  if (kind.startsWith("polymorphic")) {
    const mo = raw.morph;
    if (!isObj(mo)) c.err("morph", "required");
    else {
      c.ident(mo.typeColumn, "morph.typeColumn"); c.oneOf(mo.valueType, ["string", "number"], "morph.valueType");
      if (mo.preset !== undefined) c.oneOf(mo.preset, PRESETS, "morph.preset");
      if (mo.namespace !== undefined) c.str(mo.namespace, "morph.namespace", 0, 255);
      const dv = (v: unknown, p: string) => {
        if (!c.str(v, p, 1, 255, false)) return;
        if (mo.valueType === "number" && !NUM_RE.test(v)) c.err(p, "not a number");
      };
      if (owner) {
        if (c.arr(mo.idColumns, "morph.idColumns", 20, 1)) mo.idColumns.forEach((x: unknown, i: number) => c.ident(x, `morph.idColumns[${i}]`));
        if (c.arr(mo.targets, "morph.targets", 100, 1)) mo.targets.forEach((t: any, i: number) => {
          const p = `morph.targets[${i}]`;
          if (!isObj(t)) return c.err(p, "must be an object");
          dv(t.value, `${p}.value`); c.table(t.table, `${p}.table`);
          if (c.arr(t.keyColumns, `${p}.keyColumns`, 20, 1)) {
            t.keyColumns.forEach((x: unknown, j: number) => c.ident(x, `${p}.keyColumns[${j}]`));
            if (Array.isArray(mo.idColumns) && t.keyColumns.length !== mo.idColumns.length) c.err(`${p}.keyColumns`, "must match idColumns length");
          }
        });
      } else dv(mo.value, "morph.value");
    }
  }
  if (raw.constraints !== undefined && c.arr(raw.constraints, "constraints", 50)) raw.constraints.forEach((k: any, i: number) => {
    const p = `constraints[${i}]`;
    if (!isObj(k)) return c.err(p, "must be an object");
    c.oneOf(k.on, ["from", "via", "to"], `${p}.on`); c.ident(k.column, `${p}.column`);
    c.oneOf(k.op, ["eq", "ne", "is_null", "is_not_null", "in"], `${p}.op`);
    if (k.valueType !== undefined) c.oneOf(k.valueType, ["string", "number"], `${p}.valueType`);
    if (k.value !== undefined) c.value(k.value, `${p}.value`, k.valueType);
    if (k.values !== undefined && c.arr(k.values, `${p}.values`, 1000)) k.values.forEach((x: unknown, j: number) => c.value(x, `${p}.values[${j}]`, k.valueType));
    if ((k.op === "eq" || k.op === "ne") && k.value === undefined) c.err(p, "value required");
    if (k.op === "in" && !Array.isArray(k.values)) c.err(p, "values required");
  });
  return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, value: raw as VirtualRelation };
}

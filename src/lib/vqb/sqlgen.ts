import { sqlLiteral } from "@/lib/dbApi";
import {
  type ColRef, type CompareCondition, type Condition, type ConditionGroup, type Constant, type CountOp,
  type HasCondition, type HasStrategy, type RelationRef, type SelectItem, type SqlEngine, type TableRef,
  type VirtualRelation, type VisualQuery, emptyQuery,
} from "./model";
import { type Hop, resolve } from "./relations";

export type GenContext = { engine: SqlEngine; relations: Record<string, VirtualRelation>; limitCap?: number };
export type GenIssue = { path: string; message: string };
export type GenResult = { sql: string; errors: GenIssue[]; warnings: GenIssue[] };

const NUM_RE = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const isMy = (e: SqlEngine) => e === "mysql" || e === "mariadb";

/** Single-part identifier quoter (never splits on dots, unlike dbApi.quoteIdent). */
export function qi(engine: SqlEngine, x: string): string {
  const q = isMy(engine) ? "`" : '"';
  return q + x.split(q).join(q + q) + q;
}
export function tableSql(engine: SqlEngine, t: TableRef): string {
  return t.schema ? `${qi(engine, t.schema)}.${qi(engine, t.name)}` : qi(engine, t.name);
}

const CMP = { eq: "=", ne: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "LIKE", not_like: "NOT LIKE" } as const;
const CNT: Record<CountOp, string> = { ">=": ">=", ">": ">", "=": "=", "!=": "<>", "<=": "<=", "<": "<" };
const COMP: Record<CountOp, CountOp> = { ">=": "<", ">": "<=", "=": "!=", "!=": "=", "<=": ">", "<": ">=" };
const evalOp = (a: number, op: CountOp, b: number) =>
  op === ">=" ? a >= b : op === ">" ? a > b : op === "=" ? a === b : op === "!=" ? a !== b : op === "<=" ? a <= b : a < b;

const ind = (s: string, n: number) => s.split("\n").map((l) => " ".repeat(n) + l).join("\n");
const cont = (s: string, n: number) => s.split("\n").join("\n" + " ".repeat(n));
/** `open` line, body indented 4, closing paren indented 2 (relative to the line the construct starts on). */
const block = (open: string, lines: string[]) => `${open}\n${lines.map((l) => ind(l, 4)).join("\n")}\n  )`;
const whereLines = (preds: string[]) =>
  preds.length ? [`WHERE ${preds[0]}`, ...preds.slice(1).map((p) => `  AND ${cont(p, 2)}`)] : [];

type Mode = { kind: "has" } | { kind: "not" } | { kind: "count"; op: CountOp; n: number };
function modeOf({ op, n }: { op: CountOp; n: number }): Mode {
  if ((op === ">=" && n === 1) || (op === ">" && n === 0) || (op === "!=" && n === 0)) return { kind: "has" };
  if ((op === "=" && n === 0) || (op === "<" && n === 1) || (op === "<=" && n === 0)) return { kind: "not" };
  return { kind: "count", op, n };
}

type StrategyInfo = {
  engine: SqlEngine; direct: boolean; inSub: boolean; toMany: boolean; composite: boolean;
  mode: Mode["kind"]; aggJoin: boolean;
};
function strategyReason(s: HasStrategy, i: StrategyInfo): string | undefined {
  switch (s) {
    case "exists":
      return i.engine === "clickhouse" ? "ClickHouse does not support correlated subqueries (EXISTS); use IN or derived" : undefined;
    case "in":
      return i.engine === "mssql" && i.composite ? "SQL Server has no row-value IN for composite keys; use EXISTS" : undefined;
    case "join":
      if (!i.direct) return "join only works for a top-level condition under AND (not inside OR, NOT or a nested has)";
      if (i.mode === "count") return "join cannot count related rows; use derived";
      if (i.toMany && i.aggJoin) return "join would multiply rows when the query uses aggregates";
      return undefined;
    case "derived":
      if (i.inSub) return "derived tables are only available in the outer WHERE, not inside a subquery";
      if (!i.toMany) return "derived is for to-many relations";
      return undefined;
  }
}

export const defaultStrategy = (engine: SqlEngine): HasStrategy => (engine === "clickhouse" ? "in" : "exists");

type Scope = { rel?: { alias: string; table: TableRef }; relId?: string; inSub: boolean; having?: boolean };
type Parent = { alias: string; table: TableRef };
type StepInfo = {
  table: TableRef; alias: string; label: string; single?: string;
  byTarget?: Map<string, { alias: string; table: TableRef }>;
};
type Desc = { par: Parent; hops: Hop[]; toMany: boolean };

class Gen {
  errors: GenIssue[] = [];
  warnings: GenIssue[] = [];
  n = { t: 0, h: 0, s: 0, a: 0, d: 0 };
  steps = new Map<string, StepInfo>();
  stepJoins: string[] = [];
  hasJoins: string[] = [];
  derivedJoins: string[] = [];
  distinct = false;
  leftJoin = false;
  sel = new Map<string, { expr: string; alias: string | null }>();
  readonly e: SqlEngine;
  readonly root: Scope = { inSub: false };

  constructor(readonly q: VisualQuery, readonly ctx: GenContext) { this.e = ctx.engine; }

  err(path: string, message: string) { this.errors.push({ path, message }); return "NULL"; }
  warn(path: string, message: string) { this.warnings.push({ path, message }); }
  alias(l: keyof Gen["n"]) { return `${l}${++this.n[l]}`; }
  qi = (x: string) => qi(this.e, x);
  tbl = (t: TableRef) => tableSql(this.e, t);

  // ---------------------------------------------------------------- literals
  num(v: string, path: string) { return NUM_RE.test(v) ? v : this.err(path, "not a number"); }
  lit(v: string | undefined, vt: "string" | "number" | undefined, path: string) {
    if (v === undefined) return this.err(path, "value required");
    return vt === "number" ? this.num(v, path) : sqlLiteral(v, this.e);
  }
  list(vs: string[] | undefined, vt: "string" | "number" | undefined, path: string) {
    if (!vs?.length) return this.err(path, "list must not be empty");
    return `(${vs.map((v, i) => this.lit(v, vt, `${path}[${i}]`)).join(", ")})`;
  }
  int(v: number, max: number, path: string, min = 0) {
    if (!Number.isInteger(v) || v < min || v > max) { this.err(path, `must be an integer ${min}..${max}`); return 0; }
    return v;
  }

  constPred(c: Constant, alias: string, path: string): string {
    const col = `${alias}.${this.qi(c.column)}`;
    switch (c.op) {
      case "eq": return `${col} = ${this.lit(c.value, c.valueType, path)}`;
      case "ne": return `${col} <> ${this.lit(c.value, c.valueType, path)}`;
      case "is_null": return `${col} IS NULL`;
      case "is_not_null": return `${col} IS NOT NULL`;
      case "in": return `${col} IN ${this.list(c.values, c.valueType, path)}`;
    }
  }

  on(h: Hop, prev: string, self: string, path: string, constFirst = false): string[] {
    const keys = h.on.map((k) => `${self}.${this.qi(k.rightCol)} = ${prev}.${this.qi(k.leftCol)}`);
    const cs = h.constants.map(({ side, c }) => this.constPred(c, side === "prev" ? prev : self, path));
    return constFirst ? [...cs, ...keys] : [...keys, ...cs];
  }

  relName(r: RelationRef): string {
    if (r.source === "fk") return r.name ?? (r.direction === "out" ? r.ref.name : r.owner.name);
    const rel = this.ctx.relations[r.id];
    if (!rel) return r.id;
    return r.inverse ? (rel.inverseName ?? rel.from.name) : rel.name;
  }

  // ------------------------------------------------------------------- steps
  parentOf(p: string, scope: Scope, path: string): Parent | null {
    if (p === "root" || (scope.rel && p === scope.relId)) return scope.rel ?? { alias: "t0", table: this.q.root };
    const st = this.steps.get(p);
    if (!st) { this.err(path, `unknown step "${p}"`); return null; }
    if (st.byTarget) { this.err(path, `step "${p}" joins all targets; pick one target to continue`); return null; }
    return { alias: st.alias, table: st.table };
  }

  prepare() {
    this.q.steps.forEach((s, i) => {
      const path = `steps[${i}]`;
      const par = this.parentOf(s.parent, this.root, `${path}.parent`);
      if (!par) return;
      const r = resolve(s.relation, par.table, this.ctx.relations);
      if ("error" in r) { this.err(`${path}.relation`, r.error); return; }
      const label = s.label ?? this.relName(s.relation);
      const kw = s.join === "inner" ? "INNER JOIN" : "LEFT JOIN";
      if (s.join === "left") this.leftJoin = true;
      if (r.kind === "morph") {
        if (!s.morphTarget) { this.err(`${path}.morphTarget`, "polymorphic owner needs a target"); return; }
        const all = s.morphTarget === "*";
        if (all && s.join === "inner") this.err(`${path}.join`, "all-targets join must be LEFT");
        const ts = all ? r.targets : r.targets.filter((t) => t.value === s.morphTarget);
        if (!ts.length) { this.err(`${path}.morphTarget`, `unknown target "${s.morphTarget}"`); return; }
        const by = new Map<string, { alias: string; table: TableRef }>();
        for (const t of ts) {
          const a = this.alias("t");
          by.set(t.value, { alias: a, table: t.hop.table });
          this.stepJoins.push(`${kw} ${this.tbl(t.hop.table)} ${a} ON ${this.on(t.hop, par.alias, a, path, true).join(" AND ")}`);
        }
        const first = by.get(ts[0].value)!;
        this.steps.set(s.id, all ? { table: first.table, alias: "", label, byTarget: by }
          : { table: first.table, alias: first.alias, label, single: ts[0].value });
      } else {
        let prev = par.alias;
        for (const h of r.hops) {
          const a = this.alias("t");
          this.stepJoins.push(`${kw} ${this.tbl(h.table)} ${a} ON ${this.on(h, prev, a, path).join(" AND ")}`);
          prev = a;
        }
        this.steps.set(s.id, { table: r.hops[r.hops.length - 1].table, alias: prev, label });
      }
    });
  }

  colExpr(r: ColRef, scope: Scope, path: string): string {
    let a = "t0";
    if (r.step === "root" || (scope.rel && r.step === scope.relId)) a = scope.rel?.alias ?? "t0";
    else {
      const st = this.steps.get(r.step);
      if (!st) return this.err(path, `unknown step "${r.step}"`);
      if (st.byTarget) {
        const t = st.byTarget.get(r.target ?? "");
        if (!t) return this.err(path, "column of an all-targets step needs a target");
        a = t.alias;
      } else a = st.alias;
    }
    return `${a}.${this.qi(r.column)}`;
  }

  // -------------------------------------------------------------- conditions
  andList(g: ConditionGroup, scope: Scope, path: string, direct: boolean): string[] {
    if (!g.not && g.op === "and") {
      return g.items.map((c, i) => this.item(c, scope, `${path}.items[${i}]`, direct)).filter(Boolean);
    }
    const s = this.group(g, scope, path);
    return s ? [s] : [];
  }

  userPreds(g: ConditionGroup | undefined, scope: Scope, path: string): string[] {
    return g ? this.andList(g, scope, path, false) : [];
  }

  group(g: ConditionGroup, scope: Scope, path: string): string {
    const items = g.items.map((c, i) => this.item(c, scope, `${path}.items[${i}]`, false)).filter(Boolean);
    if (!items.length) return "";
    if (items.length === 1 && !g.not) return items[0];
    const sep = g.op.toUpperCase();
    const body = items.some((s) => s.includes("\n"))
      ? block("(", items.map((s, i) => (i ? `${sep} ${s}` : s)))
      : `(${items.join(` ${sep} `)})`;
    return g.not ? `NOT ${body}` : body;
  }

  item(c: Condition, scope: Scope, path: string, direct: boolean): string {
    if (c.kind === "group") return this.group(c, scope, path);
    if (c.kind === "compare") return this.compare(c, scope, path);
    return this.hasPred(c, scope, path, direct);
  }

  compare(c: CompareCondition, scope: Scope, path: string): string {
    let left: string;
    if ("select" in c.left) {
      const s = this.sel.get(c.left.select);
      if (!scope.having) return this.err(`${path}.left`, "select reference only allowed in HAVING");
      if (!s) return this.err(`${path}.left`, `unknown select item "${c.left.select}"`);
      left = s.expr;
    } else left = this.colExpr(c.left, scope, `${path}.left`);
    const vp = `${path}.value`;
    switch (c.op) {
      case "is_null": return `${left} IS NULL`;
      case "is_not_null": return `${left} IS NOT NULL`;
      case "in": return `${left} IN ${this.list(c.values, c.valueType, `${path}.values`)}`;
      case "not_in": return `${left} NOT IN ${this.list(c.values, c.valueType, `${path}.values`)}`;
      default: return `${left} ${CMP[c.op]} ${this.lit(c.value, c.valueType, vp)}`;
    }
  }

  describe(c: { parent: string; relation: RelationRef; morphTarget?: string }, scope: Scope, path: string): Desc | null {
    const par = this.parentOf(c.parent, scope, `${path}.parent`);
    if (!par) return null;
    const r = resolve(c.relation, par.table, this.ctx.relations);
    if ("error" in r) { this.err(`${path}.relation`, r.error); return null; }
    if (r.kind === "morph") {
      const t = r.targets.find((x) => x.value === c.morphTarget);
      if (!t) {
        this.err(`${path}.morphTarget`, c.morphTarget === undefined ? "polymorphic owner needs a target" : `unknown target "${c.morphTarget}"`);
        return null;
      }
      return { par, hops: [t.hop], toMany: false };
    }
    return { par, hops: r.hops, toMany: r.toMany };
  }

  get aggJoin() {
    return this.q.select.some((s) => s.kind === "relationAggregate" || (s.kind === "column" && !!s.agg));
  }

  /** from/preds of a (1..2 hop) chain with fresh aliases; hop-1 constants must already be split by the caller. */
  chain(hops: Hop[], letter: "s" | "d", parAlias: string, correlated: boolean, path: string, relId?: string) {
    const al = hops.map(() => this.alias(letter));
    const h0 = hops[0];
    const from = [`FROM ${this.tbl(h0.table)} ${al[0]}`];
    const preds: string[] = [];
    if (correlated) preds.push(...h0.on.map((k) => `${al[0]}.${this.qi(k.rightCol)} = ${parAlias}.${this.qi(k.leftCol)}`));
    preds.push(...h0.constants.map(({ side, c }) => this.constPred(c, side === "prev" ? parAlias : al[0], path)));
    hops.slice(1).forEach((h, i) =>
      from.push(`INNER JOIN ${this.tbl(h.table)} ${al[i + 1]} ON ${this.on(h, al[i], al[i + 1], path).join(" AND ")}`));
    const last = al[al.length - 1];
    return { al, from, preds, relScope: { rel: { alias: last, table: hops[hops.length - 1].table }, inSub: true, relId } as Scope };
  }

  hasPred(c: HasCondition, scope: Scope, path: string, direct: boolean): string {
    const d = this.describe(c, scope, path);
    if (!d) return "NULL";
    const md = modeOf({ op: c.count.op, n: this.int(c.count.n, 1e9, `${path}.count.n`) });
    if (md.kind === "count" && !d.toMany) return this.err(`${path}.count`, "count conditions need a to-many relation");
    const why = strategyReason(c.strategy, {
      engine: this.e, direct, inSub: scope.inSub, toMany: d.toMany, composite: d.hops[0].on.length > 1,
      mode: md.kind, aggJoin: this.aggJoin,
    });
    if (why) return this.err(`${path}.strategy`, why);
    let strategy = c.strategy;
    if (strategy === "join" && md.kind === "not" && d.hops.length > 1) {
      this.warn(`${path}.strategy`, "doesn't-have through two hops is emitted as a derived join");
      strategy = "derived";
    }
    const { par } = d;
    let hops = d.hops;
    let lifted: string[] = [];
    if (strategy !== "join") {
      lifted = hops[0].constants.filter((x) => x.side === "prev").map((x) => this.constPred(x.c, par.alias, path));
      hops = [{ ...hops[0], constants: hops[0].constants.filter((x) => x.side === "this") }, ...hops.slice(1)];
    }
    const pred = strategy === "exists" ? this.existsPred(c, d, hops, md, path)
      : strategy === "in" ? this.inPred(c, d, hops, md, path)
      : strategy === "join" ? this.joinPred(c, d, hops, md, path)
      : this.derivedPred(c, d, hops, md, path);
    return lifted.length && pred ? `(${lifted.join(" AND ")} AND ${pred})` : pred;
  }

  existsPred(c: HasCondition, d: Desc, hops: Hop[], md: Mode, path: string) {
    const f = this.chain(hops, "s", d.par.alias, true, path, c.id);
    const preds = [...f.preds, ...this.userPreds(c.where, f.relScope, `${path}.where`)];
    const lines = [`SELECT ${md.kind === "count" ? "COUNT(*)" : "1"}`, ...f.from, ...whereLines(preds)];
    if (md.kind === "has") return block("EXISTS (", lines);
    if (md.kind === "not") return block("NOT EXISTS (", lines);
    return `${block("(", lines)} ${CNT[md.op]} ${md.n}`;
  }

  inPred(c: HasCondition, d: Desc, hops: Hop[], md: Mode, path: string) {
    const h0 = hops[0];
    const keyCols = h0.on.map((k) => `${d.par.alias}.${this.qi(k.leftCol)}`);
    const keyExpr = keyCols.length > 1 ? `(${keyCols.join(", ")})` : keyCols[0];
    const f = this.chain(hops, "s", d.par.alias, false, path, c.id);
    const child = h0.on.map((k) => `${f.al[0]}.${this.qi(k.rightCol)}`);
    const sel = child.join(", ");
    const negated = md.kind === "not" || (md.kind === "count" && evalOp(0, md.op, md.n));
    const preds = [...f.preds, ...this.userPreds(c.where, f.relScope, `${path}.where`),
      ...(negated ? child.map((x) => `${x} IS NOT NULL`) : [])];
    const lines = [`SELECT ${sel}`, ...f.from, ...whereLines(preds)];
    if (md.kind === "count") {
      lines.push(`GROUP BY ${sel}`, `HAVING COUNT(*) ${CNT[negated ? COMP[md.op] : md.op]} ${md.n}`);
    }
    if (!negated) return block(`${keyExpr} IN (`, lines);
    return `(${keyCols.map((k) => `${k} IS NULL`).join(" OR ")} OR ${block(`${keyExpr} NOT IN (`, lines)})`;
  }

  joinPred(c: HasCondition, d: Desc, hops: Hop[], md: Mode, path: string) {
    const al = hops.map(() => this.alias("h"));
    const kw = md.kind === "not" ? "LEFT JOIN" : "INNER JOIN";
    if (md.kind === "not") this.leftJoin = true;
    const user = this.userPreds(c.where, {
      rel: { alias: al[al.length - 1], table: hops[hops.length - 1].table }, relId: c.id, inSub: true,
    }, `${path}.where`);
    hops.forEach((h, i) => {
      const parts = this.on(h, i ? al[i - 1] : d.par.alias, al[i], path);
      if (i === hops.length - 1) parts.push(...user);
      this.hasJoins.push(`${kw} ${this.tbl(h.table)} ${al[i]} ON ${parts.join(" AND ")}`);
    });
    if (md.kind === "not") return `${al[0]}.${this.qi(hops[0].on[0].rightCol)} IS NULL`;
    if (d.toMany) {
      this.distinct = true;
      this.warn(`${path}.strategy`, "join on a to-many relation adds SELECT DISTINCT; duplicate rows collapse");
    }
    return "";
  }

  /** LEFT JOIN of a grouped derived table; returns its alias. `aggCol` ⇒ value column `v` instead of `n`. */
  derivedJoin(d: Desc, hops: Hop[], where: ConditionGroup | undefined, path: string,
    agg?: { fn: string; col: string }, extraOn: string[] = [], relId?: string): string {
    const a = this.alias("a");
    const f = this.chain(hops, "d", d.par.alias, false, path, relId);
    const keys = hops[0].on.map((k) => `${f.al[0]}.${this.qi(k.rightCol)}`);
    const val = agg ? `${agg.fn.toUpperCase()}(${f.al[f.al.length - 1]}.${this.qi(agg.col)}) AS v` : "COUNT(*) AS n";
    const preds = [...f.preds, ...this.userPreds(where, f.relScope, `${path}.where`)];
    const lines = [
      `SELECT ${keys.map((k, i) => `${k} AS k${i}`).join(", ")}, ${val}`,
      ...f.from, ...whereLines(preds), `GROUP BY ${keys.join(", ")}`,
    ];
    const on = [...hops[0].on.map((k, i) => `${a}.k${i} = ${d.par.alias}.${this.qi(k.leftCol)}`), ...extraOn];
    this.derivedJoins.push(`LEFT JOIN ${block("(", lines)} ${a} ON ${on.join(" AND ")}`);
    this.leftJoin = true;
    return a;
  }

  derivedPred(c: HasCondition, d: Desc, hops: Hop[], md: Mode, path: string) {
    const a = this.derivedJoin(d, hops, c.where, path, undefined, [], c.id);
    const [op, n] = md.kind === "has" ? [">=", 1] : md.kind === "not" ? ["=", 0] : [CNT[md.op], md.n];
    return `COALESCE(${a}.n, 0) ${op} ${n}`;
  }

  // ------------------------------------------------------ relation aggregate
  relAgg(s: Extract<SelectItem, { kind: "relationAggregate" }>, path: string): string {
    const d = this.describe(s, this.root, path);
    if (!d) return "NULL";
    if (s.fn !== "count" && !s.column) return this.err(`${path}.column`, "column required");
    if (s.strategy === "subquery" && this.e === "clickhouse") {
      return this.err(`${path}.strategy`, "ClickHouse does not support correlated subqueries; use derived");
    }
    const prevC = d.hops[0].constants.filter((x) => x.side === "prev");
    const hops = [{ ...d.hops[0], constants: d.hops[0].constants.filter((x) => x.side === "this") }, ...d.hops.slice(1)];
    const lifted = prevC.map((x) => this.constPred(x.c, d.par.alias, path));
    if (s.strategy === "derived") {
      const a = this.derivedJoin(d, hops, s.where, path, s.fn === "count" ? undefined : { fn: s.fn, col: s.column! }, lifted, s.id);
      return s.fn === "count" ? `COALESCE(${a}.n, 0)` : `${a}.v`;
    }
    const f = this.chain(hops, "s", d.par.alias, true, path, s.id);
    const preds = [...f.preds, ...lifted, ...this.userPreds(s.where, f.relScope, `${path}.where`)];
    const last = f.al[f.al.length - 1];
    const sel = s.fn === "count" ? "COUNT(*)" : `${s.fn.toUpperCase()}(${last}.${this.qi(s.column!)})`;
    return block("(", [`SELECT ${sel}`, ...f.from, ...whereLines(preds)]);
  }

  castText(x: string) {
    switch (this.e) {
      case "mysql": case "mariadb": return `CAST(${x} AS CHAR)`;
      case "mssql": return `CAST(${x} AS nvarchar(max))`;
      case "duckdb": return `CAST(${x} AS VARCHAR)`;
      case "postgres": return `CAST(${x} AS text)`;
      case "clickhouse": return `toString(${x})`;
      default: return `CAST(${x} AS TEXT)`;
    }
  }

  // ------------------------------------------------------------------ select
  renderSelect() {
    const out: string[] = [];
    const groups: string[] = [];
    let hasAgg = false;
    let star = false;
    const used = new Set<string>();
    const uniq = (a: string) => {
      let r = a;
      for (let i = 2; used.has(r); i++) r = `${a}_${i}`;
      used.add(r);
      return r;
    };
    if (!this.q.select.length) return { out: ["t0.*"], groups, hasAgg };
    this.q.select.forEach((s, i) => {
      const path = `select[${i}]`;
      if (s.kind === "star") {
        star = true;
        if (s.step === "root") out.push("t0.*");
        else {
          const st = this.steps.get(s.step);
          if (!st) { this.err(`${path}.step`, `unknown step "${s.step}"`); return; }
          out.push(st.byTarget ? [...st.byTarget.values()].map((t) => `${t.alias}.*`).join(", ") : `${st.alias}.*`);
        }
        this.sel.set(s.id, { expr: "", alias: null });
      } else if (s.kind === "column") {
        const base = this.colExpr(s.ref, this.root, `${path}.ref`);
        const col = s.ref.column;
        const st = s.ref.step === "root" ? null : this.steps.get(s.ref.step);
        const pre = !st ? "" : st.byTarget ? `${st.label}[${s.ref.target ?? ""}].` : st.single ? `${st.label}[${st.single}].` : `${st.label}.`;
        const expr = !s.agg ? base
          : s.agg === "count_distinct" ? `COUNT(DISTINCT ${base})` : `${s.agg.toUpperCase()}(${base})`;
        const alias = uniq(s.alias ?? (s.agg ? `${s.agg}_${col}` : `${pre}${col}`));
        out.push(alias !== col || s.agg ? `${expr} AS ${this.qi(alias)}` : expr);
        this.sel.set(s.id, { expr, alias });
        if (s.agg) hasAgg = true; else groups.push(expr);
      } else if (s.kind === "relationAggregate") {
        const expr = this.relAgg(s, path);
        const alias = uniq(s.alias);
        out.push(`${expr} AS ${this.qi(alias)}`);
        this.sel.set(s.id, { expr, alias });
        groups.push(expr);
      } else {
        const st = this.steps.get(s.step);
        if (!st?.byTarget) { this.err(`${path}.step`, "label needs an all-targets polymorphic step"); return; }
        const parts = [...st.byTarget].filter(([v]) => s.perTarget[v]).map(([v, t]) => this.castText(`${t.alias}.${this.qi(s.perTarget[v])}`));
        if (!parts.length) { this.err(`${path}.perTarget`, "no label column chosen"); return; }
        const expr = `COALESCE(${parts.join(", ")})`;
        const alias = uniq(s.alias);
        out.push(`${expr} AS ${this.qi(alias)}`);
        this.sel.set(s.id, { expr, alias });
        groups.push(expr);
      }
    });
    if (star && hasAgg) this.warn("select", "star columns combined with aggregates may not be valid without GROUP BY");
    return { out, groups, hasAgg };
  }

  run(): string {
    const { q, e } = this;
    this.prepare();
    const sel = this.renderSelect();
    const where = this.andList(q.where, this.root, "where", true);
    const having = this.andList(q.having, { inSub: false, having: true }, "having", false);
    const group = q.autoGroupBy ? (sel.hasAgg ? sel.groups : [])
      : q.groupBy.map((r, i) => this.colExpr(r, this.root, `groupBy[${i}]`));
    const order = q.orderBy.map((o, i) => {
      const dir = o.dir === "desc" ? "DESC" : "ASC";
      if ("select" in o.by) {
        const s = this.sel.get(o.by.select);
        if (!s?.alias) return this.err(`orderBy[${i}]`, `cannot order by select item "${o.by.select}"`);
        return `${this.qi(s.alias)} ${dir}`;
      }
      return `${this.colExpr(o.by, this.root, `orderBy[${i}].by`)} ${dir}`;
    });
    let lim: number | null = q.limit === null ? null : this.int(q.limit, 1e6, "limit", 1);
    if (this.ctx.limitCap !== undefined) lim = lim === null ? this.ctx.limitCap : Math.min(lim, this.ctx.limitCap);

    const head = ["SELECT", this.distinct || q.distinct ? "DISTINCT" : "", e === "mssql" && lim !== null ? `TOP (${lim})` : ""]
      .filter(Boolean).join(" ");
    const lines = [head, sel.out.map((s) => ind(s, 2)).join(",\n"), `FROM ${this.tbl(q.root)} t0`,
      ...this.stepJoins, ...this.hasJoins, ...this.derivedJoins, ...whereLines(where)];
    if (group.length) lines.push(`GROUP BY ${group.join(", ")}`);
    if (having.length) lines.push(...whereLines(having).map((l) => l.replace(/^WHERE /, "HAVING ")));
    if (order.length) lines.push(`ORDER BY ${order.join(", ")}`);
    if (lim !== null && e !== "mssql") lines.push(`LIMIT ${lim}`);
    if (e === "clickhouse" && this.leftJoin) lines.push("SETTINGS join_use_nulls = 1");
    return lines.join("\n") + "\n";
  }

  /** Strategy options for the has condition at `path` (e.g. "where.items[1]"). */
  optionsFor(path: string): { strategy: HasStrategy; enabled: boolean; reason?: string }[] {
    const all = (reason: string) => (["exists", "in", "join", "derived"] as const).map((strategy) => ({ strategy, enabled: false, reason }));
    this.prepare();
    const m = /^(where|having|select\[(\d+)\]\.where)((?:\.items\[\d+\]|\.where)*)$/.exec(path);
    if (!m) return all("unknown condition path");
    const { q } = this;
    let node: any = m[1] === "where" ? q.where : m[1] === "having" ? q.having : (q.select[+m[2]] as any)?.where;
    let scope: Scope = { inSub: m[1].startsWith("select") };
    const rootDirect = m[1] === "where" && node?.op === "and" && !node?.not;
    let direct = false;
    let p = m[1];
    (m[3].match(/\.items\[\d+\]|\.where/g) ?? []).forEach((t, i) => {
      if (!node) return;
      if (t === ".where") {
        const d = this.describe(node, scope, p);
        const hid = node.id;
        node = node.where;
        scope = { inSub: true, relId: hid, rel: d ? { alias: "?", table: d.hops[d.hops.length - 1].table } : undefined };
        direct = false;
      } else {
        node = node.items?.[+t.slice(7, -1)];
        direct = rootDirect && i === 0;
      }
      p += t;
    });
    if (node?.kind !== "has") return all("not a relation condition");
    const d = this.describe(node, scope, path);
    if (!d) return all(this.errors[this.errors.length - 1]?.message ?? "relation cannot be resolved");
    const mode = modeOf(node.count).kind;
    return (["exists", "in", "join", "derived"] as const).map((strategy) => {
      const reason = strategyReason(strategy, {
        engine: this.e, direct, inSub: scope.inSub, toMany: d.toMany, composite: d.hops[0].on.length > 1,
        mode, aggJoin: this.aggJoin,
      });
      return reason ? { strategy, enabled: false, reason } : { strategy, enabled: true };
    });
  }
}

export function generateSql(q: VisualQuery, ctx: GenContext): GenResult {
  const g = new Gen(q, ctx);
  const sql = g.run();
  return { sql: g.errors.length ? "" : sql, errors: g.errors, warnings: g.warnings };
}
export const generate = generateSql;

export function strategyOptions(q: VisualQuery, condPath: string, ctx: GenContext) {
  return new Gen(q, ctx).optionsFor(condPath);
}

/** Sample rows of a custom relation: `from` LEFT/INNER JOIN the relation (all targets for a polymorphic owner). */
export function relationSampleSql(rel: VirtualRelation, engine: SqlEngine, limit = 5): string {
  const owner = rel.kind === "polymorphic-owner";
  const q = emptyQuery(rel.from);
  q.steps = [{ id: "j1", parent: "root", relation: { source: "virtual", id: rel.id }, join: owner ? "left" : "inner",
    ...(owner ? { morphTarget: "*" } : {}) }];
  q.select = [{ id: "s0", kind: "star", step: "root" }, { id: "s1", kind: "star", step: "j1" }];
  q.limit = limit;
  return generateSql(q, { engine, relations: { [rel.id]: rel } }).sql;
}

export function distinctValuesSql(t: TableRef, column: string, engine: SqlEngine): string {
  const top = engine === "mssql" ? " TOP (50)" : "";
  return [`SELECT DISTINCT${top} ${qi(engine, column)}`, `FROM ${tableSql(engine, t)}`, "ORDER BY 1",
    ...(engine === "mssql" ? [] : ["LIMIT 50"])].join("\n") + "\n";
}

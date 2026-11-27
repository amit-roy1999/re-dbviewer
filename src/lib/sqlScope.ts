/** Token-based scope analysis for one SQL statement (aliases, CTEs, subqueries, clause at cursor). */

export type ScopeTable = { ref: string; alias: string | null };
export type Clause = "select" | "from" | "join" | "on" | "where" | "other";
export type Scope = {
  tables: ScopeTable[];
  /** CTE name -> column names, or "*" when the body selects `*` (resolve via `starSources`). */
  ctes: Record<string, string[] | "*">;
  /** Derived-table alias -> explicit column names (star items resolve via `starSources`). */
  subqueries: Record<string, string[]>;
  clause: Clause;
  /** Extra: tables behind `*` in a CTE / subquery body, keyed by CTE name or subquery alias. */
  starSources: Record<string, ScopeTable[]>;
  /** Extra: the table introduced by the last JOIN before the cursor (when clause is "on"). */
  joinTable: ScopeTable | null;
};

type Tok = { t: "id" | "qid" | "str" | "num" | "p"; v: string; from: number; to: number };

export function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (/\s/.test(c)) i++;
    else if (c === "-" && s[i + 1] === "-") {
      while (i < n && s[i] !== "\n") i++;
    } else if (c === "/" && s[i + 1] === "*") {
      const e = s.indexOf("*/", i + 2);
      i = e < 0 ? n : e + 2;
    } else if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      let v = "";
      while (j < n) {
        if (s[j] === close) {
          if (s[j + 1] === close && c !== "[") {
            v += close;
            j += 2;
            continue;
          }
          break;
        }
        v += s[j++];
      }
      out.push({ t: c === "'" ? "str" : "qid", v, from: i, to: Math.min(j + 1, n) });
      i = j + 1;
    } else if (/[A-Za-z_\u0080-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$\u0080-￿]/.test(s[j])) j++;
      out.push({ t: "id", v: s.slice(i, j), from: i, to: j });
      i = j;
    } else if (/\d/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(s[j])) j++;
      out.push({ t: "num", v: s.slice(i, j), from: i, to: j });
      i = j;
    } else {
      out.push({ t: "p", v: c, from: i, to: i + 1 });
      i++;
    }
  }
  return out;
}

const NOT_ALIAS = new Set(
  (
    "ON WHERE LEFT RIGHT INNER OUTER CROSS FULL NATURAL JOIN GROUP ORDER LIMIT HAVING SET INTO VALUES " +
    "SELECT USING UNION INTERSECT EXCEPT OFFSET FETCH WINDOW RETURNING FOR LATERAL STRAIGHT_JOIN AS WITH"
  ).split(" "),
);

const kw = (t: Tok | undefined, w: string) => !!t && t.t === "id" && t.v.toUpperCase() === w;
const isP = (t: Tok | undefined, v: string) => !!t && t.t === "p" && t.v === v;
const isName = (t: Tok | undefined) => !!t && (t.t === "id" || t.t === "qid");

class Ctx {
  match: number[] = []; // open paren index -> index of its close paren (or toks.length)
  constructor(public toks: Tok[]) {
    const stack: number[] = [];
    toks.forEach((t, i) => {
      if (t.t !== "p") return;
      if (t.v === "(") stack.push(i);
      else if (t.v === ")" && stack.length) this.match[stack.pop()!] = i;
    });
    for (const o of stack) this.match[o] = toks.length;
  }
}

type Level = {
  tables: ScopeTable[];
  subqueries: Record<string, string[]>;
  starSources: Record<string, ScopeTable[]>;
  clause: Clause;
  joinTable: ScopeTable | null;
};

/** Output column names of the SELECT in toks[lo,hi). star = an `*` / `x.*` item exists. */
function selectColumns(cx: Ctx, lo: number, hi: number): { cols: string[]; star: boolean } {
  const { toks } = cx;
  let i = lo;
  while (i < hi && !kw(toks[i], "SELECT")) {
    if (isP(toks[i], "(")) i = cx.match[i];
    i++;
  }
  i++;
  if (kw(toks[i], "DISTINCT") || kw(toks[i], "ALL")) i++;
  const cols: string[] = [];
  let star = false;
  let item: Tok[] = [];
  const flush = () => {
    const last = item[item.length - 1];
    const prev = item[item.length - 2];
    if (last && isP(last, "*")) star = true;
    else if (last && isName(last)) {
      if (item.length === 1 || isP(prev, ".") || kw(prev, "AS")) cols.push(last.v);
      else if (prev.t !== "p" || prev.v === ")") cols.push(last.v); // implicit alias
    }
    item = [];
  };
  for (; i < hi; i++) {
    const t = toks[i];
    if (isP(t, "(")) {
      item.push(t);
      i = cx.match[i];
      if (i < hi) item.push(toks[i]);
      continue;
    }
    if (isP(t, ",")) flush();
    else if (kw(t, "FROM") || kw(t, "UNION") || kw(t, "INTERSECT") || kw(t, "EXCEPT")) break;
    else item.push(t);
  }
  flush();
  return { cols, star };
}

function tableItem(cx: Ctx, i: number, hi: number, lv: Level): { next: number; t: ScopeTable | null } {
  const { toks } = cx;
  let j = i;
  let alias: string | null = null;
  const readAlias = () => {
    if (kw(toks[j], "AS")) j++;
    const a = toks[j];
    if (j < hi && a && (a.t === "qid" || (a.t === "id" && !NOT_ALIAS.has(a.v.toUpperCase())))) {
      alias = a.v;
      j++;
    }
  };
  if (isP(toks[j], "(")) {
    const close = cx.match[j];
    const first = toks[j + 1];
    const isSub = kw(first, "SELECT") || kw(first, "WITH");
    j = Math.min(close + 1, hi);
    readAlias();
    if (isSub && alias) {
      const { cols, star } = selectColumns(cx, i + 1, close);
      lv.subqueries[alias] = cols;
      if (star) lv.starSources[alias] = scanLevel(cx, i + 1, close, -1).tables;
    }
    return { next: j, t: null };
  }
  if (!isName(toks[j])) return { next: j, t: null };
  let ref = toks[j++].v;
  while (isP(toks[j], ".") && isName(toks[j + 1])) {
    ref += "." + toks[j + 1].v;
    j += 2;
  }
  readAlias();
  return { next: j, t: { ref, alias } };
}

/** Scan tokens [lo,hi) at their own nesting level; cursor (token-space, -1 = none) picks the clause. */
function scanLevel(cx: Ctx, lo: number, hi: number, cursor: number): Level {
  const { toks } = cx;
  const lv: Level = { tables: [], subqueries: {}, starSources: {}, clause: "other", joinTable: null };
  for (let i = lo; i < hi; ) {
    const t = toks[i];
    if (isP(t, "(")) {
      i = cx.match[i] + 1;
      continue;
    }
    if (t.t !== "id") {
      i++;
      continue;
    }
    const w = t.v.toUpperCase();
    const active = cursor < 0 || t.to <= cursor;
    let clause: Clause | null = null;
    if (w === "SELECT") clause = "select";
    else if (w === "FROM") clause = "from";
    else if (w === "JOIN") clause = "join";
    else if (w === "ON") clause = "on";
    else if (w === "WHERE" || w === "HAVING" || w === "GROUP" || w === "ORDER" || w === "SET") clause = "where";
    else if (w === "LIMIT" || w === "UNION" || w === "VALUES") clause = "other";
    if (clause && active) lv.clause = clause;
    const isTableKw =
      w === "FROM" || w === "JOIN" || w === "UPDATE" || w === "INTO" || (w === "USING" && !isP(toks[i + 1], "("));
    if (!isTableKw) {
      i++;
      continue;
    }
    let { next, t: item } = tableItem(cx, i + 1, hi, lv);
    if (item) {
      lv.tables.push(item);
      if (w === "JOIN" && active) lv.joinTable = item;
    }
    while (w === "FROM" && isP(toks[next], ",")) {
      const r = tableItem(cx, next + 1, hi, lv);
      if (r.t) lv.tables.push(r.t);
      next = r.next;
    }
    i = Math.max(next, i + 1);
  }
  return lv;
}

/** Top-level `WITH a AS (...), b(c1,c2) AS (...)` definitions. */
function parseCtes(cx: Ctx, scope: Scope) {
  const { toks } = cx;
  if (!kw(toks[0], "WITH")) return;
  let i = 1;
  if (kw(toks[i], "RECURSIVE")) i++;
  while (isName(toks[i])) {
    const name = toks[i++].v;
    let explicit: string[] | null = null;
    if (isP(toks[i], "(")) {
      const close = cx.match[i];
      explicit = toks.slice(i + 1, close).filter(isName).map((x) => x.v);
      i = close + 1;
    }
    if (!kw(toks[i], "AS")) return;
    i++;
    if (kw(toks[i], "NOT")) i++;
    if (kw(toks[i], "MATERIALIZED")) i++;
    if (!isP(toks[i], "(")) return;
    const close = cx.match[i];
    const { cols, star } = selectColumns(cx, i + 1, close);
    scope.ctes[name] = explicit ?? (star ? "*" : cols);
    if (!explicit && star) scope.starSources[name] = scanLevel(cx, i + 1, close, -1).tables;
    i = close + 1;
    if (isP(toks[i], ",")) i++;
    else break;
  }
}

export function analyzeScope(stmt: string, cursorInStmt: number): Scope {
  const toks = tokenize(stmt);
  const cx = new Ctx(toks);
  const scope: Scope = { tables: [], ctes: {}, subqueries: {}, clause: "other", starSources: {}, joinTable: null };
  parseCtes(cx, scope);

  // select-groups enclosing the cursor, innermost first, then the top level
  const levels: [number, number][] = [];
  for (let i = 0; i < toks.length && toks[i].from < cursorInStmt; i++) {
    if (!isP(toks[i], "(")) continue;
    const close = cx.match[i];
    if (close < toks.length && toks[close].from < cursorInStmt) continue; // closed before cursor
    if (kw(toks[i + 1], "SELECT") || kw(toks[i + 1], "WITH")) levels.unshift([i + 1, close]);
  }
  levels.push([0, toks.length]);
  levels.forEach(([lo, hi], idx) => {
    const lv = scanLevel(cx, lo, hi, idx === 0 ? cursorInStmt : -1);
    if (idx === 0) {
      scope.clause = lv.clause;
      scope.joinTable = lv.joinTable;
    }
    scope.tables.push(...lv.tables);
    Object.assign(scope.subqueries, lv.subqueries);
    Object.assign(scope.starSources, lv.starSources);
  });
  return scope;
}

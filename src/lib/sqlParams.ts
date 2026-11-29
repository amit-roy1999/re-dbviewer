import { sqlLiteral } from "@/lib/dbApi";

export type ParamType = "auto" | "text" | "number" | "boolean" | "list" | "raw";
export type ParamValue = { type: ParamType; value: string; isNull: boolean };
export type ParamRef = { name: string; start: number; end: number; syntax: "colon" | "brace" };

const IDENT_START = /[A-Za-z_]/;
const IDENT = /\w/;
const NUM = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
const BOOL: Record<string, boolean> = {
  true: true, false: false, "1": true, "0": false, yes: true, no: false,
};

/** Occurrences in source order; ignores strings, quoted identifiers, comments, casts. */
export function findParams(sql: string, engine: string): ParamRef[] {
  const my = engine === "mysql" || engine === "mariadb";
  const out: ParamRef[] = [];
  const n = sql.length;
  const ident = (from: number) => {
    let j = from;
    while (j < n && IDENT.test(sql[j])) j++;
    return j;
  };
  let i = 0;
  while (i < n) {
    const c = sql[i];
    const nx = sql[i + 1];
    if (c === "'") {
      i++;
      while (i < n) {
        if (my && sql[i] === "\\") i += 2;
        else if (sql[i] === "'") {
          if (sql[i + 1] === "'") i += 2;
          else break;
        } else i++;
      }
      i++;
    } else if (c === '"' || (c === "`" && my) || (c === "[" && engine === "mssql")) {
      const close = c === "[" ? "]" : c;
      i++;
      while (i < n) {
        if (sql[i] === close) {
          if (sql[i + 1] === close) i += 2;
          else break;
        } else i++;
      }
      i++;
    } else if (c === "-" && nx === "-") {
      while (i < n && sql[i] !== "\n") i++;
    } else if (c === "#" && my) {
      while (i < n && sql[i] !== "\n") i++;
    } else if (c === "/" && nx === "*") {
      const e = sql.indexOf("*/", i + 2);
      i = e < 0 ? n : e + 2;
    } else if (c === "$" && nx !== "{" && engine === "postgres" && !(i > 0 && IDENT.test(sql[i - 1]))) {
      const m = /^\$([A-Za-z_]\w*)?\$/.exec(sql.slice(i));
      if (m) {
        const e = sql.indexOf(m[0], i + m[0].length);
        i = e < 0 ? n : e + m[0].length;
      } else i++;
    } else if (c === "$" && nx === "{") {
      if (IDENT_START.test(sql[i + 2] ?? "")) {
        const j = ident(i + 2);
        if (sql[j] === "}") {
          out.push({ name: sql.slice(i + 2, j), start: i, end: j + 1, syntax: "brace" });
          i = j + 1;
          continue;
        }
      }
      i++;
    } else if (c === ":" && IDENT_START.test(nx ?? "") && !(i > 0 && /[:\w]/.test(sql[i - 1]))) {
      const j = ident(i + 1);
      out.push({ name: sql.slice(i + 1, j), start: i, end: j, syntax: "colon" });
      i = j;
    } else i++;
  }
  return out;
}

/** Distinct names across statements, first-seen order. */
export function paramNames(stmts: string[], engine: string): string[] {
  const seen = new Set<string>();
  for (const s of stmts) for (const r of findParams(s, engine)) seen.add(r.name);
  return [...seen];
}

/** Validation message or null. */
export function validateParam(v: ParamValue): string | null {
  if (v.isNull) return null;
  const t = v.value.trim();
  switch (v.type) {
    case "number":
      return NUM.test(t) ? null : "Not a number";
    case "boolean":
      return t.toLowerCase() in BOOL ? null : "Use true, false, 1, 0, yes or no";
    case "list":
      return splitList(v.value).length ? null : "List needs at least one value";
    default:
      return null;
  }
}

const splitList = (s: string) =>
  s.split(",").map((x) => x.trim()).filter((x) => x !== "");

const autoLiteral = (s: string, engine: string) =>
  NUM.test(s.trim()) ? s.trim() : sqlLiteral(s, engine);

/** One literal for the engine. Throws on invalid input. */
export function paramLiteral(v: ParamValue, engine: string): string {
  if (v.isNull) return "NULL";
  const err = validateParam(v);
  if (err) throw new Error(err);
  switch (v.type) {
    case "number":
      return v.value.trim();
    case "auto":
      return autoLiteral(v.value, engine);
    case "text":
      return sqlLiteral(v.value, engine);
    case "boolean":
      return sqlLiteral(BOOL[v.value.trim().toLowerCase()], engine);
    case "list":
      return splitList(v.value).map((x) => autoLiteral(x, engine)).join(", ");
    case "raw":
      return v.value;
  }
}

/** Replace right-to-left using findParams offsets. Missing name → throws. */
export function substituteParams(
  sql: string,
  values: Record<string, ParamValue>,
  engine: string,
): string {
  let out = sql;
  for (const r of findParams(sql, engine).reverse()) {
    const v = values[r.name];
    if (!v) throw new Error(`Missing value for parameter ${r.name}`);
    out = out.slice(0, r.start) + paramLiteral(v, engine) + out.slice(r.end);
  }
  return out;
}

const key = (id: string) => `re-dbviewer:query-params:${id}`;

export function loadParamValues(connectionId: string): Record<string, ParamValue> {
  try {
    const o = JSON.parse(localStorage.getItem(key(connectionId)) ?? "{}");
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

export function saveParamValues(connectionId: string, v: Record<string, ParamValue>): void {
  try {
    const merged = loadParamValues(connectionId);
    for (const [name, pv] of Object.entries(v)) {
      if (pv.value.length > 10000) continue;
      delete merged[name]; // re-insert so it counts as most recent
      merged[name] = pv;
    }
    const kept = Object.entries(merged).slice(-200);
    localStorage.setItem(key(connectionId), JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* storage unavailable */
  }
}

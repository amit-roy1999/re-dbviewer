import {
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import type { Language } from "@codemirror/language";
import { analyzeScope, type Scope, type ScopeTable } from "@/lib/sqlScope";
import { statementAt } from "@/lib/sqlStatement";
import { functionsFor } from "@/lib/sqlFunctions";
import { triggerSnippets } from "@/lib/snippets";
import type { CatalogColumn, CatalogFk, SchemaCatalog } from "@/lib/sqlCatalog";
import type { RoutineInfo } from "@/lib/objectDdl";

export type CompletionEnv = {
  engine: string;
  connectionId: string;
  /** Selected schema (SQLite: "main"). */
  getSchema(): string;
  getCatalog(schema: string): SchemaCatalog | undefined;
  /** Lazily load another schema's catalog (fire-and-forget; the next keystroke sees it). */
  loadCatalog?(schema: string): Promise<unknown>;
  /** Tables/views of the schema tree (`flattenTables` output). */
  getTables(): { schema: string; name: string; ref: string; kind: string }[];
  getRoutines?(): RoutineInfo[];
};

type Col = { name: string; detail: string };

const lc = (s: string) => s.toLowerCase();
const last = (ref: string) => ref.slice(ref.lastIndexOf(".") + 1);

// ponytail: index per catalog object, rebuilt only when the catalog is replaced
const indexes = new WeakMap<SchemaCatalog, Map<string, CatalogColumn[]>>();
function tableIndex(cat: SchemaCatalog) {
  let m = indexes.get(cat);
  if (!m) {
    m = new Map();
    for (const cols of Object.values(cat.columns)) if (cols.length) m.set(lc(cols[0].table), cols);
    indexes.set(cat, m);
  }
  return m;
}

function catalogColumns(env: CompletionEnv, ref: string): CatalogColumn[] | undefined {
  const parts = ref.split(".");
  const table = lc(parts[parts.length - 1]);
  const schema = parts.length > 1 ? parts[parts.length - 2] : env.getSchema();
  const cat = env.getCatalog(schema);
  if (!cat) {
    env.loadCatalog?.(schema)?.catch?.(() => {});
    return undefined;
  }
  return tableIndex(cat).get(table);
}

function entryColumns(env: CompletionEnv, scope: Scope, ref: string, depth = 0): Col[] | null {
  if (depth > 5) return null;
  const key = lc(ref);
  const names = (n: string[], detail: string) => n.map((name) => ({ name, detail }));
  const star = (k: string): Col[] =>
    (scope.starSources[k] ?? []).flatMap((t) => entryColumns(env, scope, t.ref, depth + 1) ?? []);
  const cteKey = Object.keys(scope.ctes).find((k) => lc(k) === key);
  if (cteKey && !ref.includes(".")) {
    const c = scope.ctes[cteKey];
    return c === "*" ? star(cteKey) : names(c, "cte");
  }
  const subKey = Object.keys(scope.subqueries).find((k) => lc(k) === key);
  if (subKey && !ref.includes(".")) return [...names(scope.subqueries[subKey], "subquery"), ...star(subKey)];
  const cols = catalogColumns(env, ref);
  return cols ? cols.map((c) => ({ name: c.name, detail: c.dataType })) : null;
}

/** Columns for a qualifier: alias, then table ref / short name, then CTE / subquery / catalog table. */
function qualifierColumns(env: CompletionEnv, scope: Scope, q: string): Col[] | null {
  const key = lc(q);
  const t =
    scope.tables.find((x) => x.alias && lc(x.alias) === key) ??
    scope.tables.find((x) => lc(x.ref) === key || lc(last(x.ref)) === key);
  return entryColumns(env, scope, t ? t.ref : q);
}

function colOptions(cols: Col[], boost: number): Completion[] {
  return cols.map((c) => ({ label: c.name, type: "property", detail: c.detail, boost }));
}

function tableOptions(env: CompletionEnv, scope: Scope, related?: Map<string, string>): Completion[] {
  const sel = env.getSchema();
  const loading = env.getCatalog(sel) ? undefined : "loading columns…";
  const out: Completion[] = [];
  for (const t of env.getTables()) {
    const rel = related?.get(lc(t.name));
    out.push({
      label: t.ref,
      type: t.kind === "view" ? "view" : "class",
      detail: rel ?? loading ?? (t.kind === "view" ? "view" : "table"),
      boost: rel ? 1 : 0,
    });
  }
  for (const c of Object.keys(scope.ctes)) out.push({ label: c, type: "class", detail: "cte", boost: 1 });
  return out;
}

function unquote(s: string) {
  return s.replace(/^["`[]|["`\]]$/g, "");
}

type Ctx = {
  scope: Scope;
  word: { from: number; to: number };
  qualifier: string | null; // text before the dot, unquoted
};

function context(env: CompletionEnv, c: CompletionContext): Ctx | null {
  const word = c.matchBefore(/[\w$]*/);
  if (!word) return null;
  const doc = c.state.doc;
  let qualifier: string | null = null;
  if (word.from > 0 && doc.sliceString(word.from - 1, word.from) === ".") {
    const left = doc.sliceString(Math.max(0, word.from - 200), word.from - 1);
    const m =
      /((?:[\w$]+|"[^"]+"|`[^`]+`|\[[^\]]+\])(?:\.(?:[\w$]+|"[^"]+"|`[^`]+`|\[[^\]]+\]))*)$/.exec(left);
    if (!m) return null;
    qualifier = (m[1].match(/"[^"]+"|`[^`]+`|\[[^\]]+\]|[\w$]+/g) ?? []).map(unquote).join(".");
  }
  const full = doc.toString();
  const st = statementAt(full, c.pos, c.pos, c.pos, env.engine);
  const rel = Math.min(Math.max(c.pos - st.from, 0), st.text.length);
  return { scope: analyzeScope(st.text, rel), word, qualifier };
}

/** `x.` -> columns of alias/table/CTE/subquery x; bare word -> in-scope columns, tables by clause. */
export function scopeColumnSource(env: CompletionEnv): CompletionSource {
  return (c) => {
    const ctx = context(env, c);
    if (!ctx) return null;
    const { scope, word, qualifier } = ctx;
    const from = word.from;
    const sel = env.getSchema();
    if (!env.getCatalog(sel)) env.loadCatalog?.(sel)?.catch?.(() => {});

    if (qualifier !== null) {
      const options: Completion[] = [];
      const cols = qualifierColumns(env, scope, qualifier);
      if (cols) options.push(...colOptions(cols, 1));
      const sch = env.getTables().filter((t) => lc(t.schema) === lc(qualifier));
      if (sch.length) {
        if (!env.getCatalog(sch[0].schema)) env.loadCatalog?.(sch[0].schema)?.catch?.(() => {});
        options.push(...sch.map((t) => ({ label: t.name, type: t.kind === "view" ? "view" : "class", detail: t.schema })));
      }
      return options.length ? { from, options, validFor: /^[\w$]*$/ } : null;
    }
    if (word.from === word.to && !c.explicit) return null;

    const options: Completion[] = [];
    switch (scope.clause) {
      case "from":
        options.push(...tableOptions(env, scope));
        break;
      case "join":
        return null; // joinSource owns table suggestions here
      case "other":
        return null;
      default: {
        const seen = new Set<string>();
        const entries: ScopeTable[] = [
          ...scope.tables,
          ...Object.keys(scope.ctes).map((ref) => ({ ref, alias: null })),
          ...Object.keys(scope.subqueries).map((ref) => ({ ref, alias: null })),
        ];
        for (const t of entries) {
          for (const col of entryColumns(env, scope, t.ref) ?? []) {
            if (seen.has(lc(col.name))) continue;
            seen.add(lc(col.name));
            options.push({ label: col.name, type: "property", detail: `${t.alias ?? last(t.ref)} · ${col.detail}`, boost: 1 });
          }
          if (t.alias) options.push({ label: t.alias, type: "namespace", detail: `alias → ${t.ref}`, boost: -1 });
        }
        options.push(...tableOptions(env, scope));
        for (const r of env.getRoutines?.() ?? [])
          options.push({ label: r.name, type: "function", detail: r.kind });
      }
    }
    return options.length ? { from, options, validFor: /^[\w$]*$/ } : null;
  };
}

function schemaOf(env: CompletionEnv, ref: string) {
  const p = ref.split(".");
  return p.length > 1 ? p[p.length - 2] : env.getSchema();
}

function fksFor(env: CompletionEnv, scope: Scope): CatalogFk[] {
  const schemas = new Set([env.getSchema(), ...scope.tables.map((t) => schemaOf(env, t.ref))]);
  const out: CatalogFk[] = [];
  for (const s of schemas) out.push(...(env.getCatalog(s)?.fks ?? []));
  return out;
}

const sameTable = (env: CompletionEnv, schema: string, table: string, ref: string) =>
  lc(table) === lc(last(ref)) && lc(schema) === lc(schemaOf(env, ref));

/** FK conditions after `JOIN t [a] ON`; FK-related tables first after `JOIN`. */
export function joinSource(env: CompletionEnv): CompletionSource {
  return (c) => {
    const ctx = context(env, c);
    if (!ctx || ctx.qualifier !== null) return null;
    const { scope, word } = ctx;
    if (word.from === word.to && !c.explicit) return null;
    const fks = fksFor(env, scope);

    if (scope.clause === "on" && scope.joinTable) {
      const target = scope.joinTable;
      const name = (t: ScopeTable) => t.alias ?? last(t.ref);
      const options: Completion[] = [];
      for (const e of scope.tables) {
        if (e === target) continue;
        for (const fk of fks) {
          const pair = (cols: string[], a: ScopeTable, refCols: string[], b: ScopeTable) =>
            cols.map((col, i) => `${name(a)}.${col} = ${name(b)}.${refCols[i]}`).join(" AND ");
          if (sameTable(env, fk.schema, fk.table, target.ref) && sameTable(env, fk.refSchema, fk.refTable, e.ref))
            options.push({ label: pair(fk.columns, target, fk.refColumns, e), type: "constant", detail: "FK", boost: 2 });
          else if (sameTable(env, fk.schema, fk.table, e.ref) && sameTable(env, fk.refSchema, fk.refTable, target.ref))
            options.push({ label: pair(fk.columns, e, fk.refColumns, target), type: "constant", detail: "FK", boost: 2 });
        }
      }
      const uniq = [...new Map(options.map((o) => [o.label, o])).values()];
      return uniq.length ? { from: word.from, options: uniq, validFor: /^[\w$.= ]*$/ } : null;
    }

    if (scope.clause === "join") {
      const related = new Map<string, string>();
      for (const t of scope.tables)
        for (const fk of fks) {
          if (sameTable(env, fk.schema, fk.table, t.ref)) related.set(lc(fk.refTable), `FK → ${last(t.ref)}`);
          else if (sameTable(env, fk.refSchema, fk.refTable, t.ref)) related.set(lc(fk.table), `FK → ${last(t.ref)}`);
        }
      const options = tableOptions(env, scope, related);
      return options.length ? { from: word.from, options, validFor: /^[\w$]*$/ } : null;
    }
    return null;
  };
}

export function functionSource(engine: string): CompletionSource {
  const options: Completion[] = functionsFor(engine).map((f) => ({
    label: f.name,
    type: "function",
    detail: "fn",
    info: f.sig,
    apply: `${f.name}(`,
  }));
  return (c) => {
    const w = c.matchBefore(/[A-Za-z_]\w*/);
    if (!w && !c.explicit) return null;
    const from = w ? w.from : c.pos;
    if (from > 0 && c.state.doc.sliceString(from - 1, from) === ".") return null;
    return { from, options, validFor: /^\w*$/ };
  };
}

export function snippetSource(connectionId: string): CompletionSource {
  return (c) => {
    const w = c.matchBefore(/\w+/);
    if (!w) return null;
    if (w.from > 0 && c.state.doc.sliceString(w.from - 1, w.from) === ".") return null;
    const options = triggerSnippets(connectionId).map((s) =>
      snippetCompletion(s.body, { label: s.trigger, type: "text", detail: "snippet", info: s.title }),
    );
    return { from: w.from, options, validFor: /^\w*$/ } satisfies CompletionResult;
  };
}

export function sqlCompletionSources(env: CompletionEnv): CompletionSource[] {
  return [scopeColumnSource(env), joinSource(env), functionSource(env.engine), snippetSource(env.connectionId)];
}

/** Add to the `sql()` extension list once: `sqlCompletionExtension(sqlSupport.language, env)`. */
export function sqlCompletionExtension(language: Language, env: CompletionEnv): Extension {
  return sqlCompletionSources(env).map((autocomplete) => language.data.of({ autocomplete }));
}

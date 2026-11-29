import type { Extension } from "@codemirror/state";
import { StateEffect, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  type Diagnostic,
  forceLinting,
  linter,
  lintGutter,
  setDiagnostics,
} from "@codemirror/lint";
import { statementAt } from "@/lib/sqlStatement";
import { locateSqlError } from "@/lib/sqlErrorPosition";

export const LIVE_CHECK_MAX_CHARS = 20_000;
const CACHE_MAX = 50;
const CHECKABLE = /^(select|with|insert|update|delete|values|replace|merge)\b/i;

/** Strip leading whitespace and comments. */
function stripLeading(sql: string): string {
  let s = sql;
  for (;;) {
    const t = s.replace(/^\s+/, "");
    if (t.startsWith("--")) {
      const nl = t.indexOf("\n");
      s = nl < 0 ? "" : t.slice(nl + 1);
    } else if (t.startsWith("/*")) {
      const end = t.indexOf("*/", 2);
      s = end < 0 ? "" : t.slice(end + 2);
    } else return t;
  }
}

/** Pure skip rules: should this statement text be sent to the server check? */
export function shouldCheck(engine: string, text: string): boolean {
  const e = engine.toLowerCase();
  if (e.startsWith("mssql") || e.includes("sqlserver")) return false;
  if (!text.trim() || text.length > LIVE_CHECK_MAX_CHARS) return false;
  return CHECKABLE.test(stripLeading(text));
}

/** Server message -> diagnostic at doc offsets (fallback: whole statement). */
export function messageToDiagnostic(
  engine: string,
  message: string,
  stmt: { from: number; to: number; text: string },
): Diagnostic {
  const loc = locateSqlError(engine, message, stmt.text);
  const from = loc ? stmt.from + Math.min(loc.from, stmt.text.length) : stmt.from;
  const to = loc ? stmt.from + Math.min(loc.to, stmt.text.length) : stmt.to;
  return {
    from,
    to: Math.max(to, from),
    severity: "error",
    message: loc?.message ?? message,
    source: engine,
  };
}

/** Tiny LRU: text -> message (null = ok). */
export function createCheckCache(max = CACHE_MAX) {
  const m = new Map<string, string | null>();
  return {
    has: (k: string) => m.has(k),
    get(k: string) {
      const v = m.get(k);
      if (v !== undefined || m.has(k)) {
        m.delete(k);
        m.set(k, v ?? null);
      }
      return v ?? null;
    },
    set(k: string, v: string | null) {
      m.delete(k);
      m.set(k, v);
      if (m.size > max) m.delete(m.keys().next().value as string);
    },
  };
}

// ---- Run-error diagnostics -------------------------------------------------

/** Set (replace) run-error diagnostics; empty array clears. Offsets are doc offsets. */
export const setRunDiagnostics = StateEffect.define<Diagnostic[]>();

/** Drop diagnostics touched by a change; shift the rest. Exported for tests. */
export function mapRunDiagnostics(
  ds: readonly Diagnostic[],
  changes: import("@codemirror/state").ChangeDesc,
): Diagnostic[] {
  if (changes.empty) return ds as Diagnostic[];
  const out: Diagnostic[] = [];
  for (const d of ds) {
    let touched = false;
    changes.iterChangedRanges((fromA, toA) => {
      // touching the range (insert inside, replace overlap, edge-adjacent edits count)
      if (fromA <= d.to && toA >= d.from) touched = true;
    });
    if (!touched) {
      out.push({
        ...d,
        from: changes.mapPos(d.from, 1),
        to: changes.mapPos(d.to, -1),
      });
    }
  }
  return out;
}

export const runDiagnosticsField = StateField.define<Diagnostic[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setRunDiagnostics)) value = e.value;
    return tr.docChanged && value.length
      ? mapRunDiagnostics(value, tr.changes)
      : value;
  },
});

/** Pushes the field's diagnostics to the lint layer whenever they change. */
export const runDiagnosticsExtension: Extension = [
  runDiagnosticsField,
  EditorView.updateListener.of((u) => {
    const before = u.startState.field(runDiagnosticsField);
    const after = u.state.field(runDiagnosticsField);
    if (before === after) return;
    // dispatch outside the update cycle
    queueMicrotask(() => {
      u.view.dispatch(setDiagnostics(u.view.state, after));
      if (!after.length) forceLinting(u.view);
    });
  }),
];

// ---- Live check ------------------------------------------------------------

export function liveCheckExtension(opts: {
  engine: string;
  enabled: () => boolean;
  check: (sql: string) => Promise<string | null>;
}): Extension {
  const cache = createCheckCache();
  const source = async (view: EditorView): Promise<Diagnostic[]> => {
    if (!opts.enabled()) return [];
    const { state } = view;
    const sel = state.selection.main;
    const doc = state.doc.toString();
    if (doc.length > LIVE_CHECK_MAX_CHARS * 5) return [];
    const stmt = statementAt(doc, sel.from, sel.to, sel.head, opts.engine);
    if (!shouldCheck(opts.engine, stmt.text)) return [];
    let msg: string | null;
    if (cache.has(stmt.text)) msg = cache.get(stmt.text);
    else {
      try {
        msg = await opts.check(stmt.text);
      } catch {
        return []; // transport failure: show nothing
      }
      cache.set(stmt.text, msg);
    }
    return msg ? [messageToDiagnostic(opts.engine, msg, stmt)] : [];
  };
  return [linter(source, { delay: 800 }), lintGutter()];
}

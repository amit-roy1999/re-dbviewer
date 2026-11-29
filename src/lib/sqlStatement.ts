export type StatementRange = { from: number; to: number; text: string }; // doc offsets of trimmed text, trailing ';' excluded

const isIdent = (c: string | undefined) => !!c && /[A-Za-z0-9_$]/.test(c);

/**
 * Scan `sql` and return raw [start, end) segments split on `;` outside
 * strings, quoted identifiers, comments and (per engine) dollar quotes,
 * backticks / `#` comments (mysql) and `[...]` (mssql).
 */
function segments(sql: string, engine?: string): [number, number][] {
  const e = (engine ?? "").toLowerCase();
  const pg = e.startsWith("postgres");
  const my = e.startsWith("mysql") || e.startsWith("maria");
  const ms = e.startsWith("mssql") || e.includes("sqlserver");
  const out: [number, number][] = [];
  let start = 0;
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const nl = sql.indexOf("\n", i);
      i = nl < 0 ? n : nl + 1;
    } else if (my && c === "#") {
      const nl = sql.indexOf("\n", i);
      i = nl < 0 ? n : nl + 1;
    } else if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "*" && sql[i + 1] === "/") {
          depth--;
          i += 2;
        } else if (pg && sql[i] === "/" && sql[i + 1] === "*") {
          depth++;
          i += 2;
        } else i++;
      }
    } else if (c === "'" || c === '"' || c === "`") {
      // doubled quote = escape; backslash escape for mysql strings
      i++;
      while (i < n) {
        if (my && sql[i] === "\\" && c !== "`") i += 2;
        else if (sql[i] === c) {
          if (sql[i + 1] === c) i += 2;
          else {
            i++;
            break;
          }
        } else i++;
      }
    } else if (ms && c === "[") {
      i++;
      while (i < n) {
        if (sql[i] === "]") {
          if (sql[i + 1] === "]") i += 2;
          else {
            i++;
            break;
          }
        } else i++;
      }
    } else if (pg && c === "$" && !isIdent(sql[i - 1])) {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
      if (m) {
        const close = sql.indexOf(m[0], i + m[0].length);
        i = close < 0 ? n : close + m[0].length;
      } else i++;
    } else if (c === ";") {
      out.push([start, i]);
      i++;
      start = i;
    } else i++;
  }
  out.push([start, n]);
  return out;
}

function trimmedRange(
  full: string,
  s: number,
  e: number,
): StatementRange | null {
  const raw = full.slice(s, e);
  const text = raw.trim();
  if (!text) return null;
  const from = s + raw.indexOf(text);
  return { from, to: from + text.length, text };
}

export function statementRanges(
  full: string,
  engine?: string,
): StatementRange[] {
  const out: StatementRange[] = [];
  for (const [s, e] of segments(full, engine)) {
    const r = trimmedRange(full, s, e);
    if (r) out.push(r);
  }
  return out;
}

/**
 * Range to run: non-empty selection (trailing ';' stripped), else the
 * statement containing the cursor (or the next one / last one).
 */
export function statementAt(
  full: string,
  selFrom: number,
  selTo: number,
  cursor: number,
  engine?: string,
): StatementRange {
  const a = Math.min(selFrom, selTo);
  const b = Math.max(selFrom, selTo);
  if (full.slice(a, b).trim()) {
    const stripped = full.slice(a, b).replace(/[;\s]+$/, "");
    const r = trimmedRange(full, a, a + stripped.length);
    if (r) return r;
  }
  const ranges = statementRanges(full, engine);
  if (ranges.length === 0) return { from: 0, to: 0, text: "" };
  for (const r of ranges) {
    if (cursor >= r.from && cursor <= r.to + 1) return r;
    if (cursor < r.from) return r;
  }
  return ranges[ranges.length - 1];
}

/** Split SQL into statements on `;` outside quotes/comments. */
export function splitStatements(sql: string, engine?: string): string[] {
  return statementRanges(sql, engine).map((r) => r.text);
}

/**
 * SQL to run: selection if non-empty, else statement containing cursor.
 * `cursor` is a document offset; `selection` is selected text.
 */
export function sqlToExecute(
  full: string,
  selection: string,
  cursor: number,
): string {
  const sel = selection.trim();
  if (sel) return sel.replace(/;+\s*$/, "");
  return statementAt(full, cursor, cursor, cursor).text;
}

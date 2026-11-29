import { formatCellDisplay } from "@/lib/cellFormat";
import { quoteIdent, sqlLiteral } from "@/lib/dbApi";

export type CopyQuote = "none" | "single" | "double" | "backtick";

export type CopyOptions = {
  separator: string;
  quote: CopyQuote;
  prefix: string;
  suffix: string;
  unique: boolean;
  skipNull: boolean;
  skipEmpty: boolean;
  trim: boolean;
  /** true = JSON values; "objects" = `[{"<column>": v}]`. Ignores quote. */
  json?: boolean | "objects";
  /** Text for NULL in non-JSON modes (default `NULL`). */
  nullText?: string;
};

export type CopyPreset = Pick<CopyOptions, "separator" | "quote" | "prefix" | "suffix" | "json" | "nullText"> & {
  id: string;
  label: string;
};

export const COPY_PRESETS: CopyPreset[] = [
  { id: "json-array", label: "JSON array", separator: ", ", quote: "none", prefix: "[", suffix: "]", json: true },
  { id: "js-array", label: "JS/TS array", separator: ", ", quote: "single", prefix: "[", suffix: "]", nullText: "null" },
  { id: "sql-list", label: "SQL list", separator: ", ", quote: "single", prefix: "(", suffix: ")" },
  { id: "comma", label: "Comma separated", separator: ", ", quote: "none", prefix: "", suffix: "" },
  { id: "quoted-comma", label: "Quoted comma separated", separator: ", ", quote: "single", prefix: "", suffix: "" },
  { id: "lines", label: "One per line", separator: "\\n", quote: "none", prefix: "", suffix: "" },
  { id: "tab", label: "Tab separated", separator: "\\t", quote: "none", prefix: "", suffix: "" },
  { id: "json-objects", label: "JSON objects", separator: ", ", quote: "none", prefix: "[", suffix: "]", json: "objects" },
];

export const DEFAULT_COPY_OPTIONS: CopyOptions = {
  separator: ", ",
  quote: "none",
  prefix: "[",
  suffix: "]",
  unique: false,
  skipNull: false,
  skipEmpty: false,
  trim: false,
  json: true,
};

const QUOTE_CHAR: Record<CopyQuote, string> = { none: "", single: "'", double: '"', backtick: "`" };

const unescapeSep = (s: string) =>
  s.replace(/\\([ntr\\])/g, (_, c: string) => ({ n: "\n", t: "\t", r: "\r", "\\": "\\" })[c] as string);

const isNil = (v: unknown) => v === null || v === undefined;

type FilterOpts = Pick<CopyOptions, "unique" | "skipNull" | "skipEmpty" | "trim">;

/** Applies the Trim / Skip NULL / Skip empty / Unique options (in that order). */
export function applyValueFilters(values: unknown[], opts: FilterOpts): unknown[] {
  let items = values.map((v) => (opts.trim && typeof v === "string" ? v.trim() : v));
  if (opts.skipNull) items = items.filter((v) => !isNil(v));
  if (opts.skipEmpty) items = items.filter((v) => v !== "");
  if (opts.unique) {
    const seen = new Set<string>();
    items = items.filter((v) => {
      const k = isNil(v) ? "\0null" : formatCellDisplay(v);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  return items;
}

export function formatValues(values: unknown[], opts: CopyOptions, column = "value"): string {
  const items = applyValueFilters(values, opts);
  const sep = unescapeSep(opts.separator);
  const q = QUOTE_CHAR[opts.quote];
  const parts = items.map((v) => {
    if (opts.json === "objects") return JSON.stringify({ [column]: isNil(v) ? null : v });
    if (opts.json) return JSON.stringify(isNil(v) ? null : v) ?? "null";
    if (isNil(v)) return opts.nullText ?? "NULL";
    const text = formatCellDisplay(v);
    if (!q || typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return text;
    return q + text.split(q).join(q + q) + q;
  });
  return opts.prefix + parts.join(sep) + opts.suffix;
}

/** `col IN (…)` (with NULL handling) for SQL engines, or null when there are no values. */
export function buildInClause(column: string, values: unknown[], engine: string): string | null {
  const seen = new Set<string>();
  const lits: string[] = [];
  let hasNull = false;
  for (const v of values) {
    if (isNil(v)) {
      hasNull = true;
      continue;
    }
    const k = `${typeof v}:${formatCellDisplay(v)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    lits.push(sqlLiteral(v, engine));
  }
  const col = quoteIdent(engine, column);
  if (!lits.length) return hasNull ? `${col} IS NULL` : null;
  const inList = `${col} IN (${lits.join(", ")})`;
  return hasNull ? `(${inList} OR ${col} IS NULL)` : inList;
}

/** Max values fetched when copying/exporting a whole column from the table. */
export const COLUMN_VALUES_LIMIT = 100000;

const csvField = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** One-column CSV: header = column name, one value per line, RFC-4180 quoting, LF line endings, NULL -> empty. */
export function valuesToCsv(column: string, values: unknown[]): string {
  return [column, ...values.map((v) => (isNil(v) ? "" : formatCellDisplay(v)))].map(csvField).join("\n");
}

/** Default file extension for the "text file" export of a copy preset. */
export function extForPreset(presetId: string): string {
  if (presetId === "json-array" || presetId === "json-objects") return "json";
  if (presetId === "sql-list") return "sql";
  if (presetId === "comma" || presetId === "quoted-comma") return "csv";
  if (presetId === "tab") return "tsv";
  return "txt";
}

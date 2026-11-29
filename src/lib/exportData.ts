import type { QueryResult } from "@/types";
import { formatCellDisplay } from "@/lib/cellFormat";
import { quoteIdent, sqlLiteral } from "@/lib/dbApi";
import { resultToHtml, resultToMarkdown, resultToXml } from "@/lib/resultExport";

export type ExportFormatId =
  | "csv"
  | "tsv"
  | "json"
  | "jsonl"
  | "markdown"
  | "html"
  | "xml"
  | "xlsx"
  | "inserts"
  | "sqldump";

export const EXPORT_DATA_FORMATS: { id: ExportFormatId; label: string; ext: string }[] = [
  { id: "csv", label: "CSV", ext: "csv" },
  { id: "tsv", label: "TSV", ext: "tsv" },
  { id: "xlsx", label: "Excel (.xlsx)", ext: "xlsx" },
  { id: "json", label: "JSON", ext: "json" },
  { id: "jsonl", label: "JSON Lines (.jsonl)", ext: "jsonl" },
  { id: "markdown", label: "Markdown", ext: "md" },
  { id: "html", label: "HTML table", ext: "html" },
  { id: "xml", label: "XML", ext: "xml" },
  { id: "inserts", label: "SQL INSERTs (.sql)", ext: "sql" },
  { id: "sqldump", label: "SQL dump (CREATE TABLE + INSERT) (.sql)", ext: "sql" },
];

export const ROW_LIMITS = [1000, 10000, 100000, 1000000];
export const DEFAULT_ROW_LIMIT = 100000;

export function extForFormat(id: ExportFormatId): string {
  return EXPORT_DATA_FORMATS.find((f) => f.id === id)?.ext ?? "txt";
}

export type ExportOptions = {
  csv: { delimiter: string; quote: string; header: boolean; nullText: string; lineEnding: "lf" | "crlf" };
  json: { layout: "objects" | "arrays"; pretty: boolean };
  inserts: { table: string; rowsPerInsert: number };
  xlsx: { sheetName: string };
};

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  csv: { delimiter: ",", quote: '"', header: true, nullText: "", lineEnding: "lf" },
  json: { layout: "objects", pretty: true },
  inserts: { table: "table_name", rowsPerInsert: 1 },
  xlsx: { sheetName: "Sheet1" },
};

export function selectColumns(result: QueryResult, names: string[]): QueryResult {
  const idx = names.map((n) => result.columns.indexOf(n)).filter((i) => i >= 0);
  return {
    ...result,
    columns: idx.map((i) => result.columns[i]),
    rows: result.rows.map((r) => idx.map((i) => r[i])),
  };
}

const isNil = (v: unknown) => v === null || v === undefined;

function toCsv(result: QueryResult, o: ExportOptions["csv"]): string {
  const q = o.quote;
  const d = o.delimiter || ",";
  const field = (s: string) => {
    const need = s.includes(d) || (q !== "" && s.includes(q)) || /[\r\n]/.test(s);
    if (!need || !q) return s;
    return q + s.split(q).join(q + q) + q;
  };
  const cell = (v: unknown) => (isNil(v) ? o.nullText : field(formatCellDisplay(v)));
  const lines = result.rows.map((r) => result.columns.map((_, i) => cell(r[i])).join(d));
  if (o.header) lines.unshift(result.columns.map((c) => field(c)).join(d));
  return lines.join(o.lineEnding === "crlf" ? "\r\n" : "\n");
}

const rowObjects = (result: QueryResult) =>
  result.rows.map((row) => {
    const o: Record<string, unknown> = {};
    result.columns.forEach((c, i) => {
      o[c] = row[i] ?? null;
    });
    return o;
  });

function toInserts(result: QueryResult, o: ExportOptions["inserts"], engine: string): string {
  if (!result.columns.length || !result.rows.length) return "";
  const t = quoteIdent(engine, o.table || "table_name");
  const cols = result.columns.map((c) => quoteIdent(engine, c)).join(", ");
  const per = Math.max(1, o.rowsPerInsert | 0);
  const tuples = result.rows.map(
    (r) => `(${result.columns.map((_, i) => sqlLiteral(r[i], engine)).join(", ")})`,
  );
  const out: string[] = [];
  for (let i = 0; i < tuples.length; i += per) {
    out.push(`INSERT INTO ${t} (${cols}) VALUES ${tuples.slice(i, i + per).join(", ")};`);
  }
  return out.join("\n");
}

/** Text formats only; throws for xlsx / sqldump. */
export function buildExportText(
  fmt: ExportFormatId,
  result: QueryResult,
  opts: ExportOptions,
  ctx: { engine: string },
): string {
  switch (fmt) {
    case "csv":
      return toCsv(result, opts.csv);
    case "tsv":
      return toCsv(result, { ...opts.csv, delimiter: "\t" });
    case "json": {
      const data =
        opts.json.layout === "arrays"
          ? [result.columns, ...result.rows.map((r) => result.columns.map((_, i) => r[i] ?? null))]
          : rowObjects(result);
      return JSON.stringify(data, null, opts.json.pretty ? 2 : undefined);
    }
    case "jsonl":
      return rowObjects(result)
        .map((o) => JSON.stringify(o))
        .join("\n");
    case "markdown":
      return resultToMarkdown(result);
    case "html":
      return resultToHtml(result);
    case "xml":
      return resultToXml(result);
    case "inserts":
      return toInserts(result, opts.inserts, ctx.engine);
    default:
      throw new Error(`${fmt} is not a text export`);
  }
}

export async function buildExportBytes(result: QueryResult, opts: ExportOptions): Promise<ArrayBuffer> {
  const { resultToXlsxBuffer } = await import("@/lib/excelExport");
  return resultToXlsxBuffer(result, opts.xlsx.sheetName || "Sheet1");
}

/** Replaces comments with a space and the contents of quoted strings/identifiers with blanks. */
function mask(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const n = sql[i + 1];
    if (c === "-" && n === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      out += " ";
    } else if (c === "/" && n === "*") {
      const e = sql.indexOf("*/", i + 2);
      i = e < 0 ? sql.length : e + 2;
      out += " ";
    } else if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      i++;
      while (i < sql.length) {
        if (sql[i] === close) {
          if (sql[i + 1] === close && c !== "[") {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      i++;
      out += `${c}${close}`;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const FORBIDDEN =
  /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|merge|attach|detach|pragma|call|exec|execute|into|outfile|dumpfile)\b/i;

export function isReadOnlySelect(sql: string): { ok: true } | { ok: false; reason: string } {
  const m = mask(sql).trim();
  if (!m) return { ok: false, reason: "Query is empty." };
  const body = m.replace(/[\s;]+$/, "");
  if (body.includes(";")) return { ok: false, reason: "Only a single statement is allowed." };
  if (!/^\(*\s*(select|with|values)\b/i.test(body)) {
    return { ok: false, reason: "Only SELECT queries can be exported." };
  }
  const bad = FORBIDDEN.exec(body);
  if (bad) return { ok: false, reason: `Read-only queries only: "${bad[1].toUpperCase()}" is not allowed.` };
  return { ok: true };
}

export function stripTrailingSemicolon(sql: string): string {
  return sql.replace(/[\s;]+$/, "");
}

/**
 * Cap a custom query at maxRows (+1 so the caller can detect truncation).
 * ponytail: mssql returns raw SQL (no subquery wrapper because ORDER BY needs TOP/OFFSET); caller truncates client-side.
 */
export function capSql(engine: string, sql: string, maxRows: number): { sql: string; clientTruncate: boolean } {
  const s = stripTrailingSemicolon(sql);
  if (engine === "mssql") return { sql: s, clientTruncate: true };
  return { sql: `SELECT * FROM (${s}\n) AS _export LIMIT ${maxRows + 1}`, clientTruncate: false };
}

/** Preview wrapper. mssql: `SELECT TOP n * FROM (…)` fails if the inner query has ORDER BY without TOP/OFFSET; the DB error is shown. */
export function previewSql(engine: string, sql: string, n = 20): string {
  const s = stripTrailingSemicolon(sql);
  if (engine === "mssql") return `SELECT TOP ${n} * FROM (${s}\n) AS _export`;
  return `SELECT * FROM (${s}\n) AS _export LIMIT ${n}`;
}

export const PAGE_SIZE = 20000;

/** Split `total` rows into `{offset, limit}` pages of at most `pageSize`. */
export function planPages(total: number, pageSize: number): { offset: number; limit: number }[] {
  const out: { offset: number; limit: number }[] = [];
  for (let offset = 0; offset < total; offset += pageSize) out.push({ offset, limit: Math.min(pageSize, total - offset) });
  return out;
}

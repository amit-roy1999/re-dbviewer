import { listSheets, queryResultFromXlsx } from "@/lib/excelExport";

export { listSheets };

export type ImportFormat = "csv" | "tsv" | "json" | "ndjson" | "xlsx";
export type ParseOptions = {
  format: ImportFormat;
  encoding: string; // TextDecoder label: utf-8 | utf-16le | windows-1252 | iso-8859-1 | shift_jis …
  delimiter: string;
  quote: '"' | "'" | "";
  header: boolean;
  sheet?: string;
};
export type ParsedTable = { columns: string[]; rows: (string | null)[][]; warnings: string[] };

/** Hard cap on data rows held in memory (the file itself is capped at 50 MB by the backend). */
export const MAX_IMPORT_ROWS = 1_000_000;
const MAX_WARNINGS = 100;
const CHUNK_ROWS = 5000;
const NUMERIC = /^-?\d+(\.\d+)?$/;

export function guessFormat(path: string): ImportFormat {
  const ext = path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (ext === "tsv" || ext === "tab") return "tsv";
  if (ext === "json") return "json";
  if (ext === "ndjson" || ext === "jsonl") return "ndjson";
  if (ext === "xlsx" || ext === "xls" || ext === "xlsm") return "xlsx";
  return "csv"; // csv, txt, unknown
}

export function decodeBytes(
  buf: ArrayBuffer,
  encoding: string,
): { text: string; bomEncoding?: string; lossy: boolean } {
  let bytes = new Uint8Array(buf);
  let enc = encoding || "utf-8";
  let bomEncoding: string | undefined;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    bomEncoding = "utf-8";
    bytes = bytes.subarray(3);
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    bomEncoding = "utf-16le";
    bytes = bytes.subarray(2);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    bomEncoding = "utf-16be";
    bytes = bytes.subarray(2);
  }
  if (bomEncoding) enc = bomEncoding;
  try {
    return { text: new TextDecoder(enc, { fatal: true }).decode(bytes), bomEncoding, lossy: false };
  } catch (e) {
    if (e instanceof RangeError) throw e; // unknown encoding label
    return { text: new TextDecoder(enc).decode(bytes), bomEncoding, lossy: true };
  }
}

type Rec = { fields: string[]; line: number; pos: number };

/** Quote-aware record scanner: doubled quotes, embedded newlines, CRLF/LF/CR, blank lines skipped. */
function* records(text: string, d: string, q: string): Generator<Rec> {
  const n = text.length;
  let i = 0;
  let line = 1;
  while (i < n) {
    const startLine = line;
    const row: string[] = [];
    let f = "";
    let quoted = false;
    for (;;) {
      if (i >= n) {
        row.push(f);
        break;
      }
      const c = text[i];
      if (q && c === q && f === "" && !quoted) {
        quoted = true;
        i++;
        while (i < n) {
          const ch = text[i];
          if (ch === q) {
            if (text[i + 1] === q) {
              f += q;
              i += 2;
              continue;
            }
            i++;
            break;
          }
          if (ch === "\n") line++;
          f += ch;
          i++;
        }
        continue;
      }
      if (c === d) {
        row.push(f);
        f = "";
        quoted = false;
        i++;
        continue;
      }
      if (c === "\r" || c === "\n") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        i++;
        line++;
        row.push(f);
        break;
      }
      f += c;
      i++;
    }
    if (row.length === 1 && row[0] === "" && !quoted) continue; // blank line
    yield { fields: row, line: startLine, pos: i };
  }
}

function isNumeric(s: string) {
  return NUMERIC.test(s.trim());
}

export function sniffDelimited(sample: string): {
  delimiter: string;
  quote: '"' | "'" | "";
  header: boolean;
} {
  sample = sample.slice(0, 64 * 1024);
  if (sample.charCodeAt(0) === 0xfeff) sample = sample.slice(1);
  const quote: '"' | "'" | "" = '"';
  // Per-line delimiter counts outside quotes, first 20 lines.
  const candidates = [",", ";", "\t", "|"];
  const counts: Record<string, number[]> = Object.fromEntries(candidates.map((c) => [c, []]));
  let lines = 0;
  let inQ = false;
  let cur: Record<string, number> = Object.fromEntries(candidates.map((c) => [c, 0]));
  for (let i = 0; i < sample.length && lines < 20; i++) {
    const c = sample[i];
    if (c === quote) inQ = !inQ;
    else if (!inQ && (c === "\n" || c === "\r")) {
      if (c === "\r" && sample[i + 1] === "\n") i++;
      for (const k of candidates) counts[k].push(cur[k]);
      cur = Object.fromEntries(candidates.map((k) => [k, 0]));
      lines++;
    } else if (!inQ && c in cur) cur[c]++;
  }
  if (lines < 20 && sample.length && !/[\r\n]$/.test(sample)) {
    for (const k of candidates) counts[k].push(cur[k]); // unterminated last line
  }
  let delimiter = ",";
  let best = 0;
  for (const k of candidates) {
    const tally = new Map<number, number>();
    for (const c of counts[k]) if (c > 0) tally.set(c, (tally.get(c) ?? 0) + 1);
    const top = Math.max(0, ...tally.values());
    if (top > best) {
      best = top;
      delimiter = k;
    }
  }
  // Header guess: first row non-numeric, non-empty, unique; some later row numeric where first is text.
  const rows: string[][] = [];
  for (const r of records(sample, delimiter, quote)) {
    rows.push(r.fields);
    if (rows.length >= 20) break;
  }
  let header = false;
  if (rows.length > 1) {
    const first = rows[0];
    const ok =
      first.every((v) => v.trim() !== "" && !isNumeric(v)) && new Set(first).size === first.length;
    header = ok && rows.slice(1).some((r) => first.some((_, j) => j < r.length && isNumeric(r[j])));
  }
  return { delimiter, quote, header };
}

function abortError() {
  const e = new Error("Import cancelled");
  e.name = "AbortError";
  return e;
}

const tick = () => new Promise<void>((r) => setTimeout(r));

function pushWarning(w: string[], msg: string) {
  if (w.length < MAX_WARNINGS) w.push(msg);
  else if (w.length === MAX_WARNINGS) w.push("More warnings omitted");
}

function uniqueHeaders(names: string[], warnings: string[]): string[] {
  const used = new Set<string>();
  const out = names.map((raw, i) => {
    let name = raw.trim();
    if (!name) {
      name = `column_${i + 1}`;
      pushWarning(warnings, `Empty header name in column ${i + 1}, using ${name}`);
    }
    return name;
  });
  const result: string[] = [];
  for (const name of out) {
    let cand = name;
    for (let k = 2; used.has(cand); k++) cand = `${name}_${k}`;
    if (cand !== name) pushWarning(warnings, `Duplicate header name "${name}", renamed to ${cand}`);
    used.add(cand);
    result.push(cand);
  }
  return result;
}

function cell(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function objectsToTable(objs: unknown[], lineOf: (i: number) => string, warnings: string[]): ParsedTable {
  const columns: string[] = [];
  const seen = new Set<string>();
  objs.forEach((o, i) => {
    if (o === null || typeof o !== "object" || Array.isArray(o)) {
      throw new Error(`${lineOf(i)} is not an object`);
    }
    for (const k of Object.keys(o)) if (!seen.has(k)) (seen.add(k), columns.push(k));
  });
  const rows = objs.map((o) => columns.map((c) => cell((o as Record<string, unknown>)[c])));
  return { columns, rows, warnings };
}

export async function parseFile(
  buf: ArrayBuffer,
  o: ParseOptions,
  onProgress?: (frac: number) => void,
  signal?: AbortSignal,
): Promise<ParsedTable> {
  if (signal?.aborted) throw abortError();
  const warnings: string[] = [];

  if (o.format === "xlsx") {
    const res = queryResultFromXlsx(buf, o.sheet);
    let columns = res.columns.map(String);
    let rows = res.rows.map((r) => r.map(cell));
    if (!o.header) {
      rows = [columns, ...rows]; // ponytail: original header text kept as row 1; blank header cells stay as text
      columns = columns.map((_, i) => `column_${i + 1}`);
    } else {
      columns = uniqueHeaders(columns, warnings);
    }
    if (rows.length > MAX_IMPORT_ROWS) throw new Error(`Too many rows (limit ${MAX_IMPORT_ROWS.toLocaleString()})`);
    onProgress?.(1);
    return { columns, rows, warnings };
  }

  const { text } = decodeBytes(buf, o.encoding);

  if (o.format === "json") {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!Array.isArray(data)) throw new Error("JSON must be an array of objects");
    if (data.length > MAX_IMPORT_ROWS) throw new Error(`Too many rows (limit ${MAX_IMPORT_ROWS.toLocaleString()})`);
    const t = objectsToTable(data, (i) => `Item ${i + 1}`, warnings);
    onProgress?.(1);
    return t;
  }

  if (o.format === "ndjson") {
    const objs: unknown[] = [];
    const lineNos: number[] = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (i % CHUNK_ROWS === 0) {
        if (signal?.aborted) throw abortError();
        if (i) {
          onProgress?.(i / lines.length);
          await tick();
        }
      }
      if (!lines[i].trim()) continue;
      try {
        objs.push(JSON.parse(lines[i]));
      } catch (e) {
        throw new Error(`Invalid JSON on line ${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
      }
      lineNos.push(i + 1);
      if (objs.length > MAX_IMPORT_ROWS) throw new Error(`Too many rows (limit ${MAX_IMPORT_ROWS.toLocaleString()})`);
    }
    const t = objectsToTable(objs, (i) => `Line ${lineNos[i]}`, warnings);
    onProgress?.(1);
    return t;
  }

  // csv / tsv
  const delimiter = o.delimiter || (o.format === "tsv" ? "\t" : ",");
  const all: Rec[] = [];
  let n = 0;
  for (const rec of records(text, delimiter, o.quote)) {
    all.push(rec);
    if (all.length > MAX_IMPORT_ROWS + 1) throw new Error(`Too many rows (limit ${MAX_IMPORT_ROWS.toLocaleString()})`);
    if (++n % CHUNK_ROWS === 0) {
      onProgress?.(rec.pos / Math.max(text.length, 1));
      await tick();
      if (signal?.aborted) throw abortError();
    }
  }
  if (signal?.aborted) throw abortError();
  if (!all.length) {
    onProgress?.(1);
    return { columns: [], rows: [], warnings };
  }
  let columns: string[];
  let body: Rec[];
  if (o.header) {
    columns = uniqueHeaders(all[0].fields, warnings);
    body = all.slice(1);
  } else {
    columns = all[0].fields.map((_, i) => `column_${i + 1}`);
    body = all;
  }
  const w = columns.length;
  const rows = body.map(({ fields, line }) => {
    if (fields.length !== w) {
      pushWarning(
        warnings,
        `Line ${line}: expected ${w} fields, found ${fields.length} (${fields.length < w ? "padded" : "truncated"})`,
      );
      return fields.length < w
        ? [...fields, ...Array<string>(w - fields.length).fill("")]
        : fields.slice(0, w);
    }
    return fields;
  });
  onProgress?.(1);
  return { columns, rows, warnings };
}

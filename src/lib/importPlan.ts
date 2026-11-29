import type { ColumnInfo } from "@/types";
import { quoteIdent, sqlLiteral } from "@/lib/dbApi";
import { buildCreateTableSql, type EditableColumn } from "@/lib/tableDdl";

export type ConflictMode = "insert" | "skip" | "upsert";
export type TxMode = "all" | "batch"; // all-or-nothing | commit each batch, skip bad rows
export type ColumnMap = { source: string; target: string | null; newType?: string }; // target null = skip
export type ImportOptions = {
  emptyAsNull: boolean;
  trim: boolean;
  nullTokens: boolean; // "NULL" and \N -> null
  conflict: ConflictMode;
  keyColumns: string[];
  tx: TxMode;
  truncateFirst: boolean;
  batchSize: number; // default 500
};
export type InferredType =
  | "integer"
  | "bigint"
  | "decimal"
  | "float"
  | "boolean"
  | "date"
  | "datetime"
  | "text";
export type Inferred = {
  kind: InferredType;
  maxLen: number;
  precision?: number;
  scale?: number;
};
export type RowIssue = { row: number; column?: string; message: string }; // row = 1-based source data row

export const MSSQL_MAX_VALUES_ROWS = 1000;

const SAMPLE = 10000;
const BOOL_WORDS = new Set(["true", "false", "yes", "no", "t", "f"]);
const RE_INT = /^-?\d+$/;
const RE_DEC = /^-?\d+\.\d+$/;
const RE_EXP = /^-?\d+(\.\d+)?[eE][+-]?\d+$/;
const RE_NUM = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_DATETIME =
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

export function inferColumnType(values: (string | null)[]): Inferred {
  const vs: string[] = [];
  for (const v of values) {
    if (v === null || v === "") continue;
    vs.push(v);
    if (vs.length >= SAMPLE) break;
  }
  const maxLen = vs.reduce((m, v) => Math.max(m, v.length), 0);
  const text: Inferred = { kind: "text", maxLen };
  if (!vs.length) return text;
  const all = (re: RegExp) => vs.every((v) => re.test(v));

  if (vs.every((v) => BOOL_WORDS.has(v.toLowerCase()))) return { kind: "boolean", maxLen };
  if (all(RE_DATE)) return { kind: "date", maxLen };
  if (all(RE_DATETIME)) return { kind: "datetime", maxLen };

  // leading zeros ("007", "01.5") are identifiers, not numbers
  if (vs.some((v) => /^-?0\d/.test(v))) return text;
  if (all(RE_INT)) {
    if (vs.some((v) => v.replace("-", "").length > 18)) return text;
    const fits32 = vs.every((v) => Math.abs(Number(v)) <= 2147483647);
    return { kind: fits32 ? "integer" : "bigint", maxLen };
  }
  if (vs.every((v) => RE_INT.test(v) || RE_DEC.test(v))) {
    let intDigits = 1;
    let scale = 0;
    for (const v of vs) {
      const [i, f = ""] = v.replace("-", "").split(".");
      intDigits = Math.max(intDigits, i.length);
      scale = Math.max(scale, f.length);
    }
    const precision = intDigits + scale;
    if (precision > 38) return text;
    return { kind: "decimal", maxLen, precision, scale };
  }
  if (vs.every((v) => RE_NUM.test(v)) && vs.some((v) => RE_EXP.test(v)))
    return { kind: "float", maxLen };
  return text;
}

export function sqlTypeFor(engine: string, t: Inferred): string {
  const my = engine === "mysql" || engine === "mariadb";
  const pg = engine === "postgres";
  const ms = engine === "mssql";
  switch (t.kind) {
    case "integer":
      return engine === "sqlite" ? "INTEGER" : my || ms ? "INT" : "INTEGER";
    case "bigint":
      return engine === "sqlite" ? "INTEGER" : "BIGINT";
    case "decimal": {
      if (engine === "sqlite") return "NUMERIC";
      const p = t.precision ?? 18;
      const s = t.scale ?? 0;
      return `${pg ? "NUMERIC" : "DECIMAL"}(${p},${s})`;
    }
    case "float":
      return engine === "sqlite" ? "REAL" : pg ? "DOUBLE PRECISION" : my ? "DOUBLE" : "FLOAT";
    case "boolean":
      return pg ? "BOOLEAN" : my ? "TINYINT(1)" : ms ? "BIT" : "INTEGER";
    case "date":
      return engine === "sqlite" ? "TEXT" : "DATE";
    case "datetime":
      return engine === "sqlite" ? "TEXT" : pg ? "TIMESTAMP" : my ? "DATETIME" : "DATETIME2";
    default: {
      if (engine === "sqlite") return "TEXT";
      const short = t.maxLen <= 255;
      if (pg) return short ? "VARCHAR(255)" : "TEXT";
      if (my) return short ? "VARCHAR(255)" : "LONGTEXT";
      return short ? "NVARCHAR(255)" : "NVARCHAR(MAX)";
    }
  }
}

const norm = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** One entry per source column. Exact case-insensitive match first, then snake/space-normalised. Each target used once. */
export function autoMap(sourceCols: string[], targetCols: ColumnInfo[]): ColumnMap[] {
  const used = new Set<string>();
  const find = (s: string): string | null => {
    const lower = s.toLowerCase();
    let hit = targetCols.find((t) => !used.has(t.name) && t.name.toLowerCase() === lower);
    if (!hit) {
      const n = norm(s);
      hit = targetCols.find((t) => !used.has(t.name) && n !== "" && norm(t.name) === n);
    }
    return hit ? hit.name : null;
  };
  // exact matches claim their targets before fuzzy ones
  const out: ColumnMap[] = sourceCols.map((source) => ({ source, target: null }));
  sourceCols.forEach((s, i) => {
    const hit = targetCols.find(
      (t) => !used.has(t.name) && t.name.toLowerCase() === s.toLowerCase(),
    );
    if (hit) {
      used.add(hit.name);
      out[i].target = hit.name;
    }
  });
  sourceCols.forEach((s, i) => {
    if (out[i].target) return;
    const t = find(s);
    if (t) {
      used.add(t);
      out[i].target = t;
    }
  });
  return out;
}

export function normalizeValue(v: string | null, o: ImportOptions): string | null {
  if (v === null) return null;
  const s = o.trim ? v.trim() : v;
  if (o.nullTokens && (s === "NULL" || s === "\\N")) return null;
  if (o.emptyAsNull && s === "") return null;
  return s;
}

// ---- target type helpers ----
const findCol = (target: ColumnInfo[] | null, name: string) => {
  const l = name.toLowerCase();
  return target?.find((c) => c.name.toLowerCase() === l);
};
const NUM_TYPE =
  /^(tinyint|smallint|mediumint|bigint|int\d*|integer|serial|bigserial|smallserial|numeric|decimal|float\d*|double|real|money|smallmoney|number)\b/;
const INT_TYPE = /^(tinyint|smallint|mediumint|bigint|int\d*|integer|serial|bigserial|smallserial)\b/;
const isBoolish = (dt: string) => /^(tinyint\(1\)|bit\b|bool(ean)?\b)/.test(dt.toLowerCase());
const isNumeric = (dt: string) => !isBoolish(dt) && NUM_TYPE.test(dt.toLowerCase());
const isIntType = (dt: string) => !isBoolish(dt) && INT_TYPE.test(dt.toLowerCase());
const maxCharLen = (dt: string): number | null => {
  const m = /^(var)?char\((\d+)\)|^nvarchar\((\d+)\)|^nchar\((\d+)\)|^character( varying)?\((\d+)\)/i.exec(dt.trim());
  if (!m) return null;
  const n = m.slice(2).find((x) => x && /^\d+$/.test(x));
  return n ? Number(n) : null;
};

export function validateRows(
  rows: (string | null)[][],
  maps: ColumnMap[],
  sourceCols: string[],
  target: ColumnInfo[] | null,
  o: ImportOptions,
): RowIssue[] {
  const issues: RowIssue[] = [];
  const mapped = maps
    .map((m) => ({ m, idx: sourceCols.indexOf(m.source) }))
    .filter((x) => x.m.target !== null && x.idx >= 0)
    .map((x) => ({ name: x.m.target as string, idx: x.idx, col: findCol(target, x.m.target as string) }));

  const keyIdx = o.conflict === "insert" ? [] : o.keyColumns.map((k) => mapped.find((x) => x.name.toLowerCase() === k.toLowerCase())?.idx ?? -1);
  const seen = new Map<string, number>();
  const hasKey = keyIdx.length > 0 && keyIdx.every((i) => i >= 0);

  rows.forEach((r, ri) => {
    const row = ri + 1;
    for (const { name, idx, col } of mapped) {
      const v = normalizeValue(r[idx] ?? null, o);
      if (v === null) {
        if (col && !col.nullable && col.defaultValue === null && !col.generated)
          issues.push({ row, column: name, message: "NULL in NOT NULL column" });
        continue;
      }
      if (!col) continue;
      const dt = col.dataType;
      if (isNumeric(dt)) {
        if (!(isIntType(dt) ? RE_INT : RE_NUM).test(v))
          issues.push({ row, column: name, message: `"${v.slice(0, 40)}" is not a valid ${isIntType(dt) ? "integer" : "number"}` });
      } else {
        const n = maxCharLen(dt);
        if (n !== null && v.length > n)
          issues.push({ row, column: name, message: `Value is ${v.length} characters, column allows ${n}` });
      }
    }
    if (hasKey) {
      const vals = keyIdx.map((i) => normalizeValue(r[i] ?? null, o));
      if (vals.every((x) => x !== null)) {
        const k = JSON.stringify(vals);
        const first = seen.get(k);
        if (first !== undefined)
          issues.push({ row, column: o.keyColumns.join(", "), message: `Duplicate key in file (first seen at row ${first})` });
        else seen.set(k, row);
      }
    }
  });
  return issues;
}

/**
 * One multi-row statement for the engine + conflict mode. `cols` are target column names and
 * each row is aligned to `cols` (already mapped). Values are normalised here (idempotent).
 * Rows with duplicate keys inside the batch are collapsed (skip: first wins, upsert: last wins).
 * Throws on a missing key (skip/upsert) or > 1000 rows on mssql.
 */
export function buildBatchSql(
  engine: string,
  table: string,
  cols: string[],
  rows: (string | null)[][],
  target: ColumnInfo[] | null,
  o: ImportOptions,
): string {
  if (!cols.length || !rows.length) throw new Error("Nothing to insert");
  const ms = engine === "mssql";
  const my = engine === "mysql" || engine === "mariadb";
  if (ms && rows.length > MSSQL_MAX_VALUES_ROWS)
    throw new Error(`SQL Server allows at most ${MSSQL_MAX_VALUES_ROWS} rows per VALUES`);
  const q = (id: string) => quoteIdent(engine, id);
  const keys = o.conflict === "insert" ? [] : o.keyColumns;
  if (o.conflict !== "insert") {
    if (!keys.length) throw new Error("Key columns are required for skip / upsert");
    const lc = cols.map((c) => c.toLowerCase());
    if (keys.some((k) => !lc.includes(k.toLowerCase())))
      throw new Error("Key columns must be mapped");
  }
  const keyPos = keys.map((k) => cols.findIndex((c) => c.toLowerCase() === k.toLowerCase()));

  const lit = (v: string | null, col: string): string => {
    if (v === null) return "NULL";
    const dt = findCol(target, col)?.dataType ?? "";
    if (isNumeric(dt) && RE_NUM.test(v)) return v;
    if ((my || ms) && isBoolish(dt)) {
      const l = v.toLowerCase();
      if (l === "true" || l === "yes" || l === "t") return "1";
      if (l === "false" || l === "no" || l === "f") return "0";
      if (RE_INT.test(v)) return v;
    }
    return sqlLiteral(v, engine);
  };

  let data = rows.map((r) => cols.map((_, i) => normalizeValue(r[i] ?? null, o)));
  if (keyPos.length) {
    const idx = new Map<string, number>();
    const out: (string | null)[][] = [];
    for (const r of data) {
      const kv = keyPos.map((p) => r[p]);
      if (kv.some((x) => x === null)) {
        out.push(r);
        continue;
      }
      const k = JSON.stringify(kv);
      const at = idx.get(k);
      if (at === undefined) {
        idx.set(k, out.length);
        out.push(r);
      } else if (o.conflict === "upsert") out[at] = r; // last wins
    }
    data = out;
  }

  const t = q(table);
  const colList = cols.map(q).join(", ");
  const tuples = data.map((r) => `(${r.map((v, i) => lit(v, cols[i])).join(", ")})`).join(", ");
  const keyLc = new Set(keys.map((k) => k.toLowerCase()));
  const upd = cols.filter((c) => !keyLc.has(c.toLowerCase()));

  if (o.conflict === "insert")
    return `INSERT INTO ${t} (${colList}) VALUES ${tuples};`;

  if (ms) {
    const on = keys.map((k) => `tgt.${q(k)} = src.${q(k)}`).join(" AND ");
    if (o.conflict === "skip") {
      return `INSERT INTO ${t} (${colList}) SELECT ${colList} FROM (VALUES ${tuples}) AS s (${colList}) WHERE NOT EXISTS (SELECT 1 FROM ${t} AS tgt WHERE ${keys.map((k) => `tgt.${q(k)} = s.${q(k)}`).join(" AND ")});`;
    }
    const matched = upd.length
      ? ` WHEN MATCHED THEN UPDATE SET ${upd.map((c) => `tgt.${q(c)} = src.${q(c)}`).join(", ")}`
      : "";
    return `MERGE INTO ${t} AS tgt USING (VALUES ${tuples}) AS src (${colList}) ON ${on}${matched} WHEN NOT MATCHED THEN INSERT (${colList}) VALUES (${cols.map((c) => `src.${q(c)}`).join(", ")});`;
  }

  const head = `INSERT INTO ${t} (${colList}) VALUES ${tuples}`;
  if (my) {
    if (o.conflict === "skip" || !upd.length)
      return `${head} ON DUPLICATE KEY UPDATE ${q(keys[0])} = ${q(keys[0])};`;
    return `${head} ON DUPLICATE KEY UPDATE ${upd.map((c) => `${q(c)} = VALUES(${q(c)})`).join(", ")};`;
  }
  const conflict = `ON CONFLICT (${keys.map(q).join(", ")})`;
  if (o.conflict === "skip" || !upd.length) return `${head} ${conflict} DO NOTHING;`;
  return `${head} ${conflict} DO UPDATE SET ${upd.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(", ")};`;
}

export function createTableSql(engine: string, table: string, maps: ColumnMap[], pk: string[]): string {
  const pks = new Set(pk.map((p) => p.toLowerCase()));
  const textType = sqlTypeFor(engine, { kind: "text", maxLen: 256 });
  const cols: EditableColumn[] = maps
    .filter((m) => m.target !== null)
    .map((m) => ({
      name: m.target as string,
      dataType: m.newType || textType,
      nullable: !pks.has((m.target as string).toLowerCase()),
      defaultValue: "",
      isPk: pks.has((m.target as string).toLowerCase()),
    }));
  return buildCreateTableSql(engine, table, cols);
}

const csvCell = (s: string | null) =>
  s === null ? "" : /[",\r\n]/.test(s) ? `"${s.split('"').join('""')}"` : s;

/** Failed source rows plus an `_error` column (messages for one row joined by "; "). */
export function errorRowsCsv(
  sourceCols: string[],
  rows: (string | null)[][],
  issues: RowIssue[],
): string {
  const byRow = new Map<number, string[]>();
  for (const i of issues) {
    const msg = i.column ? `${i.column}: ${i.message}` : i.message;
    byRow.set(i.row, [...(byRow.get(i.row) ?? []), msg]);
  }
  const lines = [[...sourceCols, "_error"].map(csvCell).join(",")];
  for (const row of [...byRow.keys()].sort((a, b) => a - b)) {
    const r = rows[row - 1] ?? [];
    lines.push(
      [...sourceCols.map((_, i) => csvCell(r[i] ?? null)), csvCell(byRow.get(row)!.join("; "))].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

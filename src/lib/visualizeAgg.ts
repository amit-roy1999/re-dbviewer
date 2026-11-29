/** Server-side group / aggregate / sort / top-N for Visualize Data (pure SQL builders, no I/O). */
import { qi } from "@/lib/vqb/sqlgen";
import type { SqlEngine } from "@/lib/vqb/model";

export type AggFn = "none" | "count" | "sum" | "avg" | "min" | "max" | "distinct";
export type XBucket = "none" | "day" | "week" | "month" | "quarter" | "year" | "bin";
export type SortMode = "none" | "x" | "y-desc" | "y-asc";

export type AggConfig = {
  y: AggFn;
  xBucket: XBucket;
  binCount: number;
  sort: SortMode;
  /** keep only the N biggest groups (ignored when a color series is set) */
  topN: number | null;
  /** fold the rest into one "Other" group (only for count / sum) */
  other: boolean;
};

export const defaultAgg = (): AggConfig => ({ y: "none", xBucket: "none", binCount: 20, sort: "none", topN: null, other: false });
export const AGG_FNS: { id: AggFn; label: string }[] = [
  { id: "none", label: "None (raw rows)" },
  { id: "count", label: "Count" },
  { id: "sum", label: "Sum" },
  { id: "avg", label: "Average" },
  { id: "min", label: "Min" },
  { id: "max", label: "Max" },
  { id: "distinct", label: "Distinct count" },
];
export const X_BUCKETS: { id: XBucket; label: string }[] = [
  { id: "none", label: "As is" },
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "quarter", label: "Quarter" },
  { id: "year", label: "Year" },
  { id: "bin", label: "Number bins (histogram)" },
];
export const MARKS_WITH_AGG = ["bar", "line", "area", "arc"] as const;
export const supportsAgg = (mark: string) => (MARKS_WITH_AGG as readonly string[]).includes(mark);

type Fields = { x: string | null; y: string | null; color: string | null };
export const isAggregating = (a?: AggConfig | null): a is AggConfig => !!a && a.y !== "none";

/** Name of the measure column in an aggregated result. */
export const aggAlias = (fn: AggFn, y: string | null) => (fn === "count" || !y ? "count" : `${fn}(${y})`);

/** Dimension (X) and series (color) column names of an aggregated result; arc uses color||x as its single dimension. */
export function aggDims(mark: string, f: Fields): { x: string | null; color: string | null } {
  return mark === "arc" ? { x: f.color || f.x, color: null } : { x: f.x, color: f.color };
}

/** Encoding to chart an aggregated result with. */
export function aggEncoding(mark: string, f: Fields, a: AggConfig) {
  const d = aggDims(mark, f);
  const y = aggAlias(a.y, f.y);
  return mark === "arc"
    ? { x: d.x, y, color: d.x, size: null }
    : { x: d.x, y, color: d.color, size: null };
}

const fam = (e: SqlEngine | string) => (e === "mysql" || e === "mariadb" ? "mysql" : e === "mssql" ? "mssql" : e === "sqlite" ? "sqlite" : e === "clickhouse" ? "clickhouse" : e === "duckdb" ? "duckdb" : "postgres");

/** Text 'YYYY-MM-DD' of the start of the bucket (so the chart sees a temporal field). */
export function bucketExpr(engine: SqlEngine | string, col: string, unit: Exclude<XBucket, "none" | "bin">): string {
  switch (fam(engine)) {
    case "mysql":
      return {
        day: `DATE_FORMAT(${col}, '%Y-%m-%d')`,
        week: `DATE_FORMAT(DATE_SUB(${col}, INTERVAL WEEKDAY(${col}) DAY), '%Y-%m-%d')`,
        month: `DATE_FORMAT(${col}, '%Y-%m-01')`,
        quarter: `CONCAT(YEAR(${col}), '-', LPAD(QUARTER(${col}) * 3 - 2, 2, '0'), '-01')`,
        year: `DATE_FORMAT(${col}, '%Y-01-01')`,
      }[unit];
    case "sqlite":
      return {
        day: `strftime('%Y-%m-%d', ${col})`,
        week: `strftime('%Y-%m-%d', ${col}, '-' || ((CAST(strftime('%w', ${col}) AS INTEGER) + 6) % 7) || ' days')`,
        month: `strftime('%Y-%m-01', ${col})`,
        quarter: `strftime('%Y', ${col}) || '-' || printf('%02d', ((CAST(strftime('%m', ${col}) AS INTEGER) - 1) / 3) * 3 + 1) || '-01'`,
        year: `strftime('%Y-01-01', ${col})`,
      }[unit];
    case "mssql":
      return {
        day: `CONVERT(varchar(10), CAST(${col} AS date), 23)`,
        week: `CONVERT(varchar(10), DATEADD(day, -((DATEPART(weekday, ${col}) + @@DATEFIRST - 2) % 7), CAST(${col} AS date)), 23)`,
        month: `CONVERT(varchar(7), CAST(${col} AS date), 23) + '-01'`,
        quarter: `CONVERT(varchar(10), DATEFROMPARTS(YEAR(${col}), (DATEPART(quarter, ${col}) - 1) * 3 + 1, 1), 23)`,
        year: `CAST(YEAR(${col}) AS varchar(4)) + '-01-01'`,
      }[unit];
    case "clickhouse":
      return {
        day: `toString(toDate(${col}))`,
        week: `toString(toMonday(toDate(${col})))`,
        month: `toString(toStartOfMonth(toDate(${col})))`,
        quarter: `toString(toStartOfQuarter(toDate(${col})))`,
        year: `toString(toStartOfYear(toDate(${col})))`,
      }[unit];
    case "duckdb":
      return `strftime(date_trunc('${unit}', CAST(${col} AS TIMESTAMP)), '%Y-%m-%d')`;
    default:
      return `to_char(date_trunc('${unit}', CAST(${col} AS timestamp)), 'YYYY-MM-DD')`;
  }
}

const binExpr = (engine: SqlEngine | string, col: string, min: number, w: number) =>
  fam(engine) === "sqlite"
    ? `CAST((${col} - ${min}) * 1.0 / ${w} AS INTEGER) * ${w} + ${min}`
    : `FLOOR((${col} - ${min}) * 1.0 / ${w}) * ${w} + ${min}`;

/** Round a raw bin width up to 1/2/5 × 10^n. */
export function niceWidth(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

export type Series2 = { y: string; fn: AggFn };
export type AggOpts = { binMin?: number; binWidth?: number; series2?: Series2 | null };
export const MAX_GROUPS = 5000;

/** `SELECT MIN(x), MAX(x)` for histogram bin sizing. */
export function binStatsSql(base: string, engine: SqlEngine | string, x: string): string {
  return `SELECT MIN(${qi(engine as SqlEngine, x)}), MAX(${qi(engine as SqlEngine, x)}) FROM (\n${base.trim().replace(/;+\s*$/, "")}\n) AS _v`;
}

/** Wrap `base` (any single SELECT) into the aggregate query for the chart; null when the config can't be aggregated. */
export function buildAggSql(base: string, engine: SqlEngine | string, mark: string, f: Fields, a: AggConfig, o: AggOpts = {}): string | null {
  if (!isAggregating(a) || !supportsAgg(mark)) return null;
  const e = engine as SqlEngine;
  const d = aggDims(mark, f);
  if (!d.x) return null;
  if (a.y !== "count" && !f.y) return null;
  const body = base.trim().replace(/;+\s*$/, "");
  const xCol = `_v.${qi(e, d.x)}`;
  let xExpr = xCol;
  if (a.xBucket === "bin") {
    if (o.binMin == null || !o.binWidth) return null;
    xExpr = binExpr(engine, xCol, o.binMin, o.binWidth);
  } else if (a.xBucket !== "none") xExpr = bucketExpr(engine, xCol, a.xBucket);
  const yCol = f.y ? `_v.${qi(e, f.y)}` : "*";
  const measure =
    a.y === "count" ? (f.y && f.y !== "*" ? `COUNT(${yCol})` : "COUNT(*)")
    : a.y === "distinct" ? `COUNT(DISTINCT ${yCol})`
    : `${a.y.toUpperCase()}(${yCol})`;
  const dims = [xExpr];
  const selects = [`${xExpr} AS ${qi(e, d.x)}`];
  if (d.color) { dims.push(`_v.${qi(e, d.color)}`); selects.push(`_v.${qi(e, d.color)} AS ${qi(e, d.color)}`); }
  const yAlias = qi(e, aggAlias(a.y, f.y));
  selects.push(`${measure} AS ${yAlias}`);
  const s2 = o.series2 && o.series2.y && o.series2.fn !== "none" ? o.series2 : null;
  if (s2) {
    const c2 = `_v.${qi(e, s2.y)}`;
    const m2 = s2.fn === "count" ? `COUNT(${c2})` : s2.fn === "distinct" ? `COUNT(DISTINCT ${c2})` : `${s2.fn.toUpperCase()}(${c2})`;
    const al2 = aggAlias(s2.fn, s2.y);
    if (al2 !== aggAlias(a.y, f.y)) selects.push(`${m2} AS ${qi(e, al2)}`);
  }
  const top = a.topN && !d.color ? Math.floor(a.topN) : null;
  const useTop = top != null && top > 0;
  const orderY = (dir: "DESC" | "ASC") => `${yAlias} ${dir}`;
  const order =
    useTop || a.sort === "y-desc" ? orderY("DESC")
    : a.sort === "y-asc" ? orderY("ASC")
    : `${xExpr} ASC`;
  // "Other" needs every group to fold the tail, so only LIMIT when the rest is dropped.
  const foldTail = useTop && a.other && (a.y === "count" || a.y === "sum");
  const lim = foldTail ? MAX_GROUPS : useTop ? top! : MAX_GROUPS;
  const mssql = fam(engine) === "mssql";
  return [
    `SELECT ${mssql ? `TOP (${lim}) ` : ""}${selects.join(", ")}`,
    `FROM (\n${body}\n) AS _v`,
    `GROUP BY ${dims.join(", ")}`,
    `ORDER BY ${mssql ? order.replace(yAlias, measure) : order}`,
    mssql ? "" : `LIMIT ${lim}`,
  ].filter(Boolean).join("\n");
}

/** Keep the first `topN` groups (rows are already ordered by value) and fold the rest into "Other". */
export function foldTopN(rows: Record<string, unknown>[], x: string, y: string, topN: number): Record<string, unknown>[] {
  if (rows.length <= topN) return rows;
  const head = rows.slice(0, topN);
  const rest = rows.slice(topN).reduce((s, r) => s + (Number(r[y]) || 0), 0);
  return [...head, { [x]: "Other", [y]: rest }];
}

/** Rows returned by the aggregate query, with the optional "Other" fold applied. */
export function finishAgg(rows: Record<string, unknown>[], mark: string, f: Fields, a: AggConfig): Record<string, unknown>[] {
  const d = aggDims(mark, f);
  const useTop = a.topN && a.topN > 0 && !d.color;
  if (useTop && a.other && (a.y === "count" || a.y === "sum") && d.x) {
    return foldTopN(rows, d.x, aggAlias(a.y, f.y), Math.floor(a.topN!));
  }
  return rows;
}

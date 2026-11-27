import type { QueryResult } from "@/types";
import { formatCellDisplay } from "@/lib/cellFormat";
import { resultToJson, resultToMarkdown, resultToTsv } from "@/lib/resultExport";
import { csvFromResult } from "@/lib/csvFromResult";

/** row = result row index, col = index into the VISIBLE columns. */
export type CellPos = { row: number; col: number };
export type GridRange = { anchor: CellPos; focus: CellPos };
export type RangeBounds = { r0: number; r1: number; c0: number; c1: number };

export function bounds(r: GridRange): RangeBounds {
  return {
    r0: Math.min(r.anchor.row, r.focus.row),
    r1: Math.max(r.anchor.row, r.focus.row),
    c0: Math.min(r.anchor.col, r.focus.col),
    c1: Math.max(r.anchor.col, r.focus.col),
  };
}

export function inRange(b: RangeBounds, row: number, col: number): boolean {
  return row >= b.r0 && row <= b.r1 && col >= b.c0 && col <= b.c1;
}

export function clampPos(p: CellPos, rows: number, cols: number): CellPos {
  return {
    row: Math.max(0, Math.min(p.row, rows - 1)),
    col: Math.max(0, Math.min(p.col, cols - 1)),
  };
}

export type NavKey =
  | "ArrowUp"
  | "ArrowDown"
  | "ArrowLeft"
  | "ArrowRight"
  | "Home"
  | "End"
  | "PageUp"
  | "PageDown"
  | "Tab";

const PAGE = 20;

/** Next active cell; `null` = Tab left the grid. Shift only matters for Tab (backwards). */
export function moveActive(
  p: CellPos,
  key: NavKey,
  mods: { ctrl: boolean; shift: boolean },
  rows: number,
  cols: number,
): CellPos | null {
  if (rows <= 0 || cols <= 0) return key === "Tab" ? null : { row: 0, col: 0 };
  const lastR = rows - 1;
  const lastC = cols - 1;
  let { row, col } = clampPos(p, rows, cols);
  switch (key) {
    case "ArrowUp": row--; break;
    case "ArrowDown": row++; break;
    case "ArrowLeft": col--; break;
    case "ArrowRight": col++; break;
    case "PageUp": row -= PAGE; break;
    case "PageDown": row += PAGE; break;
    case "Home":
      col = 0;
      if (mods.ctrl) row = 0;
      break;
    case "End":
      col = lastC;
      if (mods.ctrl) row = lastR;
      break;
    case "Tab":
      if (mods.shift) {
        if (col > 0) col--;
        else if (row > 0) { row--; col = lastC; }
        else return null;
      } else if (col < lastC) col++;
      else if (row < lastR) { row++; col = 0; }
      else return null;
      break;
  }
  return clampPos({ row, col }, rows, cols);
}

/** Rows x cols subset (visible columns only), for reuse with resultExport helpers. */
export function rangeToResult(
  result: QueryResult,
  visibleCols: { name: string; index: number }[],
  b: RangeBounds,
): QueryResult {
  const cols = visibleCols.slice(b.c0, b.c1 + 1);
  return {
    columns: cols.map((c) => c.name),
    rows: result.rows.slice(b.r0, b.r1 + 1).map((row) => cols.map((c) => row[c.index])),
    rowsAffected: null,
  };
}

/** TSV via resultToTsv; `header=false` drops the header line (header cells never contain newlines). */
export function rangeToTsv(sub: QueryResult, header: boolean): string {
  const tsv = resultToTsv(sub);
  if (header) return tsv;
  const nl = tsv.indexOf("\n");
  return nl < 0 ? "" : tsv.slice(nl + 1);
}

export type RangeCopyFormat = "tsv" | "csv" | "json" | "markdown";

/** Range as text in the given format. tsv honours `header`; csv/json/markdown always carry column names. */
export function rangeToText(sub: QueryResult, fmt: RangeCopyFormat, header = true): string {
  switch (fmt) {
    case "csv": return csvFromResult(sub);
    case "json": return resultToJson(sub);
    case "markdown": return resultToMarkdown(sub);
    default: return rangeToTsv(sub, header);
  }
}

export type RangeStats = {
  cells: number;
  nonNull: number;
  distinct: number;
  numeric: boolean;
  sum?: number;
  avg?: number;
  min?: number | string;
  max?: number | string;
};

export const STATS_CELL_CAP = 1_000_000;
const NUM_RE = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

function toNum(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && NUM_RE.test(v)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function rangeStats(sub: QueryResult): RangeStats {
  const cells = sub.rows.length * sub.columns.length;
  if (cells > STATS_CELL_CAP) return { cells, nonNull: 0, distinct: 0, numeric: false };
  const seen = new Set<string>();
  const nums: number[] = [];
  let nonNull = 0;
  let allNumeric = true;
  for (const row of sub.rows) {
    for (let i = 0; i < sub.columns.length; i++) {
      const v = row[i];
      if (v === null || v === undefined) {
        seen.add("\0null");
        continue;
      }
      nonNull++;
      seen.add("v" + formatCellDisplay(v));
      const n = toNum(v);
      if (n === null) allNumeric = false;
      else if (allNumeric) nums.push(n);
    }
  }
  const out: RangeStats = { cells, nonNull, distinct: seen.size, numeric: nonNull > 0 && allNumeric };
  if (out.numeric) {
    const sum = nums.reduce((a, b) => a + b, 0);
    out.sum = sum;
    out.avg = sum / nums.length;
    out.min = nums.reduce((a, b) => Math.min(a, b));
    out.max = nums.reduce((a, b) => Math.max(a, b));
  }
  return out;
}

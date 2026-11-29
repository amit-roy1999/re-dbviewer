import { IconTip } from "@/components/ui/tooltip";
import type { ComponentProps, KeyboardEvent as ReactKeyboardEvent } from "react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useWindowedRows } from "@/lib/useWindowedRows";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Braces,
  Check,
  ExternalLink,
  KeyRound,
  Link2,
  PanelBottom,
  X,
} from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  ColumnInfo,
  ForeignKeyInfo,
  QueryResult,
  TableFilter,
  ColumnValuesLoader,
  TableSort,
  UniqueValue,
} from "@/types";
import { cn } from "@/lib/utils";
import { copyText } from "@/lib/clipboard";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  resultToInserts,
  resultToJson,
  resultToMarkdown,
  resultToTsv,
} from "@/lib/resultExport";
import { csvFromResult } from "@/lib/csvFromResult";
import {
  bytesToHexDump,
  bytesToImageDataUrl,
  classifyCellPreview,
} from "@/lib/cellPreview";
import { formatCellDisplay, formatCellPreview } from "@/lib/cellFormat";
import { classifyGeo } from "@/lib/geoPreview";
import { ColumnCopyDialog } from "@/components/ColumnCopyDialog";
import { UniqueValuesDialog } from "@/components/UniqueValuesDialog";
import { COLUMN_VALUES_LIMIT, buildInClause } from "@/lib/columnCopy";
import { notify } from "@/lib/notify";
import { fkForColumn, fkTargetFromRow } from "@/lib/fkNavigate";
import {
  bounds,
  clampPos,
  inRange,
  moveActive,
  rangeStats,
  rangeToResult,
  rangeToText,
  type CellPos,
  type GridRange,
  type NavKey,
  type RangeCopyFormat,
} from "@/lib/gridSelection";
import { GridStatusStrip, type GridPanelState } from "@/components/grid/GridStatusStrip";
import { RecordPanel } from "@/components/grid/RecordPanel";
import { JsonCellDialog } from "@/components/grid/JsonCellDialog";
import { isJsonColumn } from "@/lib/jsonCell";
import { ValuePanel, prettyJson } from "@/components/grid/ValuePanel";
import { ResizeHandle, clamp } from "@/components/ResizeHandle";

type Props = {
  result: QueryResult;
  columnsMeta?: ColumnInfo[] | null;
  sort?: TableSort | null;
  onSort?: (column: string) => void;
  offset?: number;
  hiddenColumns?: string[];
  draftRow?: Record<string, string> | null;
  onDraftChange?: (column: string, value: string) => void;
  onDraftCommit?: () => void;
  onDraftCancel?: () => void;
  onCellEdit?: (rowIndex: number, column: string, value: string) => void;
  /** Queued (not yet applied) value for a cell; shown highlighted. */
  cellOverride?: (rowIndex: number, column: string) => string | undefined;
  onRowDelete?: (rowIndex: number) => void;
  onDeleteSelected?: (rowIndexes: number[]) => void;
  selectedRowIndexes?: number[];
  onSelectionChange?: (rowIndexes: number[]) => void;
  /** Table + engine used for "Copy as INSERTs". */
  exportContext?: { table: string; engine: string };
  /** Outbound FKs for navigate / peek actions on FK cells. */
  foreignKeys?: ForeignKeyInfo[];
  onOpenReferenced?: (table: string, filters: TableFilter[]) => void;
  onLoadReferenced?: (
    table: string,
    filters: TableFilter[],
  ) => Promise<QueryResult>;
  /** Distinct values (with counts) for a column; enables "Show unique values…". */
  onLoadUnique?: (column: string) => Promise<UniqueValue[]>;
  onAddFilterValue?: (column: string, value: unknown) => void;
  /** Loads every value of a column from the table; enables "Copy all values in table…". */
  onLoadColumnValues?: ColumnValuesLoader;
  onSortTo?: (column: string, dir: "asc" | "desc" | null) => void;
  onHideColumn?: (column: string) => void;
  onResetLayout?: () => void;
  onFilterColumn?: (column: string) => void;
  onSetNull?: (rowIndex: number, column: string) => void;
  /** Renders a sentinel row after the last row; called once per `result.rows.length` when it scrolls into view. */
  onLoadMore?: () => void;
  loadingMore?: boolean;
  /** Status banner (truncation / stream state) rendered above the table. */
  banner?: ReactNode;
};

/** Results longer than this render only the visible rows. */
const VIRTUALIZE_AT = 200;
const ROW_H = 28;
const PEEK_H = 120;

const MENU_ITEM =
  "flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted";
const MENU_SEP = "my-1 h-px bg-border";
const FIXED_WIDTH = 160;
const clampWidth = (w: number) => Math.min(800, Math.max(60, Math.round(w)));

const STATEMENT_ENGINES = ["sqlite", "postgres", "mysql", "mariadb", "mssql", "duckdb", "clickhouse"];

type FkPeekState = {
  rowIndex: number;
  table: string;
  result: QueryResult | null;
  error: string | null;
  loading: boolean;
};

type CellEditState = {
  rowIndex: number;
  columnName: string;
  value: string;
};

type ContextMenuState =
  | {
      kind: "cell";
      x: number;
      y: number;
      rowIndex: number;
      columnName: string;
      value: string;
      /** Queued batch value when present, else the cell value (seeds Edit cell). */
      rawValue: unknown;
      row: unknown[];
    }
  | {
      kind: "row";
      x: number;
      y: number;
      rowIndex: number;
      row: unknown[];
    }
  | {
      kind: "column";
      x: number;
      y: number;
      columnName: string;
      values: unknown[];
      width: number;
    };

function metaFor(columnsMeta: ColumnInfo[] | null | undefined, name: string) {
  return columnsMeta?.find((c) => c.name === name);
}

function cellToText(value: unknown) {
  return formatCellDisplay(value);
}

const PANEL_KEY = "re-dbviewer:grid-panel";
const PANEL_W_KEY = "re-dbviewer:grid-panel-width";

function readPanel(): GridPanelState {
  try {
    const v = JSON.parse(localStorage.getItem(PANEL_KEY) ?? "null") as Partial<GridPanelState> | null;
    if (v) return { open: v.open === true, tab: v.tab === "value" ? "value" : "record" };
  } catch {
    /* storage unavailable */
  }
  return { open: false, tab: "record" };
}

function readPanelW(): number {
  try {
    const n = Number(localStorage.getItem(PANEL_W_KEY));
    if (Number.isFinite(n) && n > 0) return clamp(n, 240, 640);
  } catch {
    /* storage unavailable */
  }
  return 320;
}

const NAV_KEYS = new Set<string>([
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Tab",
]);

function rowToTsv(row: unknown[], columns: { name: string; index: number }[]) {
  return columns.map((c) => `${c.name}\t${cellToText(row[c.index])}`).join("\n");
}

function rowToCsv(row: unknown[], columns: { name: string; index: number }[]) {
  return columns
    .map((col) => {
      const value = row[col.index];
      const text = cellToText(value)
        .replace(/"/g, '""')
        .replace(/\r?\n/g, " ");
      return `"${text}"`;
    })
    .join(",");
}

/** Header label: a real button (click bubbles to the <th> sort handler) when sortable. */
function Label({ type, ...props }: ComponentProps<"span"> & { type?: "button" }) {
  return type ? <button type="button" {...(props as ComponentProps<"button">)} /> : <span {...props} />;
}

function SpacerRow({ height, span }: { height: number; span: number }) {
  return (
    <tr aria-hidden="true" style={{ height }}>
      <td colSpan={span} style={{ height, padding: 0, border: 0 }} />
    </tr>
  );
}

function ResultGridInner({
  result,
  columnsMeta,
  sort,
  onSort,
  offset = 0,
  hiddenColumns = [],
  draftRow,
  onDraftChange,
  onDraftCommit,
  onDraftCancel,
  onCellEdit,
  cellOverride,
  onRowDelete,
  onDeleteSelected,
  selectedRowIndexes = [],
  onSelectionChange,
  exportContext,
  foreignKeys = [],
  onOpenReferenced,
  onLoadReferenced,
  onLoadUnique,
  onAddFilterValue,
  onLoadColumnValues,
  onSortTo,
  onHideColumn,
  onResetLayout,
  onFilterColumn,
  onSetNull,
  onLoadMore,
  loadingMore = false,
  banner,
}: Props) {
  const allCols = result.columns.map((name, index) => ({ name, index }));
  const cols = allCols.filter((c) => !hiddenColumns.includes(c.name));
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [editingCell, setEditingCell] = useState<CellEditState | null>(null);
  const [anchorRow, setAnchorRow] = useState<number | null>(null);
  const [jsonView, setJsonView] = useState<string | null>(null);
  const [jsonCellView, setJsonCellView] = useState<{ title: string; value: unknown } | null>(null);
  const [hexView, setHexView] = useState<string | null>(null);
  const [imageView, setImageView] = useState<string | null>(null);
  const [geoView, setGeoView] = useState<string | null>(null);
  const [copyDlg, setCopyDlg] = useState<{
    column: string;
    values: unknown[];
    source: "loaded" | "all";
  } | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const drag = useRef<{ name: string; startX: number; startW: number } | null>(null);
  const colKey = result.columns.join("\u0000");
  useEffect(() => {
    setColWidths({});
  }, [colKey]);

  // ---- cell-range selection (index based, see plan 02 §3.7) ----
  const nRows = result.rows.length;
  const nCols = cols.length;
  const hiddenKey = hiddenColumns.join("\u0000");
  const containerRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<GridRange | null>(null);
  const rangeRef = useRef<GridRange | null>(null);
  const [rowMode, setRowMode] = useState(false);
  const dragging = useRef(false);
  const selRef = useRef(onSelectionChange);
  selRef.current = onSelectionChange;
  const [panel, setPanel] = useState<GridPanelState>(readPanel);
  const [panelW, setPanelW] = useState(readPanelW);
  const editRef = useRef<CellEditState | null>(null);

  const enabled = nRows > VIRTUALIZE_AT;
  const [peekH, setPeekH] = useState(PEEK_H);
  const [peekEl, setPeekEl] = useState<HTMLElement | null>(null);
  const [fkPeek, setFkPeek] = useState<FkPeekState | null>(null);
  const win = useWindowedRows({
    count: nRows,
    rowHeight: ROW_H,
    scrollRef: containerRef,
    enabled,
    extra: fkPeek && fkPeek.rowIndex < nRows ? { afterIndex: fkPeek.rowIndex, height: peekH } : null,
  });
  const selected = useMemo(() => new Set(selectedRowIndexes), [selectedRowIndexes]);
  useEffect(() => {
    if (!peekEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setPeekH(peekEl.offsetHeight || PEEK_H));
    ro.observe(peekEl);
    return () => ro.disconnect();
  }, [peekEl]);
  // Draft row sits after the last row: bring it into the window.
  const hasDraft = !!draftRow;
  useEffect(() => {
    if (hasDraft && enabled) win.scrollToIndex(nRows);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a draft starts
  }, [hasDraft]);
  // Load-more sentinel: fire once per row count.
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  const firedFor = useRef(-1);
  const loadMoreRef = useRef(onLoadMore);
  loadMoreRef.current = onLoadMore;
  useEffect(() => {
    if (!sentinel || loadingMore || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && firedFor.current !== nRows) {
          firedFor.current = nRows;
          loadMoreRef.current?.();
        }
      },
      { root: containerRef.current },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [sentinel, nRows, loadingMore]);
  const sentinelRef = useCallback((el: HTMLElement | null) => setSentinel(el), []);

  /** Single place that changes the range; syncs the row selection used by Delete / Copy rows. */
  const commitRange = (next: GridRange | null, rows = false) => {
    rangeRef.current = next;
    setRange(next);
    setRowMode(rows);
    if (next) {
      const b = bounds(next);
      selRef.current?.(Array.from({ length: b.r1 - b.r0 + 1 }, (_, k) => b.r0 + k));
    }
  };
  const setCell = (pos: CellPos) => commitRange({ anchor: pos, focus: pos });

  useEffect(() => {
    commitRange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only on layout/page change
  }, [colKey, offset, hiddenKey]);

  useEffect(() => {
    try {
      localStorage.setItem(PANEL_KEY, JSON.stringify(panel));
      localStorage.setItem(PANEL_W_KEY, String(panelW));
    } catch {
      /* storage unavailable */
    }
  }, [panel, panelW]);

  const eff =
    range && nRows > 0 && nCols > 0
      ? {
          anchor: clampPos(range.anchor, nRows, nCols),
          focus: clampPos(range.focus, nRows, nCols),
        }
      : null;
  const rb = eff ? bounds(eff) : null;
  const active = eff?.focus ?? null;
  const multi = !!rb && (rb.r1 > rb.r0 || rb.c1 > rb.c0);
  const sub = useMemo(
    () => (rb ? rangeToResult(result, cols, rb) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cols derives from result + hiddenKey
    [result, hiddenKey, rb?.r0, rb?.r1, rb?.c0, rb?.c1],
  );
  const stats = multi && sub ? rangeStats(sub) : null;
  const selLabel = rb ? `${rb.r1 - rb.r0 + 1}×${rb.c1 - rb.c0 + 1}` : null;

  /** The only place that scrolls a cell into view; off-window rows are jumped to via the virtualizer. */
  const scrollToCell = (pos: CellPos) => {
    if (enabled && (pos.row < win.start || pos.row >= win.end)) {
      win.scrollToIndex(Math.max(0, pos.row - 1)); // -1: keep the row clear of the sticky header
      return;
    }
    containerRef.current
      ?.querySelector(`[data-row="${pos.row}"][data-col="${pos.col}"]`)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };

  const togglePanel = (tab: "record" | "value") =>
    setPanel((p) => (p.open && p.tab === tab ? { ...p, open: false } : { open: true, tab }));

  // Drag-select: extend from the cell under the pointer; auto-scroll near the container edges.
  // ponytail: scrolls only while the pointer moves; add a timer if holding still at the edge matters.
  useEffect(() => {
    const up = () => {
      dragging.current = false;
    };
    const move = (e: PointerEvent) => {
      if (!dragging.current) return;
      const el = containerRef.current;
      if (el) {
        const r = el.getBoundingClientRect();
        const EDGE = 24;
        const STEP = 24;
        const dy = e.clientY < r.top + EDGE ? -STEP : e.clientY > r.bottom - EDGE ? STEP : 0;
        const dx = e.clientX < r.left + EDGE ? -STEP : e.clientX > r.right - EDGE ? STEP : 0;
        if (dx || dy) el.scrollBy?.(dx, dy);
      }
      const t = document.elementFromPoint?.(e.clientX, e.clientY)?.closest<HTMLElement>(
        "[data-row][data-col]",
      );
      if (t) extendTo({ row: Number(t.dataset.row), col: Number(t.dataset.col) });
    };
    document.addEventListener("mouseup", up);
    document.addEventListener("pointermove", move);
    return () => {
      document.removeEventListener("mouseup", up);
      document.removeEventListener("pointermove", move);
    };
  }, []);

  const extendTo = (pos: CellPos) => {
    const r = rangeRef.current;
    if (!r || (r.focus.row === pos.row && r.focus.col === pos.col)) return;
    commitRange({ anchor: r.anchor, focus: pos });
  };
  const jsonCols = useMemo(
    () =>
      new Set(
        result.columns.filter((n, i) => isJsonColumn(n, i, result.rows, columnsMeta ?? undefined)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [result, columnsMeta],
  );
  const wStyle = (name: string) => {
    const w = colWidths[name] ?? (jsonCols.has(name) ? 220 : undefined);
    return w ? { width: w, minWidth: w, maxWidth: w } : undefined;
  };
  const fitWidth = (name: string) => {
    const meta = metaFor(columnsMeta, name);
    const idx = result.columns.indexOf(name);
    let max = name.length + (meta?.dataType ? meta.dataType.length + 1 : 0);
    for (const row of result.rows.slice(0, 200)) {
      max = Math.max(max, cellToText(row[idx]).length);
    }
    return Math.min(600, Math.max(80, Math.ceil(max * 7.2) + 24));
  };
  const setAllWidths = (w: (name: string) => number) => {
    setColWidths(Object.fromEntries(cols.map((c) => [c.name, w(c.name)])));
    setContextMenu(null);
  };
  const [uniqueDlg, setUniqueDlg] = useState<{ column: string } | null>(null);
  const peekGen = useRef(0);
  const peekScope = exportContext?.table ?? "";

  const closeFkPeek = () => {
    peekGen.current += 1;
    setFkPeek(null);
  };

  // Drop peek when switching tables or pages (grid remount key also resets on table).
  useEffect(() => {
    closeFkPeek();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional scope/page only
  }, [peekScope, offset]);

  const resolveFkTarget = (columnName: string, row: unknown[]) => {
    const fk = fkForColumn(foreignKeys, columnName);
    if (!fk) return null;
    return fkTargetFromRow(fk, allCols, row);
  };

  const openReferenced = (columnName: string, row: unknown[]) => {
    const target = resolveFkTarget(columnName, row);
    if (!target || !onOpenReferenced) return;
    closeFkPeek();
    onOpenReferenced(target.table, target.filters);
    setContextMenu(null);
  };

  const peekReferenced = (rowIndex: number, columnName: string, row: unknown[]) => {
    const target = resolveFkTarget(columnName, row);
    if (!target || !onLoadReferenced) return;
    setContextMenu(null);
    const gen = (peekGen.current += 1);
    setFkPeek({
      rowIndex,
      table: target.table,
      result: null,
      error: null,
      loading: true,
    });
    void onLoadReferenced(target.table, target.filters)
      .then((res) => {
        if (peekGen.current !== gen) return;
        setFkPeek({
          rowIndex,
          table: target.table,
          result: res,
          error: null,
          loading: false,
        });
      })
      .catch((err: unknown) => {
        if (peekGen.current !== gen) return;
        setFkPeek({
          rowIndex,
          table: target.table,
          result: null,
          error: err instanceof Error ? err.message : String(err),
          loading: false,
        });
      });
  };

  const selectRows = (next: number[]) => {
    const deduped = [...new Set(next)].sort((a, b) => a - b);
    onSelectionChange?.(deduped);
  };

  const isSelected = (rowIndex: number) => selected.has(rowIndex);

  const handleRowSelect = (
    rowIndex: number,
    event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ) => {
    const last = Math.max(0, cols.length - 1);
    if (event.shiftKey && anchorRow !== null) {
      const start = Math.min(anchorRow, rowIndex);
      const end = Math.max(anchorRow, rowIndex);
      const rangeRows = Array.from({ length: end - start + 1 }, (_, i) => start + i);
      commitRange(
        { anchor: { row: anchorRow, col: 0 }, focus: { row: rowIndex, col: last } },
        true,
      );
      selectRows(Array.from(new Set([...selectedRowIndexes, ...rangeRows])));
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      const next = isSelected(rowIndex)
        ? selectedRowIndexes.filter((index) => index !== rowIndex)
        : [...selectedRowIndexes, rowIndex];
      commitRange(null);
      selectRows(next);
      setAnchorRow(rowIndex);
      return;
    }
    commitRange({ anchor: { row: rowIndex, col: 0 }, focus: { row: rowIndex, col: last } }, true);
    setAnchorRow(rowIndex);
  };

  const isDml = result.columns.length === 0 && result.rowsAffected != null;

  const menuOpen = contextMenu !== null;
  useEffect(() => {
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-context-menu='true']")) return;
      setContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("pointerdown", close);
    if (menuOpen) document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  // A virtualized row that scrolls out unmounts its input: commit like a blur would.
  const editRow = editingCell?.rowIndex;
  useEffect(() => {
    if (enabled && editRow !== undefined && (editRow < win.start || editRow >= win.end)) {
      commitCellValue(editRef.current?.value ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- react to the window moving
  }, [win.start, win.end, editRow, enabled]);

  const handleCopy = (text: string) => {
    if (!text) return;
    void copyText(text);
    setContextMenu(null);
  };

  /** Copy a subset of rows (visible columns only) as JSON / Markdown / INSERTs. */
  const copyRowsAs = (
    fmt: "json" | "markdown" | "inserts" | "tsv" | "csv",
    rows: unknown[][],
  ) => {
    const subset: QueryResult = {
      columns: cols.map((c) => c.name),
      rows: rows.map((r) => cols.map((c) => r[c.index])),
      rowsAffected: null,
    };
    const text =
      fmt === "json"
        ? resultToJson(subset)
        : fmt === "markdown"
          ? resultToMarkdown(subset)
          : fmt === "tsv"
            ? resultToTsv(subset)
            : fmt === "csv"
              ? csvFromResult(subset)
              : resultToInserts(
                  subset,
                  exportContext?.table ?? "table_name",
                  exportContext?.engine ?? "sqlite",
                );
    handleCopy(text);
  };

  const exportButtons = (rows: unknown[][], what: string) => (
    <>
      <div className="my-1 h-px bg-border" />
      {(
        [
          ["json", "JSON"],
          ["markdown", "Markdown"],
          ["inserts", "INSERTs"],
          ["tsv", "TSV (Excel)"],
          ["csv", "CSV"],
        ] as const
      ).map(([fmt, label]) => (
        <button
          key={fmt}
          type="button" role="menuitem"
          className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
          onClick={() => copyRowsAs(fmt, rows)}
        >
          Copy {what} as {label}
        </button>
      ))}
    </>
  );

  const setEdit = (next: CellEditState | null) => {
    editRef.current = next;
    setEditingCell(next);
  };

  const promptCellEdit = (rowIndex: number, columnName: string, value: unknown) => {
    setEdit({
      rowIndex,
      columnName,
      value: value === null || value === undefined ? "" : formatCellDisplay(value),
    });
    setContextMenu(null);
  };

  /** `fromKey`: Enter/Escape in the editor, so focus returns to the grid (Enter also moves down). */
  const commitCellValue = (nextValue: string, fromKey?: "enter") => {
    const cur = editRef.current;
    if (!cur) return;
    editRef.current = null; // before focus() below, which fires blur -> commit again
    onCellEdit?.(cur.rowIndex, cur.columnName, nextValue);
    setEditingCell(null);
    if (fromKey) {
      containerRef.current?.focus({ preventScroll: true });
      const ci = cols.findIndex((c) => c.name === cur.columnName);
      if (ci >= 0 && cur.rowIndex + 1 < nRows) {
        const pos = { row: cur.rowIndex + 1, col: ci };
        setCell(pos);
        scrollToCell(pos);
      }
    }
  };

  const copyRange = (fmt: RangeCopyFormat, header = false) => {
    if (!sub) return;
    handleCopy(rangeToText(sub, fmt, header));
  };

  const isEditableCol = (name: string) => !!onCellEdit && !metaFor(columnsMeta, name)?.isPk;

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable='true'], .cm-editor")) return;
    if (e.altKey) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (nRows === 0 || nCols === 0) return;
    if (mod && !e.shiftKey && key.toLowerCase() === "a") {
      e.preventDefault();
      commitRange({
        anchor: { row: 0, col: 0 },
        focus: { row: nRows - 1, col: nCols - 1 },
      });
      return;
    }
    if (mod && key.toLowerCase() === "c") {
      if (!sub) return;
      e.preventDefault();
      copyRange("tsv", e.shiftKey);
      return;
    }
    if (mod && e.shiftKey && key.toLowerCase() === "v") {
      e.preventDefault();
      togglePanel("value");
      return;
    }
    if (key === "Enter" && e.shiftKey) {
      e.preventDefault();
      togglePanel("record");
      return;
    }
    if (key === "Escape") {
      if (multi && active) setCell(active);
      return;
    }
    if ((key === "Enter" || key === "F2") && active) {
      const c = cols[active.col];
      if (!c || !onCellEdit) return;
      e.preventDefault();
      promptCellEdit(
        active.row,
        c.name,
        cellOverride?.(active.row, c.name) ?? result.rows[active.row]?.[c.index],
      );
      return;
    }
    if (!NAV_KEYS.has(key) || (mod && key === "Tab")) return;
    const from = active ?? { row: 0, col: 0 };
    const next = active
      ? moveActive(from, key as NavKey, { ctrl: mod, shift: e.shiftKey }, nRows, nCols)
      : from;
    if (!next) return; // Tab left the grid: let focus move on
    e.preventDefault();
    if (e.shiftKey && key !== "Tab" && eff) commitRange({ anchor: eff.anchor, focus: next });
    else setCell(next);
    scrollToCell(next);
  };

  const renderCellValue = (value: unknown) => {
    if (value === null || value === undefined) {
      return <span className="italic text-muted-foreground">NULL</span>;
    }
    if (typeof value === "boolean") {
      return (
        <span className="font-mono text-xs text-muted-foreground">
          {value ? "true" : "false"}
        </span>
      );
    }
    if (typeof value === "number") {
      return (
        <span className="font-mono tabular-nums">{formatCellDisplay(value)}</span>
      );
    }
    const text = formatCellPreview(value);
    if (typeof value === "string" && value.startsWith("<blob ")) {
      return <span className="italic text-muted-foreground">{text}</span>;
    }
    return text;
  };

  return (
    <div data-testid="result-grid" className="flex min-h-0 flex-1 flex-col">
    {banner ? (
      <div data-testid="result-banner" className="shrink-0 border-b border-border bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
        {banner}
      </div>
    ) : null}
    <div className="flex min-h-0 flex-1">
    <div
      ref={containerRef}
      tabIndex={0}
      role="grid"
      aria-rowcount={nRows + 1}
      aria-colcount={nCols + 1}
      onKeyDown={handleKeyDown}
      onScroll={enabled ? win.onScroll : undefined}
      className="min-h-0 min-w-0 flex-1 scroll-pt-8 overflow-auto focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <Table
        className="border-separate border-spacing-0"
        // Once any column has an explicit width, size the table to its columns instead of stretching to 100%.
        style={Object.keys(colWidths).length > 0 ? { width: "max-content" } : undefined}
      >
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="sticky top-0 z-10 w-10 border-b bg-muted/95 px-2 text-center font-mono text-xs text-muted-foreground">
              #
            </TableHead>
            {cols.map((c) => {
              const active = sort?.column === c.name;
              const meta = metaFor(columnsMeta, c.name);
              return (
                <TableHead
                  key={c.name}
                  className={cn(
                    "sticky top-0 z-10 relative border-b bg-muted/95 px-3 font-normal",
                    onSort && "cursor-pointer select-none hover:bg-muted",
                  )}
                  style={wStyle(c.name)}
                  aria-sort={active ? (sort?.desc ? "descending" : "ascending") : "none"}
                  onClick={() => onSort?.(c.name)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const values = result.rows.map((row) => row[c.index]);
                    setContextMenu({
                      kind: "column",
                      x: e.clientX,
                      y: e.clientY,
                      columnName: c.name,
                      values,
                      width: e.currentTarget.offsetWidth,
                    });
                  }}
                >
                  <Label type={onSort ? "button" : undefined} className="inline-flex items-center gap-1.5">
                    <span className="font-mono text-xs font-medium">{c.name}</span>
                    {meta?.dataType ? (
                      <span className="font-mono text-xs font-normal text-muted-foreground">
                        {meta.dataType}
                      </span>
                    ) : null}
                    {meta?.isPk ? (
                      <KeyRound className="size-3 text-amber-500" />
                    ) : null}
                    {fkForColumn(foreignKeys, c.name) ? (
                      <span
                        title={`FK → ${fkForColumn(foreignKeys, c.name)?.refTable}`}
                      >
                        <Link2 className="size-3 text-sky-500" aria-hidden />
                      </span>
                    ) : null}
                    {onSort ? (
                      active ? (
                        sort?.desc ? (
                          <ArrowDown className="size-3 opacity-70" />
                        ) : (
                          <ArrowUp className="size-3 opacity-70" />
                        )
                      ) : (
                        <ArrowUpDown className="size-3 opacity-30" />
                      )
                    ) : null}
                  </Label>
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize column ${c.name}`}
                    data-testid={`col-resize-${c.name}`}
                    className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize select-none touch-none hover:bg-primary/40"
                    onClick={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                    }}
                    onContextMenu={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setColWidths((p) => ({ ...p, [c.name]: fitWidth(c.name) }));
                    }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      e.currentTarget.setPointerCapture?.(e.pointerId);
                      drag.current = {
                        name: c.name,
                        startX: e.clientX,
                        startW:
                          colWidths[c.name] ??
                          (e.currentTarget.parentElement?.offsetWidth || FIXED_WIDTH),
                      };
                    }}
                    onPointerMove={(e) => {
                      const d = drag.current;
                      if (!d) return;
                      const w = clampWidth(d.startW + e.clientX - d.startX);
                      setColWidths((p) => ({ ...p, [d.name]: w }));
                    }}
                    onPointerUp={() => {
                      drag.current = null;
                    }}
                    onPointerCancel={() => {
                      drag.current = null;
                    }}
                  />
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {enabled && win.padTop > 0 ? <SpacerRow height={win.padTop} span={cols.length + 1} /> : null}
          {(enabled ? result.rows.slice(win.start, win.end) : result.rows).map((row, k) => {
            const i = enabled ? win.start + k : k;
            // Whole-row highlight only for row-mode selection (via #) or externally controlled selection.
            const isActive = isSelected(i) && (rowMode || !eff);
            return (
              <Fragment key={i}>
              <TableRow
                aria-selected={isActive}
                className={cn(
                  "h-7 select-none hover:bg-muted/40",
                  isActive && "bg-primary/15 hover:bg-primary/20",
                )}
                onContextMenu={(e) => {
                  e.preventDefault();
                  handleRowSelect(i, e);
                  setContextMenu({
                    kind: "row",
                    x: e.clientX,
                    y: e.clientY,
                    rowIndex: i,
                    row,
                  });
                }}
              >
                <TableCell
                  data-testid={`row-header-${i}`}
                  onClick={(e) => handleRowSelect(i, e)}
                  className={cn(
                    "w-10 cursor-pointer border-b border-border/60 px-2 text-center font-mono text-xs text-muted-foreground",
                    isActive &&
                      "border-l-2 border-l-primary bg-primary/15 font-semibold text-primary",
                  )}
                >
                  {offset + i + 1}
                </TableCell>
                {cols.map((c, ci) => {
                const cell = row[c.index];
                const inSel = !!rb && inRange(rb, i, ci);
                const isCur = active?.row === i && active.col === ci;
                const queued = cellOverride?.(i, c.name);
                const isEditing =
                  editingCell?.rowIndex === i && editingCell.columnName === c.name;
                const fk = fkForColumn(foreignKeys, c.name);
                const fkTarget =
                  fk && !isEditing ? resolveFkTarget(c.name, row) : null;
                const showFkActions =
                  !!fkTarget && (!!onOpenReferenced || !!onLoadReferenced);
                return (
                  <TableCell
                    key={`${i}-${c.name}`}
                    data-row={i}
                    data-col={ci}
                    aria-selected={isCur}
                    style={wStyle(c.name)}
                    className={cn(
                      "group/fk relative max-w-80 overflow-hidden text-ellipsis whitespace-nowrap border-b border-border/60 px-3 py-1 font-mono text-xs",
                      (isActive || inSel) && "bg-primary/15",
                      isCur && "ring-1 ring-inset ring-primary",
                      queued !== undefined && "bg-amber-500/25",
                    )}
                    onMouseDown={(e) => {
                      if (e.button !== 0 || isEditing) return;
                      if ((e.target as HTMLElement).closest("[data-fk-actions],[data-cell-action]")) return;
                      const pos = { row: i, col: ci };
                      const r = rangeRef.current;
                      commitRange(
                        e.shiftKey && r ? { anchor: r.anchor, focus: pos } : { anchor: pos, focus: pos },
                      );
                      dragging.current = true;
                    }}
                    onMouseEnter={() => {
                      if (dragging.current) extendTo({ row: i, col: ci });
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      // Without this the row's onContextMenu (a parent) runs next and replaces the cell menu.
                      e.stopPropagation();
                      if (!(rb && inRange(rb, i, ci))) setCell({ row: i, col: ci });
                      setContextMenu({
                        kind: "cell",
                        x: e.clientX,
                        y: e.clientY,
                        rowIndex: i,
                        columnName: c.name,
                        value: cellToText(cell),
                        rawValue: queued ?? cell,
                        row,
                      });
                    }}
                    onDoubleClick={
                      onCellEdit ? () => promptCellEdit(i, c.name, queued ?? cell) : undefined
                    }
                  >
                    {isEditing ? (
                      <input
                        autoFocus
                        className="-my-1 h-[26px] w-full rounded border border-border bg-background px-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                        value={editingCell.value}
                        onChange={(e) =>
                          setEdit(
                            editRef.current
                              ? { ...editRef.current, value: e.target.value }
                              : null,
                          )
                        }
                        onBlur={() => commitCellValue(editingCell.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitCellValue(editingCell.value, "enter");
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setEdit(null);
                            containerRef.current?.focus({ preventScroll: true });
                          }
                        }}
                      />
                    ) : (
                      <div className="flex min-w-0 items-center gap-1">
                        <span className="min-w-0 flex-1 truncate">
                          {renderCellValue(queued ?? cell)}
                        </span>
                        {jsonCols.has(c.name) && (queued ?? cell) != null ? (
                          <IconTip label="Open JSON"><button
                            type="button"
                            data-cell-action="true"
                            data-testid="json-cell-btn"
                            data-json-col={c.name}
                            tabIndex={-1}
                            aria-label="Open JSON"
                            className={cn("absolute right-1 top-1/2 z-10 -translate-y-1/2 rounded bg-popover p-0.5 text-muted-foreground opacity-0 shadow-sm hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/fk:opacity-100", (isCur || isActive) && "opacity-100")}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setJsonCellView({
                                title: `${c.name} · row ${offset + i + 1}`,
                                value: queued ?? cell,
                              });
                            }}
                          >
                            <Braces className="size-3.5" />
                          </button></IconTip>
                        ) : null}
                        {showFkActions ? (
                          <span
                            data-fk-actions="true"
                            className="pointer-events-none absolute right-1 top-1/2 z-10 flex -translate-y-1/2 gap-0.5 rounded border border-border bg-popover p-0.5 opacity-0 shadow-sm group-hover/fk:pointer-events-auto group-hover/fk:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {onOpenReferenced ? (
                              <IconTip label="Open referenced table"><button
                                type="button"
                                data-testid="fk-open-referenced"
                                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                               
                                aria-label="Open referenced table"
                                onClick={(e) => {
                                  e.currentTarget.blur();
                                  openReferenced(c.name, row);
                                }}
                              >
                                <ExternalLink className="size-3.5" />
                              </button></IconTip>
                            ) : null}
                            {onLoadReferenced ? (
                              <IconTip label="Peek referenced row"><button
                                type="button"
                                data-testid="fk-peek-referenced"
                                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                               
                                aria-label="Peek referenced row"
                                onClick={(e) => {
                                  e.currentTarget.blur();
                                  peekReferenced(i, c.name, row);
                                }}
                              >
                                <PanelBottom className="size-3.5" />
                              </button></IconTip>
                            ) : null}
                          </span>
                        ) : null}
                      </div>
                    )}
                  </TableCell>
                );
              })}
              </TableRow>
              {fkPeek?.rowIndex === i ? (
                <TableRow
                  ref={setPeekEl}
                  data-testid="fk-peek-row"
                  className="bg-muted/40 hover:bg-muted/40"
                >
                  <TableCell
                    colSpan={cols.length + 1}
                    className="border-b border-border/60 px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 pb-2">
                      <span className="font-mono text-xs text-muted-foreground">
                        Referenced ·{" "}
                        <span className="text-foreground">{fkPeek.table}</span>
                        {fkPeek.loading ? " · Loading…" : null}
                      </span>
                      <button
                        type="button"
                        data-testid="fk-peek-close"
                        className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        aria-label="Close peek"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeFkPeek();
                        }}
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                    {fkPeek.error ? (
                      <p className="text-xs text-destructive">{fkPeek.error}</p>
                    ) : null}
                    {fkPeek.result && fkPeek.result.rows.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No matching rows.</p>
                    ) : null}
                    {fkPeek.result && fkPeek.result.rows.length > 0 ? (
                      <div className="max-h-48 overflow-auto rounded border border-border bg-background">
                        <table className="w-full border-collapse text-left">
                          <thead>
                            <tr className="border-b border-border bg-muted/50">
                              {fkPeek.result.columns.map((name) => (
                                <th
                                  key={name}
                                  className="px-2 py-1 font-mono text-xs font-medium text-muted-foreground"
                                >
                                  {name}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {fkPeek.result.rows.map((peekRow, ri) => (
                              <tr
                                key={ri}
                                className="border-b border-border/40 last:border-0"
                              >
                                {fkPeek.result!.columns.map((_, ci) => (
                                  <td
                                    key={ci}
                                    className="max-w-48 truncate px-2 py-1 font-mono text-xs"
                                  >
                                    {peekRow[ci] == null ? (
                                      <span className="italic text-muted-foreground">
                                        NULL
                                      </span>
                                    ) : (
                                      formatCellPreview(peekRow[ci], 80)
                                    )}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              ) : null}
              </Fragment>
            );
          })}
          {enabled && win.padBottom > 0 ? <SpacerRow height={win.padBottom} span={cols.length + 1} /> : null}
          {onLoadMore && nRows > 0 ? (
            <TableRow ref={sentinelRef} data-testid="load-more-sentinel" className="h-7 hover:bg-transparent">
              <TableCell colSpan={cols.length + 1} className="px-3 py-1 text-center text-xs text-muted-foreground">
                {loadingMore ? "Loading more…" : ""}
              </TableCell>
            </TableRow>
          ) : null}
          {draftRow ? (
            <TableRow className="bg-muted/30">
              <TableCell className="w-10 border-b border-border/60 px-1 text-center">
                <div className="flex items-center justify-center gap-0.5">
                  <IconTip label="Save row (Enter)"><button aria-label="Save row (Enter)"
                    type="button"
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                   
                    onClick={() => onDraftCommit?.()}
                  >
                    <Check className="size-3.5" />
                  </button></IconTip>
                  <IconTip label="Cancel (Esc)"><button aria-label="Cancel (Esc)"
                    type="button"
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                   
                    onClick={() => onDraftCancel?.()}
                  >
                    <X className="size-3.5" />
                  </button></IconTip>
                </div>
              </TableCell>
              {cols.map((c) => (
                <TableCell
                  key={`draft-${c.name}`}
                  style={wStyle(c.name)}
                  className="border-b border-border/60 p-0"
                >
                  <input
                    autoFocus={cols[0]?.name === c.name}
                    className="h-8 w-full bg-transparent px-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    value={draftRow[c.name] ?? ""}
                    placeholder="NULL"
                    onChange={(e) => onDraftChange?.(c.name, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        onDraftCommit?.();
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        onDraftCancel?.();
                      }
                    }}
                  />
                </TableCell>
              ))}
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
      {result.rows.length === 0 && !draftRow ? (
        <div className="flex flex-col items-center justify-center gap-0.5 py-8 text-center" data-testid="result-empty">
          {isDml ? (
            <p className="text-sm font-medium text-foreground">
              {result.rowsAffected} {result.rowsAffected === 1 ? "row" : "rows"} affected
            </p>
          ) : (
            <>
              <p className="text-sm font-medium text-foreground">No rows</p>
              <p className="text-xs text-muted-foreground">Adjust filters or run a different query</p>
            </>
          )}
        </div>
      ) : null}
    </div>
    {panel.open && !isDml ? (
      <>
        <ResizeHandle
          axis="x"
          className="z-10"
          onDelta={(d) => setPanelW((w) => clamp(w - d, 240, 640))}
        />
        <aside
          data-testid="grid-side-panel"
          style={{ width: panelW }}
          className="flex min-h-0 shrink-0 flex-col border-l border-border bg-background"
        >
          <div className="flex items-center gap-1 border-b border-border px-2 py-1">
            {(["record", "value"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                data-testid={`grid-panel-tab-${tab}`}
                aria-pressed={panel.tab === tab}
                className={cn(
                  "rounded px-2 py-0.5 text-xs hover:bg-muted",
                  panel.tab === tab && "bg-muted font-medium text-primary",
                )}
                onClick={() => setPanel({ open: true, tab })}
              >
                {tab === "record" ? "Record" : "Value"}
              </button>
            ))}
            <button
              type="button"
              aria-label="Close panel"
              data-testid="grid-panel-close"
              className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => setPanel((p) => ({ ...p, open: false }))}
            >
              <X className="size-3.5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {panel.tab === "record" ? (
              <RecordPanel
                result={result}
                visibleCols={cols}
                rowIndex={active?.row ?? -1}
                offset={offset}
                columnsMeta={columnsMeta}
                foreignKeys={foreignKeys}
                cellOverride={cellOverride}
                onCellEdit={onCellEdit}
                onSetNull={onSetNull}
                onOpenReferenced={onOpenReferenced}
                onNavigate={(row) => {
                  const pos = { row, col: active?.col ?? 0 };
                  setCell(pos);
                  scrollToCell(pos);
                }}
                onFocusColumn={(col) => {
                  const pos = { row: active?.row ?? 0, col };
                  setCell(pos);
                  scrollToCell(pos);
                }}
              />
            ) : active && cols[active.col] ? (
              (() => {
                const c = cols[active.col];
                const meta = metaFor(columnsMeta, c.name);
                const cur = result.rows[active.row]?.[c.index];
                return (
                  <ValuePanel
                    value={cellOverride?.(active.row, c.name) ?? cur}
                    column={c.name}
                    dataType={meta?.dataType}
                    rowIndex={active.row}
                    editable={isEditableCol(c.name)}
                    onSave={(text) => onCellEdit?.(active.row, c.name, text)}
                    onSetNull={
                      onSetNull && !meta?.isPk && meta?.nullable !== false && cur != null
                        ? () => onSetNull(active.row, c.name)
                        : undefined
                    }
                  />
                );
              })()
            ) : (
              <p className="p-3 text-xs text-muted-foreground" data-testid="value-panel">
                Select a cell
              </p>
            )}
          </div>
        </aside>
      </>
    ) : null}
    </div>
    {isDml ? null : (
      <GridStatusStrip
        rowCount={nRows}
        offset={offset}
        stats={stats}
        selLabel={selLabel}
        onCopy={(fmt) => copyRange(fmt)}
        panel={panel}
        onTogglePanel={togglePanel}
      />
    )}
    {active && cols[active.col] ? (
      <div className="sr-only" aria-live="polite">
        {`Row ${offset + active.row + 1}, column ${cols[active.col].name}: ${cellToText(result.rows[active.row]?.[cols[active.col].index])}`}
      </div>
    ) : null}

      {contextMenu ? (
        <div
          data-context-menu="true"
          role="menu"
          className="fixed z-50 min-w-44 rounded-md border border-border bg-popover p-1 shadow-lg"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.kind === "cell" ? (
            <>
              <button
                type="button" role="menuitem"
                className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                onClick={() => handleCopy(contextMenu.value)}
              >
                Copy cell
              </button>
              {multi
                ? (
                    [
                      ["tsv", "TSV"],
                      ["csv", "CSV"],
                      ["json", "JSON"],
                      ["markdown", "Markdown"],
                    ] as const
                  ).map(([fmt, label]) => (
                    <button
                      key={fmt}
                      type="button" role="menuitem"
                      className={MENU_ITEM}
                      onClick={() => copyRange(fmt, fmt === "csv")}
                    >
                      Copy selection as {label}
                    </button>
                  ))
                : null}
              <button
                type="button" role="menuitem"
                className={MENU_ITEM}
                onClick={() => {
                  setPanel({ open: true, tab: "value" });
                  setContextMenu(null);
                }}
              >
                Open in value panel
              </button>
              <button
                type="button" role="menuitem"
                className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                onClick={() => {
                  const rowText = rowToTsv(contextMenu.row, cols);
                  handleCopy(rowText);
                }}
              >
                Copy row
              </button>
              <button
                type="button" role="menuitem"
                className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                onClick={() => {
                  const colText = result.rows
                    .map((row) => cellToText(row[cols.find((c) => c.name === contextMenu.columnName)?.index ?? 0]))
                    .join("\n");
                  handleCopy(colText);
                }}
              >
                Copy column
              </button>
              {prettyJson(contextMenu.value) ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() => {
                    setJsonView(prettyJson(contextMenu.value));
                    setContextMenu(null);
                  }}
                >
                  View as JSON
                </button>
              ) : null}
              {classifyCellPreview(contextMenu.value) === "hex" ||
              classifyCellPreview(contextMenu.value) === "image" ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() => {
                    const hex = bytesToHexDump(contextMenu.value);
                    if (hex) setHexView(hex);
                    setContextMenu(null);
                  }}
                >
                  View as hex
                </button>
              ) : null}
              {classifyCellPreview(contextMenu.value) === "image" ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() => {
                    const url = bytesToImageDataUrl(contextMenu.value);
                    if (url) setImageView(url);
                    setContextMenu(null);
                  }}
                >
                  View as image
                </button>
              ) : null}
              {classifyGeo(contextMenu.value) ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() => {
                    const g = classifyGeo(contextMenu.value);
                    if (g) setGeoView(g.text);
                    setContextMenu(null);
                  }}
                >
                  View as geometry
                </button>
              ) : null}
              {onCellEdit ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() => promptCellEdit(contextMenu.rowIndex, contextMenu.columnName, contextMenu.rawValue)}
                >
                  Edit cell
                </button>
              ) : null}
              {onSetNull &&
              !metaFor(columnsMeta, contextMenu.columnName)?.isPk &&
              metaFor(columnsMeta, contextMenu.columnName)?.nullable !== false &&
              (contextMenu.row[allCols.find((c) => c.name === contextMenu.columnName)?.index ?? -1] ??
                null) !== null ? (
                <button
                  type="button" role="menuitem"
                  className={MENU_ITEM}
                  onClick={() => {
                    onSetNull(contextMenu.rowIndex, contextMenu.columnName);
                    setContextMenu(null);
                  }}
                >
                  Set as NULL
                </button>
              ) : null}
              {resolveFkTarget(contextMenu.columnName, contextMenu.row) &&
              onOpenReferenced ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() =>
                    openReferenced(contextMenu.columnName, contextMenu.row)
                  }
                >
                  Open referenced table
                </button>
              ) : null}
              {resolveFkTarget(contextMenu.columnName, contextMenu.row) &&
              onLoadReferenced ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() =>
                    peekReferenced(
                      contextMenu.rowIndex,
                      contextMenu.columnName,
                      contextMenu.row,
                    )
                  }
                >
                  Peek referenced row
                </button>
              ) : null}
              {exportButtons(result.rows, "all rows")}
            </>
          ) : null}

          {contextMenu.kind === "row" ? (
            <>
              {selectedRowIndexes.length > 0 ? (
                <>
                  <button
                    type="button" role="menuitem"
                    className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                    onClick={() => {
                      const rows = selectedRowIndexes
                        .map((index) => result.rows[index])
                        .filter((row): row is unknown[] => !!row);
                      if (rows.length) { handleCopy(rows.map((row) => rowToTsv(row, cols)).join("\n\n")); }
                    }}
                  >
                    Copy selected rows
                  </button>
                  {exportButtons(
                    selectedRowIndexes
                      .map((index) => result.rows[index])
                      .filter((row): row is unknown[] => !!row),
                    "selected rows",
                  )}
                  {onDeleteSelected ? (
                    <button
                      type="button" role="menuitem"
                      className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs text-destructive hover:bg-destructive/10"
                      onClick={() => {
                        onDeleteSelected(selectedRowIndexes);
                        setContextMenu(null);
                      }}
                    >
                      Delete selected rows
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <button
                    type="button" role="menuitem"
                    className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                    onClick={() => handleCopy(rowToTsv(contextMenu.row, cols))}
                  >
                    Copy row
                  </button>
                  <button
                    type="button" role="menuitem"
                    className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                    onClick={() => handleCopy(rowToCsv(contextMenu.row, cols))}
                  >
                    Copy row CSV
                  </button>
                  {exportButtons([contextMenu.row], "row")}
                  {onRowDelete ? (
                    <button
                      type="button" role="menuitem"
                      className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs text-destructive hover:bg-destructive/10"
                      onClick={() => {
                        onRowDelete(contextMenu.rowIndex);
                        setContextMenu(null);
                      }}
                    >
                      Delete row
                    </button>
                  ) : null}
                </>
              )}
            </>
          ) : null}

          {contextMenu.kind === "column" ? (
            <>
              <button
                type="button" role="menuitem"
                className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                onClick={() => handleCopy(contextMenu.columnName)}
              >
                Copy column name
              </button>
              <button
                type="button" role="menuitem"
                className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                onClick={() =>
                  handleCopy(
                    contextMenu.values
                      .map((value) => cellToText(value))
                      .join("\n"),
                  )
                }
              >
                Copy values
              </button>
              {exportContext?.engine && STATEMENT_ENGINES.includes(exportContext.engine) ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() => {
                    const stmt = buildInClause(
                      contextMenu.columnName,
                      contextMenu.values,
                      exportContext.engine,
                    );
                    if (stmt) handleCopy(stmt);
                    else {
                      setContextMenu(null);
                      notify.error("No values to copy");
                    }
                  }}
                >
                  Copy as statement
                </button>
              ) : null}
              <button
                type="button" role="menuitem"
                className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                onClick={() => {
                  setCopyDlg({
                    column: contextMenu.columnName,
                    values: contextMenu.values,
                    source: "loaded",
                  });
                  setContextMenu(null);
                }}
              >
                Custom copy…
              </button>
              {onLoadColumnValues ? (
                <button
                  type="button" role="menuitem"
                  className={MENU_ITEM}
                  onClick={() => {
                    setCopyDlg({
                      column: contextMenu.columnName,
                      values: contextMenu.values,
                      source: "all",
                    });
                    setContextMenu(null);
                  }}
                >
                  Copy all values in table…
                </button>
              ) : null}
              {onLoadUnique ? (
                <button
                  type="button" role="menuitem"
                  className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                  onClick={() => {
                    setUniqueDlg({ column: contextMenu.columnName });
                    setContextMenu(null);
                  }}
                >
                  Show unique values…
                </button>
              ) : null}
              {onSortTo ? (
                <>
                  <div className={MENU_SEP} />
                  {(
                    [
                      ["asc", "Sort ascending"],
                      ["desc", "Sort descending"],
                    ] as const
                  ).map(([dir, label]) => {
                    const on =
                      sort?.column === contextMenu.columnName && sort.desc === (dir === "desc");
                    return (
                      <button
                        key={dir}
                        type="button"
                        role="menuitem"
                        className={MENU_ITEM}
                        onClick={() => {
                          onSortTo(contextMenu.columnName, dir);
                          setContextMenu(null);
                        }}
                      >
                        {on ? "✓ " : ""}
                        {label}
                      </button>
                    );
                  })}
                  {sort?.column === contextMenu.columnName ? (
                    <button
                      type="button" role="menuitem"
                      className={MENU_ITEM}
                      onClick={() => {
                        onSortTo(contextMenu.columnName, null);
                        setContextMenu(null);
                      }}
                    >
                      Clear sort
                    </button>
                  ) : null}
                </>
              ) : null}
              <div className={MENU_SEP} />
              <button
                type="button" role="menuitem"
                className={MENU_ITEM}
                onClick={() => {
                  const w = clampWidth(
                    colWidths[contextMenu.columnName] || contextMenu.width || FIXED_WIDTH,
                  );
                  setAllWidths(() => w);
                }}
              >
                Resize all columns to match
              </button>
              <button
                type="button" role="menuitem"
                className={MENU_ITEM}
                onClick={() => setAllWidths(fitWidth)}
              >
                Resize all columns to fit content
              </button>
              <button
                type="button" role="menuitem"
                className={MENU_ITEM}
                onClick={() => setAllWidths(() => FIXED_WIDTH)}
              >
                Resize all columns to fixed width
              </button>
              <button
                type="button" role="menuitem"
                className={MENU_ITEM}
                onClick={() => {
                  setColWidths({});
                  onResetLayout?.();
                  setContextMenu(null);
                }}
              >
                Reset layout
              </button>
              {onHideColumn || (hiddenColumns.length > 0 && onResetLayout) || onFilterColumn ? (
                <div className={MENU_SEP} />
              ) : null}
              {onHideColumn ? (
                <button
                  type="button" role="menuitem"
                  className={MENU_ITEM}
                  onClick={() => {
                    onHideColumn(contextMenu.columnName);
                    setContextMenu(null);
                  }}
                >
                  Hide "{contextMenu.columnName}"
                </button>
              ) : null}
              {hiddenColumns.length > 0 && onResetLayout ? (
                <button
                  type="button" role="menuitem"
                  className={MENU_ITEM}
                  onClick={() => {
                    onResetLayout();
                    setContextMenu(null);
                  }}
                >
                  Show all columns ({hiddenColumns.length} hidden)
                </button>
              ) : null}
              {onFilterColumn ? (
                <button
                  type="button" role="menuitem"
                  className={MENU_ITEM}
                  onClick={() => {
                    onFilterColumn(contextMenu.columnName);
                    setContextMenu(null);
                  }}
                >
                  Filter by this column
                </button>
              ) : null}
              {exportButtons(result.rows, "all rows")}
            </>
          ) : null}
        </div>
      ) : null}

      <ColumnCopyDialog
        open={copyDlg != null}
        onClose={() => setCopyDlg(null)}
        column={copyDlg?.column ?? ""}
        values={copyDlg?.values ?? []}
        engine={exportContext?.engine}
        initialSource={copyDlg?.source}
        loadAll={
          onLoadColumnValues && copyDlg
            ? (mode) => onLoadColumnValues(copyDlg.column, mode, COLUMN_VALUES_LIMIT)
            : undefined
        }
      />
      {onLoadUnique ? (
        <UniqueValuesDialog
          open={uniqueDlg != null}
          onClose={() => setUniqueDlg(null)}
          column={uniqueDlg?.column ?? ""}
          load={() => onLoadUnique(uniqueDlg?.column ?? "")}
          onAddFilter={
            onAddFilterValue
              ? (v) => onAddFilterValue(uniqueDlg?.column ?? "", v)
              : undefined
          }
          engine={exportContext?.engine}
        />
      ) : null}

      <Dialog open={jsonView != null} onOpenChange={(o) => !o && setJsonView(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>JSON</DialogTitle>
          </DialogHeader>
          <pre className="max-h-[60vh] overflow-auto rounded border border-border bg-muted/30 p-3 font-mono text-xs">
            {jsonView}
          </pre>
        </DialogContent>
      </Dialog>

      <JsonCellDialog target={jsonCellView} onClose={() => setJsonCellView(null)} />

      <Dialog open={hexView != null} onOpenChange={(o) => !o && setHexView(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Hex</DialogTitle>
          </DialogHeader>
          <pre
            data-testid="cell-hex-view"
            className="max-h-[60vh] overflow-auto rounded border border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed"
          >
            {hexView}
          </pre>
        </DialogContent>
      </Dialog>

      <Dialog open={geoView != null} onOpenChange={(o) => !o && setGeoView(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Geometry</DialogTitle>
          </DialogHeader>
          <pre
            data-testid="cell-geo-view"
            className="max-h-[60vh] overflow-auto rounded border border-border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap"
          >
            {geoView}
          </pre>
        </DialogContent>
      </Dialog>

      <Dialog open={imageView != null} onOpenChange={(o) => !o && setImageView(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Image</DialogTitle>
          </DialogHeader>
          {imageView ? (
            <img
              data-testid="cell-image-view"
              src={imageView}
              alt="cell"
              className="max-h-[60vh] w-full object-contain"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export const ResultGrid = memo(ResultGridInner);

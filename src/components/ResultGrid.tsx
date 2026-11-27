import { IconTip } from "@/components/ui/tooltip";
import type { ComponentProps } from "react";
import { Fragment, memo, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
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
};

const MENU_ITEM =
  "flex w-full items-center rounded px-2 py-1.5 text-left text-xs hover:bg-muted";
const MENU_SEP = "my-1 h-px bg-border";
const FIXED_WIDTH = 160;
const clampWidth = (w: number) => Math.min(800, Math.max(60, Math.round(w)));

const STATEMENT_ENGINES = ["sqlite", "postgres", "mysql", "mariadb", "mssql"];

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

/** Pretty-printed JSON when the cell is a JSON object/array (string or already parsed), else null. */
function prettyJson(value: unknown): string | null {
  try {
    if (value && typeof value === "object") return JSON.stringify(value, null, 2);
    if (typeof value !== "string") return null;
    const t = value.trim();
    if (!/^[[{]/.test(t)) return null;
    const parsed: unknown = JSON.parse(t);
    return parsed && typeof parsed === "object" ? JSON.stringify(parsed, null, 2) : null;
  } catch {
    return null;
  }
}

function rowToTsv(row: unknown[], columns: { name: string; index: number }[]) {
  return row
    .map((value, index) => {
      const name = columns[index]?.name ?? `col${index + 1}`;
      return `${name}\t${cellToText(value)}`;
    })
    .join("\n");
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
}: Props) {
  const allCols = result.columns.map((name, index) => ({ name, index }));
  const cols = allCols.filter((c) => !hiddenColumns.includes(c.name));
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [editingCell, setEditingCell] = useState<CellEditState | null>(null);
  const [anchorRow, setAnchorRow] = useState<number | null>(null);
  const [jsonView, setJsonView] = useState<string | null>(null);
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
  const wStyle = (name: string) => {
    const w = colWidths[name];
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
  const [fkPeek, setFkPeek] = useState<FkPeekState | null>(null);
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

  const isSelected = (rowIndex: number) => selectedRowIndexes.includes(rowIndex);

  const handleRowSelect = (
    rowIndex: number,
    event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean },
  ) => {
    if (event.shiftKey && anchorRow !== null) {
      const start = Math.min(anchorRow, rowIndex);
      const end = Math.max(anchorRow, rowIndex);
      const range = Array.from({ length: end - start + 1 }, (_, i) => start + i);
      const next = Array.from(new Set([...selectedRowIndexes, ...range]));
      selectRows(next);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      const next = isSelected(rowIndex)
        ? selectedRowIndexes.filter((index) => index !== rowIndex)
        : [...selectedRowIndexes, rowIndex];
      selectRows(next);
      setAnchorRow(rowIndex);
      return;
    }
    selectRows([rowIndex]);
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

  const promptCellEdit = (rowIndex: number, columnName: string, value: unknown) => {
    setEditingCell({
      rowIndex,
      columnName,
      value: value === null || value === undefined ? "" : formatCellDisplay(value),
    });
    setContextMenu(null);
  };

  const commitCellValue = (nextValue: string) => {
    if (!editingCell) return;
    onCellEdit?.(editingCell.rowIndex, editingCell.columnName, nextValue);
    setEditingCell(null);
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
    <div data-testid="result-grid" className="min-h-0 flex-1 overflow-auto">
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
          {result.rows.map((row, i) => {
            const isActive = isSelected(i);
            return (
              <Fragment key={i}>
              <TableRow
                aria-selected={isActive}
                className={cn(
                  "select-none hover:bg-muted/40",
                  isActive && "bg-primary/15 hover:bg-primary/20",
                )}
                onClick={(e) => handleRowSelect(i, e)}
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
                  className={cn(
                    "w-10 border-b border-border/60 px-2 text-center font-mono text-xs text-muted-foreground",
                    isActive &&
                      "border-l-2 border-l-primary bg-primary/15 font-semibold text-primary",
                  )}
                >
                  {offset + i + 1}
                </TableCell>
                {cols.map((c) => {
                const cell = row[c.index];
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
                    style={wStyle(c.name)}
                    className={cn(
                      "group/fk relative max-w-80 overflow-hidden text-ellipsis whitespace-nowrap border-b border-border/60 px-3 py-1.5 font-mono text-xs",
                      isActive && "bg-primary/15",
                      queued !== undefined && "bg-amber-500/25",
                    )}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      // Without this the row's onContextMenu (a parent) runs next and replaces the cell menu.
                      e.stopPropagation();
                      setContextMenu({
                        kind: "cell",
                        x: e.clientX,
                        y: e.clientY,
                        rowIndex: i,
                        columnName: c.name,
                        value: cellToText(cell),
                        row,
                      });
                    }}
                    onDoubleClick={() => promptCellEdit(i, c.name, queued ?? cell)}
                  >
                    {isEditing ? (
                      <input
                        autoFocus
                        className="h-7 w-full rounded border border-border bg-background px-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                        value={editingCell.value}
                        onChange={(e) =>
                          setEditingCell((prev) =>
                            prev
                              ? { ...prev, value: e.target.value }
                              : prev,
                          )
                        }
                        onBlur={() => commitCellValue(editingCell.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitCellValue(editingCell.value);
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setEditingCell(null);
                          }
                        }}
                      />
                    ) : (
                      <div className="flex min-w-0 items-center gap-1">
                        <span className="min-w-0 flex-1 truncate">
                          {renderCellValue(queued ?? cell)}
                        </span>
                        {showFkActions ? (
                          <span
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
      {isDml ? null : (
        <div className="px-3 py-1 text-xs text-muted-foreground" data-testid="result-summary">
          {result.rows.length} {result.rows.length === 1 ? "row" : "rows"}
          {offset > 0 ? " on this page" : ""}
        </div>
      )}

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
                  onClick={() => promptCellEdit(contextMenu.rowIndex, contextMenu.columnName, contextMenu.value)}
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

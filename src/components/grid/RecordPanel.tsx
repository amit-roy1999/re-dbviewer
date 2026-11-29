import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, KeyRound, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IconTip } from "@/components/ui/tooltip";
import { formatCellDisplay } from "@/lib/cellFormat";
import { copyText } from "@/lib/clipboard";
import { fkForColumn, fkTargetFromRow } from "@/lib/fkNavigate";
import { notify } from "@/lib/notify";
import { resultToJson, resultToTsv } from "@/lib/resultExport";
import type { ColumnInfo, ForeignKeyInfo, QueryResult, TableFilter } from "@/types";

export type RecordPanelProps = {
  result: QueryResult;
  visibleCols: { name: string; index: number }[];
  rowIndex: number;
  offset: number;
  columnsMeta?: ColumnInfo[] | null;
  foreignKeys: ForeignKeyInfo[];
  cellOverride?: (rowIndex: number, column: string) => string | undefined;
  onCellEdit?: (rowIndex: number, column: string, value: string) => void;
  onSetNull?: (rowIndex: number, column: string) => void;
  onOpenReferenced?: (table: string, filters: TableFilter[]) => void;
  /** prev/next -> the grid moves its active cell to this row */
  onNavigate: (rowIndex: number) => void;
  /** clicking a field label makes this visible column index active */
  onFocusColumn: (col: number) => void;
};

function Field({
  name,
  text,
  isNull,
  editable,
  onCommit,
}: {
  name: string;
  text: string;
  isNull: boolean;
  editable: boolean;
  onCommit: (v: string) => void;
}) {
  const [draft, setDraft] = useState(text);
  const base = useRef(text);
  const commit = () => {
    if (draft === base.current) return;
    base.current = draft;
    onCommit(draft);
  };
  const multi = text.length > 80 || text.includes("\n") || draft.includes("\n");
  const common = {
    "data-testid": `record-field-${name}`,
    "aria-label": name,
    disabled: !editable,
    value: draft,
    placeholder: isNull ? "NULL" : undefined,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: commit,
  };
  return multi ? (
    <textarea
      {...common}
      rows={4}
      className="w-full resize-y rounded-lg border border-input bg-transparent p-2 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit();
        }
      }}
    />
  ) : (
    <Input
      {...common}
      className="h-7 font-mono text-xs md:text-xs"
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
    />
  );
}

export function RecordPanel({
  result,
  visibleCols,
  rowIndex,
  offset,
  columnsMeta,
  foreignKeys,
  cellOverride,
  onCellEdit,
  onSetNull,
  onOpenReferenced,
  onNavigate,
  onFocusColumn,
}: RecordPanelProps) {
  const row = result.rows[rowIndex];
  const total = result.rows.length;
  if (!row) {
    return (
      <div className="p-3 text-xs text-muted-foreground" data-testid="record-panel">
        Select a cell
      </div>
    );
  }

  const cellValue = (c: { name: string; index: number }) => cellOverride?.(rowIndex, c.name) ?? row[c.index];
  const oneRow = (): QueryResult => ({
    columns: visibleCols.map((c) => c.name),
    rows: [visibleCols.map(cellValue)],
    rowsAffected: null,
  });
  const copy = (text: string) => {
    void copyText(text);
    notify.success("Copied");
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid="record-panel"
      onKeyDown={(e) => {
        if (!e.altKey) return;
        if (e.key === "ArrowUp" && rowIndex > 0) {
          e.preventDefault();
          onNavigate(rowIndex - 1);
        } else if (e.key === "ArrowDown" && rowIndex < total - 1) {
          e.preventDefault();
          onNavigate(rowIndex + 1);
        }
      }}
    >
      <div className="flex items-center gap-1 border-b border-border px-2 py-1 text-xs">
        <span className="mr-auto tabular-nums" data-testid="record-title">
          Row {rowIndex + 1} of {total}
          {offset > 0 ? ` · #${offset + rowIndex + 1}` : ""}
        </span>
        <IconTip label="Previous row (Alt+Up)">
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Previous row" data-testid="record-prev"
            disabled={rowIndex <= 0} onClick={() => onNavigate(rowIndex - 1)}>
            <ChevronLeft />
          </Button>
        </IconTip>
        <IconTip label="Next row (Alt+Down)">
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Next row" data-testid="record-next"
            disabled={rowIndex >= total - 1} onClick={() => onNavigate(rowIndex + 1)}>
            <ChevronRight />
          </Button>
        </IconTip>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2">
        {visibleCols.map((c, i) => {
          const meta = columnsMeta?.find((m) => m.name === c.name);
          const override = cellOverride?.(rowIndex, c.name);
          const raw = row[c.index];
          const isNull = override === undefined && (raw === null || raw === undefined);
          const text = override ?? (isNull ? "" : formatCellDisplay(raw));
          const editable = !!onCellEdit && !meta?.isPk;
          const fk = fkForColumn(foreignKeys, c.name);
          const target = fk ? fkTargetFromRow(fk, visibleCols, row) : null;
          const canNull = !!onSetNull && !meta?.isPk && meta?.nullable !== false && !isNull;
          return (
            <div key={c.name} className="space-y-1" data-testid={`record-row-${c.name}`}>
              <div className="flex items-center gap-1.5 text-xs">
                <button type="button" className="truncate font-mono hover:underline" onClick={() => onFocusColumn(i)}>
                  {c.name}
                </button>
                {meta?.dataType ? <span className="text-muted-foreground">{meta.dataType}</span> : null}
                {meta?.isPk ? <KeyRound className="size-3 text-muted-foreground" aria-label="Primary key" /> : null}
                {fk ? <Link2 className="size-3 text-muted-foreground" aria-label={`Foreign key to ${fk.refTable}`} /> : null}
                <span className="ml-auto flex items-center gap-1">
                  {target && onOpenReferenced ? (
                    <Button type="button" variant="ghost" size="xs" data-testid={`record-open-${c.name}`}
                      onClick={() => onOpenReferenced(target.table, target.filters)}>
                      Open {target.table}
                    </Button>
                  ) : null}
                  {canNull ? (
                    <Button type="button" variant="ghost" size="xs" data-testid={`record-null-${c.name}`}
                      aria-label={`Set ${c.name} to NULL`} onClick={() => onSetNull?.(rowIndex, c.name)}>
                      NULL
                    </Button>
                  ) : null}
                </span>
              </div>
              <Field
                key={`${rowIndex}:${c.name}:${text}`}
                name={c.name}
                text={text}
                isNull={isNull}
                editable={editable}
                onCommit={(v) => onCellEdit?.(rowIndex, c.name, v)}
              />
            </div>
          );
        })}
      </div>

      <div className="flex gap-1 border-t border-border p-2">
        <Button type="button" variant="outline" size="xs" data-testid="record-copy-json"
          onClick={() => copy(resultToJson(oneRow()))}>
          Copy JSON
        </Button>
        <Button type="button" variant="outline" size="xs" data-testid="record-copy-tsv"
          onClick={() => copy(resultToTsv(oneRow()))}>
          Copy TSV
        </Button>
      </div>
    </div>
  );
}

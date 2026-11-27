import { notify } from "@/lib/notify";
import { IconTip } from "@/components/ui/tooltip";
import { memo, useMemo, useState } from "react";
import { Copy, Pencil, Trash2 } from "lucide-react";
import { ResultGrid } from "@/components/ResultGrid";
import { Button } from "@/components/ui/button";
import { docsToResult, parseCellEdit, type MongoDoc } from "@/lib/mongoDocs";
import { toShellText } from "@/lib/mongoShell";
import { copyText } from "@/lib/clipboard";
import type { ColumnValuesLoader, UniqueValue } from "@/types";
import { cn } from "@/lib/utils";

export type ResultMode = "table" | "json";

type Props = {
  docs: MongoDoc[];
  mode: ResultMode;
  offset?: number;
  onLoadUnique?: (column: string) => Promise<UniqueValue[]>;
  onLoadColumnValues?: ColumnValuesLoader;
  onAddFilterValue?: (column: string, value: unknown) => void;
  /** Present when the docs belong to a writable collection with `_id`s. */
  onEdit?: (doc: MongoDoc) => void;
  onClone?: (doc: MongoDoc) => void;
  onDelete?: (docs: MongoDoc[]) => void;
  /** Inline grid edit; receives the full updated document. */
  onReplace?: (doc: MongoDoc) => void;
};

function ModeToggleImpl({ mode, onChange }: { mode: ResultMode; onChange: (m: ResultMode) => void }) {
  return (
    <div className="inline-flex rounded-md border border-border p-0.5" role="group" aria-label="Result view">
      {(["table", "json"] as const).map((m) => (
        <button
          key={m}
          type="button"
          data-testid={`mongo-view-${m}`}
          aria-pressed={mode === m}
          className={cn(
            "rounded px-2 py-0.5 text-xs capitalize",
            mode === m ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
          onClick={() => onChange(m)}
        >
          {m === "json" ? "JSON" : "Table"}
        </button>
      ))}
    </div>
  );
}
export const ModeToggle = memo(ModeToggleImpl);

export function MongoResultView({ docs, mode, offset = 0, onLoadUnique, onLoadColumnValues, onAddFilterValue, onEdit, onClone, onDelete, onReplace }: Props) {
  const result = useMemo(() => docsToResult(docs), [docs]);
  const [selected, setSelected] = useState<number[]>([]);
  const editable = !!(onEdit || onDelete || onClone);

  if (!docs.length) {
    return <div className="p-4 text-xs text-muted-foreground">No documents.</div>;
  }

  if (mode === "json") {
    return (
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2" data-testid="mongo-json-view">
        {docs.map((d, i) => (
          <div key={i} className="group relative rounded-md border border-border bg-muted/20">
            <div className="absolute right-1 top-1 flex gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
              <IconTip label="Copy"><Button aria-label="Copy" size="icon" variant="ghost" className="size-6" onClick={() => void copyText(toShellText(d)).then(() => notify.success("Copied"), () => {})}>
                <Copy className="size-3.5" />
              </Button></IconTip>
              {editable ? (
                <>
                  <IconTip label="Edit"><Button aria-label="Edit" size="icon" variant="ghost" className="size-6" onClick={() => onEdit?.(d)}>
                    <Pencil className="size-3.5" />
                  </Button></IconTip>
                  <IconTip label="Clone"><Button aria-label="Clone" size="icon" variant="ghost" className="size-6" onClick={() => onClone?.(d)}>
                    <Copy className="size-3.5 rotate-90" />
                  </Button></IconTip>
                  <IconTip label="Delete"><Button aria-label="Delete" size="icon" variant="ghost" className="size-6" onClick={() => onDelete?.([d])}>
                    <Trash2 className="size-3.5" />
                  </Button></IconTip>
                </>
              ) : null}
            </div>
            <pre className="overflow-x-auto p-2 font-mono text-xs leading-snug">{toShellText(d)}</pre>
          </div>
        ))}
      </div>
    );
  }

  const selectedDocs = selected.map((i) => docs[i]).filter(Boolean);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {editable && selectedDocs.length ? (
        <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1 text-xs">
          <span className="text-muted-foreground">{selectedDocs.length} selected</span>
          {selectedDocs.length === 1 ? (
            <>
              <Button size="sm" variant="ghost" className="h-6" onClick={() => onEdit?.(selectedDocs[0])}>
                <Pencil className="size-3.5" /> Edit
              </Button>
              <Button size="sm" variant="ghost" className="h-6" onClick={() => onClone?.(selectedDocs[0])}>
                <Copy className="size-3.5" /> Clone
              </Button>
            </>
          ) : null}
          <Button size="sm" variant="ghost" className="h-6 text-destructive" onClick={() => onDelete?.(selectedDocs)}>
            <Trash2 className="size-3.5" /> Delete
          </Button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <ResultGrid
          result={result}
          offset={offset}
          onLoadUnique={onLoadUnique}
          onLoadColumnValues={onLoadColumnValues}
          onAddFilterValue={onAddFilterValue}
          selectedRowIndexes={editable ? selected : undefined}
          onSelectionChange={editable ? setSelected : undefined}
          onRowDelete={editable ? (i) => onDelete?.([docs[i]]) : undefined}
          onDeleteSelected={editable ? (idx) => onDelete?.(idx.map((i) => docs[i])) : undefined}
          onCellEdit={
            onReplace
              ? (rowIndex, column, value) => {
                  const doc = docs[rowIndex];
                  if (!doc || column === "_id") return;
                  onReplace({ ...doc, [column]: parseCellEdit(doc[column], value) });
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}

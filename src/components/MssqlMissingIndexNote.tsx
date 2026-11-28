import { useState } from "react";
import { ChevronDown, ChevronRight, Copy, FileInput } from "lucide-react";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";
import { notify } from "@/lib/notify";
import type { MissingIndex } from "@/lib/mssqlShowplan";

export function MssqlMissingIndexNote({
  missing,
  onCopy,
  onOpenInEditor,
}: {
  missing: MissingIndex[];
  onCopy?: (sql: string) => void;
  onOpenInEditor?: (sql: string) => void;
}) {
  const [open, setOpen] = useState(true);
  if (!missing.length) return null;

  async function copy(sql: string) {
    try {
      await copyText(sql);
      notify.success("CREATE INDEX copied");
      onCopy?.(sql);
    } catch (e) {
      notify.error(String(e));
    }
  }

  return (
    <div
      data-testid="mssql-missing-index"
      className="shrink-0 border-t border-border bg-muted/30 text-xs"
    >
      <button
        type="button"
        className="flex w-full items-center gap-1 px-3 py-1.5 text-left font-medium focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        Missing index suggestions ({missing.length})
      </button>
      {open ? (
        <ul className="max-h-48 space-y-2 overflow-auto px-3 pb-2">
          {missing.map((m, i) => (
            <li key={i} className="rounded-md border border-border bg-background p-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{m.table}</span>
                <span className="text-muted-foreground">
                  est. impact {Math.round(m.impact)}%
                </span>
                <span className="ml-auto flex gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    data-testid="mssql-missing-index-copy"
                    onClick={() => void copy(m.createSql)}
                  >
                    <Copy className="size-3" /> Copy CREATE INDEX
                  </Button>
                  {onOpenInEditor ? (
                    <Button size="xs" variant="outline" onClick={() => onOpenInEditor(m.createSql)}>
                      <FileInput className="size-3" /> Insert in editor
                    </Button>
                  ) : null}
                </span>
              </div>
              <div className="mt-1 text-muted-foreground">
                Keys: {[...m.equality, ...m.inequality].join(", ") || "—"}
                {m.include.length ? ` · Include: ${m.include.join(", ")}` : ""}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

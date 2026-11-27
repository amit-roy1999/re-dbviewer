import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { summarizeExplain } from "@/lib/mongoExplain";

export function MongoExplainDialog({
  explain,
  onClose,
}: {
  explain: Record<string, unknown> | null;
  onClose: () => void;
}) {
  const s = useMemo(() => (explain ? summarizeExplain(explain) : null), [explain]);
  const stat = (label: string, v: number | null) => (
    <div className="rounded-md border border-border p-2">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="font-mono text-sm">{v ?? "—"}</div>
    </div>
  );
  return (
    <Dialog open={explain != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl" data-testid="mongo-explain">
        <DialogHeader>
          <DialogTitle>Explain plan</DialogTitle>
          <DialogDescription>executionStats verbosity</DialogDescription>
        </DialogHeader>
        {s ? (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-1">
              {s.stages.map((st, i) => (
                <Badge key={`${st}-${i}`} variant={st === "COLLSCAN" ? "destructive" : "secondary"}>
                  {st}
                </Badge>
              ))}
              {s.indexes.length ? (
                <span className="ml-2 text-muted-foreground">
                  index: <span className="font-mono text-foreground">{s.indexes.join(", ")}</span>
                </span>
              ) : (
                <span className="ml-2 text-muted-foreground">no index used</span>
              )}
            </div>
            {s.collScan ? (
              <p className="text-amber-600 dark:text-amber-400">
                Collection scan: every document is read. An index on the filtered fields would help.
              </p>
            ) : null}
            <div className="grid grid-cols-4 gap-2">
              {stat("Returned", s.nReturned)}
              {stat("Keys examined", s.keysExamined)}
              {stat("Docs examined", s.docsExamined)}
              {stat("Time (ms)", s.ms)}
            </div>
            <details>
              <summary className="cursor-pointer text-muted-foreground">Raw explain</summary>
              <pre className="mt-1 max-h-[40vh] overflow-auto rounded-md bg-muted/30 p-2 font-mono text-[11px]">
                {JSON.stringify(explain, null, 2)}
              </pre>
            </details>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

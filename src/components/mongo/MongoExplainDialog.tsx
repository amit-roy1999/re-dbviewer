import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { notify } from "@/lib/notify";
import { confirmMongo } from "@/lib/mongoConfirm";
import { toShellInline } from "@/lib/mongoShell";
import type { MongoApi } from "@/lib/mongoApi";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { suggestIndex, summarizeExplain } from "@/lib/mongoExplain";

export function MongoExplainDialog({
  explain,
  onClose,
  request,
  api,
  db,
  coll,
  canCreateIndex = false,
  safeMode = false,
}: {
  explain: Record<string, unknown> | null;
  onClose: () => void;
  request?: { filter?: unknown; sort?: unknown };
  api?: MongoApi;
  db?: string;
  coll?: string;
  canCreateIndex?: boolean;
  safeMode?: boolean;
}) {
  const s = useMemo(() => (explain ? summarizeExplain(explain) : null), [explain]);
  const suggestion = useMemo(() => (s && request ? suggestIndex(s, request) : null), [s, request]);
  const [created, setCreated] = useState(false);
  async function createSuggested() {
    if (!api || !db || !coll || !suggestion) return;
    try {
      if (!(await confirmMongo("write", `Create index on ${coll}: ${toShellInline(suggestion)}?`, safeMode))) return;
      await api.createIndex(db, coll, { keys: suggestion });
      setCreated(true);
      notify.success("Index created");
    } catch (e) {
      notify.error(e instanceof Error ? e.message : String(e));
    }
  }
  const stat = (label: string, v: number | null) => (
    <div className="rounded-md border border-border p-2">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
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
            {suggestion ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2" data-testid="mongo-explain-suggestion">
                <span className="text-muted-foreground">Suggested index</span>
                <span className="font-mono text-foreground">{toShellInline(suggestion)}</span>
                {canCreateIndex && api ? (
                  <Button size="xs" className="ml-auto" disabled={created} onClick={() => void createSuggested()} data-testid="mongo-explain-create-index">
                    <Plus /> {created ? "Index created" : "Create index"}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <div className="grid grid-cols-4 gap-2">
              {stat("Returned", s.nReturned)}
              {stat("Keys examined", s.keysExamined)}
              {stat("Docs examined", s.docsExamined)}
              {stat("Time (ms)", s.ms)}
            </div>
            <details>
              <summary className="cursor-pointer text-muted-foreground">Raw explain</summary>
              <pre className="mt-1 max-h-[40vh] overflow-auto rounded-md bg-muted/30 p-2 font-mono text-xs">
                {JSON.stringify(explain, null, 2)}
              </pre>
            </details>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

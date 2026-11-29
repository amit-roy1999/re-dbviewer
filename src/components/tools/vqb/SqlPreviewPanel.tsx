import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { BarChart3, Copy, ExternalLink, Play, Square } from "lucide-react";
import { AdminTable } from "@/components/tools/AdminTable";
import { BusyBar, useElapsedSeconds } from "@/components/BusyBar";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { copyText } from "@/lib/clipboard";
import { runSql } from "@/lib/dbApi";
import { notify } from "@/lib/notify";
import type { QueryResult } from "@/types";

type Issue = { path: string; message: string };
type Props = {
  connectionId: string;
  sql: string;
  /** same query with the 100-row cap; this is what "Run preview" executes */
  previewSql: string;
  errors: Issue[];
  warnings: Issue[];
  /** shown read-only instead of `sql` when the model can no longer resolve */
  snapshot?: string;
  onOpenInTab(sql: string): void;
  onVisualize?(sql: string): void;
};

export function SqlPreviewPanel({ connectionId, sql, previewSql, errors, warnings, snapshot, onOpenInTab, onVisualize }: Props) {
  const [tab, setTab] = useState("sql");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<QueryResult | null>(null);
  const elapsed = useElapsedSeconds(running);
  const run = useRef(0);
  const shown = snapshot || sql;
  const ok = !!sql && !errors.length && !snapshot;
  useEffect(() => { run.current++; }, [connectionId]);

  const runPreview = async () => {
    const my = ++run.current;
    setTab("preview");
    setRunning(true);
    try {
      const r = await runSql(previewSql, connectionId);
      if (my !== run.current) return;
      setResult(r);
      notify.success(`Preview: ${r.rows.length} rows`);
    } catch (e) {
      if (my === run.current) notify.error(String(e));
    } finally {
      if (my === run.current) setRunning(false);
    }
  };
  const cancel = () => {
    run.current++;
    setRunning(false);
    void invoke("cancel_query", { connectionId }).catch(() => {});
  };

  return (
    <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-2">
        <TabsList>
          <TabsTrigger value="sql" data-testid="vqb-tab-sql">SQL</TabsTrigger>
          <TabsTrigger value="preview" data-testid="vqb-tab-preview">Preview</TabsTrigger>
        </TabsList>
        <div className="ml-auto flex items-center gap-1.5">
          {running ? <span className="text-xs text-muted-foreground">{elapsed}s</span> : null}
          <Button size="xs" variant="outline" data-testid="vqb-copy-sql" disabled={!shown}
            onClick={() => copyText(shown).then(() => notify.success("SQL copied"))}><Copy className="size-3" /> Copy</Button>
          {onVisualize ? (
            <Button size="xs" variant="outline" data-testid="vqb-visualize" disabled={!ok} onClick={() => onVisualize(sql)}>
              <BarChart3 className="size-3" /> Visualize</Button>
          ) : null}
          <Button size="xs" variant="outline" data-testid="vqb-open-tab" disabled={!ok} onClick={() => onOpenInTab(sql)}>
            <ExternalLink className="size-3" /> Open in query tab</Button>
          {running ? (
            <Button size="xs" variant="destructive" data-testid="vqb-cancel-preview" onClick={cancel}><Square className="size-3" /> Cancel</Button>
          ) : (
            <Button size="xs" data-testid="vqb-run-preview" disabled={!ok} onClick={() => void runPreview()}>
              <Play className="size-3" /> Run preview (100)</Button>
          )}
        </div>
      </div>
      <BusyBar active={running} label="Running preview" />
      <TabsContent value="sql" className="min-h-0 flex-1 overflow-auto">
        <pre data-testid="vqb-sql" className="rounded-md bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">{shown}</pre>
        {snapshot ? <p className="text-xs text-destructive">Saved SQL snapshot (read-only): the model no longer matches the schema.</p> : null}
      </TabsContent>
      <TabsContent value="preview" className="min-h-0 flex-1 overflow-auto" data-testid="vqb-preview-result">
        <AdminTable result={result} emptyText={running ? "Running…" : "Click Run preview."} />
      </TabsContent>
      {errors.length || warnings.length ? (
        <ul data-testid="vqb-sql-issues" className="text-xs">
          {errors.map((e, i) => <li key={`e${i}`} className="text-destructive">{e.message}</li>)}
          {warnings.map((e, i) => <li key={`w${i}`} className="text-muted-foreground">⚠ {e.message}</li>)}
        </ul>
      ) : null}
    </Tabs>
  );
}

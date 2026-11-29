import { NativeSelect } from "@/components/ui/native-select";
import { useState } from "react";
import { ArrowDown, ArrowUp, Copy, Loader2, Play, Plus, SquareTerminal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModeToggle, MongoResultView, type ResultMode } from "@/components/mongo/MongoResultView";
import { queryTimeoutMs, type MongoApi } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import type { MongoDoc } from "@/lib/mongoDocs";
import {
  STAGE_OPS,
  buildPipeline,
  isWriteStage,
  moveStage,
  newStage,
  pipelineToShell,
  type PipelineStage,
} from "@/lib/mongoPipeline";
import { copyText } from "@/lib/clipboard";
import { loadPreferences } from "@/lib/preferences";
import { cn } from "@/lib/utils";

type Props = {
  api: MongoApi;
  db: string;
  coll: string;
  collections: string[];
  onCollChange: (coll: string) => void;
  stages: PipelineStage[];
  onStagesChange: (s: PipelineStage[]) => void;
  onOpenInConsole: (text: string) => void;
  safeMode: boolean;
};

const PREVIEW = 20;

export function MongoAggregationBuilder({
  api,
  db,
  coll,
  collections,
  onCollChange,
  stages,
  onStagesChange,
  onOpenInConsole,
  safeMode,
}: Props) {
  const [selected, setSelected] = useState<number | null>(null);
  const [docs, setDocs] = useState<MongoDoc[]>([]);
  const [info, setInfo] = useState("");
  const [error, setError] = useState("");
  const [errorStage, setErrorStage] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [mode, setMode] = useState<ResultMode>("json");

  const update = (i: number, patch: Partial<PipelineStage>) =>
    onStagesChange(stages.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  async function run(upto: number | null) {
    setError("");
    setErrorStage(null);
    let pipeline;
    try {
      pipeline = buildPipeline(stages, upto ?? undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setErrorStage((e as { index?: number }).index ?? null);
      return;
    }
    const writes = pipeline.some((p) => isWriteStage(Object.keys(p)[0]));
    if (writes) {
      if (upto !== null) {
        pipeline = pipeline.filter((p) => !isWriteStage(Object.keys(p)[0]));
      } else if (!(await confirmMongo("write", `This pipeline writes with $out / $merge. Run it on ${coll}?`, safeMode))) {
        return;
      }
    }
    setRunning(true);
    try {
      const r = await api.aggregate(db, coll, pipeline, upto === null ? undefined : PREVIEW, queryTimeoutMs(loadPreferences()));
      setDocs(r.docs);
      setInfo(
        `${upto === null ? "Pipeline" : `Preview after stage ${upto + 1}`}: ${r.docs.length} document(s) · ${r.elapsedMs} ms${writes && upto !== null ? " · write stages skipped" : ""}`,
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  function shellText() {
    try {
      return pipelineToShell(coll, stages);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }

  return (
    <div className="flex h-full min-h-0" data-testid="mongo-aggregation">
      <div className="flex w-[46%] min-w-80 flex-col border-r border-border">
        <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1 text-xs">
          <NativeSelect
            aria-label="Collection"
            className="h-6 rounded border border-border bg-background px-1 text-xs"
            value={coll}
            onChange={(e) => onCollChange(e.target.value)}
          >
            {(collections.includes(coll) ? collections : [coll, ...collections]).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </NativeSelect>
          <Button size="xs" onClick={() => void run(null)} disabled={running} data-testid="mongo-agg-run">
            {running ? <Loader2 className="animate-spin" /> : <Play />} Run
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const t = shellText();
              if (t) void copyText(t);
            }}
          >
            <Copy /> Copy
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const t = shellText();
              if (t) onOpenInConsole(t);
            }}
          >
            <SquareTerminal /> Console
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2">
          {stages.map((s, i) => (
            <div
              key={s.id}
              data-testid={`mongo-stage-${i}`}
              className={cn(
                "rounded-md border bg-card",
                selected === i ? "border-primary" : "border-border",
                errorStage === i && "border-destructive",
                !s.enabled && "opacity-60",
              )}
            >
              <div className="flex items-center gap-1 border-b border-border px-1.5 py-1">
                <span className="w-5 text-center text-xs text-muted-foreground">{i + 1}</span>
                <NativeSelect
                  aria-label={`Stage ${i + 1} operator`}
                  className="h-6 rounded border border-border bg-background px-1 font-mono text-xs"
                  value={s.op}
                  onChange={(e) => update(i, { op: e.target.value })}
                >
                  {STAGE_OPS.map((op) => (
                    <option key={op}>{op}</option>
                  ))}
                </NativeSelect>
                <label className="ml-1 flex items-center gap-1 text-xs text-muted-foreground">
                  <input type="checkbox" checked={s.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} />
                  on
                </label>
                <div className="ml-auto flex">
                  <Button
                    size="xs"
                    variant="ghost"
                    data-testid={`mongo-stage-preview-${i}`}
                    onClick={() => {
                      setSelected(i);
                      void run(i);
                    }}
                  >
                    Preview
                  </Button>
                  <Button size="icon-xs" variant="ghost" aria-label="Move up" onClick={() => onStagesChange(moveStage(stages, i, i - 1))}>
                    <ArrowUp />
                  </Button>
                  <Button size="icon-xs" variant="ghost" aria-label="Move down" onClick={() => onStagesChange(moveStage(stages, i, i + 1))}>
                    <ArrowDown />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Remove stage"
                    onClick={() => onStagesChange(stages.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
              <textarea
                aria-label={`Stage ${i + 1} body`}
                spellCheck={false}
                className="block min-h-16 w-full resize-y bg-transparent p-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                value={s.body}
                onChange={(e) => update(i, { body: e.target.value })}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    setSelected(i);
                    void run(i);
                  }
                }}
              />
            </div>
          ))}
          <Button
            size="xs"
            variant="outline"
            data-testid="mongo-agg-add"
            onClick={() => onStagesChange([...stages, newStage(stages.length ? "$project" : "$match")])}
          >
            <Plus /> Add stage
          </Button>
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-xs">
          <ModeToggle mode={mode} onChange={setMode} />
          <span className="text-muted-foreground" data-testid="mongo-agg-info">
            {info || "Preview a stage or run the pipeline."}
          </span>
        </div>
        {error ? (
          <div className="shrink-0 bg-destructive/10 px-2 py-1 text-xs text-destructive" role="alert">
            {error}
          </div>
        ) : null}
        <MongoResultView docs={docs} mode={mode} />
      </div>
    </div>
  );
}

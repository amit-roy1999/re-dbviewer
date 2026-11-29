import { useEffect, useMemo, useRef, useState } from "react";
import { Eraser, Pause, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";
import { BusyBar } from "@/components/BusyBar";
import type { MongoApi, WatchEvent } from "@/lib/mongoApi";
import { RingBuffer, summarizeChange, type ChangeSummary } from "@/lib/mongoWatch";
import { notify } from "@/lib/notify";

const CAP = 1000;
type Row = { seq: number; raw: Record<string, unknown>; s: ChangeSummary };
const OPS = ["insert", "update", "replace", "delete", "drop", "rename", "invalidate"];

export function MongoWatchTab({ api, db, coll }: { api: MongoApi; db: string; coll?: string }) {
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [fullDoc, setFullDoc] = useState(false);
  const [pipeline, setPipeline] = useState("");
  const [op, setOp] = useState("");
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [dropped, setDropped] = useState(0);
  const [sel, setSel] = useState<number | null>(null);
  const [err, setErr] = useState("");
  const buf = useRef(new RingBuffer<Row>(CAP));
  const seq = useRef(0);
  const pausedRef = useRef(false);
  const stopRef = useRef<(() => Promise<boolean>) | null>(null);

  useEffect(() => () => void stopRef.current?.(), []);

  function onEvent(e: WatchEvent) {
    if (e.type === "batch") {
      const add = e.events.map((raw) => ({ seq: seq.current++, raw, s: summarizeChange(raw) }));
      const d = buf.current.push(add);
      if (d) setDropped((n) => n + d);
      if (!pausedRef.current) setRows(buf.current.toArray());
    } else if (e.type === "error") {
      setErr(e.message);
      notify.error(e.message);
    }
  }

  function start() {
    let pl: unknown[] | undefined;
    if (pipeline.trim()) {
      try {
        const v = JSON.parse(pipeline);
        if (!Array.isArray(v)) throw new Error("Pipeline must be a JSON array");
        pl = v;
      } catch (e) {
        setErr(String(e instanceof Error ? e.message : e));
        return;
      }
    }
    setErr("");
    const w = api.watchStart({ db, coll, pipeline: pl, fullDocument: fullDoc }, onEvent);
    stopRef.current = w.stop;
    setRunning(true);
    w.done
      .catch((e) => {
        setErr(String(e));
        notify.error(String(e));
      })
      .finally(() => {
        if (stopRef.current === w.stop) stopRef.current = null;
        setRunning(false);
      });
  }

  function togglePause() {
    pausedRef.current = !paused;
    setPaused(!paused);
    if (paused) setRows(buf.current.toArray());
  }

  function clear() {
    buf.current.clear();
    setRows([]);
    setDropped(0);
    setSel(null);
  }

  const shown = useMemo(() => {
    const t = text.trim().toLowerCase();
    return rows.filter(
      (r) => (!op || r.s.op === op) && (!t || `${r.s.id} ${r.s.ns} ${r.s.detail}`.toLowerCase().includes(t)),
    );
  }, [rows, op, text]);
  const detail = rows.find((r) => r.seq === sel);

  return (
    <div className="flex h-full min-h-0 flex-col text-xs" data-testid="watch-tab">
      <BusyBar active={running && !paused} label="Watching" />
      <div className="flex flex-wrap items-center gap-2 p-2">
        <span className="font-medium">
          {db}
          {coll ? `.${coll}` : " (database)"}
        </span>
        <label className="flex items-center gap-1">
          <input type="checkbox" data-testid="watch-fulldoc" checked={fullDoc} disabled={running} onChange={(e) => setFullDoc(e.target.checked)} />
          Full document on update
        </label>
        <Input
          className="h-8 max-w-64 text-xs"
          aria-label="Pipeline (JSON array, optional)"
          placeholder='Pipeline, e.g. [{"$match":{"operationType":"insert"}}]'
          data-testid="watch-pipeline"
          value={pipeline}
          disabled={running}
          onChange={(e) => setPipeline(e.target.value)}
        />
        {running ? (
          <Button size="sm" variant="outline" data-testid="watch-stop" onClick={() => void stopRef.current?.()}>
            <Square className="size-3.5" /> Stop
          </Button>
        ) : (
          <Button size="sm" data-testid="watch-start" onClick={start}>
            <Play className="size-3.5" /> Start
          </Button>
        )}
        <IconTip label={paused ? "Resume display" : "Pause display"}>
          <Button size="sm" variant="outline" aria-label={paused ? "Resume display" : "Pause display"} aria-pressed={paused} data-testid="watch-pause" onClick={togglePause}>
            {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          </Button>
        </IconTip>
        <IconTip label="Clear events">
          <Button size="sm" variant="outline" aria-label="Clear events" data-testid="watch-clear" onClick={clear}>
            <Eraser className="size-3.5" />
          </Button>
        </IconTip>
        <NativeSelect aria-label="Filter by operation" data-testid="watch-op" value={op} onChange={(e) => setOp(e.target.value)}>
          <option value="">All operations</option>
          {OPS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </NativeSelect>
        <Input className="h-8 max-w-48 text-xs" aria-label="Filter events" placeholder="Filter id / ns / detail" data-testid="watch-text" value={text} onChange={(e) => setText(e.target.value)} />
        <span className="text-muted-foreground" data-testid="watch-count">
          {shown.length} shown / {rows.length} buffered{dropped ? ` · ${dropped} dropped` : ""}
          {paused ? " · paused" : ""}
        </span>
      </div>
      {err ? (
        <p role="alert" className="px-2 pb-1 text-destructive" data-testid="watch-error">
          {err}
        </p>
      ) : null}
      <div className="grid min-h-0 flex-1 grid-cols-[1fr_minmax(0,1fr)] gap-2 px-2 pb-2">
        <div className="min-h-0 overflow-auto rounded border border-border">
          <table className="w-full text-left" data-testid="watch-table">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="px-2 py-1">Time</th>
                <th className="px-2 py-1">Op</th>
                <th className="px-2 py-1">Namespace</th>
                <th className="px-2 py-1">_id</th>
                <th className="px-2 py-1">Detail</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr
                  key={r.seq}
                  data-testid="watch-row"
                  tabIndex={0}
                  aria-selected={sel === r.seq}
                  className={`cursor-pointer border-t border-border focus-visible:ring-2 focus-visible:ring-ring ${sel === r.seq ? "bg-accent" : ""}`}
                  onClick={() => setSel(r.seq)}
                  onKeyDown={(e) => e.key === "Enter" && setSel(r.seq)}
                >
                  <td className="px-2 py-1 font-mono">{r.s.time}</td>
                  <td className="px-2 py-1">{r.s.op}</td>
                  <td className="px-2 py-1">{r.s.ns}</td>
                  <td className="px-2 py-1 font-mono">{r.s.id}</td>
                  <td className="px-2 py-1 text-muted-foreground">{r.s.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <pre className="min-h-0 overflow-auto rounded border border-border p-2 font-mono" data-testid="watch-detail">
          {detail ? JSON.stringify(detail.raw, null, 2) : "Select an event to see its JSON"}
        </pre>
      </div>
    </div>
  );
}

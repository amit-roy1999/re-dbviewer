import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { notify } from "@/lib/notify";
import { parseMonitorLine, type MonitorLine } from "@/lib/redisInfo";
import type { RedisToolProps } from "./RedisInfoPanel";

const MAX_BUFFER = 1000;

export default function RedisProfilerPanel({ api, connection, visible }: RedisToolProps) {
  const [lines, setLines] = useState<MonitorLine[]>([]);
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState("");
  const cancelRef = useRef<(() => Promise<boolean>) | null>(null);
  const allowed = connection.permissions.allowDdl;

  const stop = useCallback(() => {
    void cancelRef.current?.().catch(() => {});
    cancelRef.current = null;
  }, []);

  function start() {
    if (cancelRef.current) return;
    setRunning(true);
    const job = api.monitor({ maxLines: 10000, maxSecs: 300 }, (e) => {
      if (e.kind !== "monitor") return;
      const parsed = e.lines.map(parseMonitorLine).filter((l): l is MonitorLine => !!l);
      if (parsed.length) setLines((p) => [...p, ...parsed].slice(-MAX_BUFFER));
    });
    cancelRef.current = job.cancel;
    job.done
      .catch((e) => notify.error(String(e)))
      .finally(() => {
        if (cancelRef.current === job.cancel) cancelRef.current = null;
        setRunning(false);
      });
  }

  useEffect(() => {
    if (!visible) stop();
  }, [visible, stop]);
  useEffect(() => stop, [stop]);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? lines.filter((l) => l.command.toLowerCase().includes(f)) : lines;
  }, [lines, filter]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3" data-testid="redis-profiler-panel">
      <div className="flex items-center gap-2">
        {running ? (
          <Button type="button" size="sm" variant="outline" onClick={stop}>
            Stop
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={!allowed}
            title={allowed ? undefined : "DDL permission required for MONITOR"}
            onClick={start}
          >
            Start
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={() => setLines([])}>
          Clear
        </Button>
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter commands"
          aria-label="Filter commands"
          className="h-8 max-w-xs font-mono text-xs"
        />
        <span className="text-xs text-muted-foreground">
          {running ? "Monitoring (max 300 s)" : "Stopped"} · {shown.length} of {lines.length} lines
        </span>
      </div>
      <p className="text-xs text-muted-foreground">MONITOR slows the server; only the last {MAX_BUFFER} lines are kept.</p>
      <ul className="min-h-0 flex-1 overflow-auto rounded-md border border-border font-mono text-xs">
        {shown.map((l, i) => (
          <li key={i} className="flex gap-2 border-b border-border/50 px-2 py-0.5">
            <span className="shrink-0 text-muted-foreground">{new Date(l.ts * 1000).toLocaleTimeString()}</span>
            <span className="shrink-0 text-muted-foreground">db{l.db}</span>
            <span className="shrink-0 text-muted-foreground">{l.client}</span>
            <span className="min-w-0 break-all">{l.command}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

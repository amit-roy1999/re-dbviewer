import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { hitRate, infoSummary, parseRedisInfo, type InfoSummary } from "@/lib/redisInfo";
import { notify } from "@/lib/notify";
import type { redisApi } from "@/lib/redisApi";
import type { SavedConnection } from "@/types";

export type RedisToolProps = {
  api: ReturnType<typeof redisApi>;
  connection: SavedConnection;
  visible: boolean;
  onOpenKey?: (key: string) => void;
};

const POLL_MS = 2000;
const HISTORY = 60;

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ["KiB", "MiB", "GiB", "TiB"];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(1)} ${u[i]}`;
}

function fmtUptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

function Card({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border p-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-mono text-sm" data-testid={`info-${label}`}>{value}</div>
    </div>
  );
}

export default function RedisInfoPanel({ api, visible }: RedisToolProps) {
  const [sum, setSum] = useState<InfoSummary | null>(null);
  const [ops, setOps] = useState<number[]>([]);
  const failed = useRef(false);

  const poll = useCallback(async () => {
    try {
      const s = infoSummary(parseRedisInfo(await api.infoRaw()));
      setSum(s);
      setOps((o) => [...o, s.stats.opsPerSec].slice(-HISTORY));
      failed.current = false;
    } catch (e) {
      if (!failed.current) notify.error(String(e), { id: "redis-info" });
      failed.current = true;
    }
  }, [api]);

  useEffect(() => {
    if (!visible) return;
    void poll();
    const t = window.setInterval(() => void poll(), POLL_MS);
    return () => window.clearInterval(t);
  }, [visible, poll]);

  if (!sum) return <div className="p-3 text-xs text-muted-foreground">Loading server info…</div>;
  const max = Math.max(1, ...ops);
  const pts = ops.map((v, i) => `${(i / Math.max(1, HISTORY - 1)) * 200},${28 - (v / max) * 26}`).join(" ");
  const hr = sum.stats.hitRate ?? hitRate(0, 0);
  return (
    <div className="flex flex-col gap-3 overflow-auto p-3" data-testid="redis-info-panel">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>
          Redis {sum.server.version} · {sum.server.mode} · {sum.server.role} · up {fmtUptime(sum.server.uptimeSeconds)}
        </span>
        <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={() => void poll()}>
          Refresh
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Card label="ops/s" value={String(sum.stats.opsPerSec)} />
        <Card label="hit rate" value={hr == null ? "n/a" : `${(hr * 100).toFixed(1)}%`} />
        <Card label="clients" value={`${sum.clients.connected} (${sum.clients.blocked} blocked)`} />
        <Card
          label="memory"
          value={`${fmtBytes(sum.memory.used)}${sum.memory.max ? ` / ${fmtBytes(sum.memory.max)}` : ""}`}
        />
        <Card label="peak memory" value={fmtBytes(sum.memory.peak)} />
        <Card label="fragmentation" value={sum.memory.fragmentation.toFixed(2)} />
        <Card label="evicted" value={String(sum.stats.evicted)} />
        <Card label="expired" value={String(sum.stats.expired)} />
      </div>
      <svg viewBox="0 0 200 30" className="h-10 w-full max-w-md text-primary" role="img" aria-label="ops per second history">
        <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Keyspace</TableHead>
            <TableHead>Keys</TableHead>
            <TableHead>With TTL</TableHead>
            <TableHead>Avg TTL (ms)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sum.keyspace.map((k) => (
            <TableRow key={k.db}>
              <TableCell className="font-mono text-xs">{k.db}</TableCell>
              <TableCell className="text-xs">{k.keys}</TableCell>
              <TableCell className="text-xs">{k.expires}</TableCell>
              <TableCell className="text-xs">{k.avgTtl}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

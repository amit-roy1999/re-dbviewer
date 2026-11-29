import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { confirmMongo } from "@/lib/mongoConfirm";
import { notify } from "@/lib/notify";
import type { SlowlogEntry } from "@/lib/redisApi";
import type { RedisToolProps } from "./RedisInfoPanel";

export default function RedisSlowlogPanel({ api, connection, visible, onOpenKey }: RedisToolProps) {
  const [count, setCount] = useState(64);
  const [rows, setRows] = useState<SlowlogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const canReset = connection.permissions.allowDdl;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await api.slowlog(count));
    } catch (e) {
      notify.error(String(e));
    } finally {
      setLoading(false);
    }
  }, [api, count]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  async function reset() {
    if (!(await confirmMongo("destructive", "SLOWLOG RESET clears the server slow log. Continue?", !!connection.config.safeMode))) return;
    try {
      await api.slowlogReset();
      notify.success("Slow log reset");
      await load();
    } catch (e) {
      notify.error(String(e));
    }
  }

  return (
    <div className="flex min-h-0 flex-col gap-2 p-3" data-testid="redis-slowlog-panel">
      <div className="flex items-center gap-2">
        <NativeSelect aria-label="Entries" value={count} onChange={(e) => setCount(Number(e.target.value))}>
          {[32, 64, 128, 512].map((n) => (
            <option key={n} value={n}>
              Last {n}
            </option>
          ))}
        </NativeSelect>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void load()}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canReset}
          title={canReset ? undefined : "DDL permission required"}
          onClick={() => void reset()}
        >
          Reset
        </Button>
      </div>
      <div className="min-h-0 overflow-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead>Time</TableHead>
              <TableHead>Duration</TableHead>
              <TableHead>Command</TableHead>
              <TableHead>Client</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="text-xs">{r.id}</TableCell>
                <TableCell className="text-xs">{new Date(r.ts * 1000).toLocaleTimeString()}</TableCell>
                <TableCell className="text-xs">{(r.durationUs / 1000).toFixed(2)} ms</TableCell>
                <TableCell className="max-w-md truncate font-mono text-xs">
                  {r.args.join(" ")}
                  {onOpenKey && r.args.length > 1 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="link"
                      className="ml-2 h-auto p-0 text-xs"
                      onClick={() => onOpenKey(r.args[1])}
                    >
                      Open key
                    </Button>
                  ) : null}
                </TableCell>
                <TableCell className="text-xs">{r.client || r.name}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rows.length === 0 && !loading ? <p className="p-2 text-xs text-muted-foreground">No slow log entries.</p> : null}
      </div>
    </div>
  );
}

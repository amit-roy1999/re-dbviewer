import { useEffect, useRef, useState } from "react";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { useElapsedSeconds } from "@/components/BusyBar";
import { notify } from "@/lib/notify";
import type { BulkAction, BulkResult } from "@/lib/redisApi";
import type { RedisToolProps } from "./RedisInfoPanel";

type Act = Exclude<BulkAction, "count">;
const LABEL: Record<Act, string> = { delete: "Delete", expire: "Set TTL", persist: "Remove TTL" };

async function confirmAsk(message: string, safeMode: boolean): Promise<boolean> {
  const title = safeMode ? "Safe mode confirmation" : "Confirm bulk operation";
  try {
    return await confirmNative(message, { title, kind: "warning" });
  } catch {
    return window.confirm(message);
  }
}

export default function RedisBulkPanel({ api, connection, visible }: RedisToolProps) {
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<Act>("delete");
  const [ttl, setTtl] = useState("3600");
  const [running, setRunning] = useState(false);
  const [prog, setProg] = useState<{ scanned: number; total: number } | null>(null);
  const [dry, setDry] = useState<{ pattern: string; matched: number } | null>(null);
  const [result, setResult] = useState<string>("");
  const cancelRef = useRef<(() => Promise<boolean>) | null>(null);
  const elapsed = useElapsedSeconds(running);
  const perms = connection.permissions;
  const safeMode = !!connection.config.safeMode;
  const p = pattern.trim();
  const ttlSecs = Number(ttl);
  const allowedAction = action === "delete" ? perms.allowDelete : perms.allowUpdate;
  const ttlOk = action !== "expire" || (Number.isFinite(ttlSecs) && ttlSecs > 0);

  const cancel = () => {
    void cancelRef.current?.().catch(() => {});
  };
  useEffect(() => {
    if (!visible) cancel();
  }, [visible]);
  useEffect(() => cancel, []);

  async function run(a: BulkAction): Promise<BulkResult | null> {
    setRunning(true);
    setProg(null);
    const job = api.bulk(
      { pattern: p, action: a, ttlMs: a === "expire" ? Math.round(ttlSecs * 1000) : undefined },
      (e) => {
        if (e.kind === "progress") setProg({ scanned: e.scanned, total: e.total });
      },
    );
    cancelRef.current = job.cancel;
    try {
      return await job.done;
    } catch (e) {
      notify.error(String(e));
      return null;
    } finally {
      cancelRef.current = null;
      setRunning(false);
    }
  }

  async function dryRun() {
    const r = await run("count");
    if (!r) return;
    setDry(r.cancelled ? null : { pattern: p, matched: r.matched });
    setResult(r.cancelled ? "Dry run cancelled." : `${r.matched} key(s) match ${p}`);
  }

  async function apply() {
    if (!dry || dry.pattern !== p) return;
    const what = action === "expire" ? `set TTL ${ttlSecs}s on` : action === "persist" ? "remove TTL from" : "DELETE";
    if (!(await confirmAsk(`${what} ${dry.matched} key(s) matching "${p}"?`, safeMode))) return;
    const r = await run(action);
    if (!r) return;
    const msg = `${LABEL[action]}: ${r.affected} of ${r.matched} key(s)${r.cancelled ? " (cancelled)" : ""}`;
    setResult(msg);
    setDry(null);
    notify.success(msg);
  }

  const ready = !!p && !running;
  return (
    <div className="flex flex-col gap-3 p-3" data-testid="redis-bulk-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          placeholder="Key pattern, e.g. session:*"
          aria-label="Key pattern"
          className="h-8 w-64 font-mono text-xs"
        />
        <NativeSelect aria-label="Action" value={action} onChange={(e) => setAction(e.target.value as Act)}>
          <option value="delete">Delete</option>
          <option value="expire">Set TTL</option>
          <option value="persist">Remove TTL</option>
        </NativeSelect>
        {action === "expire" ? (
          <Input
            value={ttl}
            onChange={(e) => setTtl(e.target.value)}
            aria-label="TTL seconds"
            className="h-8 w-24 font-mono text-xs"
          />
        ) : null}
        <Button type="button" size="sm" variant="outline" disabled={!ready || !perms.allowSelect} onClick={() => void dryRun()}>
          Dry run
        </Button>
        <Button
          type="button"
          size="sm"
          variant={action === "delete" ? "destructive" : "default"}
          disabled={!ready || !allowedAction || !ttlOk || !dry || dry.pattern !== p}
          title={allowedAction ? undefined : "Not permitted on this connection"}
          onClick={() => void apply()}
        >
          {LABEL[action]}
        </Button>
        {running ? (
          <>
            <Button type="button" size="sm" variant="outline" onClick={cancel}>
              Cancel
            </Button>
            <span className="text-xs text-muted-foreground">{elapsed}s</span>
          </>
        ) : null}
      </div>
      {running ? (
        prog && prog.total > 0 ? (
          <Progress value={Math.min(prog.scanned, prog.total)} max={prog.total} label="Scanning keys" detail={`${prog.scanned}/${prog.total}`} />
        ) : (
          <Progress indeterminate label="Scanning keys" />
        )
      ) : null}
      <p className="text-xs text-muted-foreground" role="status">
        {result || "Run a dry run first: it counts matching keys without changing anything."}
      </p>
    </div>
  );
}

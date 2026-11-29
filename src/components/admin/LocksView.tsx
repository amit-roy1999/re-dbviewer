import { useEffect, useMemo, useState } from "react";
import { Skull } from "lucide-react";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import type { QueryResult, SavedConnection } from "@/types";
import { runSql } from "@/lib/dbApi";
import { notify } from "@/lib/notify";
import { locksSql, terminateSql } from "@/lib/adminSqlPg";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { AdminHeader, DdlGate, records, str, useSql } from "@/components/admin/MaintenanceView";

export type LockRow = {
  id: string;
  blockedBy: string[];
  user: string;
  state: string;
  wait: string;
  duration: string;
  query: string;
};

export function lockRows(r: QueryResult | null): LockRow[] {
  return records(r).map((x) => ({
    id: str(x.id),
    blockedBy: str(x.blocked_by).split(",").map((s) => s.trim()).filter(Boolean),
    user: str(x.user),
    state: str(x.state),
    wait: str(x.wait),
    duration: str(x.duration),
    query: str(x.query),
  }));
}

/** Flatten blockers -> blocked into depth-first order. Cycles are guarded by a visited set. */
export function buildLockTree(rows: LockRow[]): { row: LockRow; depth: number }[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const children = new Map<string, LockRow[]>();
  for (const r of rows)
    for (const b of r.blockedBy) if (byId.has(b)) children.set(b, [...(children.get(b) ?? []), r]);
  const out: { row: LockRow; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (r: LockRow, depth: number) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push({ row: r, depth });
    for (const c of children.get(r.id) ?? []) walk(c, depth + 1);
  };
  for (const r of rows) if (!r.blockedBy.some((b) => byId.has(b))) walk(r, 0);
  for (const r of rows) walk(r, 0); // leftover = pure cycles
  return out;
}

export function LocksView({ connection }: { connection: SavedConnection }) {
  const engine = connection.engine;
  const canKill = connection.permissions.allowDdl;
  const sql = useMemo(() => {
    try {
      return locksSql(engine);
    } catch {
      return null;
    }
  }, [engine]);
  const { result, error, busy, load } = useSql(connection, sql);
  const [auto, setAuto] = useState(true);
  const [msg, setMsg] = useState("");
  const tree = useMemo(() => buildLockTree(lockRows(result)), [result]);

  useEffect(() => {
    if (!auto) return;
    const t = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(t);
  }, [auto, load]);

  async function terminate(r: LockRow) {
    let stmt: string;
    try {
      stmt = terminateSql(engine, r.id);
    } catch (e) {
      notify.error(String(e));
      return;
    }
    const ok = await confirmNative(`Terminate session ${r.id}?\n\n${stmt}`, {
      title: "Terminate session",
      kind: "warning",
    });
    if (!ok) return;
    try {
      await runSql(stmt, connection.id);
      setMsg(`Terminated session ${r.id}.`);
      notify.success(`Terminated session ${r.id}.`);
      await load();
    } catch (e) {
      setMsg(String(e));
      notify.error(String(e));
    }
  }

  if (!sql)
    return (
      <div className="p-4">
        <Alert>
          <AlertDescription>Locks view is not available for {engine}.</AlertDescription>
        </Alert>
      </div>
    );

  return (
    <div data-testid="locks-view" className="flex h-full min-h-0 flex-col">
      <AdminHeader title="Locks / Blocking" busy={busy} onRefresh={() => void load()}>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input
            type="checkbox"
            className="size-3.5 accent-primary"
            checked={auto}
            onChange={(e) => setAuto(e.target.checked)}
          />
          Auto-refresh (5s)
        </label>
      </AdminHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
        {msg ? (
          <Alert>
            <AlertDescription>{msg}</AlertDescription>
          </Alert>
        ) : null}
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto rounded-md border border-border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted text-left">
              <tr>
                {["Session", "User", "State", "Wait", "Duration", "Query", ""].map((h) => (
                  <th key={h || "act"} className="px-2 py-1.5 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tree.map(({ row, depth }) => (
                <tr key={row.id} data-testid="lock-row" data-depth={depth} className="border-t border-border">
                  <td className="px-2 py-1 font-mono" style={{ paddingLeft: 8 + depth * 16 }}>
                    {depth > 0 ? "└ " : ""}
                    {row.id}
                  </td>
                  <td className="px-2 py-1">{row.user}</td>
                  <td className="px-2 py-1">{row.state}</td>
                  <td className="px-2 py-1">{row.wait}</td>
                  <td className="px-2 py-1 font-mono">{row.duration}</td>
                  <td className="max-w-[28rem] truncate px-2 py-1 font-mono" title={row.query}>
                    {row.query}
                  </td>
                  <td className="px-2 py-1">
                    <DdlGate allowed={canKill}>
                      <Button
                        size="xs"
                        variant="destructive"
                        disabled={!canKill || busy}
                        aria-label={`Terminate ${row.id}`}
                        onClick={() => void terminate(row)}
                      >
                        <Skull className="size-3" />
                        Terminate
                      </Button>
                    </DdlGate>
                  </td>
                </tr>
              ))}
              {!tree.length && !busy && !error ? (
                <tr>
                  <td colSpan={7} className="px-2 py-3 text-center text-muted-foreground">
                    No blocking sessions.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

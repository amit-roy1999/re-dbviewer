import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Play, RefreshCw, Square } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import type { QueryResult, SavedConnection } from "@/types";
import { runSql } from "@/lib/dbApi";
import { notify } from "@/lib/notify";
import {
  MAINT_OPS,
  MYSQL_MAINT_TABLES_SQL,
  PG_STAT_TABLES_SQL,
  isMy,
  maintenanceSql,
  type MaintOp,
} from "@/lib/adminSqlPg";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { IconTip } from "@/components/ui/tooltip";
import { useElapsedSeconds } from "@/components/BusyBar";
import { cn } from "@/lib/utils";

/* ---- Small helpers shared by the PG/MySQL admin views in this folder ---- */

/** Header bar matching AdminWorkbench's PanelHeader. */
export function AdminHeader({
  title,
  busy,
  onRefresh,
  children,
}: {
  title: string;
  busy?: boolean;
  onRefresh?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="ml-auto flex items-center gap-1.5">
        {children}
        {onRefresh ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onRefresh}>
            <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
            Refresh
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Wraps a (possibly disabled) control with a tooltip explaining why it is disabled. */
export function DdlGate({ allowed, children }: { allowed: boolean; children: ReactNode }) {
  if (allowed) return <>{children}</>;
  return (
    <IconTip label="DDL permission required">
      <span className="inline-flex" tabIndex={0}>
        {children}
      </span>
    </IconTip>
  );
}

/** Run one read statement through runSql and keep result/error/busy. `sql` null = idle. */
export function useSql(connection: SavedConnection, sql: string | null) {
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!sql) return;
    setBusy(true);
    setError("");
    try {
      setResult(await runSql(sql, connection.id));
    } catch (e) {
      setResult(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [sql, connection.id]);
  useEffect(() => {
    void load();
  }, [load]);
  return { result, error, busy, load };
}

/** Rows as lowercase-keyed objects. */
export function records(r: QueryResult | null): Record<string, unknown>[] {
  if (!r) return [];
  const cols = r.columns.map((c) => c.toLowerCase());
  return r.rows.map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}

export const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
export const truthy = (v: unknown) => v === true || v === 1 || /^(t|true|1|yes|on)$/i.test(str(v));

/* ---- Maintenance view ---- */

type Outcome = { table: string; ok: boolean; message: string };
const keyOf = (schema: string, table: string) => `${schema}\u0000${table}`;

export function MaintenanceView({ connection }: { connection: SavedConnection }) {
  const engine = connection.engine;
  const canRun = connection.permissions.allowDdl;
  const ops = MAINT_OPS[engine] ?? [];
  const { result, error, busy, load } = useSql(
    connection,
    isMy(engine) ? MYSQL_MAINT_TABLES_SQL : PG_STAT_TABLES_SQL,
  );
  const tables = useMemo(
    () => records(result).map((r) => ({ schema: str(r.schema), name: str(r.table), row: r })),
    [result],
  );
  const [op, setOp] = useState<MaintOp>(ops[0]?.op ?? "vacuum");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [current, setCurrent] = useState("");
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const cancelled = useRef(false);
  const elapsed = useElapsedSeconds(running);
  const opInfo = ops.find((o) => o.op === op);

  function toggle(k: string) {
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  }

  async function run() {
    const chosen = tables.filter((t) => picked.has(keyOf(t.schema, t.name)));
    if (!chosen.length) return;
    const stmts = chosen.map((t) => ({ t, sql: maintenanceSql(engine, op, t) }));
    const ok = await confirmNative(
      `Run ${opInfo?.label ?? op} on ${stmts.length} table(s)?\n\n${stmts.map((s) => s.sql).join("\n")}${opInfo?.warn ? `\n\nWarning: ${opInfo.warn}.` : ""}`,
      { title: "Maintenance", kind: "warning" },
    );
    if (!ok) return;
    cancelled.current = false;
    setOutcomes([]);
    setDone(0);
    setTotal(stmts.length);
    setRunning(true);
    const out: Outcome[] = [];
    for (const { t, sql } of stmts) {
      if (cancelled.current) break;
      const label = t.schema ? `${t.schema}.${t.name}` : t.name;
      setCurrent(label);
      try {
        const r = await runSql(sql, connection.id);
        const mi = r.columns.findIndex((c) => c.toLowerCase() === "msg_text");
        const msg = mi >= 0 && r.rows.length ? str(r.rows[r.rows.length - 1][mi]) : "OK";
        out.push({ table: label, ok: true, message: msg });
      } catch (e) {
        const m = String(e);
        out.push({
          table: label,
          ok: false,
          message: /transaction block/i.test(m) ? `${m} (Commit or roll back first.)` : m,
        });
      }
      setOutcomes([...out]);
      setDone(out.length);
    }
    setRunning(false);
    setCurrent("");
    const failed = out.filter((o) => !o.ok).length;
    if (failed) notify.error(`${failed} of ${out.length} table(s) failed.`);
    else notify.success(`${opInfo?.label ?? op} finished on ${out.length} table(s).`);
    void load();
  }

  function cancel() {
    cancelled.current = true;
    void invoke("cancel_query", { connectionId: connection.id }).catch(() => undefined);
  }

  const cols = isMy(engine)
    ? ["table_rows", "data_free", "update_time"]
    : ["dead_tuples", "last_vacuum", "last_autovacuum", "last_analyze"];

  return (
    <div data-testid="maintenance-view" className="flex h-full min-h-0 flex-col">
      <AdminHeader title="Maintenance" busy={busy || running} onRefresh={() => void load()}>
        <NativeSelect
          aria-label="Maintenance operation"
          value={op}
          disabled={running}
          onChange={(e) => setOp(e.target.value as MaintOp)}
        >
          {ops.map((o) => (
            <option key={o.op} value={o.op}>
              {o.label}
            </option>
          ))}
        </NativeSelect>
        <DdlGate allowed={canRun}>
          <Button size="sm" disabled={!canRun || running || picked.size === 0} onClick={() => void run()}>
            <Play className="size-3.5" />
            Run
          </Button>
        </DdlGate>
        {running ? (
          <Button size="sm" variant="outline" onClick={cancel}>
            <Square className="size-3.5" />
            Cancel
          </Button>
        ) : null}
      </AdminHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
        {opInfo?.warn ? (
          <Alert>
            <AlertDescription>{opInfo.label}: {opInfo.warn}.</AlertDescription>
          </Alert>
        ) : null}
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {running ? (
          <Progress
            label={`${current || "Starting"} · ${elapsed}s`}
            value={total > 1 ? done : null}
            max={total || 1}
            indeterminate={total <= 1}
            detail={total > 1 ? `${done} / ${total}` : undefined}
          />
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto rounded-md border border-border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted text-left">
              <tr>
                <th className="w-8 px-2 py-1.5">
                  <input
                    type="checkbox"
                    aria-label="Select all tables"
                    className="size-3.5 accent-primary"
                    disabled={running}
                    checked={tables.length > 0 && picked.size === tables.length}
                    onChange={(e) =>
                      setPicked(e.target.checked ? new Set(tables.map((t) => keyOf(t.schema, t.name))) : new Set())
                    }
                  />
                </th>
                <th className="px-2 py-1.5 font-medium">Table</th>
                {cols.map((c) => (
                  <th key={c} className="px-2 py-1.5 font-medium">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tables.map((t) => {
                const k = keyOf(t.schema, t.name);
                const label = t.schema ? `${t.schema}.${t.name}` : t.name;
                return (
                  <tr key={k} className="border-t border-border">
                    <td className="px-2 py-1">
                      <input
                        type="checkbox"
                        aria-label={`Select ${label}`}
                        className="size-3.5 accent-primary"
                        disabled={running}
                        checked={picked.has(k)}
                        onChange={() => toggle(k)}
                      />
                    </td>
                    <td className="px-2 py-1 font-mono">{label}</td>
                    {cols.map((c) => (
                      <td key={c} className="px-2 py-1 font-mono text-muted-foreground">
                        {str(t.row[c])}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {!tables.length && !busy ? (
                <tr>
                  <td colSpan={cols.length + 2} className="px-2 py-3 text-center text-muted-foreground">
                    No tables.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {outcomes.length ? (
          <ul className="max-h-40 shrink-0 space-y-1 overflow-auto text-xs" aria-label="Results">
            {outcomes.map((o) => (
              <li key={o.table} className={cn("font-mono", o.ok ? "text-muted-foreground" : "text-destructive")}>
                {o.ok ? "OK" : "FAILED"} {o.table}: {o.message}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

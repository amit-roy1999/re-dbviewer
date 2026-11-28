import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { RefreshCw, Skull } from "lucide-react";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import type { QueryResult, SavedConnection } from "@/types";
import { runSql } from "@/lib/dbApi";
import type { AdminViewId } from "@/lib/adminNav";
import {
  MSSQL_FRAGMENTATION_SQL,
  MSSQL_VIEWS,
  mssqlKillSql,
  type MssqlViewId,
} from "@/lib/adminSqlMssql";
import { notify } from "@/lib/notify";
import { AdminTable } from "@/components/tools/AdminTable";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const STATE_HINT =
  "Needs VIEW SERVER STATE (SQL Server 2019 and earlier) or VIEW SERVER PERFORMANCE STATE (2022+).";
const AGENT_MSG =
  "SQL Server Agent not available or no permission (SQLAgentReaderRole in msdb).";
const AUTO_REFRESH_MS = 5000;

/** Views that refresh on a timer (like Query Monitor). */
const AUTO: MssqlViewId[] = ["connections", "locks", "queryMonitorRunning"];

function errorText(view: MssqlViewId, err: string): string {
  if (view === "mssqlJobs") return `${AGENT_MSG} ${err}`;
  return /VIEW (SERVER|DATABASE)|permission|denied/i.test(err) ? `${err} ${STATE_HINT}` : err;
}

function Header({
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

function SectionsView({
  viewId,
  connection,
  extra,
}: {
  viewId: MssqlViewId;
  connection: SavedConnection;
  extra?: (reload: () => void) => ReactNode;
}) {
  const def = MSSQL_VIEWS[viewId];
  const [results, setResults] = useState<(QueryResult | null)[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const canKill = connection.permissions.allowDdl;

  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const res: (QueryResult | null)[] = [];
    const errs: string[] = [];
    for (const s of def.sections) {
      try {
        res.push(await runSql(s.sql, connection.id));
        errs.push("");
      } catch (e) {
        res.push(null);
        errs.push(errorText(viewId, String(e)));
      }
    }
    setResults(res);
    setErrors(errs);
    setBusy(false);
    inFlight.current = false;
  }, [def, viewId, connection.id]);

  useEffect(() => {
    void load();
    if (!AUTO.includes(viewId)) return;
    const t = window.setInterval(() => void load(), AUTO_REFRESH_MS);
    return () => window.clearInterval(t);
  }, [load, viewId]);

  async function kill(row: unknown[], cols: string[]) {
    const raw = row[cols.indexOf(def.killColumn ?? "")];
    let sql: string;
    try {
      sql = mssqlKillSql(raw);
    } catch (e) {
      notify.error(String(e));
      return;
    }
    const ok = await confirmNative(`${sql}? The session's open transaction is rolled back.`, {
      title: "Kill session",
      kind: "warning",
    }).catch(() => window.confirm(`${sql}?`));
    if (!ok) return;
    try {
      await runSql(sql, connection.id);
      notify.success(`Killed session ${String(raw)}.`);
      await load();
    } catch (e) {
      notify.error(String(e));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid={`mssql-admin-${viewId}`}>
      <Header title={def.title} busy={busy} onRefresh={() => void load()}>
        {extra?.(() => void load())}
      </Header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
        {def.sections.map((s, i) => (
          <section key={s.label} className="flex min-h-0 flex-col gap-1.5">
            {def.sections.length > 1 || s.label !== def.title ? (
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {s.label}
              </h3>
            ) : null}
            {errors[i] ? (
              <Alert variant="destructive">
                <AlertDescription>{errors[i]}</AlertDescription>
              </Alert>
            ) : (
              <AdminTable
                fill={def.sections.length === 1}
                result={results[i] ?? null}
                emptyText={s.emptyText}
                actionLabel={def.killColumn ? "Kill" : undefined}
                action={
                  def.killColumn
                    ? (row, cols) => (
                        <Button
                          size="xs"
                          variant="destructive"
                          disabled={busy || !canKill}
                          title={canKill ? undefined : "Requires DDL permission"}
                          onClick={() => void kill(row, cols)}
                        >
                          <Skull className="size-3" />
                          Kill
                        </Button>
                      )
                    : undefined
                }
              />
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

function QueryMonitor({ connection }: { connection: SavedConnection }) {
  const [pane, setPane] = useState<"running" | "recent">("running");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-4 py-1.5">
        <Button
          size="xs"
          variant={pane === "running" ? "secondary" : "ghost"}
          onClick={() => setPane("running")}
        >
          Running now
        </Button>
        <Button
          size="xs"
          variant={pane === "recent" ? "secondary" : "ghost"}
          onClick={() => setPane("recent")}
        >
          Recent / top
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <SectionsView
          key={pane}
          viewId={pane === "running" ? "queryMonitorRunning" : "queryMonitorRecent"}
          connection={connection}
        />
      </div>
    </div>
  );
}

function IndexesView({ connection }: { connection: SavedConnection }) {
  const [frag, setFrag] = useState<QueryResult | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function scan() {
    setBusy(true);
    setErr("");
    try {
      setFrag(await runSql(MSSQL_FRAGMENTATION_SQL, connection.id));
    } catch (e) {
      setFrag(null);
      setErr(errorText("mssqlIndexes", String(e)));
    }
    setBusy(false);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <SectionsView
          viewId="mssqlIndexes"
          connection={connection}
          extra={() => (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void scan()}>
              {busy ? "Scanning…" : "Check fragmentation"}
            </Button>
          )}
        />
      </div>
      {frag || err ? (
        <div className="flex max-h-72 shrink-0 flex-col gap-1.5 border-t border-border p-3">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Fragmentation (LIMITED scan, indexes over 100 pages)
          </h3>
          {err ? (
            <Alert variant="destructive">
              <AlertDescription>{err}</AlertDescription>
            </Alert>
          ) : (
            <AdminTable result={frag} emptyText="No fragmented indexes over 100 pages." />
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * SQL Server administration body. Mount for `connection.engine === "mssql"`:
 * `<MssqlAdminView view={view} connection={connection} />`.
 * dataExport/dataImport are NOT handled here (the workbench keeps those).
 */
export function MssqlAdminView({
  view,
  connection,
}: {
  view: AdminViewId;
  connection: SavedConnection;
}) {
  switch (view) {
    case "queryMonitor":
      return <QueryMonitor connection={connection} />;
    case "mssqlIndexes":
      return <IndexesView connection={connection} />;
    case "serverStatus":
    case "connections":
    case "locks":
    case "users":
    case "variables":
    case "mssqlDatabases":
    case "mssqlJobs":
    case "waitEvents":
    case "perfDashboard":
    case "replication":
      return <SectionsView key={view} viewId={view} connection={connection} />;
    case "logs":
      return (
        <div className="flex h-full min-h-0 flex-col">
          <Header title="Server Logs" />
          <div className="p-4">
            <Alert>
              <AlertDescription>
                <p className="font-medium">Server Logs is not available from this client.</p>
                <p className="mt-1 text-muted-foreground">
                  xp_readerrorlog needs sysadmin; use SSMS or the container log.
                </p>
              </AlertDescription>
            </Alert>
          </div>
        </div>
      );
    default:
      return (
        <div className="p-4 text-xs text-muted-foreground">
          This view is not available for SQL Server.
        </div>
      );
  }
}

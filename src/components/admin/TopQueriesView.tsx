import { useState } from "react";
import { Download, RotateCcw } from "lucide-react";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import type { SavedConnection } from "@/types";
import { runSql } from "@/lib/dbApi";
import { notify } from "@/lib/notify";
import {
  MYSQL_TOP_QUERIES_SQL,
  PG_STATEMENTS_INSTALLED_SQL,
  PG_STATEMENTS_RESET_SQL,
  PG_TOP_QUERIES_SQL,
  extensionSql,
  isMy,
} from "@/lib/adminSqlPg";
import { AdminTable } from "@/components/tools/AdminTable";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { AdminHeader, DdlGate, records, str, useSql } from "@/components/admin/MaintenanceView";

export function TopQueriesView({ connection }: { connection: SavedConnection }) {
  const my = isMy(connection.engine);
  const canDdl = connection.permissions.allowDdl;
  const installed = useSql(connection, my ? null : PG_STATEMENTS_INSTALLED_SQL);
  const isInstalled = my || Number(str(records(installed.result)[0]?.installed)) > 0;
  const ready = my || (installed.result !== null && isInstalled);
  const top = useSql(connection, ready ? (my ? MYSQL_TOP_QUERIES_SQL : PG_TOP_QUERIES_SQL) : null);
  const [msg, setMsg] = useState("");

  async function exec(sql: string, title: string, okMsg: string) {
    if (!(await confirmNative(`${title}?\n\n${sql}`, { title, kind: "warning" }))) return;
    try {
      await runSql(sql, connection.id);
      setMsg(okMsg);
      notify.success(okMsg);
      await installed.load();
      await top.load();
    } catch (e) {
      setMsg(String(e));
      notify.error(String(e));
    }
  }

  const notInstalled = !my && installed.result !== null && !isInstalled;
  return (
    <div data-testid="top-queries" className="flex h-full min-h-0 flex-col">
      <AdminHeader
        title="Top Queries"
        busy={top.busy || installed.busy}
        onRefresh={() => {
          void installed.load();
          void top.load();
        }}
      >
        {!my && isInstalled ? (
          <DdlGate allowed={canDdl}>
            <Button
              size="sm"
              variant="outline"
              disabled={!canDdl}
              onClick={() => void exec(PG_STATEMENTS_RESET_SQL, "Reset statistics", "pg_stat_statements reset.")}
            >
              <RotateCcw className="size-3.5" />
              Reset
            </Button>
          </DdlGate>
        ) : null}
      </AdminHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
        {msg ? (
          <Alert>
            <AlertDescription>{msg}</AlertDescription>
          </Alert>
        ) : null}
        {installed.error ? (
          <Alert variant="destructive">
            <AlertDescription>{installed.error}</AlertDescription>
          </Alert>
        ) : null}
        {notInstalled ? (
          <Alert>
            <AlertDescription>
              <p className="font-medium">pg_stat_statements not installed</p>
              <p className="mt-1 text-muted-foreground">
                Add pg_stat_statements to shared_preload_libraries, restart the server, then enable the extension.
              </p>
              <div className="mt-2">
                <DdlGate allowed={canDdl}>
                  <Button
                    size="sm"
                    disabled={!canDdl}
                    onClick={() =>
                      void exec(extensionSql("install", "pg_stat_statements"), "Enable pg_stat_statements", "pg_stat_statements enabled.")
                    }
                  >
                    <Download className="size-3.5" />
                    Enable
                  </Button>
                </DdlGate>
              </div>
            </AlertDescription>
          </Alert>
        ) : null}
        {top.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {my
                ? `Could not read statement digests (needs performance_schema). ${top.error}`
                : `Could not read pg_stat_statements (is it in shared_preload_libraries?). ${top.error}`}
            </AlertDescription>
          </Alert>
        ) : ready ? (
          <AdminTable fill result={top.result} emptyText="No statement stats yet." />
        ) : null}
      </div>
    </div>
  );
}

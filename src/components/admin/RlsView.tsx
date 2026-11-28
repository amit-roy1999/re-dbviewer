import { useMemo, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import type { SavedConnection } from "@/types";
import { runSql } from "@/lib/dbApi";
import { notify } from "@/lib/notify";
import {
  PG_POLICIES_SQL,
  PG_RLS_TABLES_SQL,
  dropPolicySql,
  rlsToggleSql,
  type PolicySpec,
} from "@/lib/adminSqlPg";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { PolicyDialog } from "@/components/admin/PolicyDialog";
import { AdminHeader, DdlGate, records, str, truthy, useSql } from "@/components/admin/MaintenanceView";

export function RlsView({ connection }: { connection: SavedConnection }) {
  const canDdl = connection.permissions.allowDdl;
  const tablesQ = useSql(connection, PG_RLS_TABLES_SQL);
  const polQ = useSql(connection, PG_POLICIES_SQL);
  const [msg, setMsg] = useState("");
  const [dlg, setDlg] = useState<{ initial: PolicySpec | null } | null>(null);

  const tables = useMemo(
    () =>
      records(tablesQ.result).map((r) => ({
        schema: str(r.schema),
        table: str(r.table),
        enabled: truthy(r.rls_enabled),
        forced: truthy(r.rls_forced),
        policies: str(r.policies),
      })),
    [tablesQ.result],
  );
  const policies = useMemo<PolicySpec[]>(
    () =>
      records(polQ.result).map((r) => {
        const cmd = str(r.command).toUpperCase();
        return {
          schema: str(r.schema),
          table: str(r.table),
          name: str(r.name),
          permissive: !/restrictive/i.test(str(r.permissive)),
          command: (["SELECT", "INSERT", "UPDATE", "DELETE"].includes(cmd) ? cmd : "ALL") as PolicySpec["command"],
          roles: str(r.roles).split(",").map((s) => s.trim()).filter((s) => s && s.toLowerCase() !== "public"),
          using: str(r.using),
          withCheck: str(r.with_check),
        };
      }),
    [polQ.result],
  );

  const reload = () => {
    void tablesQ.load();
    void polQ.load();
  };

  async function exec(sql: string, okMsg: string, confirmFirst: boolean) {
    if (confirmFirst && !(await confirmNative(`${okMsg.replace(/\.$/, "")}?\n\n${sql}`, { title: "Confirm", kind: "warning" })))
      return;
    try {
      await runSql(sql, connection.id);
      setMsg(okMsg);
      notify.success(okMsg);
      reload();
    } catch (e) {
      setMsg(String(e));
      notify.error(String(e));
    }
  }

  const toggle = (t: { schema: string; table: string }, what: "enable" | "disable" | "force" | "noforce") =>
    exec(rlsToggleSql(t.schema, t.table, what), `RLS ${what === "noforce" ? "unforced" : what + "d"} on ${t.schema}.${t.table}.`, what === "disable");

  const err = tablesQ.error || polQ.error;
  return (
    <div data-testid="rls-view" className="flex h-full min-h-0 flex-col">
      <AdminHeader title="Row-Level Security" busy={tablesQ.busy || polQ.busy} onRefresh={reload}>
        <DdlGate allowed={canDdl}>
          <Button size="sm" disabled={!canDdl || !tables.length} onClick={() => setDlg({ initial: null })}>
            <Plus className="size-3.5" />
            New policy
          </Button>
        </DdlGate>
      </AdminHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
        {msg ? (
          <Alert>
            <AlertDescription>{msg}</AlertDescription>
          </Alert>
        ) : null}
        {err ? (
          <Alert variant="destructive">
            <AlertDescription>{err}</AlertDescription>
          </Alert>
        ) : null}
        <table className="w-full shrink-0 text-xs">
          <thead className="bg-muted text-left">
            <tr>
              {["Table", "RLS", "Force", "Policies"].map((h) => (
                <th key={h} className="px-2 py-1.5 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tables.map((t) => {
              const n = `${t.schema}.${t.table}`;
              return (
                <tr key={n} className="border-t border-border">
                  <td className="px-2 py-1 font-mono">{n}</td>
                  <td className="px-2 py-1">
                    <DdlGate allowed={canDdl}>
                      <Switch
                        aria-label={`Row-level security on ${n}`}
                        checked={t.enabled}
                        disabled={!canDdl}
                        onCheckedChange={(v) => void toggle(t, v ? "enable" : "disable")}
                      />
                    </DdlGate>
                  </td>
                  <td className="px-2 py-1">
                    <DdlGate allowed={canDdl}>
                      <Switch
                        aria-label={`Force row-level security on ${n}`}
                        checked={t.forced}
                        disabled={!canDdl || !t.enabled}
                        onCheckedChange={(v) => void toggle(t, v ? "force" : "noforce")}
                      />
                    </DdlGate>
                  </td>
                  <td className="px-2 py-1 font-mono">{t.policies}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <h3 className="text-xs font-semibold">Policies</h3>
        <table className="w-full shrink-0 text-xs">
          <thead className="bg-muted text-left">
            <tr>
              {["Table", "Name", "Type", "Command", "Roles", "USING", "WITH CHECK", ""].map((h) => (
                <th key={h || "act"} className="px-2 py-1.5 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {policies.map((p) => (
              <tr key={`${p.schema}.${p.table}.${p.name}`} data-testid="policy-row" className="border-t border-border">
                <td className="px-2 py-1 font-mono">{p.schema}.{p.table}</td>
                <td className="px-2 py-1 font-mono">{p.name}</td>
                <td className="px-2 py-1">{p.permissive ? "permissive" : "restrictive"}</td>
                <td className="px-2 py-1">{p.command}</td>
                <td className="px-2 py-1 font-mono">{p.roles.join(", ") || "public"}</td>
                <td className="max-w-64 truncate px-2 py-1 font-mono" title={p.using}>{p.using}</td>
                <td className="max-w-64 truncate px-2 py-1 font-mono" title={p.withCheck}>{p.withCheck}</td>
                <td className="px-2 py-1">
                  <div className="flex gap-1">
                    <DdlGate allowed={canDdl}>
                      <Button size="xs" variant="outline" disabled={!canDdl} aria-label={`Edit ${p.name}`} onClick={() => setDlg({ initial: p })}>
                        <Pencil className="size-3" />
                        Edit
                      </Button>
                    </DdlGate>
                    <DdlGate allowed={canDdl}>
                      <Button
                        size="xs"
                        variant="destructive"
                        disabled={!canDdl}
                        aria-label={`Drop ${p.name}`}
                        onClick={() => void exec(dropPolicySql(p), `Dropped policy ${p.name}.`, true)}
                      >
                        <Trash2 className="size-3" />
                        Drop
                      </Button>
                    </DdlGate>
                  </div>
                </td>
              </tr>
            ))}
            {!policies.length && !polQ.busy ? (
              <tr>
                <td colSpan={8} className="px-2 py-3 text-center text-muted-foreground">
                  No policies.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {dlg ? (
        <PolicyDialog
          open
          onOpenChange={(o) => !o && setDlg(null)}
          connection={connection}
          tables={tables}
          initial={dlg.initial}
          onSaved={reload}
        />
      ) : null}
    </div>
  );
}

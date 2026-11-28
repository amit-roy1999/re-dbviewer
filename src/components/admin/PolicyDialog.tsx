import { useEffect, useMemo, useState } from "react";
import type { SavedConnection } from "@/types";
import { runScript } from "@/lib/dbApi";
import { notify } from "@/lib/notify";
import { alterPolicySql, createPolicySql, type PolicySpec } from "@/lib/adminSqlPg";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { DdlGate } from "@/components/admin/MaintenanceView";

const COMMANDS: PolicySpec["command"][] = ["ALL", "SELECT", "INSERT", "UPDATE", "DELETE"];
const TA =
  "min-h-16 w-full rounded-md border border-input bg-background px-2 py-1.5 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

const blank = (t?: { schema: string; table: string }): PolicySpec => ({
  schema: t?.schema ?? "",
  table: t?.table ?? "",
  name: "",
  permissive: true,
  command: "ALL",
  roles: [],
  using: "",
  withCheck: "",
});

/** Create (initial = null) or edit (initial = existing policy) a row-level security policy. */
export function PolicyDialog({
  open,
  onOpenChange,
  connection,
  tables,
  initial,
  defaultTable,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: SavedConnection;
  /** Choices for the target table when creating. */
  tables: { schema: string; table: string }[];
  initial?: PolicySpec | null;
  defaultTable?: { schema: string; table: string };
  onSaved?: () => void;
}) {
  const canDdl = connection.permissions.allowDdl;
  const [spec, setSpec] = useState<PolicySpec>(blank());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setSpec(initial ?? blank(defaultTable ?? tables[0]));
      setError("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial]);

  const set = (p: Partial<PolicySpec>) => setSpec((s) => ({ ...s, ...p }));
  const preview = useMemo(() => {
    try {
      return initial ? alterPolicySql(initial, spec) : createPolicySql(spec);
    } catch (e) {
      return `-- ${String(e instanceof Error ? e.message : e)}`;
    }
  }, [initial, spec]);
  const valid = !preview.startsWith("--") && !!spec.table && !!spec.name.trim();
  const showUsing = spec.command !== "INSERT";
  const showCheck = spec.command === "ALL" || spec.command === "INSERT" || spec.command === "UPDATE";

  async function apply() {
    setBusy(true);
    setError("");
    try {
      await runScript(preview, connection.id);
      notify.success(initial ? "Policy updated." : "Policy created.");
      onSaved?.();
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
      notify.error(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit policy" : "New policy"}</DialogTitle>
          <DialogDescription>Row-level security policy. Expressions are SQL; the server validates them.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 text-xs">
          <div className="grid gap-1">
            <Label htmlFor="pol-table">Table</Label>
            <NativeSelect
              id="pol-table"
              disabled={!!initial}
              value={`${spec.schema}.${spec.table}`}
              onChange={(e) => {
                const t = tables.find((x) => `${x.schema}.${x.table}` === e.target.value);
                if (t) set({ schema: t.schema, table: t.table });
              }}
            >
              {tables.length === 0 || !tables.some((t) => t.schema === spec.schema && t.table === spec.table) ? (
                <option value={`${spec.schema}.${spec.table}`}>{`${spec.schema}.${spec.table}`}</option>
              ) : null}
              {tables.map((t) => (
                <option key={`${t.schema}.${t.table}`} value={`${t.schema}.${t.table}`}>
                  {t.schema}.{t.table}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="pol-name">Name</Label>
            <Input id="pol-name" className="h-8 text-xs" value={spec.name} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1">
              <Label htmlFor="pol-cmd">Command</Label>
              <NativeSelect
                id="pol-cmd"
                value={spec.command}
                onChange={(e) => set({ command: e.target.value as PolicySpec["command"] })}
              >
                {COMMANDS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="flex items-end gap-2 pb-1.5">
              <Switch
                id="pol-perm"
                checked={spec.permissive}
                onCheckedChange={(v) => set({ permissive: v })}
              />
              <Label htmlFor="pol-perm">{spec.permissive ? "Permissive" : "Restrictive"}</Label>
            </div>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="pol-roles">Roles (comma separated, empty = PUBLIC)</Label>
            <Input
              id="pol-roles"
              className="h-8 text-xs"
              value={spec.roles.join(", ")}
              onChange={(e) => set({ roles: e.target.value.split(",").map((r) => r.trim()).filter(Boolean) })}
            />
          </div>
          {showUsing ? (
            <div className="grid gap-1">
              <Label htmlFor="pol-using">USING expression</Label>
              <textarea id="pol-using" className={TA} value={spec.using} onChange={(e) => set({ using: e.target.value })} />
            </div>
          ) : null}
          {showCheck ? (
            <div className="grid gap-1">
              <Label htmlFor="pol-check">WITH CHECK expression</Label>
              <textarea
                id="pol-check"
                className={TA}
                value={spec.withCheck}
                onChange={(e) => set({ withCheck: e.target.value })}
              />
            </div>
          ) : null}
          <div className="grid gap-1">
            <Label>SQL preview</Label>
            <pre data-testid="policy-preview" className="max-h-40 overflow-auto rounded-md border border-border bg-muted/30 p-2 font-mono text-xs whitespace-pre-wrap">
              {preview}
            </pre>
          </div>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <DdlGate allowed={canDdl}>
            <Button disabled={!canDdl || !valid || busy} onClick={() => void apply()}>
              {initial ? "Save policy" : "Create policy"}
            </Button>
          </DdlGate>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

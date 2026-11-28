import { useEffect, useMemo, useState } from "react";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import type { SavedConnection } from "@/types";
import { runScript } from "@/lib/dbApi";
import { notify } from "@/lib/notify";
import { isMy } from "@/lib/adminSqlPg";
import { GRANT_PRIVS, grantSql, type GrantObject, type GrantSpec } from "@/lib/grantSql";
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

const OBJECTS: { id: GrantObject; label: string }[] = [
  { id: "table", label: "Table" },
  { id: "allTablesInSchema", label: "All tables in schema" },
  { id: "schema", label: "Schema" },
  { id: "sequence", label: "Sequence" },
  { id: "function", label: "Function" },
  { id: "database", label: "Database" },
];
const TA =
  "min-h-16 w-full rounded-md border border-input bg-background px-2 py-1.5 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
const QUALIFIED: GrantObject[] = ["table", "sequence", "function"];

/** Grant / revoke privileges (PostgreSQL + MySQL/MariaDB) with a SQL preview before executing. */
export function GrantWizardDialog({
  open,
  onOpenChange,
  connection,
  defaultGrantee,
  defaultHost,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: SavedConnection;
  defaultGrantee?: string;
  defaultHost?: string;
  onDone?: () => void;
}) {
  const engine = connection.engine;
  const my = isMy(engine);
  const canDdl = connection.permissions.allowDdl;
  const privTable = GRANT_PRIVS[my ? "mysql" : "postgres"];
  const objects = OBJECTS.filter((o) => privTable[o.id].length > 0);

  const [action, setAction] = useState<"grant" | "revoke">("grant");
  const [grantee, setGrantee] = useState("");
  const [host, setHost] = useState("%");
  const [object, setObject] = useState<GrantObject>("table");
  const [schema, setSchema] = useState(my ? "" : "public");
  const [names, setNames] = useState("");
  const [privs, setPrivs] = useState<string[]>([]);
  const [withOption, setWithOption] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setGrantee(defaultGrantee ?? "");
      setHost(defaultHost || "%");
      setError("");
    }
  }, [open, defaultGrantee, defaultHost]);

  const allowed = privTable[object];
  const spec: GrantSpec = {
    action,
    grantee,
    host: my ? host : undefined,
    object,
    schema: QUALIFIED.includes(object) || object === "allTablesInSchema" ? schema : undefined,
    names: names.split("\n").map((n) => n.trim()).filter(Boolean),
    privileges: privs.filter((p) => allowed.includes(p)),
    withGrantOption: withOption && action === "grant",
  };
  const preview = useMemo(() => {
    try {
      return grantSql(engine, spec);
    } catch (e) {
      return `-- ${String(e instanceof Error ? e.message : e)}`;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, action, grantee, host, object, schema, names, privs, withOption]);
  const valid = !preview.startsWith("--");
  const namesLabel =
    object === "schema" || object === "database" || object === "allTablesInSchema"
      ? `${object === "database" || my ? "Database" : "Schema"} names (one per line)`
      : `${object[0].toUpperCase()}${object.slice(1)} names (one per line)`;

  async function apply() {
    if (action === "revoke" && !(await confirmNative(`REVOKE privileges?\n\n${preview}`, { title: "Revoke", kind: "warning" })))
      return;
    setBusy(true);
    setError("");
    try {
      await runScript(preview, connection.id);
      notify.success(action === "grant" ? "Privileges granted." : "Privileges revoked.");
      onDone?.();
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
          <DialogTitle>Grant privileges</DialogTitle>
          <DialogDescription>Pick the grantee, object and privileges. The SQL is shown before it runs.</DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[60vh] gap-3 overflow-auto text-xs">
          <div className="grid grid-cols-3 gap-3">
            <div className="grid gap-1">
              <Label htmlFor="gw-action">Action</Label>
              <NativeSelect id="gw-action" value={action} onChange={(e) => setAction(e.target.value as "grant" | "revoke")}>
                <option value="grant">GRANT</option>
                <option value="revoke">REVOKE</option>
              </NativeSelect>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="gw-grantee">{my ? "User" : "Role"}</Label>
              <Input id="gw-grantee" className="h-8 text-xs" value={grantee} onChange={(e) => setGrantee(e.target.value)} />
            </div>
            {my ? (
              <div className="grid gap-1">
                <Label htmlFor="gw-host">Host</Label>
                <Input id="gw-host" className="h-8 text-xs" value={host} onChange={(e) => setHost(e.target.value)} />
              </div>
            ) : null}
          </div>
          <div className="grid gap-1">
            <Label htmlFor="gw-object">Object type</Label>
            <NativeSelect id="gw-object" value={object} onChange={(e) => setObject(e.target.value as GrantObject)}>
              {objects.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </div>
          {QUALIFIED.includes(object) ? (
            <div className="grid gap-1">
              <Label htmlFor="gw-schema">{my ? "Database" : "Schema"}</Label>
              <Input id="gw-schema" className="h-8 text-xs" value={schema} onChange={(e) => setSchema(e.target.value)} />
            </div>
          ) : null}
          <div className="grid gap-1">
            <Label htmlFor="gw-names">{namesLabel}</Label>
            <textarea id="gw-names" className={TA} value={names} onChange={(e) => setNames(e.target.value)} />
          </div>
          <fieldset className="grid gap-1">
            <legend className="mb-1 font-medium">Privileges</legend>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">
              {allowed.map((p) => (
                <label key={p} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    checked={privs.includes(p)}
                    onChange={(e) => setPrivs((cur) => (e.target.checked ? [...cur, p] : cur.filter((x) => x !== p)))}
                  />
                  {p}
                </label>
              ))}
            </div>
          </fieldset>
          {action === "grant" ? (
            <div className="flex items-center gap-2">
              <Switch id="gw-opt" checked={withOption} onCheckedChange={setWithOption} />
              <Label htmlFor="gw-opt">WITH GRANT OPTION</Label>
            </div>
          ) : null}
          <div className="grid gap-1">
            <Label>SQL preview</Label>
            <pre data-testid="grant-preview" className="max-h-40 overflow-auto rounded-md border border-border bg-muted/30 p-2 font-mono text-xs whitespace-pre-wrap">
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
            <Button
              variant={action === "revoke" ? "destructive" : "default"}
              disabled={!canDdl || !valid || busy}
              onClick={() => void apply()}
            >
              {action === "grant" ? "Grant" : "Revoke"}
            </Button>
          </DdlGate>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

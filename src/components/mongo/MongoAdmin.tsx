import { notify } from "@/lib/notify";
import { NativeSelect } from "@/components/ui/native-select";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { AdminTable } from "@/components/tools/AdminTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { MongoApi } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import { toShellInline } from "@/lib/mongoShell";
import type { Permissions, QueryResult } from "@/types";
import { cn } from "@/lib/utils";

export type MongoAdminView = "status" | "ops" | "users" | "replset" | "dbstats";

const VIEWS: [MongoAdminView, string][] = [
  ["status", "Server status"],
  ["ops", "Current operations"],
  ["users", "Users"],
  ["replset", "Replica set"],
  ["dbstats", "Database stats"],
];

type Obj = Record<string, unknown>;

function get(o: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Obj)[k] : undefined), o);
}

function num(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (v && typeof v === "object" && "$numberLong" in v) return Number((v as { $numberLong: string }).$numberLong);
  return null;
}

function show(v: unknown): string {
  const n = num(v);
  if (n != null) return n.toLocaleString();
  if (v == null) return "—";
  return typeof v === "object" ? toShellInline(v) : String(v);
}

export function serverStatusCards(s: Obj): [string, string][] {
  const uptime = num(s.uptime) ?? 0;
  return [
    ["Version", show(s.version)],
    ["Host", show(s.host)],
    ["Uptime", `${Math.floor(uptime / 86400)}d ${Math.floor((uptime % 86400) / 3600)}h ${Math.floor((uptime % 3600) / 60)}m`],
    ["Connections", `${show(get(s, "connections.current"))} / ${show(get(s, "connections.available"))} free`],
    ["Resident memory (MB)", show(get(s, "mem.resident"))],
    ["Virtual memory (MB)", show(get(s, "mem.virtual"))],
    ["Network in (bytes)", show(get(s, "network.bytesIn"))],
    ["Network out (bytes)", show(get(s, "network.bytesOut"))],
    ["Inserts", show(get(s, "opcounters.insert"))],
    ["Queries", show(get(s, "opcounters.query"))],
    ["Updates", show(get(s, "opcounters.update"))],
    ["Deletes", show(get(s, "opcounters.delete"))],
  ];
}

function toResult(rows: Obj[], cols: [string, string][]): QueryResult {
  return { columns: cols.map((c) => c[1]), rows: rows.map((r) => cols.map(([k]) => show(get(r, k)))), rowsAffected: null };
}

type Props = {
  api: MongoApi;
  databases: string[];
  db: string;
  view: MongoAdminView;
  onViewChange: (v: MongoAdminView) => void;
  permissions: Permissions;
  safeMode: boolean;
};

export function MongoAdmin({ api, databases, db: initialDb, view, onViewChange, permissions, safeMode }: Props) {
  const [data, setData] = useState<Obj | null>(null);
  const [error, setError] = useState("");
  const [db, setDb] = useState(initialDb);
  const [newUser, setNewUser] = useState({ user: "", pwd: "", role: "readWrite" });

  const load = useCallback(async () => {
    setError("");
    setData(null);
    try {
      if (view === "status") setData(await api.serverStatus());
      else if (view === "ops") setData(await api.currentOp());
      else if (view === "users") setData(await api.listUsers(db));
      else if (view === "replset") setData(await api.rsStatus());
      else setData(await api.dbStats(db));
    } catch (e) {
      const msg = String(e);
      setError(
        view === "replset" && /not running with --replSet|NoReplicationEnabled/i.test(msg)
          ? "This server is a standalone instance (not part of a replica set)."
          : msg,
      );
    }
  }, [api, view, db]);

  useEffect(() => {
    void load();
  }, [load]);

  async function kill(opid: unknown) {
    if (!(await confirmMongo("destructive", `Kill operation ${show(opid)}?`, safeMode))) return;
    try {
      await api.killOp(opid);
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  async function createUser() {
    if (!(await confirmMongo("write", `Create user ${newUser.user} on ${db}?`, safeMode))) return;
    try {
      await api.createUser(db, newUser.user, newUser.pwd, [{ role: newUser.role, db }]);
      setNewUser({ user: "", pwd: "", role: newUser.role });
      await load();
      notify.success(`User ${newUser.user} created`);
    } catch (e) {
      setError(String(e));
    }
  }

  async function dropUser(user: string) {
    if (!(await confirmMongo("destructive", `Drop user ${user} from ${db}?`, safeMode))) return;
    try {
      await api.dropUser(db, user);
      await load();
      notify.success(`User ${user} dropped`);
    } catch (e) {
      setError(String(e));
    }
  }

  const ops = (data?.inprog as Obj[] | undefined) ?? [];
  const users = (data?.users as Obj[] | undefined) ?? [];
  const members = (data?.members as Obj[] | undefined) ?? [];
  const needsDb = view === "users" || view === "dbstats";

  return (
    <div className="flex h-full min-h-0" data-testid="mongo-admin">
      <nav className="w-44 shrink-0 border-r border-border p-1 text-xs">
        {VIEWS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            data-testid={`mongo-admin-${id}`}
            className={cn(
              "block w-full rounded px-2 py-1 text-left",
              view === id ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted/60",
            )}
            onClick={() => onViewChange(id)}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-auto p-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-medium">{VIEWS.find((v) => v[0] === view)?.[1]}</span>
          {needsDb ? (
            <NativeSelect className="h-6 rounded border border-border bg-background px-1" value={db} onChange={(e) => setDb(e.target.value)} aria-label="Database">
              {(databases.includes(db) ? databases : [db, ...databases]).map((d) => (
                <option key={d}>{d}</option>
              ))}
            </NativeSelect>
          ) : null}
          <Button size="icon-xs" variant="ghost" aria-label="Refresh" onClick={() => void load()}>
            <RefreshCw />
          </Button>
        </div>
        {error ? <p className="text-muted-foreground">{error}</p> : null}
        {view === "status" && data ? (
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {serverStatusCards(data).map(([k, v]) => (
              <div key={k} className="rounded-md border border-border p-2">
                <div className="text-xs uppercase tracking-wide text-muted-foreground">{k}</div>
                <div className="truncate font-mono text-sm" title={v}>
                  {v}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {view === "ops" && data ? (
          <AdminTable
            fill
            result={toResult(ops, [
              ["opid", "opid"],
              ["op", "op"],
              ["ns", "namespace"],
              ["secs_running", "secs"],
              ["client", "client"],
              ["desc", "desc"],
              ["command", "command"],
            ])}
            actionLabel="Kill"
            action={
              permissions.allowDdl
                ? (row) => (
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-destructive"
                      onClick={() => void kill(ops.find((o) => show(o.opid) === row[0])?.opid)}
                    >
                      Kill
                    </Button>
                  )
                : undefined
            }
          />
        ) : null}
        {view === "users" && data ? (
          <>
            <AdminTable
              result={toResult(users, [
                ["user", "user"],
                ["db", "db"],
                ["roles", "roles"],
              ])}
              actionLabel="Drop"
              action={
                permissions.allowDdl
                  ? (row) => (
                      <Button size="xs" variant="ghost" className="text-destructive" onClick={() => void dropUser(String(row[0]))}>
                        Drop
                      </Button>
                    )
                  : undefined
              }
            />
            {permissions.allowDdl ? (
              <div className="flex flex-wrap items-end gap-2 rounded-md border border-border p-2">
                <Input className="h-7 w-36 text-xs" placeholder="user" value={newUser.user} onChange={(e) => setNewUser({ ...newUser, user: e.target.value })} />
                <Input
                  className="h-7 w-36 text-xs"
                  type="password"
                  placeholder="password"
                  value={newUser.pwd}
                  onChange={(e) => setNewUser({ ...newUser, pwd: e.target.value })}
                />
                <NativeSelect className="h-7 rounded border border-border bg-background px-1" value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}>
                  {["read", "readWrite", "dbAdmin", "dbOwner", "userAdmin"].map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </NativeSelect>
                <Button size="xs" disabled={!newUser.user || !newUser.pwd} onClick={() => void createUser()}>
                  Create user
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
        {view === "replset" && data ? (
          <>
            <p>
              Set <span className="font-mono">{show(data.set)}</span>
            </p>
            <AdminTable
              result={toResult(members, [
                ["name", "member"],
                ["stateStr", "state"],
                ["health", "health"],
                ["uptime", "uptime (s)"],
                ["optimeDate", "optime"],
                ["syncSourceHost", "sync source"],
              ])}
            />
          </>
        ) : null}
        {view === "dbstats" && data ? (
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {["collections", "views", "objects", "avgObjSize", "dataSize", "storageSize", "indexes", "indexSize"].map((k) => (
              <div key={k} className="rounded-md border border-border p-2">
                <div className="text-xs uppercase tracking-wide text-muted-foreground">{k}</div>
                <div className="font-mono text-sm">{show(data[k])}</div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

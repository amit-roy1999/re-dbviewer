import { notify } from "@/lib/notify";
import { NativeSelect } from "@/components/ui/native-select";
import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MongoCodeEditor } from "@/components/mongo/MongoCodeEditor";
import type { MongoApi, SchemaSample, ValidatorInfo } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import { parseMongoObject, toShellInline, toShellText } from "@/lib/mongoShell";
import type { Permissions } from "@/types";
import { cn } from "@/lib/utils";

export type StructureView = "schema" | "indexes" | "validation" | "stats";

type Props = {
  api: MongoApi;
  db: string;
  coll: string;
  view: StructureView;
  onViewChange: (v: StructureView) => void;
  permissions: Permissions;
  safeMode: boolean;
};

const TYPE_COLORS: Record<string, string> = {
  string: "bg-sky-500",
  int: "bg-emerald-500",
  long: "bg-emerald-600",
  double: "bg-teal-500",
  decimal: "bg-teal-700",
  bool: "bg-amber-500",
  date: "bg-violet-500",
  objectId: "bg-rose-500",
  object: "bg-slate-500",
  array: "bg-orange-500",
  null: "bg-zinc-400",
};

function pct(n: number) {
  return `${Math.round(n * 100)}%`;
}

function fmtNum(v: unknown) {
  if (typeof v === "number") return v.toLocaleString();
  if (v && typeof v === "object" && "$numberLong" in v) return Number((v as { $numberLong: string }).$numberLong).toLocaleString();
  return v == null ? "—" : String(v);
}

function fmtSince(v: unknown) {
  const raw = v && typeof v === "object" && "$date" in v ? (v as { $date: unknown }).$date : v;
  const d = new Date(typeof raw === "object" && raw && "$numberLong" in raw ? Number((raw as { $numberLong: string }).$numberLong) : (raw as string | number));
  return Number.isNaN(d.getTime()) ? String(raw) : d.toISOString().slice(0, 10);
}

function SchemaView({ api, db, coll }: { api: MongoApi; db: string; coll: string }) {
  const [sample, setSample] = useState<SchemaSample | null>(null);
  const [size, setSize] = useState(1000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setSample(await api.sampleSchema(db, coll, size));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [api, db, coll, size]);
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, coll]);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="mongo-schema">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-xs">
        <span className="text-muted-foreground">Sample</span>
        <Input type="number" className="h-6 w-20 text-xs" value={size} min={1} max={10000} onChange={(e) => setSize(Number(e.target.value) || 1000)} />
        <Button size="xs" variant="outline" onClick={() => void load()} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} Analyze
        </Button>
        {sample ? <span className="text-muted-foreground">{sample.sampled} document(s) sampled</span> : null}
      </div>
      {error ? <div className="px-2 py-1 text-xs text-destructive">{error}</div> : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-card text-left text-muted-foreground">
            <tr>
              <th className="px-2 py-1 font-medium">Field</th>
              <th className="w-40 px-2 py-1 font-medium">Presence</th>
              <th className="px-2 py-1 font-medium">Types</th>
            </tr>
          </thead>
          <tbody>
            {sample?.fields.map((f) => (
              <tr key={f.path} className="border-t border-border/60">
                <td className="px-2 py-1 font-mono" style={{ paddingLeft: `${8 + (f.path.split(".").length - 1) * 14}px` }}>
                  {f.path.split(".").pop()}
                </td>
                <td className="px-2 py-1">
                  <div className="flex items-center gap-1.5">
                    <div className="h-1.5 flex-1 overflow-hidden rounded bg-muted">
                      <div className="h-full bg-primary" style={{ width: pct(f.presence) }} />
                    </div>
                    <span className="w-9 text-right tabular-nums text-muted-foreground">{pct(f.presence)}</span>
                  </div>
                </td>
                <td className="px-2 py-1">
                  <div className="flex h-1.5 w-full max-w-64 overflow-hidden rounded">
                    {Object.entries(f.types).map(([t, share]) => (
                      <div key={t} className={TYPE_COLORS[t] ?? "bg-zinc-500"} style={{ width: pct(share) }} title={`${t} ${pct(share)}`} />
                    ))}
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {Object.entries(f.types)
                      .map(([t, share]) => `${t} ${pct(share)}`)
                      .join(" · ")}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function IndexesView({ api, db, coll, canDdl, safeMode }: { api: MongoApi; db: string; coll: string; canDdl: boolean; safeMode: boolean }) {
  const [indexes, setIndexes] = useState<Record<string, unknown>[]>([]);
  const [keys, setKeys] = useState("{ field: 1 }");
  const [name, setName] = useState("");
  const [unique, setUnique] = useState(false);
  const [sparse, setSparse] = useState(false);
  const [ttl, setTtl] = useState("");
  const [usage, setUsage] = useState<Record<string, { ops: unknown; since: unknown }>>({});
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      setIndexes(await api.listIndexes(db, coll));
      // usage is best-effort ($indexStats is unavailable on some views/servers)
      api.aggregate(db, coll, [{ $indexStats: {} }]).then(
        (r) => setUsage(Object.fromEntries(r.docs.map((d) => [String(d.name), (d.accesses ?? {}) as { ops: unknown; since: unknown }]))),
        () => setUsage({}),
      );
    } catch (e) {
      setError(String(e));
    }
  }, [api, db, coll]);
  useEffect(() => {
    void load();
  }, [load]);

  async function create() {
    setError("");
    try {
      const k = parseMongoObject(keys, "Keys");
      if (!(await confirmMongo("write", `Create index on ${coll}: ${toShellInline(k)}?`, safeMode))) return;
      await api.createIndex(db, coll, { keys: k, name: name || undefined, unique, sparse, ttlSeconds: ttl ? Number(ttl) : null });
      setName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function drop(n: string) {
    if (!(await confirmMongo("destructive", `Drop index ${n} on ${coll}?`, safeMode))) return;
    try {
      await api.dropIndex(db, coll, n);
      await load();
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto p-2 text-xs" data-testid="mongo-indexes">
      <table className="w-full">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="px-2 py-1 font-medium">Name</th>
            <th className="px-2 py-1 font-medium">Keys</th>
            <th className="px-2 py-1 font-medium">Properties</th>
            <th className="px-2 py-1 font-medium">Usage</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {indexes.map((ix) => {
            const n = String(ix.name);
            const props = [
              ix.unique ? "unique" : null,
              ix.sparse ? "sparse" : null,
              ix.expireAfterSeconds != null ? `TTL ${fmtNum(ix.expireAfterSeconds)}s` : null,
              ix.partialFilterExpression ? "partial" : null,
            ].filter(Boolean);
            return (
              <tr key={n} className="border-t border-border/60">
                <td className="px-2 py-1 font-mono">{n}</td>
                <td className="px-2 py-1 font-mono">{toShellInline(ix.key)}</td>
                <td className="px-2 py-1 text-muted-foreground">{props.join(", ")}</td>
                <td className="px-2 py-1 text-muted-foreground" data-testid={`mongo-index-usage-${n}`}>
                  {usage[n] ? (
                    <span className={Number(fmtNum(usage[n].ops).replace(/,/g, "")) === 0 ? "text-amber-600 dark:text-amber-400" : ""}>
                      {fmtNum(usage[n].ops)} ops
                      {usage[n].since ? ` since ${fmtSince(usage[n].since)}` : ""}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-2 py-1 text-right">
                  {canDdl && n !== "_id_" ? (
                    <Button size="icon-xs" variant="ghost" aria-label={`Drop index ${n}`} onClick={() => void drop(n)}>
                      <Trash2 />
                    </Button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {canDdl ? (
        <div className="mt-3 flex flex-wrap items-end gap-2 rounded-md border border-border p-2">
          <label className="grid gap-0.5">
            <span className="text-muted-foreground">Keys</span>
            <Input className="h-7 w-56 font-mono text-xs" value={keys} onChange={(e) => setKeys(e.target.value)} data-testid="mongo-index-keys" />
          </label>
          <label className="grid gap-0.5">
            <span className="text-muted-foreground">Name (optional)</span>
            <Input className="h-7 w-40 text-xs" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="grid gap-0.5">
            <span className="text-muted-foreground">TTL seconds</span>
            <Input className="h-7 w-24 text-xs" type="number" value={ttl} onChange={(e) => setTtl(e.target.value)} />
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={unique} onChange={(e) => setUnique(e.target.checked)} /> unique
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={sparse} onChange={(e) => setSparse(e.target.checked)} /> sparse
          </label>
          <Button size="xs" onClick={() => void create()} data-testid="mongo-index-create">
            <Plus /> Create index
          </Button>
        </div>
      ) : null}
      {error ? <p className="mt-2 text-destructive">{error}</p> : null}
    </div>
  );
}

function ValidationView({ api, db, coll, canDdl, safeMode }: { api: MongoApi; db: string; coll: string; canDdl: boolean; safeMode: boolean }) {
  const [info, setInfo] = useState<ValidatorInfo | null>(null);
  const [text, setText] = useState("");
  const [level, setLevel] = useState("strict");
  const [action, setAction] = useState("error");
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    try {
      const v = await api.getValidator(db, coll);
      setInfo(v);
      setText(toShellText(v.validator));
      setLevel(v.validationLevel);
      setAction(v.validationAction);
    } catch (e) {
      setMsg(String(e));
    }
  }, [api, db, coll]);
  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    setMsg("");
    try {
      const v = parseMongoObject(text, "Validator");
      if (!(await confirmMongo("write", `Update the validator on ${coll}?`, safeMode))) return;
      await api.setValidator(db, coll, v, level, action);
      setMsg("Validator saved.");
      notify.success("Validator saved");
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2 text-xs" data-testid="mongo-validation">
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-1">
          Level
          <NativeSelect className="h-6 rounded border border-border bg-background px-1" value={level} onChange={(e) => setLevel(e.target.value)} disabled={!canDdl}>
            {["off", "strict", "moderate"].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </NativeSelect>
        </label>
        <label className="flex items-center gap-1">
          Action
          <NativeSelect className="h-6 rounded border border-border bg-background px-1" value={action} onChange={(e) => setAction(e.target.value)} disabled={!canDdl}>
            {["error", "warn"].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </NativeSelect>
        </label>
        {canDdl ? (
          <Button size="xs" onClick={() => void save()} disabled={!info}>
            Save validator
          </Button>
        ) : null}
        <span className="text-muted-foreground">{msg}</span>
      </div>
      <MongoCodeEditor value={text} onChange={setText} readOnly={!canDdl} className="min-h-40 flex-1" ariaLabel="Validator" />
      <p className="text-muted-foreground">
        Use a <span className="font-mono">$jsonSchema</span> document or query operators, e.g.{" "}
        <span className="font-mono">{'{ $jsonSchema: { required: ["email"] } }'}</span>.
      </p>
    </div>
  );
}

const STAT_KEYS: [string, string][] = [
  ["count", "Documents"],
  ["size", "Data size (bytes)"],
  ["avgObjSize", "Avg document (bytes)"],
  ["storageSize", "Storage size (bytes)"],
  ["totalIndexSize", "Index size (bytes)"],
  ["nindexes", "Indexes"],
  ["capped", "Capped"],
];

function StatsView({ api, db, coll }: { api: MongoApi; db: string; coll: string }) {
  const [stats, setStats] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.collStats(db, coll).then(setStats, (e) => setError(String(e)));
  }, [api, db, coll]);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-2 text-xs" data-testid="mongo-stats">
      {error ? <p className="text-destructive">{error}</p> : null}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {STAT_KEYS.map(([k, label]) => (
          <div key={k} className="rounded-md border border-border p-2">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
            <div className="font-mono text-sm">{fmtNum(stats?.[k])}</div>
          </div>
        ))}
      </div>
      {stats?.capped || stats?.timeseries ? (
        <div className="mt-3" data-testid="mongo-stats-options">
          <div className="mb-1 font-medium">Collection options</div>
          {[
            ...(stats.capped ? [["Capped size (bytes)", fmtNum(stats.maxSize)], ["Capped max docs", stats.max ? fmtNum(stats.max) : "unlimited"]] : []),
            ...Object.entries((stats.timeseries ?? {}) as Record<string, unknown>)
              .filter(([, v]) => typeof v !== "object")
              .map(([k, v]) => [`Time series ${k}`, fmtNum(v)]),
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between border-t border-border/60 py-0.5 font-mono">
              <span>{k}</span>
              <span>{v}</span>
            </div>
          ))}
        </div>
      ) : null}
      {stats?.indexSizes ? (
        <div className="mt-3">
          <div className="mb-1 font-medium">Index sizes</div>
          {Object.entries(stats.indexSizes as Record<string, unknown>).map(([n, v]) => (
            <div key={n} className="flex justify-between border-t border-border/60 py-0.5 font-mono">
              <span>{n}</span>
              <span>{fmtNum(v)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function MongoStructure({ api, db, coll, view, onViewChange, permissions, safeMode }: Props) {
  const canDdl = permissions.allowDdl;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mongo-structure">
      <div className="flex shrink-0 gap-1 border-b border-border px-2 py-1">
        {(["schema", "indexes", "validation", "stats"] as const).map((v) => (
          <button
            key={v}
            type="button"
            data-testid={`mongo-structure-${v}`}
            className={cn(
              "rounded px-2 py-0.5 text-xs capitalize",
              view === v ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => onViewChange(v)}
          >
            {v}
          </button>
        ))}
        <span className="ml-auto self-center font-mono text-xs text-muted-foreground">
          {db}.{coll}
        </span>
      </div>
      {view === "schema" ? <SchemaView api={api} db={db} coll={coll} /> : null}
      {view === "indexes" ? <IndexesView api={api} db={db} coll={coll} canDdl={canDdl} safeMode={safeMode} /> : null}
      {view === "validation" ? <ValidationView api={api} db={db} coll={coll} canDdl={canDdl} safeMode={safeMode} /> : null}
      {view === "stats" ? <StatsView api={api} db={db} coll={coll} /> : null}
    </div>
  );
}

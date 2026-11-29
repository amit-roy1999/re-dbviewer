import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Eye, FileBox, Plus, SquareTerminal, Workflow, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PromptDialog, type PromptRequest } from "@/components/PromptDialog";
import { SessionInfoStrip } from "@/components/SessionInfoStrip";
import { MongoSidebar, type CollectionAction } from "@/components/mongo/MongoSidebar";
import { MongoCollectionTab } from "@/components/mongo/MongoCollectionTab";
import { MongoConsole } from "@/components/mongo/MongoConsole";
import { MongoAggregationBuilder } from "@/components/mongo/MongoAggregationBuilder";
import { MongoStructure, type StructureView } from "@/components/mongo/MongoStructure";
import { MongoAdmin, type MongoAdminView } from "@/components/mongo/MongoAdmin";
import { MongoImportExportDialog, type TransferRequest } from "@/components/mongo/MongoImportExportDialog";
import { MongoGridFsTab } from "@/components/mongo/MongoGridFsTab";
import { MongoWatchTab } from "@/components/mongo/MongoWatchTab";
import { MongoCreateCollectionDialog } from "@/components/mongo/MongoCreateCollectionDialog";
import { MongoSearchDialog } from "@/components/mongo/MongoSearchDialog";
import type { CommandTableEntry } from "@/lib/appCommands";
import { mongoApi, type MongoCollection, type MongoDatabase } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import { newStage, type PipelineStage } from "@/lib/mongoPipeline";
import { loadStoredSqlTabs, saveStoredSqlTabs } from "@/lib/queryTabsStore";
import type { WorkspaceActions } from "@/lib/workspaceActions";
import { FULL_PERMISSIONS, type SavedConnection } from "@/types";
import { cn } from "@/lib/utils";

type Tab =
  | { id: string; kind: "coll"; db: string; coll: string; readOnly: boolean; filter?: string }
  | { id: string; kind: "console"; title: string; text: string }
  | { id: string; kind: "agg"; db: string; coll: string; stages: PipelineStage[] }
  | { id: string; kind: "structure"; db: string; coll: string; view: StructureView }
  | { id: string; kind: "admin"; view: MongoAdminView }
  | { id: string; kind: "gridfs"; db: string; bucket: string }
  | { id: string; kind: "watch"; db: string; coll?: string };

type Props = {
  connection: SavedConnection;
  visible: boolean;
  onBack: () => void;
  onActionsReady?: (a: WorkspaceActions | null) => void;
  onCollections?: (entries: CommandTableEntry[]) => void;
};

let tabSeq = 0;
const tid = (p: string) => `${p}-${Date.now().toString(36)}-${++tabSeq}`;

function tabTitle(t: Tab): string {
  switch (t.kind) {
    case "coll":
      return t.coll;
    case "console":
      return t.title;
    case "agg":
      return `${t.coll} · pipeline`;
    case "structure":
      return `${t.coll} · ${t.view}`;
    case "admin":
      return "Server admin";
    case "gridfs":
      return `${t.bucket} · files`;
    case "watch":
      return `${t.coll ?? t.db} · watch`;
  }
}

const noop = () => {};

export default function MongoWorkspace({ connection, visible, onBack, onActionsReady, onCollections }: Props) {
  const api = useMemo(() => mongoApi(connection.id), [connection.id]);
  const perms = connection.permissions ?? FULL_PERMISSIONS;
  const safeMode = !!connection.config.safeMode;
  const [databases, setDatabases] = useState<MongoDatabase[]>([]);
  const [collections, setCollections] = useState<Record<string, MongoCollection[] | undefined>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [db, setDb] = useState(connection.config.database?.trim() || "test");
  const [tabs, setTabs] = useState<Tab[]>(() => {
    const stored = loadStoredSqlTabs(connection.id);
    const consoles: Tab[] = (stored?.tabs ?? []).map((t) => ({
      id: t.id,
      kind: "console",
      title: t.title ?? "Console",
      text: t.sql,
    }));
    return consoles.length ? consoles : [{ id: tid("console"), kind: "console", title: "Console", text: "show collections" }];
  });
  const [activeId, setActiveId] = useState<string>(() => tabs[0].id);
  const [status, setStatus] = useState("");
  const [healthy, setHealthy] = useState(true);
  const [version, setVersion] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<PromptRequest | null>(null);
  const [transfer, setTransfer] = useState<TransferRequest | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [createIn, setCreateIn] = useState<string | null>(null);
  const lastQuery = useRef<Record<string, { filter: unknown; sort: unknown }>>({});
  // App passes inline callbacks; refs keep the effects below from re-firing every render.
  const callbacks = useRef({ onActionsReady, onCollections });
  callbacks.current = { onActionsReady, onCollections };

  const active = tabs.find((t) => t.id === activeId) ?? tabs[0];

  const loadCollections = useCallback(
    async (name: string) => {
      try {
        const list = await api.listCollections(name);
        setCollections((prev) => ({ ...prev, [name]: list }));
      } catch (e) {
        setCollections((prev) => ({ ...prev, [name]: [] }));
        setStatus(String(e));
      }
    },
    [api],
  );

  const refresh = useCallback(async () => {
    try {
      const list = await api.listDatabases();
      setDatabases(list);
      const open = new Set(expanded);
      if (!open.size) open.add(db);
      setExpanded(open);
      await Promise.all([...open].filter((d) => list.some((x) => x.name === d)).map(loadCollections));
    } catch (e) {
      setStatus(String(e));
    }
  }, [api, db, expanded, loadCollections]);

  useEffect(() => {
    void refresh();
    api
      .runCommand("admin", { buildInfo: 1 })
      .then((r) => setVersion(String(r.version ?? "")), () => setVersion("n/a"));
    // initial load only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  useEffect(() => {
    if (!visible) return;
    const id = window.setInterval(() => {
      api.ping().then(
        () => setHealthy(true),
        () => setHealthy(false),
      );
    }, 30_000);
    return () => window.clearInterval(id);
  }, [api, visible]);

  useEffect(() => {
    const consoles = tabs.filter((t): t is Extract<Tab, { kind: "console" }> => t.kind === "console");
    saveStoredSqlTabs({
      connectionId: connection.id,
      activeId: active?.kind === "console" ? active.id : null,
      tabs: consoles.map((t) => ({ id: t.id, title: t.title, sql: t.text })),
    });
  }, [tabs, active, connection.id]);

  useEffect(() => {
    const entries: CommandTableEntry[] = [];
    for (const [d, list] of Object.entries(collections)) {
      for (const c of list ?? []) {
        entries.push({ ref: `${d}.${c.name}`, name: c.name, kind: c.kind === "view" ? "view" : "table", schema: d });
      }
    }
    callbacks.current.onCollections?.(entries);
  }, [collections]);

  const openTab = useCallback((t: Tab, match?: (x: Tab) => boolean) => {
    setTabs((prev) => {
      const existing = match ? prev.find(match) : undefined;
      if (existing) {
        setActiveId(existing.id);
        return prev.map((x) => (x.id === existing.id ? { ...t, id: existing.id } : x));
      }
      setActiveId(t.id);
      return [...prev, t];
    });
  }, []);

  const patchTab = (id: string, patch: Partial<Tab>) =>
    setTabs((prev) => prev.map((t) => (t.id === id ? ({ ...t, ...patch } as Tab) : t)));

  const closeTab = useCallback((id: string) => {
    setTabs((prev) => {
      const i = prev.findIndex((t) => t.id === id);
      const next = prev.filter((t) => t.id !== id);
      if (!next.length) next.push({ id: tid("console"), kind: "console", title: "Console", text: "" });
      setActiveId((cur) => (cur === id ? next[Math.max(0, i - 1)].id : cur));
      return next;
    });
  }, []);

  const openCollection = useCallback(
    (d: string, coll: string, filter?: string) => {
      const info = collections[d]?.find((c) => c.name === coll);
      setDb(d);
      openTab(
        { id: tid("coll"), kind: "coll", db: d, coll, readOnly: info?.kind === "view", filter },
        (x) => x.kind === "coll" && x.db === d && x.coll === coll && filter === undefined,
      );
    },
    [collections, openTab],
  );

  const openBucket = useCallback(
    (d: string, bucket: string) => {
      setDb(d);
      openTab({ id: tid("gridfs"), kind: "gridfs", db: d, bucket }, (x) => x.kind === "gridfs" && x.db === d && x.bucket === bucket);
    },
    [openTab],
  );

  const openWatch = useCallback(
    (d: string, coll?: string) => {
      setDb(d);
      openTab({ id: tid("watch"), kind: "watch", db: d, coll }, (x) => x.kind === "watch" && x.db === d && x.coll === coll);
    },
    [openTab],
  );

  const newConsole = useCallback(
    (text = "") => {
      const n = tabs.filter((t) => t.kind === "console").length + 1;
      openTab({ id: tid("console"), kind: "console", title: n > 1 ? `Console ${n}` : "Console", text });
    },
    [tabs, openTab],
  );

  const openAggregation = useCallback(
    (d = db, coll?: string) => {
      const target = coll ?? (active?.kind === "coll" || active?.kind === "structure" ? active.coll : collections[d]?.[0]?.name);
      if (!target) {
        setStatus("Pick a collection first");
        return;
      }
      openTab({ id: tid("agg"), kind: "agg", db: d, coll: target, stages: [newStage("$match")] });
    },
    [db, active, collections, openTab],
  );

  const openAdmin = useCallback(
    (view: MongoAdminView = "status") => openTab({ id: tid("admin"), kind: "admin", view }, (x) => x.kind === "admin"),
    [openTab],
  );

  const openTransfer = useCallback(
    (mode: TransferRequest["mode"], d?: string, coll?: string) => {
      const target =
        coll ?? (active && (active.kind === "coll" || active.kind === "structure" || active.kind === "agg") ? active.coll : undefined);
      const targetDb = d ?? (active && "db" in active ? active.db : db);
      if (!target) {
        setStatus("Open a collection to import or export");
        return;
      }
      const q = lastQuery.current[`${targetDb}.${target}`];
      setTransfer({ mode, db: targetDb, coll: target, filter: q?.filter, sort: q?.sort });
    },
    [active, db],
  );

  async function onCollectionAction(action: CollectionAction, d: string, c: MongoCollection) {
    if (action === "open") return openCollection(d, c.name);
    if (action === "aggregate") return openAggregation(d, c.name);
    if (action === "structure" || action === "indexes" || action === "stats") {
      const view: StructureView = action === "structure" ? "schema" : action;
      setDb(d);
      return openTab(
        { id: tid("structure"), kind: "structure", db: d, coll: c.name, view },
        (x) => x.kind === "structure" && x.db === d && x.coll === c.name,
      );
    }
    if (action === "watch") return openWatch(d, c.name);
    if (action === "export" || action === "import") return openTransfer(action, d, c.name);
    if (action === "rename") {
      return setPrompt({
        title: `Rename ${c.name}`,
        label: "New name",
        initial: c.name,
        confirmLabel: "Rename",
        onSubmit: async (to) => {
          if (!(await confirmMongo("write", `Rename ${d}.${c.name} to ${to}?`, safeMode))) return;
          try {
            await api.renameCollection(d, c.name, to);
            await loadCollections(d);
          } catch (e) {
            setStatus(String(e));
          }
        },
      });
    }
    if (action === "drop") {
      if (!(await confirmMongo("destructive", `Drop collection ${d}.${c.name}? All documents and indexes are deleted.`, safeMode))) return;
      try {
        await api.dropCollection(d, c.name);
        setTabs((prev) => prev.filter((t) => !("coll" in t && t.db === d && t.coll === c.name)));
        await loadCollections(d);
      } catch (e) {
        setStatus(String(e));
      }
    }
  }

  const actionsRef = useRef<WorkspaceActions | null>(null);
  actionsRef.current = {
    newQueryTab: () => newConsole(),
    closeActiveTab: () => active && closeTab(active.id),
    openSqlFile: noop,
    saveSqlFile: noop,
    saveSqlFileAs: noop,
    formatSql: noop,
    toggleHistory: noop,
    toggleSnippets: noop,
    reconnect: () => void refresh(),
    exportQueryCsv: () => openTransfer("export"),
    runScript: noop,
    stopQuery: () => void api.cancel(),
    beginTx: noop,
    commitTx: noop,
    rollbackTx: noop,
    toggleHelp: noop,
    globalSearch: () => setSearchOpen(true),
    inspectTable: noop,
    dumpSchema: noop,
    restoreSql: noop,
    schemaInspector: noop,
    dumpTables: noop,
    openServerAdmin: () => openAdmin(),
    openTable: (ref) => {
      const i = ref.indexOf(".");
      if (i > 0) openCollection(ref.slice(0, i), ref.slice(i + 1));
    },
    openAggregation: () => openAggregation(),
    importExport: () => openTransfer("export"),
  };

  useEffect(() => {
    const proxy = Object.fromEntries(
      Object.keys(actionsRef.current!).map((k) => [
        k,
        (...args: unknown[]) => (actionsRef.current as unknown as Record<string, (...a: unknown[]) => void>)[k](...args),
      ]),
    ) as unknown as WorkspaceActions;
    callbacks.current.onActionsReady?.(proxy);
    return () => callbacks.current.onActionsReady?.(null);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (e.shiftKey) {
        if (k === "h") {
          e.preventDefault();
          setSearchOpen(true);
        }
        return;
      }
      if (k === "t") {
        e.preventDefault();
        newConsole();
      } else if (k === "w") {
        e.preventDefault();
        if (active) closeTab(active.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, newConsole, closeTab, active]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mongo-workspace">
      <div className="flex min-h-0 flex-1">
        <div className="w-60 shrink-0">
          <MongoSidebar
            databases={databases}
            collections={collections}
            expanded={expanded}
            activeDb={db}
            activeColl={active && "coll" in active ? (active.coll ?? null) : null}
            canDdl={perms.allowDdl}
            onToggleDb={(d) => {
              setExpanded((prev) => {
                const next = new Set(prev);
                if (next.has(d)) next.delete(d);
                else {
                  next.add(d);
                  if (!collections[d]) void loadCollections(d);
                }
                return next;
              });
              setDb(d);
            }}
            onRefresh={() => void refresh()}
            onCollection={(a, d, c) => void onCollectionAction(a, d, c)}
            onCreateCollection={setCreateIn}
            onBucket={openBucket}
            onWatchDb={(d) => openWatch(d)}
            onNewBucket={(d) =>
              setPrompt({
                title: `New GridFS bucket in ${d}`,
                description: "A bucket is created by its first upload; open it and use Upload.",
                label: "Bucket name",
                initial: "fs",
                confirmLabel: "Open",
                onSubmit: async (name) => {
                  if (name.trim()) openBucket(d, name.trim());
                },
              })
            }
            onCreateDatabase={() =>
              setPrompt({
                title: "Create database",
                description: "MongoDB creates a database together with its first collection.",
                label: "database.collection",
                initial: "newdb.items",
                confirmLabel: "Create",
                onSubmit: async (value) => {
                  const i = value.indexOf(".");
                  if (i <= 0 || i === value.length - 1) {
                    setStatus("Use database.collection");
                    return;
                  }
                  try {
                    await api.createDatabase(value.slice(0, i), value.slice(i + 1));
                    setExpanded((prev) => new Set(prev).add(value.slice(0, i)));
                    await refresh();
                    await loadCollections(value.slice(0, i));
                  } catch (e) {
                    setStatus(String(e));
                  }
                },
              })
            }
            onDropDatabase={async (d) => {
              if (!(await confirmMongo("destructive", `Drop database ${d} and every collection in it?`, safeMode))) return;
              try {
                await api.dropDatabase(d);
                setTabs((prev) => prev.filter((t) => !("db" in t && t.db === d)));
                await refresh();
              } catch (e) {
                setStatus(String(e));
              }
            }}
            onDbStats={(d) => {
              setDb(d);
              openAdmin("dbstats");
            }}
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-8 shrink-0 items-end gap-0.5 overflow-x-auto border-b border-border bg-muted/20 px-1" role="tablist">
            {tabs.map((t) => (
              <div
                key={t.id}
                role="tab"
                aria-selected={t.id === active?.id}
                data-testid={`mongo-tab-${t.kind}`}
                className={cn(
                  "group flex h-7 max-w-52 shrink-0 cursor-pointer items-center gap-1 rounded-t-md px-2 text-xs",
                  t.id === active?.id ? "bg-background text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setActiveId(t.id)}
                onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
              >
                {t.kind === "console" ? <SquareTerminal className="size-3" /> : null}
                {t.kind === "agg" ? <Workflow className="size-3" /> : null}
                {t.kind === "admin" ? <Activity className="size-3" /> : null}
                {t.kind === "gridfs" ? <FileBox className="size-3" /> : null}
                {t.kind === "watch" ? <Eye className="size-3" /> : null}
                <span className="truncate">{tabTitle(t)}</span>
                <button
                  type="button"
                  aria-label="Close tab"
                  className="rounded-sm p-0.5 opacity-50 hover:bg-muted hover:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(t.id);
                  }}
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
            <Button size="icon-xs" variant="ghost" className="mb-0.5" aria-label="New console" onClick={() => newConsole()}>
              <Plus />
            </Button>
          </div>
          <div className="relative min-h-0 flex-1">
            {tabs.map((t) => (
              <div key={t.id} className={cn("absolute inset-0", t.id === active?.id ? "block" : "hidden")}>
                {t.kind === "coll" ? (
                  <MongoCollectionTab
                    api={api}
                    db={t.db}
                    coll={t.coll}
                    readOnly={t.readOnly}
                    permissions={perms}
                    safeMode={safeMode}
                    initial={{ filter: t.filter }}
                    onStatus={setStatus}
                    onQueryChange={(q) => {
                      lastQuery.current[`${t.db}.${t.coll}`] = q;
                    }}
                  />
                ) : null}
                {t.kind === "console" ? (
                  <MongoConsole
                    api={api}
                    connectionId={connection.id}
                    db={db}
                    onDbChange={setDb}
                    text={t.text}
                    onTextChange={(text) => patchTab(t.id, { text })}
                    safeMode={safeMode}
                  />
                ) : null}
                {t.kind === "agg" ? (
                  <MongoAggregationBuilder
                    api={api}
                    db={t.db}
                    coll={t.coll}
                    collections={(collections[t.db] ?? []).map((c) => c.name)}
                    onCollChange={(coll) => patchTab(t.id, { coll })}
                    stages={t.stages}
                    onStagesChange={(stages) => patchTab(t.id, { stages })}
                    onOpenInConsole={(text) => newConsole(text)}
                    safeMode={safeMode}
                  />
                ) : null}
                {t.kind === "structure" ? (
                  <MongoStructure
                    api={api}
                    db={t.db}
                    coll={t.coll}
                    view={t.view}
                    onViewChange={(view) => patchTab(t.id, { view })}
                    permissions={perms}
                    safeMode={safeMode}
                  />
                ) : null}
                {t.kind === "gridfs" ? (
                  <MongoGridFsTab api={api} db={t.db} bucket={t.bucket} permissions={perms} safeMode={safeMode} />
                ) : null}
                {t.kind === "watch" ? <MongoWatchTab api={api} db={t.db} coll={t.coll} /> : null}
                {t.kind === "admin" ? (
                  <MongoAdmin
                    api={api}
                    databases={databases.map((d) => d.name)}
                    db={db}
                    view={t.view}
                    onViewChange={(view) => patchTab(t.id, { view })}
                    permissions={perms}
                    safeMode={safeMode}
                  />
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-border px-2 text-xs">
        <span className={cn("size-2 rounded-full", healthy ? "bg-emerald-500" : "bg-destructive")} title={healthy ? "Connected" : "Heartbeat failed — try Reconnect"} />
        <SessionInfoStrip connection={connection} database={db} version={version ? `MongoDB ${version}` : version} />
        {safeMode ? <span className="rounded bg-amber-500/15 px-1 text-amber-700 dark:text-amber-300">safe mode</span> : null}
        <span className="ml-auto truncate text-muted-foreground" data-testid="mongo-status">
          {status}
        </span>
        <button type="button" className="text-muted-foreground hover:text-foreground" onClick={onBack}>
          Disconnect
        </button>
      </div>
      <MongoCreateCollectionDialog
        open={createIn !== null}
        db={createIn ?? ""}
        api={api}
        permissions={perms}
        safeMode={safeMode}
        onClose={() => setCreateIn(null)}
        onCreated={() => {
          if (createIn) void loadCollections(createIn);
        }}
      />
      <PromptDialog request={prompt} onClose={() => setPrompt(null)} />
      <MongoImportExportDialog
        request={transfer}
        onClose={() => setTransfer(null)}
        api={api}
        permissions={perms}
        safeMode={safeMode}
        onDone={(m) => {
          setStatus(m);
          if (transfer) void loadCollections(transfer.db);
        }}
      />
      <MongoSearchDialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        api={api}
        db={db}
        onOpen={(d, coll, filter) => openCollection(d, coll, filter)}
      />
    </div>
  );
}

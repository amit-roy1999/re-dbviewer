import { notify } from "@/lib/notify";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SessionInfoStrip } from "@/components/SessionInfoStrip";
import { confirmMongo } from "@/lib/mongoConfirm";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { redisApi, type MemberOp } from "@/lib/redisApi";
import RedisBulkPanel from "./RedisBulkPanel";
import RedisInfoPanel from "./RedisInfoPanel";
import RedisKeyPanel from "./RedisKeyPanel";
import RedisKeyTree from "./RedisKeyTree";
import RedisMemoryPanel from "./RedisMemoryPanel";
import RedisProfilerPanel from "./RedisProfilerPanel";
import RedisSlowlogPanel from "./RedisSlowlogPanel";
import type { WorkspaceActions } from "@/lib/workspaceActions";
import type { SavedConnection } from "@/types";

type Props = {
  connection: SavedConnection;
  visible: boolean;
  onBack: () => void;
  onActionsReady?: (a: WorkspaceActions | null) => void;
};

const noop = () => {};

const TABS = ["keys", "info", "slowlog", "profiler", "memory", "bulk"] as const;
type Tab = (typeof TABS)[number];

/** First member used to create each type (Redis has no empty aggregate keys); the user edits it after. */
const SEED: Record<string, MemberOp | null> = {
  string: null,
  hash: { op: "hashSet", field: "field", value: "" },
  list: { op: "listPush", head: false, values: [""] },
  set: { op: "setAdd", members: ["member"] },
  zset: { op: "zAdd", member: "member", score: 0 },
  stream: { op: "xAdd", fields: [["field", "value"]] },
};

const delimKey = (id: string) => `re-dbviewer.redis.delim.${id}`;
function loadDelim(id: string): string {
  try {
    return localStorage.getItem(delimKey(id)) || ":";
  } catch {
    return ":";
  }
}

export default function RedisWorkspace({ connection, visible, onBack, onActionsReady }: Props) {
  const api = useMemo(() => redisApi(connection.id), [connection.id]);
  const safeMode = !!connection.config.safeMode;
  const [pattern, setPattern] = useState("*");
  const [appliedPattern, setAppliedPattern] = useState("*");
  const [keys, setKeys] = useState<string[]>([]);
  const [cursor, setCursor] = useState("0");
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("keys");
  const [mode, setMode] = useState<"list" | "tree">("list");
  const [delim, setDelim] = useState(() => loadDelim(connection.id));
  const [reload, setReload] = useState(0);
  const [newKey, setNewKey] = useState("");
  const [newType, setNewType] = useState("string");
  const [line, setLine] = useState("PING");
  const [output, setOutput] = useState("");
  const [status, setStatus] = useState("");
  const [version, setVersion] = useState<string | null>(null);
  const [dbsize, setDbsize] = useState<number | null>(null);
  const consoleRef = useRef<HTMLTextAreaElement>(null);
  const actionsRef = useRef(onActionsReady);
  actionsRef.current = onActionsReady;
  const runRef = useRef<() => void>(() => {});
  const loadRef = useRef<(cursor: string, append: boolean) => Promise<void>>(async () => {});

  const loadKeys = useCallback(
    async (nextCursor: string, append: boolean) => {
      try {
        const page = await api.scan(nextCursor, pattern);
        if (!append) setAppliedPattern(pattern);
        setKeys((prev) => (append ? [...prev, ...page.keys] : page.keys));
        setCursor(page.cursor);
        const n = await api.dbsize();
        setDbsize(n);
      } catch (e) {
        setStatus(String(e));
      }
    },
    [api, pattern],
  );
  loadRef.current = loadKeys;

  const refresh = useCallback(async () => {
    setReload((n) => n + 1);
    await loadRef.current("0", false);
  }, []);

  const setDelimiter = (v: string) => {
    setDelim(v);
    try {
      localStorage.setItem(delimKey(connection.id), v);
    } catch {
      /* storage unavailable: delimiter just is not remembered */
    }
  };

  useEffect(() => {
    void loadKeys("0", false);
    api.info().then(setVersion).catch(() => setVersion("n/a"));
    // Scan once on open. Later scans go through the Scan button so typing a pattern does not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  useEffect(() => {
    if (!visible) return;
    const t = window.setInterval(() => {
      api.ping().catch(() => setStatus("connection lost"));
    }, 30_000);
    return () => window.clearInterval(t);
  }, [api, visible]);

  useEffect(() => {
    const actions: WorkspaceActions = {
      newQueryTab: () => consoleRef.current?.focus(),
      closeActiveTab: noop,
      openSqlFile: noop,
      saveSqlFile: noop,
      saveSqlFileAs: noop,
      formatSql: noop,
      toggleHistory: noop,
      toggleSnippets: noop,
      reconnect: () => void loadRef.current("0", false),
      exportQueryCsv: noop,
      runScript: () => runRef.current(),
      stopQuery: noop,
      beginTx: noop,
      commitTx: noop,
      rollbackTx: noop,
      toggleHelp: noop,
      globalSearch: () => document.getElementById("redis-pattern")?.focus(),
      inspectTable: noop,
      dumpSchema: noop,
      restoreSql: noop,
      schemaInspector: noop,
      dumpTables: noop,
      openServerAdmin: noop,
    };
    actionsRef.current?.(actions);
    return () => actionsRef.current?.(null);
    // The menu proxy is registered once; later renders call through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addKey() {
    const key = newKey.trim();
    if (!key) return;
    if (!(await confirmMongo("write", `Create ${newType} ${key}?`, safeMode))) return;
    try {
      const seed = SEED[newType];
      if (seed) await api.memberWrite(key, seed, true);
      else await api.set(key, "");
      setNewKey("");
      await refresh();
      setSelected(key);
    } catch (e) {
      setStatus(String(e));
      notify.error(String(e));
    }
  }

  async function runLine() {
    const text = line.trim();
    if (!text) return;
    try {
      const { kind, reason } = await api.classify(text);
      if (kind === "refused") return setOutput(reason ?? "Command refused");
      if (kind !== "read" && !(await confirmMongo(kind, text, safeMode))) return;
      const reply = await api.command(text);
      setOutput(reply);
      setStatus("");
      if (kind !== "read") void refresh();
    } catch (e) {
      setOutput(String(e));
    }
  }

  runRef.current = () => void runLine();

  const dbLabel = `db ${connection.config.dbIndex ?? 0}${dbsize == null ? "" : ` · ${dbsize} keys`}`;

  const tool = { api, connection };
  const openFromTool = (key: string) => {
    setSelected(key);
    setTab("keys");
  };

  return (
    <div data-testid="redis-workspace" className="flex h-full min-h-0 flex-col">
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="min-h-0 flex-1 gap-0">
        <div className="flex items-center gap-2 border-b border-border px-2 py-1">
          <Button type="button" size="sm" variant="outline" onClick={onBack}>
            Disconnect
          </Button>
          <TabsList>
            {TABS.map((t) => (
              <TabsTrigger key={t} value={t} className="text-xs capitalize">
                {t}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="keys" className="flex min-h-0 flex-1">
          <aside className="flex w-72 shrink-0 flex-col gap-2 border-r border-border p-2">
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                void refresh();
              }}
            >
              <Input
                id="redis-pattern"
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="*"
                aria-label="Key pattern"
                className="h-8 font-mono text-xs"
              />
              <Button type="submit" size="sm" variant="outline">
                Scan
              </Button>
            </form>
            <div className="flex items-center gap-1">
              <div className="flex gap-1" role="group" aria-label="Key view">
                {(["list", "tree"] as const).map((m) => (
                  <Button
                    key={m}
                    type="button"
                    size="sm"
                    variant={mode === m ? "secondary" : "ghost"}
                    aria-pressed={mode === m}
                    onClick={() => setMode(m)}
                  >
                    {m === "list" ? "List" : "Tree"}
                  </Button>
                ))}
              </div>
              {mode === "tree" ? (
                <Input
                  value={delim}
                  onChange={(e) => setDelimiter(e.target.value)}
                  aria-label="Key delimiter"
                  className="ml-auto h-8 w-14 font-mono text-xs"
                />
              ) : null}
            </div>
            {mode === "tree" ? (
              <RedisKeyTree
                api={api}
                pattern={appliedPattern}
                delimiter={delim || ":"}
                selected={selected}
                onSelect={setSelected}
                reloadToken={reload}
              />
            ) : (
              <>
                <ul className="min-h-0 flex-1 overflow-auto font-mono text-xs">
                  {keys.map((key) => (
                    <li key={key}>
                      <button
                        type="button"
                        className={`w-full truncate rounded px-1.5 py-1 text-left hover:bg-muted ${selected === key ? "bg-muted" : ""}`}
                        onClick={() => setSelected(key)}
                      >
                        {key}
                      </button>
                    </li>
                  ))}
                </ul>
                {cursor !== "0" ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => void loadKeys(cursor, true)}>
                    More
                  </Button>
                ) : null}
              </>
            )}
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                void addKey();
              }}
            >
              <Input
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                placeholder="new key"
                aria-label="New key"
                className="h-8 min-w-0 font-mono text-xs"
              />
              <NativeSelect aria-label="New key type" value={newType} onChange={(e) => setNewType(e.target.value)}>
                {Object.keys(SEED).map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </NativeSelect>
              <Button type="submit" size="sm" disabled={!connection.permissions.allowInsert}>
                Add
              </Button>
            </form>
          </aside>
          <section className="flex min-w-0 flex-1 flex-col gap-2 p-2">
            {selected ? (
              <RedisKeyPanel
                api={api}
                keyName={selected}
                safeMode={safeMode}
                permissions={connection.permissions}
                onChanged={() => void api.dbsize().then(setDbsize).catch(() => {})}
                onDeleted={() => {
                  setSelected(null);
                  void refresh();
                }}
              />
            ) : (
              <p className="min-h-0 flex-1 text-xs text-muted-foreground">No key selected</p>
            )}
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                void runLine();
              }}
            >
              <textarea
                ref={consoleRef}
                data-testid="redis-console"
                aria-label="Redis command"
                rows={2}
                className="min-w-0 flex-1 resize-none rounded-lg border border-input bg-transparent p-2 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                value={line}
                onChange={(e) => setLine(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void runLine();
                  }
                }}
              />
              <Button type="submit" size="sm">
                Run
              </Button>
            </form>
            <pre data-testid="redis-output" className="max-h-28 overflow-auto font-mono text-xs text-muted-foreground">
              {output}
            </pre>
          </section>
        </TabsContent>
        <TabsContent value="info" className="min-h-0 flex-1 overflow-auto">
          <RedisInfoPanel {...tool} visible={visible && tab === "info"} />
        </TabsContent>
        <TabsContent value="slowlog" className="min-h-0 flex-1 overflow-auto">
          <RedisSlowlogPanel {...tool} visible={visible && tab === "slowlog"} onOpenKey={openFromTool} />
        </TabsContent>
        <TabsContent value="profiler" className="min-h-0 flex-1 overflow-auto">
          <RedisProfilerPanel {...tool} visible={visible && tab === "profiler"} />
        </TabsContent>
        <TabsContent value="memory" className="min-h-0 flex-1 overflow-auto">
          <RedisMemoryPanel {...tool} visible={visible && tab === "memory"} onOpenKey={openFromTool} />
        </TabsContent>
        <TabsContent value="bulk" className="min-h-0 flex-1 overflow-auto">
          <RedisBulkPanel {...tool} visible={visible && tab === "bulk"} />
        </TabsContent>
      </Tabs>
      <footer className="flex items-center gap-3 border-t border-border px-2 py-1">
        <SessionInfoStrip connection={connection} version={version} database={dbLabel} />
        <span className="truncate text-xs text-muted-foreground">{status}</span>
      </footer>
    </div>
  );
}

import { notify } from "@/lib/notify";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SessionInfoStrip } from "@/components/SessionInfoStrip";
import { confirmMongo } from "@/lib/mongoConfirm";
import { redisApi, redisCommandKind, type KeyView } from "@/lib/redisApi";
import type { WorkspaceActions } from "@/lib/workspaceActions";
import type { SavedConnection } from "@/types";

type Props = {
  connection: SavedConnection;
  visible: boolean;
  onBack: () => void;
  onActionsReady?: (a: WorkspaceActions | null) => void;
};

const noop = () => {};

export default function RedisWorkspace({ connection, visible, onBack, onActionsReady }: Props) {
  const api = useMemo(() => redisApi(connection.id), [connection.id]);
  const safeMode = !!connection.config.safeMode;
  const [pattern, setPattern] = useState("*");
  const [keys, setKeys] = useState<string[]>([]);
  const [cursor, setCursor] = useState("0");
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<KeyView | null>(null);
  const [draft, setDraft] = useState("");
  const [newKey, setNewKey] = useState("");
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

  const openKey = useCallback(
    async (key: string) => {
      setSelected(key);
      try {
        const next = await api.key(key);
        setView(next);
        setDraft(next.text);
        setStatus("");
      } catch (e) {
        setStatus(String(e));
      }
    },
    [api],
  );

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

  async function save() {
    if (!selected) return;
    if (!(await confirmMongo("write", `SET ${selected}?`, safeMode))) return;
    try {
      await api.set(selected, draft);
      await openKey(selected);
      setStatus("saved");
      notify.success("Key saved");
    } catch (e) {
      setStatus(String(e));
      notify.error(String(e));
    }
  }

  async function remove() {
    if (!selected) return;
    if (!(await confirmMongo("destructive", `DEL ${selected}?`, safeMode))) return;
    try {
      await api.del(selected);
      setView(null);
      setSelected(null);
      setDraft("");
      await loadKeys("0", false);
      setStatus("deleted");
      notify.success("Key deleted");
    } catch (e) {
      setStatus(String(e));
      notify.error(String(e));
    }
  }

  async function addKey() {
    const key = newKey.trim();
    if (!key) return;
    if (!(await confirmMongo("write", `SET ${key}?`, safeMode))) return;
    try {
      await api.set(key, "");
      setNewKey("");
      await loadKeys("0", false);
      await openKey(key);
    } catch (e) {
      setStatus(String(e));
    }
  }

  async function runLine() {
    const text = line.trim();
    if (!text) return;
    const kind = redisCommandKind(text);
    if (kind !== "read" && !(await confirmMongo(kind, text, safeMode))) return;
    try {
      const reply = await api.command(text);
      setOutput(reply);
      setStatus("");
      if (kind !== "read") void loadKeys("0", false);
    } catch (e) {
      setOutput(String(e));
    }
  }

  runRef.current = () => void runLine();

  const dbLabel = `db ${connection.config.dbIndex ?? 0}${dbsize == null ? "" : ` · ${dbsize} keys`}`;

  return (
    <div data-testid="redis-workspace" className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-64 shrink-0 flex-col gap-2 border-r border-border p-2">
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              void loadKeys("0", false);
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
          <ul className="min-h-0 flex-1 overflow-auto font-mono text-xs">
            {keys.map((key) => (
              <li key={key}>
                <button
                  type="button"
                  className={`w-full truncate rounded px-1.5 py-1 text-left hover:bg-muted ${selected === key ? "bg-muted" : ""}`}
                  onClick={() => void openKey(key)}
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
              className="h-8 font-mono text-xs"
            />
            <Button type="submit" size="sm">
              Add
            </Button>
          </form>
        </aside>
        <section className="flex min-w-0 flex-1 flex-col gap-2 p-2">
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={onBack}>
              Disconnect
            </Button>
            <span className="min-w-0 truncate font-mono text-sm">{selected ?? "No key selected"}</span>
            {view ? (
              <span className="text-xs text-muted-foreground">
                {view.kind}
                {view.ttl >= 0 ? ` · ttl ${view.ttl}s` : ""}
              </span>
            ) : null}
            <div className="ml-auto flex gap-1">
              <Button type="button" size="sm" disabled={!view?.editable} onClick={() => void save()}>
                Save
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={!selected} onClick={() => void remove()}>
                Delete
              </Button>
            </div>
          </div>
          <textarea
            data-testid="redis-value"
            className="min-h-0 flex-1 resize-none rounded-lg border border-input bg-transparent p-2 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            value={draft}
            readOnly={!view?.editable}
            onChange={(e) => setDraft(e.target.value)}
          />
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
      </div>
      <footer className="flex items-center gap-3 border-t border-border px-2 py-1">
        <SessionInfoStrip connection={connection} version={version} database={dbLabel} />
        <span className="truncate text-xs text-muted-foreground">{status}</span>
      </footer>
    </div>
  );
}

import { notify } from "@/lib/notify";
import { useState } from "react";
import { Gauge, Loader2, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { QueryHistoryPanel } from "@/components/QueryHistoryPanel";
import { MongoCodeEditor } from "@/components/mongo/MongoCodeEditor";
import { ModeToggle, MongoResultView, type ResultMode } from "@/components/mongo/MongoResultView";
import { MongoExplainDialog } from "@/components/mongo/MongoExplainDialog";
import { queryTimeoutMs, type MongoApi } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import type { MongoDoc } from "@/lib/mongoDocs";
import { parseShell, type ShellRequest } from "@/lib/mongoShell";
import { loadHistory, pushHistory, type HistoryEntry } from "@/lib/queryHistory";
import { loadPreferences } from "@/lib/preferences";

const READ_OPS = new Set([
  "find",
  "findOne",
  "aggregate",
  "countDocuments",
  "estimatedDocumentCount",
  "distinct",
  "getIndexes",
  "getCollectionNames",
  "stats",
]);
const DESTRUCTIVE_OPS = new Set(["deleteOne", "deleteMany", "drop", "dropIndex", "updateMany", "replaceOne"]);

export const MONGO_SNIPPETS: { title: string; body: string }[] = [
  { title: "find with filter", body: "db.collection.find({ field: \"value\" }).sort({ _id: -1 }).limit(20)" },
  { title: "count", body: "db.collection.countDocuments({})" },
  { title: "distinct", body: 'db.collection.distinct("field")' },
  {
    title: "group by",
    body: 'db.collection.aggregate([\n  { $group: { _id: "$field", count: { $sum: 1 } } },\n  { $sort: { count: -1 } }\n])',
  },
  { title: "insertOne", body: "db.collection.insertOne({ name: \"new\", createdAt: new Date() })" },
  { title: "updateMany", body: "db.collection.updateMany({ }, { $set: { flag: true } })" },
  { title: "indexes", body: "db.collection.getIndexes()" },
  { title: "server status", body: "db.adminCommand({ serverStatus: 1 })" },
  { title: "show collections", body: "show collections" },
];

type Props = {
  api: MongoApi;
  connectionId: string;
  db: string;
  onDbChange: (db: string) => void;
  text: string;
  onTextChange: (t: string) => void;
  safeMode: boolean;
};

export function MongoConsole({ api, connectionId, db, onDbChange, text, onTextChange, safeMode }: Props) {
  const [docs, setDocs] = useState<MongoDoc[]>([]);
  const [summary, setSummary] = useState<unknown>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const [mode, setMode] = useState<ResultMode>("json");
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory(connectionId));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [lastReq, setLastReq] = useState<ShellRequest | null>(null);
  const [explain, setExplain] = useState<Record<string, unknown> | null>(null);

  async function run() {
    if (running) return;
    setError("");
    let statements;
    try {
      statements = parseShell(text, db);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setRunning(true);
    const started = performance.now();
    let currentDb = db;
    let outcome = "";
    try {
      for (const st of statements) {
        if (st.kind === "use") {
          currentDb = st.db;
          onDbChange(st.db);
          outcome = `switched to db ${st.db}`;
          setDocs([]);
          setSummary(null);
          continue;
        }
        if (st.kind === "showDbs") {
          const list = await api.listDatabases();
          setDocs(list.map((d) => ({ name: d.name, sizeOnDisk: d.sizeOnDisk, empty: d.empty })));
          setSummary(null);
          outcome = `${list.length} database(s)`;
          continue;
        }
        const req = { ...st.request, db: st.request.db || currentDb };
        if (!READ_OPS.has(req.op)) {
          const kind = DESTRUCTIVE_OPS.has(req.op) ? "destructive" : "write";
          const ok = await confirmMongo(kind, `Run ${req.op} on ${req.coll ?? req.db}?`, safeMode);
          if (!ok) {
            outcome = "cancelled";
            break;
          }
        }
        const r = await api.command({ ...req, maxTimeMs: queryTimeoutMs(loadPreferences()) });
        setLastReq(req);
        setDocs(r.docs);
        setSummary(r.summary);
        outcome = r.summary ? `${req.op} ok · ${r.elapsedMs} ms` : `${r.docs.length} document(s) · ${r.elapsedMs} ms`;
      }
      setMessage(outcome);
      setHistory(pushHistory(connectionId, { sql: text, ok: true, durationMs: Math.round(performance.now() - started), message: outcome }));
    } catch (e) {
      const msg = String(e);
      setError(msg);
      notify.error(msg);
      setHistory(pushHistory(connectionId, { sql: text, ok: false, durationMs: Math.round(performance.now() - started), message: msg }));
    } finally {
      setRunning(false);
    }
  }

  async function doExplain() {
    let req = lastReq;
    try {
      const st = parseShell(text, db).find((s) => s.kind === "request");
      if (st?.kind === "request") req = st.request;
    } catch {
      /* fall back to last run */
    }
    if (!req?.coll || (req.op !== "find" && req.op !== "aggregate")) {
      setError("Explain works on find() and aggregate()");
      return;
    }
    try {
      setExplain(
        await api.explain(
          req.op === "find"
            ? { db: req.db, coll: req.coll, kind: "find", filter: req.args[0], projection: req.projection ?? req.args[1], sort: req.sort }
            : { db: req.db, coll: req.coll, kind: "aggregate", pipeline: (req.args[0] as unknown[]) ?? [] },
        ),
      );
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mongo-console">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        <Button size="xs" onClick={() => void run()} disabled={running} data-testid="mongo-console-run">
          {running ? <Loader2 className="animate-spin" /> : <Play />} Run
        </Button>
        {running ? (
          <Button size="xs" variant="outline" onClick={() => void api.cancel()} title="Cancel (killOp)">
            <Square /> Stop
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onClick={() => void doExplain()}>
          <Gauge /> Explain
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="ghost">
              Snippets
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {MONGO_SNIPPETS.map((s) => (
              <DropdownMenuItem key={s.title} onSelect={() => onTextChange(text.trim() ? `${text}\n${s.body}` : s.body)}>
                {s.title}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="ml-2 font-mono text-xs text-muted-foreground">db: {db}</span>
        <span className="ml-auto text-xs text-muted-foreground">Ctrl+Enter to run</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <MongoCodeEditor
          value={text}
          onChange={onTextChange}
          onRun={() => void run()}
          className="m-2 h-40 shrink-0"
          testId="mongo-console-editor"
          ariaLabel="Mongo console"
        />
        <div className="flex shrink-0 items-center gap-2 border-y border-border px-2 py-1 text-xs">
          <ModeToggle mode={mode} onChange={setMode} />
          <span className="text-muted-foreground" data-testid="mongo-console-status">
            {message}
          </span>
        </div>
        {error ? (
          <div className="shrink-0 bg-destructive/10 px-2 py-1 text-xs text-destructive" role="alert">
            {error}
          </div>
        ) : null}
        {summary ? (
          <pre className="m-2 overflow-auto rounded-md bg-muted/30 p-2 font-mono text-xs" data-testid="mongo-console-summary">
            {JSON.stringify(summary, null, 2)}
          </pre>
        ) : (
          <MongoResultView docs={docs} mode={mode} />
        )}
      </div>
      <QueryHistoryPanel
        entries={history}
        open={historyOpen}
        onToggle={() => setHistoryOpen((o) => !o)}
        onReuse={(t) => onTextChange(t)}
      />
      <MongoExplainDialog explain={explain} onClose={() => setExplain(null)} />
    </div>
  );
}

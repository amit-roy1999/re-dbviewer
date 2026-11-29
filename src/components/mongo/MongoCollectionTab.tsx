import { notify } from "@/lib/notify";
import { IconTip } from "@/components/ui/tooltip";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Gauge, Loader2, Plus, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ModeToggle, MongoResultView, type ResultMode } from "@/components/mongo/MongoResultView";
import { MongoDocEditor, type DocEditRequest } from "@/components/mongo/MongoDocEditor";
import { MongoExplainDialog } from "@/components/mongo/MongoExplainDialog";
import { queryTimeoutMs, type MongoApi } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import { withoutId, type MongoDoc } from "@/lib/mongoDocs";
import { parseMongoObject } from "@/lib/mongoShell";
import { loadPreferences, usePreferences } from "@/lib/preferences";
import type { ColumnValuesLoader, Permissions, UniqueValue } from "@/types";

export type FindQuery = { filter: string; project: string; sort: string };

type Props = {
  api: MongoApi;
  db: string;
  coll: string;
  readOnly: boolean;
  permissions: Permissions;
  safeMode: boolean;
  initial?: Partial<FindQuery>;
  onStatus?: (msg: string) => void;
  /** Lets the workspace export / import the current filter. */
  onQueryChange?: (q: { filter: unknown; sort: unknown }) => void;
};

function parseQuery(q: FindQuery) {
  return {
    filter: parseMongoObject(q.filter, "Filter"),
    projection: parseMongoObject(q.project, "Project"),
    sort: parseMongoObject(q.sort, "Sort"),
  };
}

export function MongoCollectionTab({
  api,
  db,
  coll,
  readOnly,
  permissions,
  safeMode,
  initial,
  onStatus,
  onQueryChange,
}: Props) {
  const prefs = usePreferences();
  const [query, setQuery] = useState<FindQuery>({
    filter: initial?.filter ?? "",
    project: initial?.project ?? "",
    sort: initial?.sort ?? "",
  });
  const [limit, setLimit] = useState(Math.min(prefs.defaultLimit, 1000));
  const [skip, setSkip] = useState(0);
  const [docs, setDocs] = useState<MongoDoc[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [ms, setMs] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<ResultMode>("table");
  const [edit, setEdit] = useState<DocEditRequest | null>(null);
  const [explain, setExplain] = useState<Record<string, unknown> | null>(null);
  const [explainReq, setExplainReq] = useState<{ filter?: unknown; sort?: unknown }>({});
  const gen = useRef(0);
  const canWrite = !readOnly;

  const run = useCallback(
    async (nextSkip = skip, q = query) => {
      let parsed;
      try {
        parsed = parseQuery(q);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
      const my = ++gen.current;
      setLoading(true);
      setError("");
      try {
        const r = await api.find({
          db,
          coll,
          filter: parsed.filter,
          projection: parsed.projection,
          sort: parsed.sort,
          skip: nextSkip,
          limit,
          maxTimeMs: queryTimeoutMs(loadPreferences()),
        });
        if (my !== gen.current) return;
        setDocs(r.docs);
        setTotal(r.total);
        setMs(r.elapsedMs);
        setSkip(nextSkip);
        onQueryChange?.({ filter: parsed.filter, sort: parsed.sort });
        onStatus?.(`${r.docs.length} document(s) in ${r.elapsedMs} ms`);
      } catch (e) {
        if (my === gen.current) setError(String(e));
      } finally {
        if (my === gen.current) setLoading(false);
      }
    },
    [api, db, coll, limit, query, skip, onQueryChange, onStatus],
  );

  useEffect(() => {
    void run(0);
    // first load only; later runs are explicit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, coll]);

  async function doExplain() {
    try {
      const p = parseQuery(query);
      setExplainReq({ filter: p.filter, sort: p.sort });
      setExplain(await api.explain({ db, coll, kind: "find", filter: p.filter, projection: p.projection, sort: p.sort }));
    } catch (e) {
      setError(String(e));
    }
  }

  async function loadUnique(fieldName: string): Promise<UniqueValue[]> {
    const match = parseMongoObject(query.filter, "Filter") ?? {};
    const r = await api.aggregate(
      db,
      coll,
      [
        { $match: match },
        { $group: { _id: "$" + fieldName, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 1001 },
      ],
      1001,
      queryTimeoutMs(loadPreferences()),
    );
    return r.docs.map((d) => ({ value: d._id, count: Number(d.count) }));
  }

  const loadColumnValues: ColumnValuesLoader = async (fieldName, mode, limit) => {
    const match = parseMongoObject(query.filter, "Filter") ?? {};
    const unique = mode === "unique";
    const r = await api.aggregate(
      db,
      coll,
      [
        { $match: match },
        unique
          ? { $group: { _id: "$" + fieldName } }
          : { $project: { _id: 0, [fieldName]: 1 } },
        { $limit: limit + 1 },
      ],
      limit + 1,
      queryTimeoutMs(loadPreferences()),
    );
    return {
      values: r.docs.slice(0, limit).map((d) => (unique ? d._id : (d[fieldName] ?? null))),
      truncated: r.docs.length > limit,
    };
  };

  function addFilterValue(fieldName: string, value: unknown) {
    let base: Record<string, unknown> = {};
    try {
      base = (parseMongoObject(query.filter, "Filter") as Record<string, unknown> | undefined) ?? {};
    } catch {
      base = {};
    }
    const q = { ...query, filter: JSON.stringify({ ...base, [fieldName]: value }) };
    setQuery(q);
    void run(0, q);
  }

  async function saveDocs(m: DocEditRequest["mode"], list: MongoDoc[]) {
    if (m === "edit") {
      if (!(await confirmMongo("write", `Replace document ${JSON.stringify(list[0]._id)} in ${coll}?`, safeMode))) return;
      await api.updateOne(db, coll, list[0]);
    } else {
      if (!(await confirmMongo("write", `Insert ${list.length} document(s) into ${coll}?`, safeMode))) return;
      await api.insert(db, coll, list);
    }
    await run(skip);
    notify.success(m === "edit" ? "Document saved" : `Inserted ${list.length} document(s)`);
  }

  async function replaceInline(doc: MongoDoc) {
    if (!(await confirmMongo("write", `Update document ${JSON.stringify(doc._id)} in ${coll}?`, safeMode))) return;
    try {
      await api.updateOne(db, coll, doc);
      await run(skip);
      notify.success("Document saved");
    } catch (e) {
      setError(String(e));
      notify.error(String(e));
    }
  }

  async function deleteDocs(list: MongoDoc[]) {
    const ids = list.map((d) => d._id).filter((id) => id !== undefined);
    if (!ids.length) {
      setError("Selected documents have no _id");
      return;
    }
    if (!(await confirmMongo("destructive", `Delete ${ids.length} document(s) from ${coll}?`, safeMode))) return;
    try {
      await api.deleteByIds(db, coll, ids);
      await run(skip);
      notify.success(`Deleted ${ids.length} document(s)`);
    } catch (e) {
      setError(String(e));
      notify.error(String(e));
    }
  }

  const field = (key: keyof FindQuery, label: string, placeholder: string, grow = false) => (
    <label className={grow ? "flex min-w-0 flex-1 items-center gap-1" : "flex min-w-0 items-center gap-1"}>
      <span className="shrink-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
      <Input
        data-testid={`mongo-${key}`}
        className="h-7 min-w-0 flex-1 font-mono text-xs"
        placeholder={placeholder}
        value={query[key]}
        onChange={(e) => setQuery((q) => ({ ...q, [key]: e.target.value }))}
        onKeyDown={(e) => {
          if (e.key === "Enter") void run(0);
        }}
      />
    </label>
  );

  const end = skip + docs.length;
  const writable = canWrite && (permissions.allowUpdate || permissions.allowDelete || permissions.allowInsert);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="mongo-collection-tab">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border p-2">
        <div className="flex items-center gap-2">
          {field("filter", "Filter", '{ status: "paid", total: { $gt: 100 } }', true)}
          <Button size="sm" onClick={() => void run(0)} disabled={loading} data-testid="mongo-find">
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : null} Find
          </Button>
          {loading ? (
            <IconTip label="Cancel (killOp)"><Button aria-label="Cancel (killOp)" size="sm" variant="outline" onClick={() => void api.cancel()}>
              <Square className="size-3.5" />
            </Button></IconTip>
          ) : null}
          <IconTip label="Reset"><Button aria-label="Reset"
            size="sm"
            variant="ghost"
           
            onClick={() => {
              const q = { filter: "", project: "", sort: "" };
              setQuery(q);
              void run(0, q);
            }}
          >
            <RotateCcw className="size-3.5" />
          </Button></IconTip>
        </div>
        <div className="flex items-center gap-2">
          {field("project", "Project", "{ name: 1, email: 1 }", true)}
          {field("sort", "Sort", "{ createdAt: -1 }", true)}
          <label className="flex items-center gap-1">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Limit</span>
            <Input
              type="number"
              className="h-7 w-16 text-xs"
              min={1}
              max={5000}
              value={limit}
              onChange={(e) => setLimit(Math.min(5000, Math.max(1, Number(e.target.value) || 50)))}
            />
          </label>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-xs">
        <ModeToggle mode={mode} onChange={setMode} />
        {canWrite && permissions.allowInsert ? (
          <Button
            size="xs"
            variant="outline"
            data-testid="mongo-insert"
            onClick={() => setEdit({ mode: "insert", coll, doc: {} })}
          >
            <Plus /> Insert
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onClick={() => void doExplain()} data-testid="mongo-explain-btn">
          <Gauge /> Explain
        </Button>
        <div className="ml-auto flex items-center gap-1 text-muted-foreground" data-testid="mongo-pager">
          <span>
            {docs.length ? `${skip + 1}–${end}` : "0"}
            {total != null ? ` of ${total}` : ""}
            {ms != null ? ` · ${ms} ms` : ""}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={skip === 0 || loading}
            onClick={() => void run(Math.max(0, skip - limit))}
            aria-label="Previous page"
          >
            <ChevronLeft />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={loading || docs.length < limit || (total != null && end >= total)}
            onClick={() => void run(skip + limit)}
            aria-label="Next page"
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      {error ? (
        <div className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-2 py-1 text-xs text-destructive" role="alert">
          {error}
        </div>
      ) : null}
      <MongoResultView
        docs={docs}
        mode={mode}
        offset={skip}
        onLoadUnique={loadUnique}
        onLoadColumnValues={loadColumnValues}
        onAddFilterValue={addFilterValue}
        onEdit={writable && permissions.allowUpdate ? (d) => setEdit({ mode: "edit", coll, doc: d }) : undefined}
        onClone={writable && permissions.allowInsert ? (d) => setEdit({ mode: "clone", coll, doc: withoutId(d) }) : undefined}
        onDelete={writable && permissions.allowDelete ? (l) => void deleteDocs(l) : undefined}
        onReplace={writable && permissions.allowUpdate ? (d) => void replaceInline(d) : undefined}
      />
      <MongoDocEditor request={edit} onClose={() => setEdit(null)} onSave={saveDocs} />
      <MongoExplainDialog
        explain={explain}
        onClose={() => setExplain(null)}
        request={explainReq}
        api={api}
        db={db}
        coll={coll}
        canCreateIndex={permissions.allowDdl}
        safeMode={safeMode}
      />
    </div>
  );
}

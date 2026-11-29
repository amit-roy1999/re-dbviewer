import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirm as confirmNative, open as openDialog } from "@tauri-apps/plugin-dialog";
import { PanelLeft } from "lucide-react";
import type { SavedConnection } from "@/types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";
import { readTextFile } from "@/lib/fileApi";
import { notify } from "@/lib/notify";
import { saveTextFile } from "@/lib/saveFile";
import { useWorkspaceActions } from "@/lib/workspaceActions";
import { deleteItem, listSavedQueries, saveQuery, saveRelation } from "@/lib/vqbApi";
import { buildExchange, importExchange, parseExchange, serializeExchange } from "@/lib/vqb/exchange";
import {
  collectVirtualIds, emptyQuery, refKey, tableRefOf, validateQuery,
  type SavedQuery, type SqlEngine, type TableRef, type VirtualRelation, type VisualQuery,
} from "@/lib/vqb/model";
import { resolve } from "@/lib/vqb/relations";
import { generateSql, type GenContext } from "@/lib/vqb/sqlgen";
import { ColumnsPanel } from "./vqb/ColumnsPanel";
import { ConditionsPanel } from "./vqb/ConditionsPanel";
import { JoinTree } from "./vqb/JoinTree";
import { JoinGraph } from "./vqb/JoinGraph";
import { Splitter, useStoredSize } from "./vqb/Splitter";
import { QueryOptionsBar } from "./vqb/QueryOptionsBar";
import { RelationDialog } from "./vqb/RelationDialog";
import { RelationsManager } from "./vqb/RelationsManager";
import { SavedQueriesPanel } from "./vqb/SavedQueriesPanel";
import { SqlPreviewPanel } from "./vqb/SqlPreviewPanel";
import type { ScopeStep } from "./vqb/scope";
import { useVqbSchema } from "./vqb/useVqbSchema";

const draftKey = (id: string) => `re-dbviewer:vqb-draft:${id}`;
type Draft = { name: string; activeId: string | null; baseline: string; query: VisualQuery };

function readDraft(id: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(id));
    if (!raw) return null;
    const d = JSON.parse(raw) as Draft;
    const v = validateQuery(d.query);
    return v.ok ? { ...d, query: v.value } : null;
  } catch {
    return null;
  }
}
function writeDraft(id: string, d: Draft | null) {
  try {
    if (d) localStorage.setItem(draftKey(id), JSON.stringify(d));
    else localStorage.removeItem(draftKey(id));
  } catch {
    /* storage unavailable: drafts are a convenience only */
  }
}

async function ask(msg: string): Promise<boolean> {
  try {
    return await confirmNative(msg, { kind: "warning" });
  } catch {
    return window.confirm(msg);
  }
}

/** Tools → Visual Query Builder (v2): join tree, relations, conditions, saved queries, live SQL. */
export function VisualQueryBuilder({ connection, onClose }: { connection: SavedConnection; onClose?: () => void }) {
  const actions = useWorkspaceActions();
  const engine = connection.engine as SqlEngine;
  const schema = useVqbSchema(connection);
  const { tables, relations, details, options } = schema;
  const [query, setQuery] = useState<VisualQuery | null>(null);
  const [name, setName] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [baseline, setBaseline] = useState("");
  const [saved, setSaved] = useState<SavedQuery[]>([]);
  const [topH, setTopH] = useStoredSize("topH", 340, 160, 900);
  const [leftW, setLeftW] = useStoredSize("leftW", 60, 25, 80); // % of the top row
  const [sqlH, setSqlH] = useStoredSize("sqlH", 220, 100, 800);
  const topRef = useRef<HTMLDivElement>(null);
  const [scope, setScope] = useState<ScopeStep[]>([]);
  const [broken, setBroken] = useState<Record<string, string>>({});
  const [showSaved, setShowSaved] = useState(true);
  const [managerOpen, setManagerOpen] = useState(false);
  const [dialog, setDialog] = useState<{ initial: Partial<VirtualRelation> | null } | null>(null);
  const [error, setError] = useState("");

  const snap = useCallback((q: VisualQuery, n: string) => JSON.stringify([q, n]), []);
  const relMap = useMemo(() => Object.fromEntries(relations.map((r) => [r.id, r])), [relations]);
  const ctx: GenContext = useMemo(() => ({ engine, relations: relMap }), [engine, relMap]);

  const reloadSaved = useCallback(async () => {
    try {
      setSaved((await listSavedQueries(connection.id)).items);
    } catch (e) {
      setError(String(e));
    }
  }, [connection.id]);
  useEffect(() => { void reloadSaved(); }, [reloadSaved]);

  // Initial query: draft if present, else first table.
  useEffect(() => {
    if (query || !tables.length) return;
    const d = readDraft(connection.id);
    if (d) {
      setQuery(d.query); setName(d.name); setActiveId(d.activeId); setBaseline(d.baseline);
    } else {
      const q = emptyQuery(tableRefOf(tables[0]));
      setQuery(q); setBaseline(snap(q, ""));
    }
  }, [tables, query, connection.id, snap]);

  const dirty = !!query && snap(query, name) !== baseline;
  useEffect(() => {
    if (!query) return;
    writeDraft(connection.id, dirty ? { name, activeId, baseline, query } : null);
  }, [query, name, activeId, baseline, dirty, connection.id]);

  // Resolve every step against the schema (scope + broken markers).
  useEffect(() => {
    if (!query) return;
    let off = false;
    (async () => {
      const out: ScopeStep[] = [];
      const bad: Record<string, string> = {};
      const tableOf = new Map<string, TableRef>([["root", query.root]]);
      try {
        out.push({ step: "root", label: query.root.name, table: query.root, columns: (await details(query.root)).columns });
      } catch (e) {
        out.push({ step: "root", label: query.root.name, table: query.root, columns: [] });
        bad.root = String(e);
      }
      for (const s of query.steps) {
        const from = tableOf.get(s.parent);
        const label = s.label ?? s.id;
        if (!from) { bad[s.id] = "parent missing"; continue; }
        const r = resolve(s.relation, from, relMap);
        if ("error" in r) { bad[s.id] = r.error; continue; }
        const targets = r.kind === "chain"
          ? [{ table: r.hops[r.hops.length - 1].table, target: undefined as string | undefined }]
          : r.targets
              .filter((t) => s.morphTarget === "*" || t.value === s.morphTarget)
              .map((t) => ({ table: t.hop.table, target: s.morphTarget === "*" ? t.value : undefined }));
        if (!targets.length) { bad[s.id] = "target missing"; continue; }
        tableOf.set(s.id, targets[0].table);
        for (const t of targets) {
          try {
            out.push({ step: s.id, label: t.target ? `${label}[${t.target}]` : label, table: t.table, target: t.target, columns: (await details(t.table)).columns });
          } catch (e) {
            bad[s.id] = `table ${refKey(t.table)} not found`; void e;
          }
        }
      }
      if (!off) { setScope(out); setBroken(bad); }
    })();
    return () => { off = true; };
  }, [query, details, relMap]);

  const gen = useMemo(
    () => (query ? generateSql(query, ctx) : { sql: "", errors: [], warnings: [] }),
    [query, ctx],
  );
  const previewGen = useMemo(
    () => (query ? generateSql(query, { ...ctx, limitCap: 100 }) : { sql: "" }),
    [query, ctx],
  );
  const isBroken = Object.keys(broken).length > 0;
  const snapshot = isBroken ? saved.find((s) => s.id === activeId)?.sqlSnapshot : undefined;

  const load = async (q: VisualQuery, n: string, id: string | null) => {
    setQuery(q); setName(n); setActiveId(id); setBaseline(snap(q, n));
  };
  const guardDirty = async () => !dirty || (await ask("Discard unsaved changes?"));

  const persist = async (asNew: boolean) => {
    if (!query) return;
    const n = name.trim();
    if (!n) { notify.error("Enter a name for the query first"); return; }
    try {
      const r = await saveQuery({
        id: asNew ? "" : activeId ?? "", connectionId: connection.id, name: n, engine,
        model: query, sqlSnapshot: gen.sql, createdAt: 0, updatedAt: 0,
      });
      setActiveId(r.id); setName(r.name); setBaseline(snap(query, r.name));
      writeDraft(connection.id, null);
      notify.success(`Saved "${r.name}"`);
      await reloadSaved();
    } catch (e) {
      notify.error(String(e));
    }
  };

  const uniqueCopy = (base: string) => {
    const taken = new Set(saved.map((s) => s.name.toLowerCase()));
    let c = `${base} copy`, i = 2;
    while (taken.has(c.toLowerCase())) c = `${base} copy ${i++}`;
    return c;
  };

  const exportQueries = async (id: string | "all") => {
    const qs = id === "all" ? saved : saved.filter((s) => s.id === id);
    const ex = buildExchange(engine, qs, relations, id === "all");
    try {
      const p = await saveTextFile({ defaultName: `${connection.name}-visual-queries.json`, extensions: ["json"], contents: serializeExchange(ex) });
      if (p) notify.success(`Exported ${qs.length} queries`);
    } catch (e) {
      notify.error(String(e));
    }
  };
  const importQueries = async () => {
    try {
      const path = await openDialog({ filters: [{ name: "JSON", extensions: ["json"] }] });
      if (typeof path !== "string") return;
      const parsed = parseExchange(await readTextFile(path));
      if (!parsed.ok) { notify.error(parsed.errors.join("; ")); return; }
      const r = await importExchange(parsed.value,
        { relationNames: relations.map((x) => x.name), queryNames: saved.map((x) => x.name) },
        {
          relation: (rel) => saveRelation(connection.id, rel),
          query: (q) => saveQuery({ ...q, connectionId: connection.id }),
        });
      notify.success(`Imported ${r.relations} relations, ${r.queries} queries (${r.renamed} renamed)`);
      await Promise.all([reloadSaved(), schema.reloadRelations()]);
    } catch (e) {
      notify.error(String(e));
    }
  };

  const usedBy = useMemo(() => {
    const m: Record<string, number> = {};
    for (const s of saved) for (const id of collectVirtualIds(s.model)) m[id] = (m[id] ?? 0) + 1;
    return m;
  }, [saved]);

  const hasAgg = !!query?.select.some((s) => s.kind === "relationAggregate" || (s.kind === "column" && s.agg));

  return (
    <div data-testid="visual-query-builder" className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
      {error || schema.error ? (
        <Alert variant="destructive"><AlertDescription>{error || schema.error}</AlertDescription></Alert>
      ) : null}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <IconTip label="Saved queries">
          <Button size="icon-sm" variant="ghost" aria-label="Toggle saved queries" data-testid="vqb-saved-toggle"
            onClick={() => setShowSaved((v) => !v)}><PanelLeft className="size-4" /></Button>
        </IconTip>
        <Label htmlFor="vqb-name" className="sr-only">Query name</Label>
        <Input id="vqb-name" data-testid="vqb-name" className="h-8 w-64 text-sm" placeholder="Query name" value={name}
          onChange={(e) => setName(e.target.value)} />
        {dirty ? <span data-testid="vqb-dirty" className="text-xs text-muted-foreground">● unsaved</span> : null}
        <Button size="sm" data-testid="vqb-save" disabled={!query} onClick={() => void persist(false)}>Save</Button>
        <Button size="sm" variant="outline" data-testid="vqb-save-as" disabled={!query} onClick={() => void persist(true)}>Save as…</Button>
        <Button size="sm" variant="outline" className="ml-auto" data-testid="vqb-relations-open" onClick={() => setManagerOpen(true)}>Relations…</Button>
      </div>
      <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        {showSaved ? (
          <div data-testid="vqb-saved-wrap" className="w-[220px] shrink-0 overflow-auto">
            <SavedQueriesPanel items={saved} activeId={activeId} dirty={dirty}
              onOpen={async (id) => {
                const s = saved.find((x) => x.id === id);
                if (s && (await guardDirty())) await load(s.model, s.name, s.id);
              }}
              onRename={async (id, n) => {
                const s = saved.find((x) => x.id === id);
                if (!s) return;
                await saveQuery({ ...s, name: n });
                if (id === activeId) { setName(n); setBaseline(snap(s.model, n)); }
                await reloadSaved();
              }}
              onDuplicate={async (id) => {
                const s = saved.find((x) => x.id === id);
                if (!s) return;
                try { await saveQuery({ ...s, id: "", name: uniqueCopy(s.name) }); await reloadSaved(); } catch (e) { notify.error(String(e)); }
              }}
              onDelete={async (id) => {
                try {
                  await deleteItem(id);
                  if (id === activeId) setActiveId(null);
                  await reloadSaved();
                } catch (e) { notify.error(String(e)); }
              }}
              onExport={(id) => void exportQueries(id)}
              onImport={() => void importQueries()} />
          </div>
        ) : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-auto">
          {query ? (
            <>
              <div ref={topRef} className="flex shrink-0 gap-1" style={{ height: topH }}>
                <div className="flex min-h-0 min-w-0 flex-col gap-2" style={{ width: `${leftW}%` }}>
                  <div className="flex items-center gap-2">
                    <Label htmlFor="vqb-root">From</Label>
                    <NativeSelect id="vqb-root" data-testid="vqb-root-table"
                      className="h-8 min-w-[220px] rounded-lg border border-input bg-transparent px-2.5 text-sm"
                      value={refKey(query.root)}
                      onChange={(e) => {
                        const t = tables.find((x) => refKey(tableRefOf(x)) === e.target.value);
                        if (t) setQuery(emptyQuery(tableRefOf(t)));
                      }}>
                      {tables.map((t) => <option key={t.ref} value={refKey(tableRefOf(t))}>{t.ref}</option>)}
                    </NativeSelect>
                  </div>
                  <JoinGraph query={query} scope={scope} broken={broken} optionsFor={options} onChange={setQuery} relations={relations} />
                  <div className="max-h-28 shrink-0 overflow-auto">
                    <JoinTree query={query} scope={scope} broken={broken} optionsFor={options} onChange={setQuery}
                      onAddRelation={(from) => setDialog({ initial: { from } })} />
                  </div>
                </div>
                <Splitter dir="x" label="Resize graph and columns" testId="vqb-split-x"
                  onDelta={(d) => setLeftW((v) => v + (d / Math.max(1, topRef.current?.clientWidth ?? 1000)) * 100)}
                  onReset={() => setLeftW(60)} />
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  <ColumnsPanel query={query} scope={scope} engine={engine} optionsFor={options} onChange={setQuery} />
                </div>
              </div>
              <Splitter dir="y" label="Resize graph section height" testId="vqb-split-top"
                onDelta={(d) => setTopH((v) => v + d)} onReset={() => setTopH(340)} />
              <section data-testid="vqb-conditions" className="grid gap-2 border-t border-border pt-2">
                <ConditionsPanel group={query.where} query={query} scope={scope} engine={engine} ctx={ctx}
                  optionsFor={async (step) => {
                    const t = scope.find((s) => s.step === step)?.table;
                    return t ? options(t) : [];
                  }}
                  columnsOf={async (t) => (await details(t)).columns}
                  onChange={(where) => setQuery({ ...query, where })}
                  onAddRelation={(from) => setDialog({ initial: { from } })} />
                {hasAgg ? (
                  <div data-testid="vqb-having">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Having</h3>
                    <ConditionsPanel group={query.having} query={query} scope={scope} engine={engine} ctx={ctx}
                      optionsFor={async () => []} columnsOf={async (t) => (await details(t)).columns}
                      onChange={(having) => setQuery({ ...query, having })} onAddRelation={() => {}} />
                  </div>
                ) : null}
                <QueryOptionsBar query={query} scope={scope} onChange={(p) => setQuery({ ...query, ...p })} />
              </section>
              <Splitter dir="y" label="Resize SQL section height" testId="vqb-split-sql"
                onDelta={(d) => setSqlH((v) => v - d)} onReset={() => setSqlH(220)} />
              <div className="flex shrink-0 flex-col pt-1" style={{ height: sqlH }}>
                <SqlPreviewPanel connectionId={connection.id} sql={gen.sql} previewSql={previewGen.sql}
                  errors={gen.errors} warnings={gen.warnings} snapshot={snapshot}
                  onOpenInTab={(sql) => actions?.openSqlInTab?.(sql)}
                  onVisualize={actions?.openVisualizeWithSql ? (sql) => { actions.openVisualizeWithSql?.(sql); onClose?.(); } : undefined} />
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{schema.loading ? "Loading schema…" : "No tables in schema."}</p>
          )}
        </div>
      </div>
      <RelationsManager open={managerOpen} relations={relations} usedBy={usedBy}
        onNew={() => setDialog({ initial: null })}
        onEdit={(r) => setDialog({ initial: r })}
        onDuplicate={async (r) => {
          try {
            await saveRelation(connection.id, { ...r, id: "", name: `${r.name} copy` });
            await schema.reloadRelations();
          } catch (e) { notify.error(String(e)); }
        }}
        onDelete={async (r) => {
          const n = usedBy[r.id] ?? 0;
          if (!(await ask(n ? `Used by ${n} saved queries; they will show a broken step. Delete "${r.name}"?` : `Delete relation "${r.name}"?`))) return;
          try { await deleteItem(r.id); await schema.reloadRelations(); } catch (e) { notify.error(String(e)); }
        }}
        onClose={() => setManagerOpen(false)} />
      <RelationDialog open={!!dialog} engine={engine} connectionId={connection.id} tables={tables} details={details}
        initial={dialog?.initial ?? null}
        onSave={async (r) => {
          await saveRelation(connection.id, r);
          await schema.reloadRelations();
          setDialog(null);
        }}
        onClose={() => setDialog(null)} />
    </div>
  );
}


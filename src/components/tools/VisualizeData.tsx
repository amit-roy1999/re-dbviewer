import { notify } from "@/lib/notify";
import { NativeSelect } from "@/components/ui/native-select";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import embed from "vega-embed";
import {
  Loader2,
  FolderOpen,
  Save,
  Play,
  Download,
  PanelTop,
  ImageDown,
  ClipboardCopy,
  FileSpreadsheet,
  RefreshCw,
} from "lucide-react";
import type { QueryResult, SavedConnection, TableDetails } from "@/types";
import { useWorkspaceActions } from "@/lib/workspaceActions";
import {
  describeTable,
  flattenTables,
  listSchema,
  tableRef,
  type TableEntry,
} from "@/lib/dbApi";
import { buildRelationSelect } from "@/lib/relationQuerySql";
import {
  parseVisualizeFile,
  serializeVisualizeFile,
  sqlWithLimit,
  VISUALIZE_FORMAT,
  VISUALIZE_VERSION,
  type DataSource,
  type VisualizeFile,
} from "@/lib/visualizeFile";
import {
  binStatsSql,
  buildAggSql,
  finishAgg,
  isAggregating,
  niceWidth,
  supportsAgg,
} from "@/lib/visualizeAgg";
import { isReadSql } from "@/lib/explainSql";
import { listSavedQueries } from "@/lib/vqbApi";
import { saveBytesFile, saveTextFile } from "@/lib/saveFile";
import { ChartAggPanel } from "@/components/tools/ChartAggPanel";
import { ChartOptionsPanel } from "@/components/tools/ChartOptionsPanel";
import {
  buildVegaLiteSpec,
  CHART_HELP,
  CHART_MARKS,
  defaultEncoding,
  rowsFromResult,
  vegaThemeConfig,
  type ChartConfig,
  type ChartMark,
} from "@/lib/visualizeSpec";
import {
  RelationQueryBuilder,
  type RelationQueryModel,
} from "@/components/RelationQueryBuilder";
import { ChartMappingAnatomy } from "@/components/tools/ChartMappingAnatomy";
import { SearchableColumnSelect } from "@/components/tools/SearchableColumnSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";

type Step = "data" | "chart" | "preview";

type Props = {
  connection: SavedConnection;
  /** True when rendered inside a workspace tab (hide “Open as tab”). */
  embedded?: boolean;
  /** Called after requesting a workspace tab so the tools dialog can close. */
  onMovedToTab?: () => void;
  /** Start from this SELECT (e.g. "Visualize result" on a query tab). */
  initialSql?: string;
};

const csvCell = (v: unknown) => {
  const t = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const REFRESH_CHOICES = [0, 10, 30, 60] as const;

export function VisualizeData({
  connection,
  embedded = false,
  onMovedToTab,
  initialSql,
}: Props) {
  const actions = useWorkspaceActions();
  const engine = connection.engine;
  const connectionId = connection.id;
  const [step, setStep] = useState<Step>("data");
  const [schemaNames, setSchemaNames] = useState<string[]>([]);
  const [allTables, setAllTables] = useState<TableEntry[]>([]);
  const [selectedSchema, setSelectedSchema] = useState("");
  const [root, setRoot] = useState("");
  const [details, setDetails] = useState<TableDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [limit, setLimit] = useState(2000);
  const [model, setModel] = useState<RelationQueryModel | null>(null);
  const [initialModel, setInitialModel] = useState<Omit<
    RelationQueryModel,
    "sql"
  > | null>(null);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [chart, setChart] = useState<ChartConfig>({
    mark: "bar",
    encoding: { x: null, y: null, color: null, size: null },
  });
  const chartHost = useRef<HTMLDivElement>(null);
  const viewRef = useRef<{ toImageURL(t: string, s?: number): Promise<string>; toSVG(): Promise<string> } | null>(null);
  const [source, setSource] = useState<DataSource>(initialSql ? "sql" : "builder");
  const [sqlText, setSqlText] = useState(initialSql ?? "");
  const [savedVqb, setSavedVqb] = useState<{ id: string; name: string; sql: string }[]>([]);
  const [baseSql, setBaseSql] = useState("");
  const [aggValues, setAggValues] = useState<Record<string, unknown>[] | null>(null);
  const [aggBusy, setAggBusy] = useState(false);
  const [binWidth, setBinWidth] = useState<number | undefined>(undefined);
  const [tick, setTick] = useState(0);
  const [autoSec, setAutoSec] = useState<(typeof REFRESH_CHOICES)[number]>(0);

  const aggOn = isAggregating(chart.agg) && supportsAgg(chart.mark);

  const values = useMemo(
    () =>
      result
        ? rowsFromResult(result.columns, result.rows)
        : ([] as Record<string, unknown>[]),
    [result],
  );

  const chartValues = aggOn ? (aggValues ?? []) : values;
  const vlSpec = useMemo(
    () => (result ? buildVegaLiteSpec(chart, chartValues, { binWidth }) : null),
    [chart, chartValues, result, binWidth],
  );

  const tablesInSchema = useMemo(
    () => allTables.filter((t) => t.schema === selectedSchema),
    [allTables, selectedSchema],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const nodes = await listSchema(connectionId);
        if (cancelled) return;
        const names = nodes.map((n) => n.name);
        setSchemaNames(names);

        const flat = flattenTables(nodes, engine);
        const withViews = [...flat];
        for (const s of nodes) {
          for (const c of s.children) {
            if (c.kind !== "view") continue;
            const ref = tableRef(s.name, c.name, engine);
            if (!withViews.some((t) => t.ref === ref)) {
              withViews.push({
                schema: s.name,
                name: c.name,
                ref,
                kind: "view",
              });
            }
          }
        }
        setAllTables(withViews);

        const db = connection.config.database?.trim() ?? "";
        const prefer =
          (db && names.includes(db) ? db : null) ??
          (names.length === 1 ? names[0] : names[0] ?? "");
        setSelectedSchema((prev) =>
          prev && names.includes(prev) ? prev : prefer,
        );
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connectionId, engine, connection.config.database]);

  // When schema changes, keep root if still valid; else pick first table.
  useEffect(() => {
    if (!selectedSchema) return;
    const inSchema = allTables.filter((t) => t.schema === selectedSchema);
    if (!inSchema.length) {
      setRoot("");
      return;
    }
    setRoot((prev) =>
      inSchema.some((t) => t.ref === prev) ? prev : inSchema[0].ref,
    );
  }, [selectedSchema, allTables]);

  useEffect(() => {
    if (!root) {
      setDetails(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      setBusy(true);
      setError("");
      try {
        const d = await describeTable(root, connectionId);
        if (!cancelled) {
          setDetails(d);
          setInitialModel(null);
        }
      } catch (e) {
        if (!cancelled) {
          setDetails(null);
          setError(String(e));
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [root, connectionId]);

  useEffect(() => {
    const el = chartHost.current;
    if (!el || step !== "preview" || !vlSpec) {
      if (el) el.innerHTML = "";
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastW = 0;
    let lastH = 0;
    let lastDark =
      document.documentElement.classList.contains("dark");
    let view: { finalize?: () => void } | null = null;

    const render = (force = false) => {
      const w = Math.max(280, Math.floor(el.clientWidth - 8));
      const h = Math.max(240, Math.floor(el.clientHeight - 8));
      const dark = document.documentElement.classList.contains("dark");
      if (!force && view && w === lastW && h === lastH && dark === lastDark) {
        return;
      }
      lastW = w;
      lastH = h;
      lastDark = dark;
      const spec = {
        ...vlSpec,
        width: w,
        height: h,
        autosize: { type: "fit", contains: "padding" },
        config: vegaThemeConfig(),
      };
      void embed(el, spec as never, {
        actions: false,
        renderer: "canvas",
      }).then((res) => {
        if (cancelled) {
          res.view.finalize();
          return;
        }
        view?.finalize?.();
        view = res.view;
        viewRef.current = res.view as never;
      });
    };

    render(true);
    const ro = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => render(), 80);
    });
    ro.observe(el);
    const themeObs = new MutationObserver(() => render(true));
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      ro.disconnect();
      themeObs.disconnect();
      view?.finalize?.();
      viewRef.current = null;
      el.innerHTML = "";
    };
  }, [vlSpec, step, values]);

  // Saved visual queries are a data source (their SQL snapshot runs as-is).
  useEffect(() => {
    let off = false;
    listSavedQueries(connectionId)
      .then((l) => !off && setSavedVqb(l.items.filter((q) => q.sqlSnapshot).map((q) => ({ id: q.id, name: q.name, sql: q.sqlSnapshot }))))
      .catch(() => {});
    return () => { off = true; };
  }, [connectionId]);

  // Aggregated chart data: runs in the database over the whole base query.
  useEffect(() => {
    if (step !== "preview" || !aggOn || !baseSql || !result) {
      setAggValues(null);
      return;
    }
    const agg = chart.agg!;
    const f = chart.encoding;
    let off = false;
    const t = setTimeout(() => {
      void (async () => {
        setAggBusy(true);
        setError("");
        try {
          let opts: { binMin?: number; binWidth?: number } = {};
          if (agg.xBucket === "bin") {
            const dim = chart.mark === "arc" ? f.color || f.x : f.x;
            if (!dim) { if (!off) setAggValues(null); return; }
            const st = await invoke<QueryResult>("run_sql", { sql: binStatsSql(baseSql, engine, dim), connectionId });
            const lo = Number(st.rows[0]?.[0]);
            const hi = Number(st.rows[0]?.[1]);
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) throw new Error("Histogram needs a numeric X column");
            const w = niceWidth((hi - lo) / agg.binCount);
            opts = { binMin: Math.floor(lo / w) * w, binWidth: w };
          }
          const sql = buildAggSql(baseSql, engine, chart.mark, f, agg, { ...opts, series2: chart.options?.series2 });
          if (!sql) { if (!off) { setAggValues(null); setMsg("Pick an X column (and a Y column for Sum / Avg / Min / Max)."); } return; }
          const res = await invoke<QueryResult>("run_sql", { sql, connectionId });
          if (off) return;
          setBinWidth(opts.binWidth);
          setAggValues(finishAgg(rowsFromResult(res.columns, res.rows), chart.mark, f, agg));
          setMsg(`${res.rows.length} group(s)${res.rows.length >= 5000 ? " (capped at 5000)" : ""}`);
        } catch (e) {
          if (!off) { setAggValues(null); setError(String(e)); }
        } finally {
          if (!off) setAggBusy(false);
        }
      })();
    }, 250);
    return () => { off = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, aggOn, baseSql, result, chart.mark, chart.encoding, chart.agg, chart.options?.series2, tick, engine, connectionId]);

  const onModelChange = useCallback((m: RelationQueryModel) => {
    setModel(m);
  }, []);

  async function runQuery(sqlOverride?: string, keepStep = false) {
    const base =
      sqlOverride ??
      (source === "sql" ? sqlText : undefined) ??
      model?.sql ??
      (model
        ? buildRelationSelect({
            graph: model.graph,
            engine,
            joinType: model.joinType,
            selected: model.selected,
            filters: model.filters,
          })
        : "");
    if (!base.trim()) {
      setError(source === "sql" ? "Type a SELECT query first." : "Build a query first (include tables / columns).");
      return;
    }
    if (!isReadSql(base)) {
      setError("Only SELECT / WITH queries can be charted.");
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const sql = sqlWithLimit(
        source === "sql" ? `SELECT * FROM (\n${base.trim().replace(/;+\s*$/, "")}\n) AS _rdbviz_src` : base,
        engine,
        limit,
      );
      const res = await invoke<QueryResult>("run_sql", {
        sql,
        connectionId,
      });
      setResult(res);
      setBaseSql(base.trim().replace(/;+\s*$/, ""));
      setChart((prev) => ({
        ...prev,
        encoding:
          prev.encoding.x || prev.encoding.y
            ? prev.encoding
            : defaultEncoding(res.columns),
      }));
      if (!keepStep) setStep("chart");
      setMsg(`${res.rows.length} row(s) loaded`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveRecipe() {
    if (source === "builder" ? !model || !root : !sqlText.trim()) {
      setError("Nothing to save — run a query first.");
      return;
    }
    const path = await save({
      defaultPath: "chart.rdbviz.json",
      filters: [{ name: "re-dbviewer visualize", extensions: ["rdbviz.json", "json"] }],
    });
    if (!path) return;
    const doc: VisualizeFile = {
      format: VISUALIZE_FORMAT,
      version: VISUALIZE_VERSION,
      connectionHint: { name: connection.name, engine, id: connectionId },
      source,
      limit,
      ...(source === "sql"
        ? { sql: sqlText.trim() }
        : { query: { root, joinType: model!.joinType, selected: model!.selected, filters: model!.filters, graph: model!.graph, limit } }),
      chart,
    };
    try {
      await invoke("write_text_file", {
        path,
        contents: serializeVisualizeFile(doc),
      });
      setMsg(`Saved ${path}`);
      notify.success("Recipe saved");
    } catch (e) {
      setError(String(e));
      notify.error(String(e));
    }
  }

  async function exportVegaLite() {
    if (!vlSpec) {
      setError("Generate a chart preview first (not Table mark).");
      return;
    }
    const path = await save({
      defaultPath: "chart.vl.json",
      filters: [{ name: "Vega-Lite", extensions: ["vl.json", "json"] }],
    });
    if (!path) return;
    try {
      await invoke("write_text_file", {
        path,
        contents: `${JSON.stringify(vlSpec, null, 2)}\n`,
      });
      setMsg(`Exported Vega-Lite → ${path}`);
      notify.success("Vega-Lite exported");
    } catch (e) {
      setError(String(e));
      notify.error(String(e));
    }
  }

  async function openRecipe() {
    const path = await open({
      multiple: false,
      filters: [{ name: "re-dbviewer visualize", extensions: ["rdbviz.json", "json"] }],
    });
    if (typeof path !== "string") return;
    setBusy(true);
    setError("");
    try {
      const text = await invoke<string>("read_text_file", { path });
      const doc = parseVisualizeFile(text);
      if (doc.connectionHint.engine !== engine) {
        setMsg(
          `File was saved for “${doc.connectionHint.name}” (${doc.connectionHint.engine}); using current connection “${connection.name}”.`,
        );
      } else if (
        (doc.connectionHint.id && doc.connectionHint.id !== connectionId) ||
        (!doc.connectionHint.id && doc.connectionHint.name !== connection.name)
      ) {
        setMsg(`File was saved for “${doc.connectionHint.name}”; running on “${connection.name}”.`);
      }
      setLimit(doc.limit);
      setChart(doc.chart);
      setSource(doc.source);
      let base: string;
      if (doc.source === "sql") {
        setSqlText(doc.sql!);
        base = doc.sql!;
      } else {
        const q = doc.query!;
        setRoot(q.root);
        const parts = q.root.split(".");
        const schemaFromRoot =
          parts.length >= 2
            ? parts.slice(0, -1).join(".")
            : schemaNames.find((n) => n === "main" || n === "dbo") ?? schemaNames[0] ?? "";
        if (schemaFromRoot) setSelectedSchema(schemaFromRoot);
        setInitialModel({ graph: q.graph, selected: q.selected, filters: q.filters, joinType: q.joinType });
        base = buildRelationSelect({ graph: q.graph, engine, joinType: q.joinType, selected: q.selected, filters: q.filters });
        setModel({ sql: base, graph: q.graph, selected: q.selected, filters: q.filters, joinType: q.joinType });
      }
      const res = await invoke<QueryResult>("run_sql", {
        sql: sqlWithLimit(
          doc.source === "sql" ? `SELECT * FROM (\n${base.trim().replace(/;+\s*$/, "")}\n) AS _rdbviz_src` : base,
          engine,
          doc.limit,
        ),
        connectionId,
      });
      setResult(res);
      setBaseSql(base.trim().replace(/;+\s*$/, ""));
      setStep("preview");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Re-run the source query and the aggregate. */
  async function refresh(keepStep = true) {
    await runQuery(undefined, keepStep);
    setTick((n) => n + 1);
  }

  // Auto refresh while the preview is open (paused when the window is hidden).
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (!autoSec || step !== "preview") return;
    const id = setInterval(() => {
      if (!document.hidden) void refreshRef.current();
    }, autoSec * 1000);
    return () => clearInterval(id);
  }, [autoSec, step]);

  // "Visualize result": start from the given SELECT.
  const startedRef = useRef(false);
  useEffect(() => {
    if (!initialSql || startedRef.current) return;
    startedRef.current = true;
    void runQuery(initialSql);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chartBg = () => (chartHost.current ? getComputedStyle(chartHost.current).backgroundColor : "#ffffff");
  async function pngBlob(): Promise<Blob> {
    const view = viewRef.current;
    if (!view) throw new Error("Open the Preview step with a chart first.");
    const url = await view.toImageURL("png", 2);
    const img = await new Promise<HTMLImageElement>((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error("Could not render the chart image"));
      i.src = url;
    });
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d")!;
    g.fillStyle = chartBg();
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0);
    return await new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("PNG encode failed"))), "image/png"));
  }
  async function exportPng() {
    try {
      const blob = await pngBlob();
      const path = await saveBytesFile({ defaultName: "chart.png", extensions: ["png"], bytes: await blob.arrayBuffer() });
      if (path) notify.success("Chart saved as PNG");
    } catch (e) {
      setError(String(e));
      notify.error(String(e));
    }
  }
  async function exportSvg() {
    try {
      const view = viewRef.current;
      if (!view) throw new Error("Open the Preview step with a chart first.");
      let svg = await view.toSVG();
      svg = svg.replace(/(<svg[^>]*>)/, `$1<rect width="100%" height="100%" fill="${chartBg()}"/>`);
      const path = await saveTextFile({ defaultName: "chart.svg", extensions: ["svg"], contents: svg });
      if (path) notify.success("Chart saved as SVG");
    } catch (e) {
      setError(String(e));
      notify.error(String(e));
    }
  }
  async function copyImage() {
    try {
      const blob = await pngBlob();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      notify.success("Chart copied");
    } catch (e) {
      notify.error(`Could not copy the image: ${String(e)}`);
    }
  }
  async function exportCsv() {
    const rows = aggOn ? (aggValues ?? []) : values;
    if (!rows.length) { notify.error("No data to export."); return; }
    const cols = Object.keys(rows[0]);
    const text = [cols.map(csvCell).join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
    try {
      const path = await saveTextFile({ defaultName: "chart-data.csv", extensions: ["csv"], contents: text });
      if (path) notify.success("Chart data saved as CSV");
    } catch (e) {
      notify.error(String(e));
    }
  }

  function setMark(mark: ChartMark) {
    setChart((c) => {
      if (mark === "table") return { ...c, mark };
      const cols = result?.columns ?? [];
      const keep =
        c.encoding.x || c.encoding.y
          ? c.encoding
          : defaultEncoding(cols);
      return { mark, encoding: keep };
    });
  }

  function setEnc(key: keyof ChartConfig["encoding"], value: string) {
    setChart((c) => ({
      ...c,
      encoding: { ...c.encoding, [key]: value || null },
    }));
  }

  return (
    <div
      data-testid="visualize-data"
      className="flex h-full min-h-0 flex-col gap-2"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border pb-2">
        <div className="flex rounded-md border border-border p-0.5">
          {(
            [
              ["data", "1. Data"],
              ["chart", "2. Chart"],
              ["preview", "3. Preview"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={cn(
                "h-7 rounded-sm px-2 text-xs",
                step === id
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setStep(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          Limit
          <Input
            type="number"
            className="h-7 w-20"
            min={1}
            max={50000}
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value) || 2000)}
          />
        </label>
        <Button
          size="sm"
          variant="outline"
          className="h-7"
          disabled={busy}
          onClick={() => void openRecipe()}
        >
          <FolderOpen className="size-3.5" />
          Open…
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7"
          disabled={busy || !model}
          onClick={() => void saveRecipe()}
        >
          <Save className="size-3.5" />
          Save…
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7"
          disabled={busy || !vlSpec}
          onClick={() => void exportVegaLite()}
        >
          <Download className="size-3.5" />
          Export Vega-Lite…
        </Button>
        {!embedded ? (
          <Button
            size="sm"
            variant="secondary"
            className="h-7"
            data-testid="visualize-open-as-tab"
            onClick={() => {
              actions?.openVisualizeTab?.();
              onMovedToTab?.();
            }}
          >
            <PanelTop className="size-3.5" />
            Open as tab
          </Button>
        ) : null}
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      ) : null}
      {msg && !error ? (
        <p className="text-xs text-muted-foreground">{msg}</p>
      ) : null}

      {step === "data" ? (
        <div className="flex h-full min-h-0 flex-1 flex-col gap-2 overflow-hidden">
          <div className="flex shrink-0 items-center gap-2 text-xs">
            <span className="text-muted-foreground">Source</span>
            <div className="flex rounded-md border border-border p-0.5">
              {([["builder", "Table builder"], ["sql", "SQL query"]] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`visualize-source-${id}`}
                  className={cn("h-7 rounded-sm px-2 text-xs", source === id ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}
                  onClick={() => setSource(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {source === "sql" ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="flex items-center gap-2">
                  <span className="text-muted-foreground">From saved visual query</span>
                  <NativeSelect
                    data-testid="visualize-saved-vqb"
                    className="h-8 min-w-[12rem] rounded-md border border-input bg-transparent px-2 text-xs"
                    value=""
                    onChange={(e) => {
                      const q = savedVqb.find((x) => x.id === e.target.value);
                      if (q) setSqlText(q.sql);
                    }}
                  >
                    <option value="">{savedVqb.length ? "Choose…" : "None saved"}</option>
                    {savedVqb.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
                  </NativeSelect>
                </label>
                <Button size="sm" className="h-8" data-testid="visualize-run-sql" disabled={busy || !sqlText.trim()} onClick={() => void runQuery()}>
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                  Run query
                </Button>
              </div>
              <textarea
                data-testid="visualize-sql"
                aria-label="SQL query to chart"
                spellCheck={false}
                className="min-h-32 flex-1 resize-none rounded-md border border-input bg-transparent p-2 font-mono text-xs focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                placeholder="SELECT region, SUM(total) AS total FROM orders GROUP BY region"
                value={sqlText}
                onChange={(e) => setSqlText(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">One SELECT / WITH statement. Use the Chart step to group and aggregate its result.</p>
            </div>
          ) : null}
          <div className={cn("flex shrink-0 flex-wrap items-center gap-2 text-xs", source === "sql" && "hidden")}>
            <label className="flex min-w-0 flex-1 items-center gap-2 sm:flex-initial">
              <span className="shrink-0 text-muted-foreground">Schema</span>
              <NativeSelect
                className="h-8 min-w-[8rem] flex-1 rounded-md border border-input bg-transparent px-2 text-xs"
                value={selectedSchema}
                onChange={(e) => setSelectedSchema(e.target.value)}
                data-testid="visualize-schema"
              >
                {schemaNames.length === 0 ? (
                  <option value="">—</option>
                ) : null}
                {schemaNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <span className="shrink-0 text-muted-foreground">Table</span>
              <NativeSelect
                className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-xs"
                value={root}
                onChange={(e) => setRoot(e.target.value)}
                disabled={!selectedSchema || tablesInSchema.length === 0}
                data-testid="visualize-table"
              >
                {tablesInSchema.length === 0 ? (
                  <option value="">No tables</option>
                ) : null}
                {tablesInSchema.map((t) => (
                  <option key={t.ref} value={t.ref}>
                    {t.name}
                    {t.kind === "view" ? " (view)" : ""}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <Button
              size="sm"
              className="h-8"
              disabled={busy || !model?.sql}
              onClick={() => void runQuery()}
            >
              {busy ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Play className="size-3.5" />
              )}
              Run query
            </Button>
          </div>
          {source === "sql" ? null : details && root ? (
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border">
              <RelationQueryBuilder
                key={`${root}-${initialModel ? "load" : "new"}`}
                table={root}
                engine={engine}
                connectionId={connectionId}
                details={details}
                onModelChange={onModelChange}
                initialModel={initialModel}
                autoIncludeNeighbors
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {busy ? "Loading table…" : "Select a root table to build joins."}
            </p>
          )}
        </div>
      ) : null}

      {step === "chart" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-1">
          {!result ? (
            <p className="text-sm text-muted-foreground">
              Run a query on the Data step first.
            </p>
          ) : (
            <>
              <div>
                <div className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  Chart type
                </div>
                <div className="flex flex-wrap gap-1">
                  {CHART_MARKS.map((m) => (
                    <Button
                      key={m.id}
                      size="xs"
                      variant={chart.mark === m.id ? "secondary" : "outline"}
                      onClick={() => setMark(m.id)}
                    >
                      {m.label}
                    </Button>
                  ))}
                </div>
                <p
                  className="mt-2 rounded-md border border-border bg-muted/40 px-2 py-1.5 text-xs leading-snug text-muted-foreground"
                  data-testid="visualize-chart-help"
                >
                  {CHART_HELP[chart.mark]}
                </p>
              </div>

              <div className="grid gap-3 lg:grid-cols-2">
                {chart.mark !== "table" ? (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                    {(
                      [
                        ["x", "X / category", "Label or date on the axis"],
                        ["y", "Y / value", "Number to plot (amount, units)"],
                        ["color", "Color", "Optional series / slice color"],
                        ["size", "Size (scatter)", "Optional point size"],
                      ] as const
                    ).map(([key, label, hint]) => (
                      <div key={key} className="grid gap-1 text-xs">
                        <span className="text-muted-foreground">
                          {label}
                          <span className="ml-1 font-normal opacity-80">
                            — {hint}
                          </span>
                        </span>
                        <SearchableColumnSelect
                          data-testid={`visualize-enc-${key}`}
                          value={chart.encoding[key]}
                          options={result.columns}
                          onChange={(v) => setEnc(key, v ?? "")}
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No field mapping for table preview.
                  </p>
                )}
                <ChartMappingAnatomy
                  mark={chart.mark}
                  encoding={chart.encoding}
                />
              </div>

              <ChartAggPanel chart={chart} onChange={setChart} />
              <ChartOptionsPanel chart={chart} columns={result.columns} onChange={setChart} />

              <Button
                size="sm"
                className="self-start"
                disabled={!result}
                onClick={() => setStep("preview")}
              >
                Preview chart
              </Button>
            </>
          )}
        </div>
      ) : null}

      {step === "preview" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || aggBusy}
              data-testid="visualize-refresh"
              onClick={() => void refresh()}
            >
              {busy || aggBusy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              Refresh data
            </Button>
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              Auto
              <NativeSelect
                data-testid="visualize-auto-refresh"
                className="h-8 rounded-md border border-input bg-transparent px-2 text-xs"
                value={autoSec}
                onChange={(e) => setAutoSec(Number(e.target.value) as (typeof REFRESH_CHOICES)[number])}
              >
                {REFRESH_CHOICES.map((n) => <option key={n} value={n}>{n ? `${n}s` : "off"}</option>)}
              </NativeSelect>
            </label>
            <Button size="sm" variant="outline" onClick={() => setStep("chart")}>
              Edit mapping
            </Button>
            <span className="mx-1 w-px self-stretch bg-border" />
            <Button size="sm" variant="outline" data-testid="visualize-export-png" disabled={chart.mark === "table" || !vlSpec} onClick={() => void exportPng()}>
              <ImageDown className="size-3.5" />PNG
            </Button>
            <Button size="sm" variant="outline" data-testid="visualize-export-svg" disabled={chart.mark === "table" || !vlSpec} onClick={() => void exportSvg()}>
              <ImageDown className="size-3.5" />SVG
            </Button>
            <Button size="sm" variant="outline" data-testid="visualize-copy-image" disabled={chart.mark === "table" || !vlSpec} onClick={() => void copyImage()}>
              <ClipboardCopy className="size-3.5" />Copy image
            </Button>
            <Button size="sm" variant="outline" data-testid="visualize-export-csv" disabled={!result} onClick={() => void exportCsv()}>
              <FileSpreadsheet className="size-3.5" />CSV
            </Button>
          </div>
          {!result ? (
            <p className="text-sm text-muted-foreground">No data yet.</p>
          ) : chart.mark === "table" || !vlSpec ? (
            <div className="min-h-0 flex-1 overflow-auto rounded-md border border-border text-xs">
              <table className="w-full border-collapse">
                <thead>
                  <tr className="border-b border-border bg-muted/50">
                    {result.columns.map((c) => (
                      <th key={c} className="px-2 py-1 text-left font-medium">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.slice(0, 200).map((r, i) => (
                    <tr key={i} className="border-b border-border/60">
                      {r.map((cell, j) => (
                        <td key={j} className="px-2 py-0.5 font-mono">
                          {cell == null ? "NULL" : String(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div
              ref={chartHost}
              data-testid="visualize-chart-host"
              className="min-h-0 w-full flex-1 overflow-hidden rounded-md border border-border bg-card [&_.vega-embed]:h-full [&_.vega-embed]:w-full [&_.vega-embed]:max-w-none"
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

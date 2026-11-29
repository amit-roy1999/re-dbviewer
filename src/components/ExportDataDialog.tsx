import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { useElapsedSeconds } from "@/components/BusyBar";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCellDisplay } from "@/lib/cellFormat";
import {
  DEFAULT_EXPORT_OPTIONS,
  DEFAULT_ROW_LIMIT,
  EXPORT_DATA_FORMATS,
  PAGE_SIZE,
  ROW_LIMITS,
  buildExportBytes,
  buildExportText,
  capSql,
  extForFormat,
  isReadOnlySelect,
  planPages,
  previewSql,
  selectColumns,
  stripTrailingSemicolon,
  type ExportFormatId,
  type ExportOptions,
} from "@/lib/exportData";
import { notify } from "@/lib/notify";
import { saveBytesFile, saveTextFile } from "@/lib/saveFile";
import type { QueryResult } from "@/types";

export type ExportSource = {
  kind: "table" | "query";
  table?: string;
  defaultName: string;
  description: string;
  sql: string;
  tableColumns?: string[];
  selectedColumns?: string[];
  /** Primary-key columns (deterministic paging). Empty/undefined = no chunked fetch. */
  pkColumns?: string[];
};

export type ExportDataDialogProps = {
  open: boolean;
  onClose: () => void;
  source: ExportSource | null;
  engine: string;
  buildTableSql?: (
    columns: string[] | null,
    limit: number | null,
    page?: { offset: number; orderBy: string[] },
  ) => string;
  /** `SELECT COUNT(*) FROM <table> <filters>`; enables the chunked fetch with a real percentage. */
  buildCountSql?: () => string;
  runSql: (sql: string) => Promise<QueryResult>;
  loadSqlDump?: () => Promise<string>;
  initialFormat?: ExportFormatId;
  onExported?: (info: { path: string; rows: number; format: ExportFormatId }) => void;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-t pt-3 first:border-t-0 first:pt-0">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}

const initialOptions = (s: ExportSource | null): ExportOptions => ({
  ...DEFAULT_EXPORT_OPTIONS,
  inserts: {
    ...DEFAULT_EXPORT_OPTIONS.inserts,
    table: s?.table?.split(".").pop() || DEFAULT_EXPORT_OPTIONS.inserts.table,
  },
});

export function ExportDataDialog(props: ExportDataDialogProps) {
  const { open, onClose, source, engine, buildTableSql, buildCountSql, runSql, loadSqlDump, initialFormat, onExported } = props;

  const [customSql, setCustomSql] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [cols, setCols] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [colFilter, setColFilter] = useState("");
  const [format, setFormat] = useState<ExportFormatId>(initialFormat ?? "csv");
  const [opts, setOpts] = useState<ExportOptions>(() => initialOptions(source));
  const [limit, setLimit] = useState<number | null>(DEFAULT_ROW_LIMIT);
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<QueryResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "query" | "fetch" | "format" | "write">("idle");
  const [progress, setProgress] = useState<{ fetched: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runId = useRef(0);
  const previewId = useRef(0);
  const refreshedSql = useRef<string | null>(null);
  const alive = useRef(open);
  const sqlRef = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ runSql, buildTableSql, engine });
  latest.current = { runSql, buildTableSql, engine };
  alive.current = open;

  const isTable = source?.kind === "table" && !!buildTableSql;
  const allSelected = cols.length > 0 && selected.length === cols.length;
  const useGenerated = isTable && customSql === null;
  const generated = useMemo(
    () =>
      isTable && buildTableSql
        ? buildTableSql(allSelected ? null : selected, limit)
        : (source?.sql ?? ""),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- buildTableSql identity changes per render
    [isTable, allSelected, selected, limit, source],
  );
  const shown = customSql ?? generated;
  const validity = useGenerated ? ({ ok: true } as const) : isReadOnlySelect(shown);

  const dumpOk = source?.kind === "table" && !!loadSqlDump && customSql === null && allSelected;
  const fmt: ExportFormatId = format === "sqldump" && !dumpOk ? "csv" : format;
  const ext = extForFormat(fmt);

  async function refresh(useGen: boolean, sql: string) {
    const id = ++previewId.current;
    const { runSql: run, buildTableSql: build, engine: eng } = latest.current;
    let q: string;
    if (useGen && build) q = build(null, 20);
    else {
      if (!isReadOnlySelect(sql).ok) return;
      q = previewSql(eng, sql);
    }
    refreshedSql.current = sql;
    setPreviewing(true);
    setPreviewError(null);
    try {
      const res = await run(q);
      if (id !== previewId.current || !alive.current) return;
      setPreview(res);
      if (useGen) {
        setCols((c) => (c.length ? c : res.columns));
        setSelected((s) => (s.length ? s : res.columns));
      } else {
        setCols(res.columns);
        setSelected(res.columns);
      }
    } catch (e) {
      if (id === previewId.current) setPreviewError(msg(e));
    } finally {
      if (id === previewId.current) setPreviewing(false);
    }
  }

  // Reset when (re)opened with a source.
  useEffect(() => {
    if (!open || !source) return;
    runId.current++;
    const all = source.tableColumns ?? [];
    setCustomSql(null);
    setEditing(false);
    setCols(all);
    setSelected(source.selectedColumns ?? all);
    setColFilter("");
    setFormat(initialFormat ?? "csv");
    setOpts(initialOptions(source));
    setLimit(DEFAULT_ROW_LIMIT);
    setName(source.defaultName);
    setPreview(null);
    setPreviewError(null);
    setPhase("idle");
    setProgress(null);
    setError(null);
    void refresh(source.kind === "table" && !!latest.current.buildTableSql, source.sql);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only on open / new source
  }, [open, source]);

  const setCsv = (p: Partial<ExportOptions["csv"]>) => setOpts((o) => ({ ...o, csv: { ...o.csv, ...p } }));
  const setJson = (p: Partial<ExportOptions["json"]>) => setOpts((o) => ({ ...o, json: { ...o.json, ...p } }));

  const toggleCol = (c: string, on: boolean) =>
    setSelected(cols.filter((x) => (x === c ? on : selected.includes(x))));

  const resetSql = () => {
    const all = source?.tableColumns ?? cols;
    setCustomSql(null);
    setEditing(false);
    setCols(all);
    setSelected(source?.selectedColumns ?? all);
    void refresh(true, source?.sql ?? "");
  };

  const busy = phase !== "idle";
  const elapsed = useElapsedSeconds(phase === "query");
  const canExport = !busy && !!source && (fmt === "sqldump" || (selected.length > 0 && validity.ok && !!shown.trim()));

  function cancelRun() {
    runId.current++;
    setPhase("idle");
    setProgress(null);
    notify.info("Export cancelled");
  }
  const handleClose = () => {
    if (busy) cancelRun();
    onClose();
  };

  async function runExport() {
    if (!source || !canExport) return;
    const id = ++runId.current;
    const stale = () => id !== runId.current || !alive.current;
    setError(null);
    setPhase("query");
    try {
      const base = name.trim() || source.defaultName;
      const file = base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`;
      let path: string | null;
      let rows = 0;
      let note = "";
      if (fmt === "sqldump") {
        const text = await loadSqlDump!();
        if (stale()) return;
        setPhase("write");
        path = await saveTextFile({ defaultName: file, extensions: [ext], contents: text });
      } else {
        let res: QueryResult | null = null;
        const pk = source.pkColumns ?? [];
        if (useGenerated && buildTableSql && buildCountSql && pk.length && (limit === null || limit > PAGE_SIZE)) {
          let n = NaN;
          try {
            n = Number((await runSql(buildCountSql())).rows[0]?.[0]);
          } catch {
            // fall back to the single query
          }
          if (stale()) return;
          if (Number.isFinite(n) && n > PAGE_SIZE) {
            const total = limit === null ? n : Math.min(n, limit);
            if (total < n) note = ` (first ${total.toLocaleString()} rows — result was truncated)`;
            const colsArg = allSelected ? null : selected;
            let columns: string[] = [];
            let rowsAcc: unknown[][] = [];
            setPhase("fetch");
            setProgress({ fetched: 0, total });
            for (const p of planPages(total, PAGE_SIZE)) {
              const page = await runSql(buildTableSql(colsArg, p.limit, { offset: p.offset, orderBy: pk }));
              if (stale()) return;
              columns = page.columns;
              rowsAcc = rowsAcc.concat(page.rows);
              setProgress({ fetched: Math.min(rowsAcc.length, total), total });
              if (page.rows.length < p.limit) break;
            }
            res = { columns, rows: rowsAcc, rowsAffected: null };
          }
        }
        if (!res) {
          let sql: string;
          if (useGenerated && buildTableSql) {
            sql = buildTableSql(allSelected ? null : selected, limit === null ? null : limit + 1);
          } else if (limit === null) {
            sql = stripTrailingSemicolon(shown);
          } else {
            sql = capSql(engine, shown, limit).sql; // always trimmed client-side below (limit+1 rows / mssql raw)
          }
          res = await runSql(sql);
          if (stale()) return;
        }
        if (limit !== null && res.rows.length > limit) {
          res = { ...res, rows: res.rows.slice(0, limit) };
          note = ` (first ${limit.toLocaleString()} rows — result was truncated)`;
        }
        if (!useGenerated) res = selectColumns(res, selected);
        rows = res.rows.length;
        setPhase("format");
        setProgress(null);
        await new Promise((r) => setTimeout(r, 0));
        if (stale()) return;
        if (fmt === "xlsx") {
          const bytes = await buildExportBytes(res, opts);
          if (stale()) return;
          setPhase("write");
          path = await saveBytesFile({ defaultName: file, extensions: [ext], bytes });
        } else {
          const contents = buildExportText(fmt, res, opts, { engine });
          setPhase("write");
          path = await saveTextFile({ defaultName: file, extensions: [ext], contents });
        }
      }
      if (stale()) return;
      setPhase("idle");
      setProgress(null);
      if (!path) return;
      notify.success(
        fmt === "sqldump" ? `Exported table dump → ${path}` : `Exported ${rows} rows → ${path}${note}`,
      );
      onExported?.({ path, rows, format: fmt });
      onClose();
    } catch (e) {
      if (stale()) return;
      setPhase("idle");
      setProgress(null);
      setError(msg(e));
      notify.error(msg(e));
    }
  }

  const shownCols = useMemo(() => {
    const q = colFilter.trim().toLowerCase();
    return q ? cols.filter((c) => c.toLowerCase().includes(q)) : cols;
  }, [cols, colFilter]);
  const previewRows = preview?.rows.slice(0, 20) ?? [];

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <DialogContent
        className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-4xl"
        data-testid="export-data-dialog"
      >
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle>Export data</DialogTitle>
          <DialogDescription className="text-xs">{source?.description}</DialogDescription>
        </DialogHeader>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          <Section title="Source & query">
            <div className="flex flex-wrap items-center gap-2">
              {customSql === null ? (
                <Badge variant="secondary">Generated</Badge>
              ) : (
                <Badge variant="outline">Custom query</Badge>
              )}
              <div className="ml-auto flex flex-wrap gap-2">
                {!editing ? (
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="export-edit-query"
                    onClick={() => {
                      setEditing(true);
                      setTimeout(() => sqlRef.current?.focus(), 0);
                    }}
                  >
                    Edit query
                  </Button>
                ) : null}
                {customSql !== null && source?.kind === "table" ? (
                  <Button size="sm" variant="outline" data-testid="export-reset-sql" onClick={resetSql}>
                    Reset to generated
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="export-refresh"
                  disabled={previewing || !validity.ok}
                  onClick={() => void refresh(useGenerated, shown)}
                >
                  Refresh columns &amp; preview
                </Button>
              </div>
            </div>
            <textarea
              ref={sqlRef}
              data-testid="export-sql"
              aria-label="Export query"
              spellCheck={false}
              readOnly={!editing}
              rows={5}
              value={shown}
              onChange={(e) => setCustomSql(e.target.value)}
              onBlur={() => {
                if (customSql !== null && customSql !== refreshedSql.current) void refresh(false, customSql);
              }}
              className="w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 read-only:bg-muted/40 focus-visible:outline-none"
            />
            {!validity.ok ? (
              <Alert variant="destructive">
                <AlertDescription>{validity.reason}</AlertDescription>
              </Alert>
            ) : null}
            {previewError ? (
              <Alert variant="destructive">
                <AlertDescription>{previewError}</AlertDescription>
              </Alert>
            ) : null}
            {previewing ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading preview…
              </div>
            ) : preview ? (
              <div className="max-h-48 overflow-auto rounded border" data-testid="export-preview">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {preview.columns.map((c) => (
                        <TableHead key={c} className="text-xs">
                          {c}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {previewRows.map((r, i) => (
                      <TableRow key={i}>
                        {preview.columns.map((c, j) => (
                          <TableCell key={c} className="max-w-48 truncate font-mono text-xs">
                            {r[j] === null || r[j] === undefined ? (
                              <span className="italic text-muted-foreground">NULL</span>
                            ) : (
                              formatCellDisplay(r[j])
                            )}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : null}
          </Section>

          <Section title="Columns">
            <div className="flex flex-wrap items-center gap-2">
              {cols.length > 12 ? (
                <Input
                  aria-label="Filter columns"
                  placeholder="Filter columns"
                  className="h-8 w-48 text-xs md:text-xs"
                  value={colFilter}
                  onChange={(e) => setColFilter(e.target.value)}
                />
              ) : null}
              <Button size="sm" variant="outline" data-testid="export-select-all" onClick={() => setSelected(cols)}>
                Select all
              </Button>
              <Button size="sm" variant="outline" data-testid="export-select-none" onClick={() => setSelected([])}>
                Select none
              </Button>
              <span className="text-xs text-muted-foreground">
                {selected.length} of {cols.length} selected
              </span>
            </div>
            <div className="grid max-h-40 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto sm:grid-cols-3">
              {shownCols.map((c) => (
                <label key={c} className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="size-3.5 accent-primary"
                    data-testid={`export-col-${c}`}
                    checked={selected.includes(c)}
                    onChange={(e) => toggleCol(c, e.target.checked)}
                  />
                  <span className="truncate font-mono">{c}</span>
                </label>
              ))}
            </div>
          </Section>

          <Section title="Format & options">
            <div className="flex flex-wrap gap-1.5">
              {EXPORT_DATA_FORMATS.map((f) => {
                const disabled = f.id === "sqldump" && !dumpOk;
                return (
                  <Button
                    key={f.id}
                    size="sm"
                    variant={fmt === f.id ? "default" : "outline"}
                    aria-pressed={fmt === f.id}
                    disabled={disabled}
                    title={
                      disabled
                        ? "Available for an unedited table export with all columns selected"
                        : undefined
                    }
                    data-testid={`export-format-${f.id}`}
                    onClick={() => setFormat(f.id)}
                  >
                    {f.label}
                  </Button>
                );
              })}
            </div>
            {fmt === "sqldump" ? (
              <p className="text-xs text-muted-foreground">
                Exports the whole table: structure + all rows; ignores filters, column selection and row limit.
              </p>
            ) : null}
            {fmt === "csv" || fmt === "tsv" ? (
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Delimiter" id="exp-delim">
                  <Input
                    id="exp-delim"
                    data-testid="export-delimiter"
                    className="h-8 w-20 text-xs md:text-xs"
                    value={fmt === "tsv" ? "\\t" : opts.csv.delimiter}
                    disabled={fmt === "tsv"}
                    onChange={(e) => setCsv({ delimiter: e.target.value })}
                  />
                </Field>
                <Field label="Quote character" id="exp-quote">
                  <Input
                    id="exp-quote"
                    className="h-8 w-20 text-xs md:text-xs"
                    value={opts.csv.quote}
                    maxLength={1}
                    onChange={(e) => setCsv({ quote: e.target.value })}
                  />
                </Field>
                <Field label="NULL text" id="exp-null">
                  <Input
                    id="exp-null"
                    className="h-8 w-28 text-xs md:text-xs"
                    value={opts.csv.nullText}
                    onChange={(e) => setCsv({ nullText: e.target.value })}
                  />
                </Field>
                <Field label="Line endings" id="exp-eol">
                  <NativeSelect
                    id="exp-eol"
                    value={opts.csv.lineEnding}
                    onChange={(e) => setCsv({ lineEnding: e.target.value as "lf" | "crlf" })}
                  >
                    <option value="lf">LF</option>
                    <option value="crlf">CRLF</option>
                  </NativeSelect>
                </Field>
                <div className="flex items-center gap-2 pb-1.5">
                  <Switch id="exp-header" checked={opts.csv.header} onCheckedChange={(v) => setCsv({ header: v })} />
                  <Label htmlFor="exp-header" className="text-xs">
                    Header row
                  </Label>
                </div>
              </div>
            ) : null}
            {fmt === "json" ? (
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Layout" id="exp-layout">
                  <NativeSelect
                    id="exp-layout"
                    value={opts.json.layout}
                    onChange={(e) => setJson({ layout: e.target.value as "objects" | "arrays" })}
                  >
                    <option value="objects">Array of objects</option>
                    <option value="arrays">Array of arrays (header first)</option>
                  </NativeSelect>
                </Field>
                <div className="flex items-center gap-2 pb-1.5">
                  <Switch id="exp-pretty" checked={opts.json.pretty} onCheckedChange={(v) => setJson({ pretty: v })} />
                  <Label htmlFor="exp-pretty" className="text-xs">
                    Pretty print
                  </Label>
                </div>
              </div>
            ) : null}
            {fmt === "inserts" ? (
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Table name" id="exp-table">
                  <Input
                    id="exp-table"
                    data-testid="export-insert-table"
                    className="h-8 w-48 text-xs md:text-xs"
                    value={opts.inserts.table}
                    onChange={(e) => setOpts((o) => ({ ...o, inserts: { ...o.inserts, table: e.target.value } }))}
                  />
                </Field>
                <Field label="Rows per INSERT" id="exp-per">
                  <NativeSelect
                    id="exp-per"
                    value={opts.inserts.rowsPerInsert}
                    onChange={(e) =>
                      setOpts((o) => ({ ...o, inserts: { ...o.inserts, rowsPerInsert: Number(e.target.value) } }))
                    }
                  >
                    {[1, 10, 100, 500].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </div>
            ) : null}
            {fmt === "xlsx" ? (
              <Field label="Sheet name" id="exp-sheet">
                <Input
                  id="exp-sheet"
                  className="h-8 w-48 text-xs md:text-xs"
                  maxLength={31}
                  value={opts.xlsx.sheetName}
                  onChange={(e) => setOpts((o) => ({ ...o, xlsx: { sheetName: e.target.value } }))}
                />
              </Field>
            ) : null}
          </Section>

          <Section title="Output">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="File name" id="exp-name">
                <div className="flex items-center gap-1">
                  <Input
                    id="exp-name"
                    data-testid="export-filename"
                    className="h-8 w-64 text-xs md:text-xs"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <span className="font-mono text-xs text-muted-foreground">.{ext}</span>
                </div>
              </Field>
              <Field label="Row limit" id="exp-limit">
                <NativeSelect
                  id="exp-limit"
                  data-testid="export-row-limit"
                  disabled={fmt === "sqldump"}
                  value={limit === null ? "none" : String(limit)}
                  onChange={(e) => setLimit(e.target.value === "none" ? null : Number(e.target.value))}
                >
                  {ROW_LIMITS.map((n) => (
                    <option key={n} value={n}>
                      {n.toLocaleString()} rows
                    </option>
                  ))}
                  <option value="none">No limit</option>
                </NativeSelect>
              </Field>
            </div>
            {limit === null && fmt !== "sqldump" ? (
              <p className="text-xs text-muted-foreground">No limit can use a lot of memory on big tables</p>
            ) : null}
          </Section>
        </div>

        <DialogFooter className="m-0 items-center rounded-b-xl border-t px-4 py-3 sm:justify-between">
          <div className="min-w-0 flex-1 text-xs text-muted-foreground">
            {busy ? (
              <div className="flex items-center gap-3" data-testid="export-progress-row">
                <Progress
                  className="min-w-0 flex-1"
                  data-testid="export-progress"
                  {...(phase === "fetch" && progress
                    ? {
                        value: progress.fetched,
                        max: progress.total,
                        label: "Fetching rows…",
                        detail: `${progress.fetched.toLocaleString()} / ${progress.total.toLocaleString()} rows`,
                      }
                    : {
                        indeterminate: true,
                        label:
                          phase === "query"
                            ? `Running query…${elapsed > 0 ? ` ${elapsed}s` : ""}`
                            : phase === "format"
                              ? "Formatting…"
                              : "Writing file…",
                      })}
                />
                <Button size="sm" variant="outline" data-testid="export-cancel" onClick={cancelRun}>
                  Cancel
                </Button>
              </div>
            ) : error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={handleClose}>
              Close
            </Button>
            <Button data-testid="export-run" disabled={!canExport} onClick={() => void runExport()}>
              Export
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { ChevronDown } from "lucide-react";
import { useElapsedSeconds } from "@/components/BusyBar";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
import { quoteIdent } from "@/lib/dbApi";
import { readBytesFile } from "@/lib/fileApi";
import { typeSelectOptions } from "@/lib/columnTypes";
import {
  decodeBytes,
  guessFormat,
  listSheets,
  parseFile,
  sniffDelimited,
  type ImportFormat,
  type ParseOptions,
  type ParsedTable,
} from "@/lib/importParse";
import {
  MSSQL_MAX_VALUES_ROWS,
  autoMap,
  buildBatchSql,
  createTableSql,
  errorRowsCsv,
  inferColumnType,
  normalizeValue,
  sqlTypeFor,
  validateRows,
  type ColumnMap,
  type ConflictMode,
  type ImportOptions,
  type RowIssue,
  type TxMode,
} from "@/lib/importPlan";
import { notify } from "@/lib/notify";
import { saveTextFile } from "@/lib/saveFile";
import type { ColumnInfo, Permissions, QueryResult, TableDetails } from "@/types";

export type ImportDataDialogProps = {
  open: boolean;
  onClose: () => void;
  engine: string;
  connectionId: string;
  /** Preselected target; null = "new table" mode. */
  table: string | null;
  /** Existing tables (refs) for the target picker. */
  tables: string[];
  permissions: Permissions;
  safeMode: boolean;
  confirmDestructive: boolean;
  txActive: boolean;
  runSql: (sql: string) => Promise<QueryResult>;
  describe: (table: string) => Promise<TableDetails>;
  confirm: (message: string, title: string) => Promise<boolean>;
  onImported: (info: { table: string; rows: number; created: boolean }) => void;
};

type Summary = {
  processed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  dry: boolean;
  cancelled: boolean;
  rolledBack: boolean;
  created: boolean;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const NAME_RE = /^[A-Za-z_][\w$]*(\.[A-Za-z_][\w$]*)?$/;
const ENCODINGS = ["utf-8", "utf-16le", "utf-16be", "windows-1252", "iso-8859-1", "shift_jis", "gbk", "euc-kr"];
const DELIMS: [string, string][] = [
  [",", "Comma ,"],
  [";", "Semicolon ;"],
  ["\t", "Tab"],
  ["|", "Pipe |"],
];
const FORMATS: ImportFormat[] = ["csv", "tsv", "json", "ndjson", "xlsx"];
const MAX_SHOWN_ISSUES = 50;
const MAX_STATEMENT_CHARS = 4e6;
const isDup = (i: RowIssue) => i.message.startsWith("Duplicate key");

const DEFAULT_OPTS: ImportOptions = {
  emptyAsNull: true,
  trim: true,
  nullTokens: false,
  conflict: "insert",
  keyColumns: [],
  tx: "all",
  truncateFirst: false,
  batchSize: 500,
};

const sanitize = (s: string) => {
  const n = s.trim().replace(/[^\w$]+/g, "_").replace(/^_+|_+$/g, "") || "column";
  return /^[A-Za-z_]/.test(n) ? n : `c_${n}`;
};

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

function SwitchRow({
  id,
  label,
  checked,
  onChange,
  disabled,
  testId,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Switch id={id} data-testid={testId} checked={checked} disabled={disabled} onCheckedChange={onChange} />
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
    </div>
  );
}

export function ImportDataDialog(props: ImportDataDialogProps) {
  const { open, onClose, engine, table, tables, permissions, safeMode, confirmDestructive, txActive } = props;

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [path, setPath] = useState("");
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [sheets, setSheets] = useState<string[]>([]);
  const [po, setPo] = useState<ParseOptions | null>(null);
  const [parsed, setParsed] = useState<ParsedTable | null>(null);
  const [parseFrac, setParseFrac] = useState<number | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [mode, setMode] = useState<"existing" | "new">(table === null ? "new" : "existing");
  const [target, setTarget] = useState(table ?? "");
  const [newName, setNewName] = useState("");
  const [details, setDetails] = useState<TableDetails | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [maps, setMaps] = useState<ColumnMap[]>([]);
  const [pk, setPk] = useState<string[]>([]);
  const [opts, setOpts] = useState<ImportOptions>(DEFAULT_OPTS);
  const [keySel, setKeySel] = useState(0);
  const [dryRun, setDryRun] = useState(false);
  const [phase, setPhase] = useState<"idle" | "run">("idle");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [runIssues, setRunIssues] = useState<RowIssue[]>([]);
  const [error, setError] = useState<string | null>(null);

  const runId = useRef(0);
  const parseId = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const alive = useRef(open);
  alive.current = open;
  const latest = useRef(props);
  latest.current = props;

  // Reset when (re)opened.
  useEffect(() => {
    if (!open) return;
    runId.current++;
    parseId.current++;
    abortRef.current?.abort();
    setStep(1);
    setPath("");
    setBytes(null);
    setSheets([]);
    setPo(null);
    setParsed(null);
    setParseFrac(null);
    setParseError(null);
    setMode(table === null ? "new" : "existing");
    setTarget(table ?? "");
    setNewName("");
    setDetails(null);
    setDetailsError(null);
    setMaps([]);
    setPk([]);
    setOpts(DEFAULT_OPTS);
    setKeySel(0);
    setDryRun(false);
    setPhase("idle");
    setProgress(null);
    setSummary(null);
    setRunIssues([]);
    setError(null);
  }, [open, table]);

  // Describe the existing target.
  useEffect(() => {
    if (!open || mode !== "existing" || !target) {
      setDetails(null);
      return;
    }
    let live = true;
    setDetailsError(null);
    latest.current
      .describe(target)
      .then((d) => live && setDetails(d))
      .catch((e) => {
        if (!live) return;
        setDetails(null);
        setDetailsError(msg(e));
      });
    return () => {
      live = false;
    };
  }, [open, mode, target]);

  // Parse whenever the file bytes or parse options change.
  useEffect(() => {
    if (!bytes || !po) return;
    const id = ++parseId.current;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setParseError(null);
    setParseFrac(0);
    parseFile(bytes, po, (f) => id === parseId.current && setParseFrac(f), ac.signal)
      .then((t) => {
        if (id !== parseId.current) return;
        setParsed(t);
        setParseFrac(null);
      })
      .catch((e) => {
        if (id !== parseId.current) return;
        setParsed(null);
        setParseFrac(null);
        if (!ac.signal.aborted) setParseError(msg(e));
      });
    return () => ac.abort();
  }, [bytes, po]);

  const keysets = useMemo(() => {
    if (!details) return [] as string[][];
    const out: string[][] = [];
    const pkc = details.columns.filter((c) => c.isPk).map((c) => c.name);
    if (pkc.length) out.push(pkc);
    for (const ix of details.indexes) if (ix.unique && ix.columns.length) out.push(ix.columns);
    return out;
  }, [details]);

  const effOpts: ImportOptions = useMemo(
    () => ({
      ...opts,
      conflict: mode === "new" ? "insert" : opts.conflict,
      keyColumns: mode === "new" ? [] : (keysets[keySel] ?? keysets[0] ?? []),
      tx: dryRun ? "all" : opts.tx,
      truncateFirst: mode === "new" ? false : opts.truncateFirst,
    }),
    [opts, mode, keysets, keySel, dryRun],
  );

  // (Re)initialise the mapping when the parsed data or the target changes.
  useEffect(() => {
    if (!parsed) {
      setMaps([]);
      return;
    }
    if (mode === "new") {
      setMaps(
        parsed.columns.map((c, i) => ({
          source: c,
          target: sanitize(c),
          newType: sqlTypeFor(
            engine,
            inferColumnType(parsed.rows.map((r) => normalizeValue(r[i] ?? null, DEFAULT_OPTS))),
          ),
        })),
      );
      setPk([]);
    } else if (details) {
      setMaps(autoMap(parsed.columns, details.columns));
    } else {
      setMaps(parsed.columns.map((source) => ({ source, target: null })));
    }
  }, [parsed, mode, details, engine]);

  useEffect(() => {
    setKeySel(0);
  }, [details]);

  const tableName = mode === "new" ? newName.trim() : target;
  const targetInfo: ColumnInfo[] | null = useMemo(
    () =>
      mode === "new"
        ? maps
            .filter((m) => m.target)
            .map((m) => ({
              name: m.target as string,
              dataType: m.newType ?? "",
              nullable: true,
              defaultValue: null,
              isPk: pk.includes(m.target as string),
            }))
        : (details?.columns ?? null),
    [mode, maps, pk, details],
  );

  const mapped = maps.filter((m) => m.target);
  const mapErrors: string[] = [];
  if (parsed) {
    if (mode === "new" && !NAME_RE.test(tableName)) mapErrors.push("Enter a valid table name (letters, digits, _ and an optional schema prefix).");
    if (mode === "existing" && !target) mapErrors.push("Choose a target table.");
    if (!mapped.length) mapErrors.push("Map at least one column.");
    const seen = new Set<string>();
    for (const m of mapped) {
      const k = (m.target as string).toLowerCase();
      if (seen.has(k)) mapErrors.push(`Two source columns map to "${m.target}".`);
      seen.add(k);
    }
    if (mode === "existing" && effOpts.conflict !== "insert") {
      if (!effOpts.keyColumns.length) mapErrors.push("Skip / upsert needs a primary key or unique index.");
      else if (!effOpts.keyColumns.every((k) => seen.has(k.toLowerCase())))
        mapErrors.push(`Map every key column (${effOpts.keyColumns.join(", ")}).`);
    }
  }
  const mapWarnings: string[] = [];
  if (mode === "existing" && details) {
    const used = new Set(mapped.map((m) => (m.target as string).toLowerCase()));
    for (const c of details.columns)
      if (!used.has(c.name.toLowerCase()) && !c.nullable && c.defaultValue === null && !c.generated)
        mapWarnings.push(`"${c.name}" is NOT NULL with no default and is not mapped.`);
  }

  const my = engine === "mysql" || engine === "mariadb";
  const needUpdate = mode === "existing" && (effOpts.conflict === "upsert" || (effOpts.conflict === "skip" && my));
  const blocked =
    !permissions.allowInsert
      ? "This connection does not allow INSERT."
      : needUpdate && !permissions.allowUpdate
        ? "Skip / upsert needs UPDATE permission."
        : effOpts.truncateFirst && !permissions.allowDelete
          ? "Emptying the table needs DELETE permission."
          : mode === "new" && !permissions.allowDdl
            ? "Creating a table needs DDL permission."
            : null;

  const ddl = useMemo(() => {
    if (mode !== "new" || step < 2) return "";
    try {
      return createTableSql(engine, tableName, maps, pk);
    } catch (e) {
      return `-- ${msg(e)}`;
    }
  }, [mode, step, engine, tableName, maps, pk]);

  const issues = useMemo(
    () => (step === 3 && parsed ? validateRows(parsed.rows, maps, parsed.columns, targetInfo, effOpts) : []),
    [step, parsed, maps, targetInfo, effOpts],
  );
  const hardIssues = issues.filter((i) => !isDup(i));
  const dupIssues = issues.filter(isDup);
  const total = parsed?.rows.length ?? 0;
  const txBlocksOnIssues = effOpts.tx === "all" && hardIssues.length > 0;
  const busy = phase === "run";
  const done = !!summary && !summary.dry && !summary.cancelled && !error;
  const elapsed = useElapsedSeconds(busy);
  const canNext1 = !!parsed && parseFrac === null && !parseError;
  const canImport =
    step === 3 && !busy && !blocked && !mapErrors.length && total > 0 && !txBlocksOnIssues && !done;

  async function pickFile() {
    let p: string | string[] | null;
    try {
      p = await openFileDialog({
        multiple: false,
        filters: [{ name: "Data files", extensions: ["csv", "tsv", "txt", "json", "ndjson", "jsonl", "xlsx", "xls"] }],
      });
    } catch (e) {
      notify.error(msg(e));
      return;
    }
    const file = Array.isArray(p) ? p[0] : p;
    if (!file) return;
    try {
      const buf = await readBytesFile(file);
      const format = guessFormat(file);
      const next: ParseOptions = { format, encoding: "utf-8", delimiter: format === "tsv" ? "\t" : ",", quote: '"', header: true };
      if (format === "csv" || format === "tsv") {
        const { text, bomEncoding } = decodeBytes(buf, "utf-8");
        if (bomEncoding) next.encoding = bomEncoding;
        const s = sniffDelimited(text);
        next.delimiter = s.delimiter;
        next.quote = s.quote;
        next.header = s.header;
      }
      let sh: string[] = [];
      if (format === "xlsx") {
        sh = listSheets(buf);
        next.sheet = sh[0];
      }
      setSheets(sh);
      setPath(file);
      setSummary(null);
      setError(null);
      setBytes(buf);
      setPo(next);
    } catch (e) {
      setParseError(msg(e));
      notify.error(msg(e));
    }
  }

  const setParse = (p: Partial<ParseOptions>) => setPo((o) => (o ? { ...o, ...p } : o));
  const setFormat = (format: ImportFormat) => {
    let sh = sheets;
    let sheet = po?.sheet;
    if (format === "xlsx" && bytes) {
      try {
        sh = listSheets(bytes);
        sheet = sh[0];
        setSheets(sh);
      } catch {
        /* parse will report */
      }
    }
    setParse({ format, sheet, ...(format === "tsv" ? { delimiter: "\t" } : {}) });
  };

  const setMap = (source: string, p: Partial<ColumnMap>) =>
    setMaps((ms) => ms.map((m) => (m.source === source ? { ...m, ...p } : m)));
  const setOpt = (p: Partial<ImportOptions>) => setOpts((o) => ({ ...o, ...p }));

  function cancelRun() {
    runId.current++;
    void invoke("cancel_query", {}).catch(() => {});
  }
  const handleClose = () => {
    if (busy) cancelRun();
    abortRef.current?.abort();
    onClose();
  };

  async function runImport() {
    if (!canImport || !parsed) return;
    const { runSql, confirm, onImported } = latest.current;
    const skipBad = new Set(effOpts.tx === "batch" ? hardIssues.map((i) => i.row) : []);
    const cols = mapped.map((m) => m.target as string);
    const idxs = mapped.map((m) => parsed.columns.indexOf(m.source));
    const items: { n: number; row: (string | null)[] }[] = [];
    parsed.rows.forEach((r, i) => {
      if (!skipBad.has(i + 1)) items.push({ n: i + 1, row: idxs.map((x) => r[x] ?? null) });
    });
    const keyDesc = effOpts.conflict === "insert" ? "" : ` (${effOpts.conflict} on ${effOpts.keyColumns.join(", ")})`;
    if (!dryRun && (safeMode || confirmDestructive || effOpts.truncateFirst)) {
      const ok = await confirm(
        `Import ${items.length.toLocaleString()} rows into ${tableName}${keyDesc}? Empty table first: ${effOpts.truncateFirst ? "yes" : "no"}`,
        "Import data",
      );
      if (!ok) return;
    }

    const id = ++runId.current;
    const cancelled = () => id !== runId.current;
    const live = () => alive.current && !cancelled();
    const sample = items.slice(0, 200);
    const avg = sample.length
      ? sample.reduce((s, it) => s + it.row.reduce((a, v) => a + (v?.length ?? 0) + 8, 0), 0) / sample.length
      : 1;
    let batch = Math.max(1, Math.min(effOpts.batchSize, Math.floor(MAX_STATEMENT_CHARS / Math.max(1, avg))));
    if (engine === "mssql") batch = Math.min(batch, MSSQL_MAX_VALUES_ROWS);

    const t0 = Date.now();
    const issuesOut: RowIssue[] = [];
    const allTx = effOpts.tx === "all";
    const ownTx = allTx && !txActive;
    const created = mode === "new";
    let inTx = false;
    let processed = 0;
    let failedAll = false;
    let wasCancelled = false;
    let fatal: string | null = null;

    setError(null);
    setSummary(null);
    setRunIssues([]);
    setPhase("run");
    setProgress({ done: 0, total: items.length });
    const sqlFor = (rows: (string | null)[][]) => buildBatchSql(engine, tableName, cols, rows, targetInfo, effOpts);
    try {
      if (created) await runSql(createTableSql(engine, tableName, maps, pk));
      if (ownTx) {
        await runSql(engine === "mssql" ? "BEGIN TRAN" : "BEGIN");
        inTx = true;
      }
      if (effOpts.truncateFirst) await runSql(`DELETE FROM ${quoteIdent(engine, tableName)}`);
      for (let i = 0; i < items.length; i += batch) {
        if (cancelled()) break;
        const part = items.slice(i, i + batch);
        try {
          await runSql(sqlFor(part.map((p) => p.row)));
          processed += part.length;
          if (live()) setProgress({ done: Math.min(i + part.length, items.length), total: items.length });
        } catch (e) {
          if (cancelled()) break;
          if (allTx) {
            issuesOut.push({ row: part[0].n, message: msg(e) });
            failedAll = true;
            break;
          }
          for (const p of part) {
            if (cancelled()) break;
            try {
              await runSql(sqlFor([p.row]));
              processed++;
            } catch (e2) {
              issuesOut.push({ row: p.n, message: msg(e2) });
            }
          }
          if (live()) setProgress({ done: Math.min(i + part.length, items.length), total: items.length });
        }
      }
      wasCancelled = cancelled();
    } catch (e) {
      fatal = msg(e);
      failedAll = true;
      wasCancelled = cancelled();
    }

    let rolledBack = false;
    if (inTx) {
      try {
        if (failedAll || wasCancelled || dryRun) {
          await runSql("ROLLBACK");
          rolledBack = true;
        } else {
          await runSql("COMMIT");
        }
      } catch (e) {
        fatal = fatal ?? msg(e);
        failedAll = true;
      }
    }
    if (rolledBack && !dryRun) processed = 0;
    if (!alive.current) return;

    const sum: Summary = {
      processed,
      failed: issuesOut.length + skipBad.size,
      skipped: dupIssues.length,
      durationMs: Date.now() - t0,
      dry: dryRun,
      cancelled: wasCancelled,
      rolledBack,
      created,
    };
    setRunIssues(issuesOut);
    setSummary(sum);
    setPhase("idle");
    if (wasCancelled) {
      notify.info(rolledBack ? "Import cancelled and rolled back" : `Import cancelled (${processed.toLocaleString()} rows already committed)`);
      return;
    }
    if (failedAll) {
      const first = issuesOut[0];
      const m = fatal ?? (first ? `Row ${first.row}: ${first.message}` : "Import failed");
      setError(`${m}${engine === "mssql" ? " (if this is an identity column, unmap it)" : ""}. ${rolledBack ? "All changes were rolled back." : ""}`);
      notify.error(`Import failed: ${m}`);
      return;
    }
    const extra = [sum.failed ? `${sum.failed} failed` : "", sum.skipped ? `${sum.skipped} skipped` : ""].filter(Boolean).join(", ");
    if (dryRun) {
      notify.success(`Dry run: ${processed.toLocaleString()} rows would be imported into ${tableName} (rolled back)${extra ? ` — ${extra}` : ""}`);
      return;
    }
    notify.success(`Imported ${processed.toLocaleString()} rows into ${tableName}${extra ? ` (${extra})` : ""}`);
    onImported({ table: tableName, rows: processed, created });
  }

  async function downloadErrors() {
    if (!parsed) return;
    const all = [...(effOpts.tx === "batch" ? hardIssues : []), ...runIssues];
    try {
      const p = await saveTextFile({
        defaultName: "import-errors.csv",
        extensions: ["csv"],
        contents: errorRowsCsv(parsed.columns, parsed.rows, all),
      });
      if (p) notify.success(`Saved error rows → ${p}`);
    } catch (e) {
      notify.error(msg(e));
    }
  }

  const shownIssues = [...hardIssues, ...runIssues].slice(0, MAX_SHOWN_ISSUES);
  const issueCount = hardIssues.length + runIssues.length;
  const canDownload = !busy && (issueCount > 0 || (summary?.failed ?? 0) > 0);
  const previewRows = parsed?.rows.slice(0, 20) ?? [];
  const lossy = previewRows.some((r) => r.some((c) => c?.includes("�")));
  const conflictLabel: Record<ConflictMode, string> = {
    insert: "Insert (error on duplicate)",
    skip: "Skip duplicates",
    upsert: "Upsert (update on duplicate)",
  };
  const txLabel: Record<TxMode, string> = { all: "All or nothing", batch: "Commit each batch, skip bad rows" };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-4xl" data-testid="import-dialog">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle>Import data{table ? ` · ${table}` : ""}</DialogTitle>
          <DialogDescription className="text-xs">
            Import a CSV, TSV, JSON, NDJSON or Excel file into a table.
          </DialogDescription>
          <div className="flex gap-2 pt-1" aria-label="Steps">
            {["Source", "Mapping", "Review & import"].map((l, i) => (
              <Badge key={l} variant={step === i + 1 ? "default" : "outline"}>
                {i + 1} {l}
              </Badge>
            ))}
          </div>
        </DialogHeader>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {step === 1 ? (
            <>
              <Section title="File">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    readOnly
                    aria-label="File path"
                    data-testid="import-file"
                    placeholder="Choose a CSV, TSV, JSON, NDJSON or Excel file"
                    className="h-8 min-w-0 flex-1 font-mono text-xs md:text-xs"
                    value={path}
                  />
                  <Button size="sm" variant="outline" data-testid="import-browse" onClick={() => void pickFile()}>
                    Browse…
                  </Button>
                  {bytes ? (
                    <span className="text-xs text-muted-foreground">
                      {(bytes.byteLength / 1024).toLocaleString(undefined, { maximumFractionDigits: 0 })} KB
                      {parsed ? ` · ${parsed.rows.length.toLocaleString()} rows` : ""}
                    </span>
                  ) : null}
                </div>
              </Section>
              {po ? (
                <Section title="Parse options">
                  <div className="flex flex-wrap items-end gap-3">
                    <Field label="Format" id="imp-format">
                      <NativeSelect id="imp-format" data-testid="import-format" value={po.format} onChange={(e) => setFormat(e.target.value as ImportFormat)}>
                        {FORMATS.map((f) => (
                          <option key={f} value={f}>
                            {f.toUpperCase()}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                    {po.format !== "xlsx" ? (
                      <Field label="Encoding" id="imp-enc">
                        <NativeSelect id="imp-enc" data-testid="import-encoding" value={po.encoding} onChange={(e) => setParse({ encoding: e.target.value })}>
                          {(ENCODINGS.includes(po.encoding) ? ENCODINGS : [po.encoding, ...ENCODINGS]).map((x) => (
                            <option key={x} value={x}>
                              {x}
                            </option>
                          ))}
                        </NativeSelect>
                      </Field>
                    ) : null}
                    {po.format === "csv" || po.format === "tsv" ? (
                      <>
                        <Field label="Delimiter" id="imp-delim">
                          <NativeSelect id="imp-delim" data-testid="import-delimiter" value={po.delimiter} onChange={(e) => setParse({ delimiter: e.target.value })}>
                            {DELIMS.map(([v, l]) => (
                              <option key={v} value={v}>
                                {l}
                              </option>
                            ))}
                          </NativeSelect>
                        </Field>
                        <Field label="Quote" id="imp-quote">
                          <NativeSelect id="imp-quote" data-testid="import-quote" value={po.quote} onChange={(e) => setParse({ quote: e.target.value as ParseOptions["quote"] })}>
                            <option value={'"'}>Double &quot;</option>
                            <option value="'">Single &apos;</option>
                            <option value="">None</option>
                          </NativeSelect>
                        </Field>
                      </>
                    ) : null}
                    {po.format === "xlsx" && sheets.length ? (
                      <Field label="Sheet" id="imp-sheet">
                        <NativeSelect id="imp-sheet" data-testid="import-sheet" value={po.sheet ?? ""} onChange={(e) => setParse({ sheet: e.target.value })}>
                          {sheets.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </NativeSelect>
                      </Field>
                    ) : null}
                    {po.format !== "json" && po.format !== "ndjson" ? (
                      <div className="pb-1.5">
                        <SwitchRow id="imp-header" testId="import-header" label="First row is header" checked={po.header} onChange={(v) => setParse({ header: v })} />
                      </div>
                    ) : null}
                  </div>
                </Section>
              ) : null}
              {parseFrac !== null ? (
                <div className="flex items-center gap-3">
                  <Progress className="min-w-0 flex-1" data-testid="import-parse-progress" label="Parsing…" value={Math.round(parseFrac * 100)} />
                  <Button size="sm" variant="outline" onClick={() => abortRef.current?.abort()}>
                    Cancel
                  </Button>
                </div>
              ) : null}
              {parseError ? (
                <Alert variant="destructive">
                  <AlertDescription>{parseError}</AlertDescription>
                </Alert>
              ) : null}
              {lossy ? (
                <Alert>
                  <AlertDescription>Some characters could not be decoded. Try the windows-1252 encoding.</AlertDescription>
                </Alert>
              ) : null}
              {parsed?.warnings.length ? (
                <Collapsible>
                  <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                    <ChevronDown className="size-3.5" /> {parsed.warnings.length} parse warnings
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <ul className="max-h-32 overflow-auto font-mono text-xs text-muted-foreground">
                      {parsed.warnings.slice(0, 100).map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              ) : null}
              {parsed ? (
                <div className="max-h-64 overflow-auto rounded border" data-testid="import-preview">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {parsed.columns.map((c) => (
                          <TableHead key={c} className="text-xs">
                            {c}
                          </TableHead>
                        ))}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {previewRows.map((r, i) => (
                        <TableRow key={i}>
                          {parsed.columns.map((c, j) => (
                            <TableCell key={c} className="max-w-48 truncate font-mono text-xs">
                              {r[j] === null || r[j] === undefined ? <span className="italic text-muted-foreground">NULL</span> : r[j]}
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : null}
            </>
          ) : null}

          {step === 2 && parsed ? (
            <>
              <Section title="Target">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="radio"
                      name="imp-target-mode"
                      className="accent-primary"
                      data-testid="import-target-existing"
                      checked={mode === "existing"}
                      onChange={() => setMode("existing")}
                    />
                    Existing table
                  </label>
                  <NativeSelect
                    aria-label="Target table"
                    data-testid="import-target-table"
                    className="max-w-64"
                    disabled={mode !== "existing"}
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                  >
                    <option value="">Choose…</option>
                    {tables.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </NativeSelect>
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="radio"
                      name="imp-target-mode"
                      className="accent-primary"
                      data-testid="import-target-new"
                      checked={mode === "new"}
                      onChange={() => setMode("new")}
                    />
                    New table
                  </label>
                  <Input
                    aria-label="New table name"
                    data-testid="import-new-name"
                    placeholder="table_name"
                    className="h-8 w-48 font-mono text-xs md:text-xs"
                    disabled={mode !== "new"}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                </div>
                {mode === "new" && newName.trim() && tables.includes(newName.trim()) ? (
                  <p className="text-xs text-muted-foreground">A table with this name already exists; the CREATE TABLE will fail.</p>
                ) : null}
                {detailsError ? (
                  <Alert variant="destructive">
                    <AlertDescription>{detailsError}</AlertDescription>
                  </Alert>
                ) : null}
              </Section>

              <Section title="Column mapping">
                <div className="max-h-72 overflow-auto rounded border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="text-xs">Source column</TableHead>
                        <TableHead className="text-xs">Target column</TableHead>
                        {mode === "new" ? <TableHead className="text-xs">Type</TableHead> : null}
                        {mode === "new" ? <TableHead className="text-xs">Key</TableHead> : null}
                        <TableHead className="text-xs">Sample</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {maps.map((m, i) => (
                        <TableRow key={m.source}>
                          <TableCell className="font-mono text-xs">{m.source}</TableCell>
                          <TableCell>
                            {mode === "new" ? (
                              <NativeSelect
                                aria-label={`Target for ${m.source}`}
                                data-testid={`import-map-${m.source}`}
                                value={m.target ?? ""}
                                onChange={(e) => setMap(m.source, { target: e.target.value || null })}
                              >
                                <option value={sanitize(m.source)}>{sanitize(m.source)}</option>
                                <option value="">Skip</option>
                              </NativeSelect>
                            ) : (
                              <NativeSelect
                                aria-label={`Target for ${m.source}`}
                                data-testid={`import-map-${m.source}`}
                                value={m.target ?? ""}
                                onChange={(e) => setMap(m.source, { target: e.target.value || null })}
                              >
                                <option value="">Skip</option>
                                {(details?.columns ?? []).map((c) => (
                                  <option key={c.name} value={c.name}>
                                    {c.name} ({c.dataType})
                                  </option>
                                ))}
                              </NativeSelect>
                            )}
                          </TableCell>
                          {mode === "new" ? (
                            <TableCell>
                              <NativeSelect
                                aria-label={`Type of ${m.source}`}
                                data-testid={`import-type-${m.source}`}
                                disabled={!m.target}
                                value={m.newType ?? ""}
                                onChange={(e) => setMap(m.source, { newType: e.target.value })}
                              >
                                {typeSelectOptions(engine, m.newType ?? "").map((t) => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </NativeSelect>
                            </TableCell>
                          ) : null}
                          {mode === "new" ? (
                            <TableCell>
                              <input
                                type="checkbox"
                                className="size-3.5 accent-primary"
                                aria-label={`Primary key ${m.source}`}
                                data-testid={`import-pk-${m.source}`}
                                disabled={!m.target}
                                checked={!!m.target && pk.includes(m.target)}
                                onChange={(e) =>
                                  m.target &&
                                  setPk((p) => (e.target.checked ? [...p, m.target as string] : p.filter((x) => x !== m.target)))
                                }
                              />
                            </TableCell>
                          ) : null}
                          <TableCell className="max-w-48 truncate font-mono text-xs text-muted-foreground">
                            {parsed.rows[0]?.[i] ?? ""}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                {mapErrors.map((m) => (
                  <p key={m} className="text-xs text-destructive" role="alert">
                    {m}
                  </p>
                ))}
                {mapWarnings.map((m) => (
                  <p key={m} className="text-xs text-muted-foreground">
                    {m}
                  </p>
                ))}
              </Section>

              <Section title="Options">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                  <SwitchRow id="imp-null" label="Empty → NULL" checked={opts.emptyAsNull} onChange={(v) => setOpt({ emptyAsNull: v })} />
                  <SwitchRow id="imp-trim" label="Trim" checked={opts.trim} onChange={(v) => setOpt({ trim: v })} />
                  <SwitchRow id="imp-tokens" label={'"NULL" / \\N → NULL'} checked={opts.nullTokens} onChange={(v) => setOpt({ nullTokens: v })} />
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  {mode === "existing" ? (
                    <>
                      <Field label="On conflict" id="imp-conflict">
                        <NativeSelect
                          id="imp-conflict"
                          data-testid="import-conflict"
                          title={keysets.length ? undefined : "Needs a primary key or unique index"}
                          value={opts.conflict}
                          onChange={(e) => setOpt({ conflict: e.target.value as ConflictMode })}
                        >
                          <option value="insert">{conflictLabel.insert}</option>
                          <option value="skip" disabled={!keysets.length || (my && !permissions.allowUpdate)}>
                            {conflictLabel.skip}
                          </option>
                          <option value="upsert" disabled={!keysets.length || !permissions.allowUpdate}>
                            {conflictLabel.upsert}
                          </option>
                        </NativeSelect>
                      </Field>
                      {opts.conflict !== "insert" && keysets.length ? (
                        <Field label="Key" id="imp-key">
                          <NativeSelect id="imp-key" data-testid="import-key" value={keySel} onChange={(e) => setKeySel(Number(e.target.value))}>
                            {keysets.map((k, i) => (
                              <option key={k.join(",")} value={i}>
                                {k.join(", ")}
                              </option>
                            ))}
                          </NativeSelect>
                        </Field>
                      ) : null}
                    </>
                  ) : null}
                  <Field label="Transaction" id="imp-tx">
                    <NativeSelect id="imp-tx" data-testid="import-tx" value={opts.tx} disabled={txActive} onChange={(e) => setOpt({ tx: e.target.value as TxMode })}>
                      <option value="all">{txLabel.all}</option>
                      <option value="batch">{txLabel.batch}</option>
                    </NativeSelect>
                  </Field>
                  <Field label="Batch size" id="imp-batch">
                    <NativeSelect id="imp-batch" data-testid="import-batch" value={opts.batchSize} onChange={(e) => setOpt({ batchSize: Number(e.target.value) })}>
                      {[100, 500, 1000, 5000].map((n) => (
                        <option key={n} value={n} disabled={engine === "mssql" && n > MSSQL_MAX_VALUES_ROWS}>
                          {n.toLocaleString()} rows
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                </div>
                {mode === "existing" ? (
                  <SwitchRow
                    id="imp-truncate"
                    testId="import-truncate"
                    label="Empty the table first (needs DELETE)"
                    checked={opts.truncateFirst}
                    disabled={!permissions.allowDelete}
                    onChange={(v) => setOpt({ truncateFirst: v })}
                  />
                ) : null}
                {my && mode === "existing" && opts.conflict !== "insert" ? (
                  <p className="text-xs text-muted-foreground">MySQL matches duplicates on any unique key, not only the key chosen here.</p>
                ) : null}
                {txActive ? (
                  <p className="text-xs text-muted-foreground">Runs inside your open transaction — Commit or Rollback from the toolbar.</p>
                ) : null}
                {blocked ? (
                  <p className="text-xs text-destructive" role="alert">
                    {blocked}
                  </p>
                ) : null}
              </Section>
            </>
          ) : null}

          {step === 3 && parsed ? (
            <>
              <Section title="Summary">
                <div className="space-y-1 text-xs" data-testid="import-validation">
                  <p>
                    {total.toLocaleString()} rows → <span className="font-mono">{tableName}</span> · {mapped.length} mapped /{" "}
                    {maps.length - mapped.length} skipped
                    {dupIssues.length ? ` · ${dupIssues.length} duplicate keys in file (collapsed)` : ""}
                  </p>
                  {issueCount ? (
                    <p className={txBlocksOnIssues ? "text-destructive" : "text-muted-foreground"}>
                      {issueCount.toLocaleString()} problem rows
                      {txBlocksOnIssues
                        ? " — fix the file, or choose “Commit each batch, skip bad rows” to skip them."
                        : effOpts.tx === "batch"
                          ? " — these rows will be skipped."
                          : ""}
                    </p>
                  ) : (
                    <p className="text-muted-foreground">No problems found.</p>
                  )}
                </div>
                {shownIssues.length ? (
                  <Collapsible defaultOpen>
                    <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                      <ChevronDown className="size-3.5" /> First {shownIssues.length} of {issueCount.toLocaleString()}
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <ul className="max-h-40 overflow-auto font-mono text-xs" data-testid="import-issues">
                        {shownIssues.map((i, k) => (
                          <li key={k}>
                            Row {i.row}
                            {i.column ? ` · ${i.column}` : ""}: {i.message}
                          </li>
                        ))}
                      </ul>
                    </CollapsibleContent>
                  </Collapsible>
                ) : null}
                {mode === "new" ? (
                  <Collapsible>
                    <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                      <ChevronDown className="size-3.5" /> CREATE TABLE preview
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <pre className="max-h-48 overflow-auto rounded border bg-muted/40 p-2 font-mono text-xs" data-testid="import-ddl">
                        {ddl}
                      </pre>
                    </CollapsibleContent>
                  </Collapsible>
                ) : null}
              </Section>
              <Section title="Run">
                <SwitchRow
                  id="imp-dry"
                  testId="import-dry-run"
                  label="Dry run — run inside a transaction and roll back"
                  checked={dryRun}
                  disabled={mode === "new" || txActive || busy}
                  onChange={setDryRun}
                />
                {dryRun && my ? (
                  <p className="text-xs text-muted-foreground">MySQL tables that are not InnoDB cannot be rolled back.</p>
                ) : null}
                {txActive ? (
                  <p className="text-xs text-muted-foreground">Runs inside your open transaction — Commit or Rollback from the toolbar.</p>
                ) : null}
                {blocked ? (
                  <p className="text-xs text-destructive" role="alert">
                    {blocked}
                  </p>
                ) : null}
                {summary ? (
                  <p className="text-xs" data-testid="import-summary">
                    {summary.cancelled ? "Cancelled. " : summary.dry ? "Dry run (rolled back). " : ""}
                    Processed {summary.processed.toLocaleString()} · failed {summary.failed.toLocaleString()} · skipped{" "}
                    {summary.skipped.toLocaleString()} · {(summary.durationMs / 1000).toFixed(1)}s
                  </p>
                ) : null}
              </Section>
            </>
          ) : null}

          {step === 2 && !parsed ? <p className="text-xs text-muted-foreground">Go back and choose a file.</p> : null}
        </div>

        <DialogFooter className="m-0 items-center rounded-b-xl border-t px-4 py-3 sm:justify-between">
          <div className="min-w-0 flex-1 text-xs text-muted-foreground">
            {progress && step === 3 ? (
              <div className="flex items-center gap-3">
                <Progress
                  className="min-w-0 flex-1"
                  data-testid="import-progress"
                  value={progress.done}
                  max={progress.total}
                  label={busy ? `Importing…${elapsed > 0 ? ` ${elapsed}s` : ""}` : "Import progress"}
                  detail={`${progress.done.toLocaleString()} / ${progress.total.toLocaleString()} rows`}
                />
                {busy ? (
                  <Button size="sm" variant="outline" data-testid="import-cancel" onClick={cancelRun}>
                    Cancel
                  </Button>
                ) : null}
              </div>
            ) : step === 1 && !parsed && !parseError && parseFrac === null ? (
              "Choose a CSV, TSV, JSON, NDJSON or Excel file"
            ) : null}
            {error && !busy ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </div>
          <div className="flex gap-2">
            {canDownload ? (
              <Button variant="outline" data-testid="import-errors-download" onClick={() => void downloadErrors()}>
                Download error rows (CSV)
              </Button>
            ) : null}
            {step > 1 ? (
              <Button variant="outline" disabled={busy} onClick={() => setStep((s) => (s - 1) as 1 | 2)}>
                Back
              </Button>
            ) : null}
            <Button variant="outline" onClick={handleClose}>
              {done ? "Close" : "Cancel"}
            </Button>
            {step < 3 ? (
              <Button
                data-testid="import-next"
                disabled={step === 1 ? !canNext1 : mapErrors.length > 0}
                onClick={() => setStep((s) => (s + 1) as 2 | 3)}
              >
                Next
              </Button>
            ) : (
              <Button data-testid="import-run" disabled={!canImport} onClick={() => void runImport()}>
                {dryRun ? "Dry run" : "Import"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

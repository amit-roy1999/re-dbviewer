import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { copyText } from "@/lib/clipboard";
import { notify } from "@/lib/notify";
import {
  COLUMN_VALUES_LIMIT,
  COPY_PRESETS,
  DEFAULT_COPY_OPTIONS,
  applyValueFilters,
  extForPreset,
  formatValues,
  valuesToCsv,
  type CopyOptions,
  type CopyQuote,
} from "@/lib/columnCopy";
import { saveBytesFile, saveTextFile } from "@/lib/saveFile";
import type { ColumnValuesMode, QueryResult } from "@/types";
import { cn } from "@/lib/utils";

type Props = {
  open: boolean;
  onClose: () => void;
  column: string;
  values: unknown[];
  engine?: string;
  /** Fetch the whole column from the table (optionally distinct). Enables the source switch. */
  loadAll?: (mode: ColumnValuesMode) => Promise<{ values: unknown[]; truncated: boolean }>;
  initialSource?: Source;
};

type Source = "loaded" | "all" | "unique";

const PREVIEW_MAX = 2000;
/** Preview formats only this many values; Copy/Export use all of them. */
const PREVIEW_VALUES = 500;

const TOGGLES: [keyof CopyOptions, string][] = [
  ["unique", "Unique values"],
  ["skipNull", "Skip NULL"],
  ["skipEmpty", "Skip empty"],
  ["trim", "Trim whitespace"],
];

export function ColumnCopyDialog({
  open,
  onClose,
  column,
  values: loadedValues,
  loadAll,
  initialSource = "loaded",
}: Props) {
  const [opts, setOpts] = useState<CopyOptions>(DEFAULT_COPY_OPTIONS);
  const [presetId, setPresetId] = useState<string>(COPY_PRESETS[0].id);
  const [source, setSource] = useState<Source>("loaded");
  const [fetched, setFetched] = useState<{ values: unknown[]; truncated: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const reqId = useRef(0);
  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  const pickSource = (src: Source) => {
    const req = ++reqId.current;
    setSource(src);
    setFetched(null);
    setLoadError("");
    const fn = loadAllRef.current;
    if (src === "loaded" || !fn) {
      setLoading(false);
      return;
    }
    setLoading(true);
    fn(src)
      .then((r) => {
        if (req !== reqId.current) return;
        setFetched(r);
        setLoading(false);
      })
      .catch((e) => {
        if (req !== reqId.current) return;
        setLoadError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      });
  };

  useEffect(() => {
    if (open) {
      setOpts(DEFAULT_COPY_OPTIONS);
      setPresetId(COPY_PRESETS[0].id);
      pickSource(initialSource);
    } else {
      reqId.current++; // drop any in-flight result
    }
    return () => {
      reqId.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const values = source === "loaded" ? loadedValues : (fetched?.values ?? []);

  const preview = useMemo(() => {
    if (!open) return "";
    const t = formatValues(values.slice(0, PREVIEW_VALUES), opts, column);
    return t.length > PREVIEW_MAX ? `${t.slice(0, PREVIEW_MAX)}…` : t;
  }, [open, values, opts, column]);
  const n = useMemo(() => (open ? applyValueFilters(values, opts).length : 0), [open, values, opts]);

  const pickPreset = (id: string) => {
    const p = COPY_PRESETS.find((x) => x.id === id);
    if (!p) return;
    const { id: _id, label: _label, ...rest } = p;
    setPresetId(id);
    setOpts((o) => ({
      ...o,
      json: undefined,
      nullText: undefined,
      ...rest,
    }));
  };

  /** Editing a custom field detaches from the preset (drops json/nullText flags). */
  const editCustom = (patch: Partial<CopyOptions>) => {
    setPresetId("custom");
    setOpts((o) => ({ ...o, json: undefined, nullText: undefined, ...patch }));
  };

  const apply = async () => {
    try {
      await copyText(formatValues(values, opts, column));
      notify.success(`Copied ${n} values`);
      onClose();
    } catch (e) {
      notify.error(e instanceof Error ? e.message : String(e));
    }
  };

  const exportWith = async (kind: "text" | "csv" | "xlsx") => {
    try {
      let path: string | null;
      if (kind === "text") {
        const ext = extForPreset(presetId);
        path = await saveTextFile({
          defaultName: `${column}.${ext}`,
          extensions: [ext],
          contents: formatValues(values, opts, column),
        });
      } else if (kind === "csv") {
        path = await saveTextFile({
          defaultName: `${column}.csv`,
          extensions: ["csv"],
          contents: valuesToCsv(column, applyValueFilters(values, opts)),
        });
      } else {
        const { resultToXlsxBuffer } = await import("@/lib/excelExport");
        const res: QueryResult = {
          columns: [column],
          rows: applyValueFilters(values, opts).map((v) => [v]),
          rowsAffected: null,
        };
        path = await saveBytesFile({
          defaultName: `${column}.xlsx`,
          extensions: ["xlsx"],
          bytes: resultToXlsxBuffer(res, column.slice(0, 31) || "Sheet1"),
        });
      }
      if (path) notify.success(`Saved ${path}`);
    } catch (e) {
      notify.error(String(e));
    }
  };

  const sourceBtn = (id: Source, label: string) => (
    <button
      key={id}
      type="button"
      data-testid={`copy-source-${id}`}
      aria-pressed={source === id}
      onClick={() => pickSource(id)}
      className={cn(
        "rounded-md border px-2 py-1 text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
        source === id
          ? "border-primary bg-primary text-primary-foreground"
          : "border-input bg-background text-foreground hover:bg-muted",
      )}
    >
      {label}
    </button>
  );

  const chip = (id: string, label: string) => (
    <button
      key={id}
      type="button"
      data-testid={`copy-preset-${id}`}
      aria-pressed={presetId === id}
      onClick={() => (id === "custom" ? setPresetId("custom") : pickPreset(id))}
      className={cn(
        "rounded-md border px-2 py-1 text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
        presetId === id
          ? "border-primary bg-primary text-primary-foreground"
          : "border-input bg-background text-foreground hover:bg-muted",
      )}
    >
      {label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl" data-testid="column-copy-dialog">
        <DialogHeader>
          <DialogTitle>Custom copy</DialogTitle>
          <DialogDescription className="sr-only">
            Choose a format for the values of column {column} and copy them.
          </DialogDescription>
        </DialogHeader>

        {loadAll && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Value source">
            {sourceBtn("loaded", `Loaded rows (${loadedValues.length.toLocaleString()})`)}
            {sourceBtn("all", "Whole table")}
            {sourceBtn("unique", "Whole table · unique")}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {COPY_PRESETS.map((p) => chip(p.id, p.label))}
          {chip("custom", "Custom")}
        </div>

        <div className="grid grid-cols-2 gap-x-6 gap-y-2">
          {TOGGLES.map(([key, label]) => (
            <div key={key} className="flex items-center gap-2">
              <Switch
                id={`cc-${key}`}
                checked={opts[key] as boolean}
                onCheckedChange={(v) => setOpts((o) => ({ ...o, [key]: v }))}
              />
              <label htmlFor={`cc-${key}`} className="text-xs">
                {label}
              </label>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="cc-sep" className="text-xs text-muted-foreground">
              Separator
            </label>
            <Input
              id="cc-sep"
              className="font-mono text-xs"
              value={opts.separator}
              onChange={(e) => editCustom({ separator: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="cc-quote" className="text-xs text-muted-foreground">
              Quote
            </label>
            <NativeSelect
              id="cc-quote"
              value={opts.quote}
              onChange={(e) => editCustom({ quote: e.target.value as CopyQuote })}
            >
              <option value="none">None</option>
              <option value="single">Single '</option>
              <option value="double">Double "</option>
              <option value="backtick">Backtick `</option>
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="cc-prefix" className="text-xs text-muted-foreground">
              Prefix
            </label>
            <Input
              id="cc-prefix"
              className="font-mono text-xs"
              value={opts.prefix}
              onChange={(e) => editCustom({ prefix: e.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="cc-suffix" className="text-xs text-muted-foreground">
              Suffix
            </label>
            <Input
              id="cc-suffix"
              className="font-mono text-xs"
              value={opts.suffix}
              onChange={(e) => editCustom({ suffix: e.target.value })}
            />
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" /> Running query…
          </div>
        ) : (
          <div className="text-xs text-muted-foreground">{n} values</div>
        )}
        {loadError && (
          <Alert variant="destructive">
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        )}
        {source !== "loaded" && fetched?.truncated && (
          <div className="text-xs text-muted-foreground" data-testid="copy-truncated">
            Showing first {COLUMN_VALUES_LIMIT.toLocaleString()} — table has more
          </div>
        )}
        <pre
          data-testid="column-copy-preview"
          className="max-h-48 overflow-auto rounded border bg-muted/30 p-3 font-mono text-xs"
        >
          {preview}
        </pre>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          {(["text", "csv", "xlsx"] as const).map((k) => (
            <Button
              key={k}
              variant="outline"
              data-testid={`column-export-${k}`}
              disabled={loading || n === 0}
              onClick={() => void exportWith(k)}
            >
              {k === "text" ? "Export text" : k === "csv" ? "Export CSV" : "Export Excel"}
            </Button>
          ))}
          <Button data-testid="column-copy-apply" disabled={loading} onClick={() => void apply()}>
            Copy
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

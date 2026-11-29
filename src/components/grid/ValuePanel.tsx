import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { bytesToHexDump, bytesToImageDataUrl, classifyCellPreview } from "@/lib/cellPreview";
import { formatCellDisplay } from "@/lib/cellFormat";
import { cn } from "@/lib/utils";

export type ValueMode = "pretty" | "raw" | "tree" | "hex";

export type ValuePanelProps = {
  value: unknown;
  column: string;
  dataType?: string;
  rowIndex: number;
  editable: boolean;
  onSave?: (text: string) => void;
  onSetNull?: () => void;
};

const WRAP_KEY = "re-dbviewer:value-panel-wrap";
const TREE_NODE_CAP = 2000;
const BLOB_RE = /^<blob \d+ bytes>$/;

/** Pretty-printed JSON when the value is a JSON object/array (string or already parsed), else null. */
export function prettyJson(value: unknown): string | null {
  try {
    if (value && typeof value === "object") return JSON.stringify(value, null, 2);
    if (typeof value !== "string") return null;
    const t = value.trim();
    if (!/^[[{]/.test(t)) return null;
    const parsed: unknown = JSON.parse(t);
    return parsed && typeof parsed === "object" ? JSON.stringify(parsed, null, 2) : null;
  } catch {
    return null;
  }
}

function readWrap(): boolean {
  try {
    return localStorage.getItem(WRAP_KEY) !== "0";
  } catch {
    return true;
  }
}

function Tree({ data }: { data: unknown }) {
  const { el, skipped } = useMemo(() => {
    let left = TREE_NODE_CAP;
    let skipped = 0;
    const walk = (k: string, v: unknown, depth: number): ReactNode => {
      if (left-- <= 0) {
        skipped++;
        return null;
      }
      if (v !== null && typeof v === "object") {
        const entries = Array.isArray(v)
          ? v.map((x, i) => [String(i), x] as const)
          : Object.entries(v as Record<string, unknown>);
        return (
          <details key={k} open={depth < 2} className="ml-3">
            <summary className="cursor-pointer">
              {k} <span className="text-muted-foreground">{Array.isArray(v) ? `[${entries.length}]` : `{${entries.length}}`}</span>
            </summary>
            {entries.map(([ck, cv]) => walk(ck, cv, depth + 1))}
          </details>
        );
      }
      return (
        <div key={k} className="ml-6">
          {k}: <span className="text-muted-foreground">{JSON.stringify(v)}</span>
        </div>
      );
    };
    return { el: walk("root", data, 0), skipped };
  }, [data]);
  return (
    <div className="font-mono text-xs" data-testid="value-tree">
      {el}
      {skipped > 0 ? <div className="ml-3 text-muted-foreground">… {skipped} more</div> : null}
    </div>
  );
}

export function ValuePanel({
  value,
  column,
  dataType,
  rowIndex,
  editable,
  onSave,
  onSetNull,
}: ValuePanelProps) {
  const raw = value === null || value === undefined ? "" : formatCellDisplay(value);
  const pretty = useMemo(() => prettyJson(value), [value]);
  const kind = useMemo(() => classifyCellPreview(value), [value]);
  const isBlobPlaceholder = typeof value === "string" && BLOB_RE.test(value);
  const binary = kind !== null || isBlobPlaceholder;
  const canEdit = editable && !!onSave && !binary;

  const modes: ValueMode[] = [
    ...(pretty ? (["pretty"] as const) : []),
    "raw",
    ...(pretty ? (["tree"] as const) : []),
    ...(kind ? (["hex"] as const) : []),
  ];
  const defaultMode: ValueMode = kind ? "hex" : pretty ? "pretty" : "raw";
  const baseFor = (m: ValueMode) => (m === "pretty" && pretty ? pretty : raw);

  const [mode, setMode] = useState<ValueMode>(defaultMode);
  const [draft, setDraft] = useState(baseFor(defaultMode));
  const [error, setError] = useState<string | null>(null);
  const [wrap, setWrap] = useState(readWrap);

  // Follow the active cell: reset when the cell or its value changes.
  useEffect(() => {
    setMode(defaultMode);
    setDraft(baseFor(defaultMode));
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, column, rowIndex]);

  const pick = (m: ValueMode) => {
    if (draft === baseFor(mode)) setDraft(baseFor(m));
    setMode(m);
    setError(null);
  };

  const dirty = draft !== baseFor(mode);

  const save = (anyway = false) => {
    if (!canEdit || !dirty) return;
    if (mode === "pretty" && !anyway) {
      try {
        JSON.parse(draft);
      } catch (e) {
        setError(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    }
    setError(null);
    onSave?.(draft);
  };

  const minify = () => {
    try {
      setDraft(JSON.stringify(JSON.parse(draft)));
      setError(null);
    } catch (e) {
      setError(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const treeData = useMemo(() => {
    if (!pretty) return null;
    try {
      return JSON.parse(pretty) as unknown;
    } catch {
      return null;
    }
  }, [pretty]);

  const hex = mode === "hex" ? bytesToHexDump(value, 4096) : null;
  const img = mode === "hex" && kind === "image" ? bytesToImageDataUrl(value) : null;
  const bytes = typeof value === "string" && /^\\x[0-9a-f]*$/i.test(value.trim()) ? (value.trim().length - 2) / 2 : null;

  const toggleWrap = (on: boolean) => {
    setWrap(on);
    try {
      localStorage.setItem(WRAP_KEY, on ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2" data-testid="value-panel">
      <div className="flex items-center gap-2 text-xs">
        <span className="truncate font-mono" title={column}>{column}</span>
        {dataType ? <span className="text-muted-foreground">{dataType}</span> : null}
        <span className="text-muted-foreground">· row {rowIndex + 1}</span>
      </div>

      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Value mode">
        {modes.map((m) => (
          <Button
            key={m}
            type="button"
            size="xs"
            variant={mode === m ? "secondary" : "ghost"}
            aria-pressed={mode === m}
            data-testid={`value-mode-${m}`}
            onClick={() => pick(m)}
          >
            {m === "pretty" ? "Pretty" : m === "raw" ? "Raw" : m === "tree" ? "Tree" : "Hex"}
          </Button>
        ))}
        <div className="ml-auto flex items-center gap-1.5">
          <Switch
            id="value-wrap"
            checked={wrap}
            onCheckedChange={toggleWrap}
            aria-label="Wrap"
            data-testid="value-wrap"
          />
          <Label htmlFor="value-wrap" className="text-xs">Wrap</Label>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {mode === "tree" && treeData !== null ? (
          <Tree data={treeData} />
        ) : mode === "hex" ? (
          <div className="flex flex-col gap-2">
            {img ? <img src={img} alt={column} className="max-h-48 max-w-full object-contain" /> : null}
            <pre data-testid="value-text" className="font-mono text-xs whitespace-pre">{hex ?? raw}</pre>
          </div>
        ) : (
          <textarea
            data-testid="value-text"
            aria-label={`Value of ${column}`}
            className={cn(
              "h-full min-h-32 w-full resize-none rounded-lg border border-input bg-transparent p-2 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
              wrap ? "whitespace-pre-wrap break-all" : "overflow-x-auto whitespace-pre",
            )}
            wrap={wrap ? "soft" : "off"}
            readOnly={!canEdit}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                save();
              }
            }}
          />
        )}
      </div>

      {binary ? <p className="text-xs text-muted-foreground">Binary — editing not supported</p> : null}
      {error ? (
        <p role="alert" data-testid="value-error" className="text-xs text-destructive">{error}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-auto text-xs text-muted-foreground tabular-nums" data-testid="value-count">
          {raw.length} chars{bytes !== null ? ` · ${bytes} bytes` : ""}
        </span>
        {canEdit && !!pretty && mode !== "tree" ? (
          <Button type="button" size="xs" variant="ghost" data-testid="value-minify" onClick={minify}>
            Minify
          </Button>
        ) : null}
        {canEdit && onSetNull && value !== null && value !== undefined ? (
          <Button type="button" size="xs" variant="ghost" data-testid="value-null" onClick={onSetNull}>
            Set NULL
          </Button>
        ) : null}
        {canEdit ? (
          <>
            <Button type="button" size="xs" variant="ghost" disabled={!dirty} data-testid="value-revert"
              onClick={() => { setDraft(baseFor(mode)); setError(null); }}>
              Revert
            </Button>
            {error && mode === "pretty" ? (
              <Button type="button" size="xs" variant="outline" data-testid="value-save-anyway" onClick={() => save(true)}>
                Save anyway
              </Button>
            ) : null}
            <Button type="button" size="xs" disabled={!dirty} data-testid="value-save" onClick={() => save()}>
              Save
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

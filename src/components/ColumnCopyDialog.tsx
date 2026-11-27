import { useEffect, useMemo, useState } from "react";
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
  COPY_PRESETS,
  DEFAULT_COPY_OPTIONS,
  formatValues,
  type CopyOptions,
  type CopyQuote,
} from "@/lib/columnCopy";
import { cn } from "@/lib/utils";

type Props = {
  open: boolean;
  onClose: () => void;
  column: string;
  values: unknown[];
  engine?: string;
};

const PREVIEW_MAX = 2000;

const TOGGLES: [keyof CopyOptions, string][] = [
  ["unique", "Unique values"],
  ["skipNull", "Skip NULL"],
  ["skipEmpty", "Skip empty"],
  ["trim", "Trim whitespace"],
];

export function ColumnCopyDialog({ open, onClose, column, values }: Props) {
  const [opts, setOpts] = useState<CopyOptions>(DEFAULT_COPY_OPTIONS);
  const [presetId, setPresetId] = useState<string>(COPY_PRESETS[0].id);

  useEffect(() => {
    if (open) {
      setOpts(DEFAULT_COPY_OPTIONS);
      setPresetId(COPY_PRESETS[0].id);
    }
  }, [open]);

  const text = useMemo(
    () => (open ? formatValues(values, opts, column) : ""),
    [open, values, opts, column],
  );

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

  const joined = open
    ? formatValues(values, { ...opts, prefix: "", suffix: "", separator: "\u0001" }, column)
    : "";
  const n = joined === "" ? 0 : joined.split("\u0001").length;

  const apply = async () => {
    try {
      await copyText(text);
      notify.success(`Copied ${n} values`);
      onClose();
    } catch (e) {
      notify.error(e instanceof Error ? e.message : String(e));
    }
  };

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

        <div className="text-xs text-muted-foreground">{n} values</div>
        <pre
          data-testid="column-copy-preview"
          className="max-h-48 overflow-auto rounded border bg-muted/30 p-3 font-mono text-xs"
        >
          {text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX)}…` : text}
        </pre>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button data-testid="column-copy-apply" onClick={() => void apply()}>
            Copy
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

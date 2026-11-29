import { Copy, PanelRight, Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconTip } from "@/components/ui/tooltip";
import { copyText } from "@/lib/clipboard";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { STATS_CELL_CAP, type RangeStats } from "@/lib/gridSelection";

export type GridPanelState = { open: boolean; tab: "record" | "value" };

export type GridStatusStripProps = {
  rowCount: number;
  offset: number;
  /** null = no aggregates (fewer than 2 cells selected). */
  stats: RangeStats | null;
  /** e.g. "2×3" */
  selLabel: string | null;
  onCopy: (fmt: "tsv" | "csv" | "json" | "markdown") => void;
  panel: GridPanelState;
  onTogglePanel: (tab: "record" | "value") => void;
};

const fmtNum = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 6 });
const fmtVal = (v: number | string) => (typeof v === "number" ? fmtNum(v) : v);

function Agg({ k, label, value }: { k: string; label: string; value: string }) {
  return (
    <IconTip label="Copy">
      <button
        type="button"
        data-testid={`grid-agg-${k}`}
        aria-label={`Copy ${label} ${value}`}
        className="rounded px-1 tabular-nums hover:bg-accent hover:text-accent-foreground"
        onClick={() => {
          void copyText(value);
          notify.success("Copied");
        }}
      >
        {label} {value}
      </button>
    </IconTip>
  );
}

const COPY_FORMATS = [
  ["tsv", "TSV"],
  ["csv", "CSV with header"],
  ["json", "JSON"],
  ["markdown", "Markdown"],
] as const;

export function GridStatusStrip({
  rowCount,
  offset,
  stats,
  selLabel,
  onCopy,
  panel,
  onTogglePanel,
}: GridStatusStripProps) {
  const tooLarge = !!stats && stats.cells > STATS_CELL_CAP;
  return (
    <div
      className="flex items-center gap-2 px-3 py-1 text-xs tabular-nums text-muted-foreground"
      data-testid="result-summary"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1">
        <span>
          {rowCount} {rowCount === 1 ? "row" : "rows"}
          {offset > 0 ? " on this page" : ""}
        </span>
        {selLabel ? <span data-testid="grid-sel">· Sel {selLabel}</span> : null}
        {stats && tooLarge ? (
          <span data-testid="grid-agg-capped">
            · Count {fmtNum(stats.cells)} (selection too large)
          </span>
        ) : stats ? (
          <>
            <span>·</span>
            <Agg k="count" label="Count" value={fmtNum(stats.cells)} />
            <Agg k="nonnull" label="Non-null" value={fmtNum(stats.nonNull)} />
            <Agg k="distinct" label="Distinct" value={fmtNum(stats.distinct)} />
            {stats.numeric && stats.sum !== undefined ? (
              <>
                <Agg k="sum" label="Sum" value={fmtNum(stats.sum)} />
                <Agg k="avg" label="Avg" value={fmtNum(stats.avg ?? 0)} />
                <Agg k="min" label="Min" value={fmtVal(stats.min ?? 0)} />
                <Agg k="max" label="Max" value={fmtVal(stats.max ?? 0)} />
              </>
            ) : null}
          </>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <DropdownMenu>
          <IconTip label="Copy selection">
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Copy selection"
                data-testid="btn-grid-copy"
              >
                <Copy />
              </Button>
            </DropdownMenuTrigger>
          </IconTip>
          <DropdownMenuContent align="end">
            {COPY_FORMATS.map(([fmt, label]) => (
              <DropdownMenuItem
                key={fmt}
                data-testid={`grid-copy-${fmt}`}
                onSelect={() => onCopy(fmt)}
              >
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {(["record", "value"] as const).map((tab) => {
          const on = panel.open && panel.tab === tab;
          const label = tab === "record" ? "Record view" : "Value panel";
          return (
            <IconTip key={tab} label={label}>
              <Button
                type="button"
                variant={on ? "secondary" : "ghost"}
                size="icon-xs"
                aria-label={label}
                aria-pressed={on}
                data-testid={`btn-grid-${tab}`}
                className={cn(on && "text-primary")}
                onClick={() => onTogglePanel(tab)}
              >
                {tab === "record" ? <Rows3 /> : <PanelRight />}
              </Button>
            </IconTip>
          );
        })}
      </div>
    </div>
  );
}

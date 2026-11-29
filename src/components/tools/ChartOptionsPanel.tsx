import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { AGG_FNS, isAggregating, type AggFn } from "@/lib/visualizeAgg";
import { defaultOptions, type ChartConfig, type ChartOptions } from "@/lib/visualizeSpec";

const sel = "h-8 rounded-md border border-input bg-transparent px-2 text-xs";

/** Titles, stacking, log scale, legend and an optional second series. */
export function ChartOptionsPanel({ chart, columns, onChange }: { chart: ChartConfig; columns: string[]; onChange(c: ChartConfig): void }) {
  if (chart.mark === "table") return null;
  const o = chart.options ?? defaultOptions();
  const set = (p: Partial<ChartOptions>) => onChange({ ...chart, options: { ...o, ...p } });
  const xy = chart.mark === "bar" || chart.mark === "line" || chart.mark === "area" || chart.mark === "point";
  const s2ok = chart.mark === "bar" || chart.mark === "line" || chart.mark === "area";
  const aggOn = isAggregating(chart.agg);
  const fns = AGG_FNS.filter((f) => f.id !== "none");
  return (
    <details data-testid="visualize-options" className="rounded-md border border-border p-2 text-xs">
      <summary className="cursor-pointer font-semibold tracking-wide text-muted-foreground uppercase">Chart options</summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        <label className="grid gap-1"><span className="text-muted-foreground">Title</span>
          <Input className="h-8" data-testid="visualize-opt-title" value={o.title} onChange={(e) => set({ title: e.target.value })} /></label>
        {xy ? (
          <>
            <label className="grid gap-1"><span className="text-muted-foreground">X axis title</span>
              <Input className="h-8" value={o.xTitle} onChange={(e) => set({ xTitle: e.target.value })} /></label>
            <label className="grid gap-1"><span className="text-muted-foreground">Y axis title</span>
              <Input className="h-8" value={o.yTitle} onChange={(e) => set({ yTitle: e.target.value })} /></label>
          </>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-4">
        {chart.mark === "bar" || chart.mark === "area" ? (
          <label className="flex items-center gap-1"><span className="text-muted-foreground">Series</span>
            <NativeSelect data-testid="visualize-opt-stack" className={sel} value={o.stack} onChange={(e) => set({ stack: e.target.value as ChartOptions["stack"] })}>
              <option value="stacked">Stacked</option>
              {chart.mark === "bar" ? <option value="grouped">Side by side</option> : null}
              <option value="normalized">100% stacked</option>
            </NativeSelect></label>
        ) : null}
        {xy ? (
          <label className="flex items-center gap-1"><input type="checkbox" data-testid="visualize-opt-log" checked={o.logY} onChange={(e) => set({ logY: e.target.checked })} />Log Y scale</label>
        ) : null}
        <label className="flex items-center gap-1"><input type="checkbox" data-testid="visualize-opt-legend" checked={o.legend} onChange={(e) => set({ legend: e.target.checked })} />Legend</label>
      </div>
      {s2ok ? (
        <div className="mt-2 flex flex-wrap items-end gap-3">
          <label className="grid gap-1"><span className="text-muted-foreground">Second series (line, right axis)</span>
            <NativeSelect data-testid="visualize-opt-s2" className={sel} value={o.series2?.y ?? ""}
              onChange={(e) => set({ series2: e.target.value ? { y: e.target.value, fn: o.series2?.fn ?? (aggOn ? "avg" : "none") } : null })}>
              <option value="">None</option>
              {columns.map((c) => <option key={c} value={c}>{c}</option>)}
            </NativeSelect></label>
          {o.series2 && aggOn ? (
            <label className="grid gap-1"><span className="text-muted-foreground">Function</span>
              <NativeSelect data-testid="visualize-opt-s2fn" className={sel} value={o.series2.fn === "none" ? "avg" : o.series2.fn}
                onChange={(e) => set({ series2: { y: o.series2!.y, fn: e.target.value as AggFn } })}>
                {fns.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </NativeSelect></label>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}

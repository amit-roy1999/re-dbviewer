import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { AGG_FNS, X_BUCKETS, defaultAgg, supportsAgg, type AggConfig } from "@/lib/visualizeAgg";
import type { ChartConfig } from "@/lib/visualizeSpec";

const sel = "h-8 rounded-md border border-input bg-transparent px-2 text-xs";

/** Group / aggregate / sort / top-N controls (run in SQL over the whole query result). */
export function ChartAggPanel({ chart, onChange }: { chart: ChartConfig; onChange(c: ChartConfig): void }) {
  if (!supportsAgg(chart.mark)) return null;
  const a = chart.agg ?? defaultAgg();
  const set = (p: Partial<AggConfig>) => onChange({ ...chart, agg: { ...a, ...p } });
  const on = a.y !== "none";
  const hasColor = !!chart.encoding.color && chart.mark !== "arc";
  const canOther = a.y === "count" || a.y === "sum";
  return (
    <div data-testid="visualize-agg" className="grid gap-2 rounded-md border border-border p-2">
      <div className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Group &amp; aggregate</div>
      <div className="flex flex-wrap items-end gap-3 text-xs">
        <label className="grid gap-1">
          <span className="text-muted-foreground">Y function</span>
          <NativeSelect data-testid="visualize-agg-fn" className={sel} value={a.y} onChange={(e) => set({ y: e.target.value as AggConfig["y"] })}>
            {AGG_FNS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </NativeSelect>
        </label>
        {on ? (
          <>
            <label className="grid gap-1">
              <span className="text-muted-foreground">Group X by</span>
              <NativeSelect data-testid="visualize-agg-bucket" className={sel} value={a.xBucket} onChange={(e) => set({ xBucket: e.target.value as AggConfig["xBucket"] })}>
                {X_BUCKETS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </NativeSelect>
            </label>
            {a.xBucket === "bin" ? (
              <label className="grid gap-1">
                <span className="text-muted-foreground">Bins</span>
                <Input type="number" min={2} max={200} className="h-8 w-20" data-testid="visualize-agg-bins" value={a.binCount}
                  onChange={(e) => set({ binCount: Math.min(200, Math.max(2, Number(e.target.value) || 20)) })} />
              </label>
            ) : null}
            <label className="grid gap-1">
              <span className="text-muted-foreground">Sort</span>
              <NativeSelect data-testid="visualize-agg-sort" className={sel} value={a.sort} onChange={(e) => set({ sort: e.target.value as AggConfig["sort"] })}>
                <option value="none">By X</option>
                <option value="y-desc">Value, high to low</option>
                <option value="y-asc">Value, low to high</option>
              </NativeSelect>
            </label>
            <label className="grid gap-1">
              <span className="text-muted-foreground">Top N</span>
              <Input type="number" min={1} max={1000} placeholder="all" className="h-8 w-20" data-testid="visualize-agg-topn" disabled={hasColor}
                value={a.topN ?? ""} onChange={(e) => set({ topN: e.target.value ? Math.max(1, Number(e.target.value)) : null })} />
            </label>
            <label className="flex items-center gap-1 pb-2">
              <input type="checkbox" data-testid="visualize-agg-other" disabled={!a.topN || !canOther || hasColor} checked={a.other}
                onChange={(e) => set({ other: e.target.checked })} />
              <span className="text-muted-foreground">Group the rest as “Other”</span>
            </label>
          </>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {on
          ? "Computed in the database over the whole query result, so totals stay right beyond the row limit. Top N is off while Color is set; “Other” works for Count and Sum."
          : "Raw rows are plotted. Pick a function to group by X (e.g. Sum of total per region)."}
      </p>
    </div>
  );
}

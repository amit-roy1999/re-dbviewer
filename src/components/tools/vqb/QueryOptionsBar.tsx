import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";
import type { ColRef, SelectRef, VisualQuery } from "@/lib/vqb/model";
import type { ScopeStep } from "./scope";

const SEP = "\u001f";
type By = ColRef | SelectRef;
const enc = (b: By) => ("select" in b ? `s${SEP}${b.select}` : `c${SEP}${b.step}${SEP}${b.target ?? ""}${SEP}${b.column}`);
const dec = (k: string): By => {
  const [t, a, b, c] = k.split(SEP);
  return t === "s" ? { select: a } : { step: a, ...(b ? { target: b } : {}), column: c };
};

export function QueryOptionsBar(p: {
  query: VisualQuery; scope: ScopeStep[]; onChange(patch: Partial<VisualQuery>): void;
}) {
  const { query: q, scope, onChange } = p;
  const aggs = q.select.flatMap((s) =>
    s.kind === "relationAggregate" ? [{ id: s.id, label: s.alias }]
    : s.kind === "column" && s.agg ? [{ id: s.id, label: s.alias ?? `${s.agg}(${s.ref.column})` }] : []);
  const byOptions = (withAggs: boolean) => (
    <>
      {withAggs && aggs.length > 0 && (
        <optgroup label="Aggregates">
          {aggs.map((a) => <option key={a.id} value={enc({ select: a.id })}>{a.label}</option>)}
        </optgroup>
      )}
      {scope.map((s) => (
        <optgroup key={`${s.step}${s.target ?? ""}`} label={s.label}>
          {s.columns.map((c) => (
            <option key={c.name} value={enc({ step: s.step, target: s.target, column: c.name })}>{c.name}</option>
          ))}
        </optgroup>
      ))}
    </>
  );
  const firstBy = (): By | null => {
    const s = scope.find((x) => x.columns.length);
    return s ? { step: s.step, ...(s.target ? { target: s.target } : {}), column: s.columns[0].name } : null;
  };
  const setOrder = (i: number, v: Partial<VisualQuery["orderBy"][number]>) =>
    onChange({ orderBy: q.orderBy.map((o, j) => (j === i ? { ...o, ...v } : o)) });
  const cb = "flex items-center gap-1 text-xs";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="vqb-options">
      <label className={cb}>
        <input type="checkbox" data-testid="vqb-groupby-auto" checked={q.autoGroupBy} onChange={(e) => onChange({ autoGroupBy: e.target.checked })} />
        GROUP BY auto
      </label>
      {!q.autoGroupBy && (
        <div className="flex flex-wrap items-center gap-1" data-testid="vqb-groupby">
          {q.groupBy.map((g, i) => (
            <span key={i} className="flex items-center gap-1">
              <NativeSelect aria-label="Group by column" data-testid={`vqb-groupby-${i}`} value={enc(g)}
                onChange={(e) => onChange({ groupBy: q.groupBy.map((x, j) => (j === i ? (dec(e.target.value) as ColRef) : x)) })}>
                {byOptions(false)}
              </NativeSelect>
              <IconTip label="Remove group by">
                <Button size="icon-xs" variant="ghost" aria-label="Remove group by" onClick={() => onChange({ groupBy: q.groupBy.filter((_, j) => j !== i) })}>
                  <X className="size-3" />
                </Button>
              </IconTip>
            </span>
          ))}
          <Button size="xs" variant="outline" data-testid="vqb-groupby-add" disabled={!firstBy()}
            onClick={() => { const b = firstBy(); if (b) onChange({ groupBy: [...q.groupBy, b as ColRef] }); }}>
            <Plus className="size-3" /> Group by
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1" data-testid="vqb-orderby">
        <span className="text-xs text-muted-foreground">ORDER BY</span>
        {q.orderBy.map((o, i) => (
          <span key={i} className="flex items-center gap-1">
            <NativeSelect aria-label="Order by" data-testid={`vqb-orderby-by-${i}`} value={enc(o.by)} onChange={(e) => setOrder(i, { by: dec(e.target.value) })}>
              {byOptions(true)}
            </NativeSelect>
            <NativeSelect aria-label="Direction" data-testid={`vqb-orderby-dir-${i}`} value={o.dir} onChange={(e) => setOrder(i, { dir: e.target.value as "asc" | "desc" })}>
              <option value="asc">ASC</option>
              <option value="desc">DESC</option>
            </NativeSelect>
            <IconTip label="Remove order by">
              <Button size="icon-xs" variant="ghost" aria-label="Remove order by" data-testid={`vqb-orderby-remove-${i}`}
                onClick={() => onChange({ orderBy: q.orderBy.filter((_, j) => j !== i) })}>
                <X className="size-3" />
              </Button>
            </IconTip>
          </span>
        ))}
        <Button size="xs" variant="outline" data-testid="vqb-orderby-add" disabled={!firstBy() && !aggs.length}
          onClick={() => onChange({ orderBy: [...q.orderBy, { by: aggs.length && !firstBy() ? { select: aggs[0].id } : firstBy()!, dir: "asc" }] })}>
          <Plus className="size-3" /> Order by
        </Button>
      </div>
      <label className={cb}>
        LIMIT
        <Input
          type="number" min={1} max={1_000_000} placeholder="none" aria-label="Limit" data-testid="vqb-limit" className="h-8 w-24 text-xs"
          value={q.limit ?? ""}
          onChange={(e) => {
            const n = Math.floor(Number(e.target.value));
            onChange({ limit: e.target.value === "" || !(n >= 1) ? null : Math.min(n, 1_000_000) });
          }}
        />
      </label>
      <label className={cb}>
        <input type="checkbox" data-testid="vqb-distinct" checked={q.distinct} onChange={(e) => onChange({ distinct: e.target.checked })} />
        DISTINCT
      </label>
    </div>
  );
}

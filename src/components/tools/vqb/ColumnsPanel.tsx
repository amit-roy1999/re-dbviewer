import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { newId, type Agg, type SelectItem, type TableRef, type VisualQuery } from "@/lib/vqb/model";
import type { RelationOption } from "@/lib/vqb/relations";
import type { ScopeStep } from "./scope";

const sel = "h-7 rounded-lg border border-input bg-transparent px-2 text-xs";
const AGGS: Agg[] = ["count", "count_distinct", "sum", "avg", "min", "max"];

type Props = {
  query: VisualQuery;
  scope: ScopeStep[];
  engine: string;
  optionsFor(table: TableRef): Promise<RelationOption[]>;
  onChange(q: VisualQuery): void;
};

const same = (s: SelectItem, sc: ScopeStep, col: string) =>
  s.kind === "column" && s.ref.step === sc.step && s.ref.target === sc.target && s.ref.column === col;

export function ColumnsPanel({ query, scope, engine, optionsFor, onChange }: Props) {
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<{ step: string; opts: RelationOption[]; rel: string; fn: "count" | "sum" | "avg" | "min" | "max"; column: string; strategy: "derived" | "subquery"; alias: string } | null>(null);
  const q = search.trim().toLowerCase();
  const setSelect = (select: SelectItem[]) => onChange({ ...query, select });
  const patchItem = (id: string, p: Partial<SelectItem>) =>
    setSelect(query.select.map((s) => (s.id === id ? ({ ...s, ...p } as SelectItem) : s)));

  const toggle = (sc: ScopeStep, col: string, on: boolean) => {
    if (on) setSelect([...query.select, { id: newId("c"), kind: "column", ref: { step: sc.step, target: sc.target, column: col } }]);
    else setSelect(query.select.filter((s) => !same(s, sc, col)));
  };

  const openForm = async (step: string) => {
    const t = scope.find((s) => s.step === step)?.table;
    const opts = t ? await optionsFor(t) : [];
    setForm({ step, opts, rel: opts[0]?.key ?? "", fn: "count", column: "", strategy: engine === "clickhouse" ? "derived" : "derived", alias: "" });
  };
  const addAgg = () => {
    if (!form) return;
    const o = form.opts.find((x) => x.key === form.rel);
    if (!o) return;
    const base = o.label.split(" → ")[0];
    const alias = form.alias.trim() || (form.fn === "count" ? `${base}_count` : `${base}_${form.fn}_${form.column}`);
    setSelect([...query.select, {
      id: newId("c"), kind: "relationAggregate", parent: form.step, relation: o.ref, fn: form.fn,
      ...(form.fn !== "count" ? { column: form.column } : {}), strategy: form.strategy, alias,
      ...(o.morphTargets?.[0] ? { morphTarget: o.morphTargets[0].value } : {}),
    }]);
    setForm(null);
  };

  const morphSteps = query.steps.filter((s) => s.morphTarget === "*");
  const addLabel = (stepId: string) => {
    const perTarget: Record<string, string> = {};
    for (const sc of scope.filter((s) => s.step === stepId && s.target)) {
      perTarget[sc.target!] = (sc.columns[1] ?? sc.columns[0])?.name ?? "id";
    }
    setSelect([...query.select, { id: newId("c"), kind: "morphLabel", step: stepId, perTarget, alias: `${query.steps.find((s) => s.id === stepId)?.label ?? stepId}_label` }]);
  };

  return (
    <div data-testid="vqb-columns" className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Columns</h3>
        <Input aria-label="Search columns" data-testid="vqb-column-search" className="h-7 text-xs" placeholder="search…"
          value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <p className="text-xs text-muted-foreground">{query.select.length ? "" : "Nothing checked: selects root.*"}</p>
      <div className="min-h-0 flex-1 overflow-auto">
        {scope.map((sc) => (
          <fieldset key={`${sc.step}:${sc.target ?? ""}`} className="mb-2">
            <legend className="text-xs font-medium">{sc.label}</legend>
            {sc.columns.filter((c) => c.name.toLowerCase().includes(q)).map((c) => {
              const item = query.select.find((s) => same(s, sc, c.name));
              const id = `vqb-col-${sc.step}${sc.target ? `-${sc.target}` : ""}-${c.name}`;
              return (
                <div key={c.name} className="flex items-center gap-1.5 py-0.5 text-xs">
                  <input type="checkbox" id={id} data-testid={id} checked={!!item} className="size-3.5 accent-primary"
                    onChange={(e) => toggle(sc, c.name, e.target.checked)} />
                  <Label htmlFor={id} className="min-w-0 flex-1 truncate text-xs font-normal">{c.name}</Label>
                  {item && item.kind === "column" ? (
                    <>
                      <Input aria-label={`Alias for ${c.name}`} data-testid={`vqb-col-alias-${item.id}`} className="h-6 w-24 text-xs"
                        placeholder="alias" value={item.alias ?? ""} onChange={(e) => patchItem(item.id, { alias: e.target.value || undefined })} />
                      <NativeSelect aria-label={`Aggregate for ${c.name}`} data-testid={`vqb-col-agg-${item.id}`} className={sel}
                        value={item.agg ?? ""} onChange={(e) => patchItem(item.id, { agg: (e.target.value || undefined) as Agg | undefined })}>
                        <option value="">—</option>
                        {AGGS.map((a) => <option key={a} value={a}>{a}</option>)}
                      </NativeSelect>
                    </>
                  ) : null}
                </div>
              );
            })}
          </fieldset>
        ))}
        {query.select.filter((s) => s.kind === "relationAggregate" || s.kind === "morphLabel").map((s) => (
          <div key={s.id} className="flex items-center gap-2 py-0.5 text-xs">
            <span className="flex-1 truncate">{s.kind === "relationAggregate" ? `${s.fn}(${s.column ?? "*"}) → ${s.alias}` : `label → ${s.alias}`}</span>
            <Button size="xs" variant="ghost" aria-label={`Remove ${s.id}`} onClick={() => setSelect(query.select.filter((x) => x.id !== s.id))}>Remove</Button>
          </div>
        ))}
      </div>
      {form ? (
        <div data-testid="vqb-relagg-form" className="grid gap-1.5 rounded-md border border-border p-2 text-xs">
          <NativeSelect aria-label="From step" className={sel} value={form.step} onChange={(e) => void openForm(e.target.value)}>
            {scope.filter((s) => !s.target).map((s) => <option key={s.step} value={s.step}>{s.label}</option>)}
          </NativeSelect>
          <NativeSelect aria-label="Relation" className={sel} value={form.rel} onChange={(e) => setForm({ ...form, rel: e.target.value })}>
            {form.opts.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </NativeSelect>
          <div className="flex gap-1.5">
            <NativeSelect aria-label="Function" className={sel} value={form.fn} onChange={(e) => setForm({ ...form, fn: e.target.value as typeof form.fn })}>
              {["count", "sum", "avg", "min", "max"].map((f) => <option key={f}>{f}</option>)}
            </NativeSelect>
            {form.fn !== "count" ? <Input aria-label="Column" className="h-7 text-xs" placeholder="column" value={form.column} onChange={(e) => setForm({ ...form, column: e.target.value })} /> : null}
            <NativeSelect aria-label="Strategy" className={sel} value={form.strategy} onChange={(e) => setForm({ ...form, strategy: e.target.value as "derived" | "subquery" })}>
              <option value="derived">derived</option>
              <option value="subquery" disabled={engine === "clickhouse"}>subquery</option>
            </NativeSelect>
          </div>
          <Input aria-label="Alias" className="h-7 text-xs" placeholder="alias (optional)" value={form.alias} onChange={(e) => setForm({ ...form, alias: e.target.value })} />
          <div className="flex gap-1.5"><Button size="xs" onClick={addAgg} disabled={!form.rel || (form.fn !== "count" && !form.column)}>Add</Button><Button size="xs" variant="ghost" onClick={() => setForm(null)}>Cancel</Button></div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" variant="outline" data-testid="vqb-add-rel-agg" onClick={() => void openForm("root")}>+ Relation aggregate…</Button>
          {morphSteps.map((s) => (
            <Button key={s.id} size="xs" variant="outline" data-testid="vqb-add-morph-label" onClick={() => addLabel(s.id)}>+ Label across targets ({s.label ?? s.id})</Button>
          ))}
        </div>
      )}
    </div>
  );
}

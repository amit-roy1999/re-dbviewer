import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";
import { addStep, refKey, removeStep, type RelationStep, type TableRef, type VisualQuery } from "@/lib/vqb/model";
import type { RelationOption } from "@/lib/vqb/relations";
import { RelationPicker } from "./RelationPicker";
import type { ScopeStep } from "./scope";

const sel = "h-7 rounded-lg border border-input bg-transparent px-2 text-xs";

type Props = {
  query: VisualQuery;
  scope: ScopeStep[];
  /** step id -> reason the step no longer resolves against the schema */
  broken: Record<string, string>;
  optionsFor(table: TableRef): Promise<RelationOption[]>;
  onChange(q: VisualQuery): void;
  onAddRelation(from: TableRef): void;
};

/** Indented join tree: root table, then relation steps (nested), each with LEFT/INNER. */
export function JoinTree({ query, scope, broken, optionsFor, onChange, onAddRelation }: Props) {
  const [adding, setAdding] = useState<string | null>(null); // parent id
  const [options, setOptions] = useState<RelationOption[]>([]);
  const [picked, setPicked] = useState<RelationOption | null>(null);
  const tableOf = (id: string) => scope.find((s) => s.step === id)?.table;

  useEffect(() => {
    setPicked(null);
    const t = adding ? tableOf(adding) : null;
    if (!t) return;
    let off = false;
    optionsFor(t).then((o) => !off && setOptions(o)).catch(() => !off && setOptions([]));
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding]);

  const add = (parent: string, o: RelationOption, morphTarget?: string) => {
    const name = o.label.split(" → ")[0];
    const label = morphTarget && morphTarget !== "*" ? `${name}[${morphTarget}]` : name;
    onChange(addStep(query, {
      parent, relation: o.ref, join: "left", label,
      ...(o.morphTargets ? { morphTarget } : {}),
    }));
    setAdding(null);
  };

  const pick = (parent: string, o: RelationOption | "new") => {
    if (o === "new") {
      const t = tableOf(parent);
      setAdding(null);
      if (t) onAddRelation(t);
    } else if (o.morphTargets) setPicked(o);
    else add(parent, o);
  };

  const patch = (s: RelationStep, p: Partial<RelationStep>) =>
    onChange({ ...query, steps: query.steps.map((x) => (x.id === s.id ? { ...x, ...p } : x)) });

  const adder = (parent: string) => (
    <div className="ml-6 flex flex-wrap items-center gap-2 py-1">
      <RelationPicker options={options} value={picked?.key ?? null} testId="vqb-relation-picker" onChange={(o) => pick(parent, o)} />
      {picked?.morphTargets ? (
        <>
          <Label className="text-xs" htmlFor="vqb-morph-target">Target</Label>
          <NativeSelect id="vqb-morph-target" data-testid="vqb-morph-target" className={sel} defaultValue=""
            onChange={(e) => e.target.value && add(parent, picked, e.target.value)}>
            <option value="" disabled>Choose target…</option>
            {picked.morphTargets.map((m) => <option key={m.value} value={m.value}>{m.value}</option>)}
            <option value="*">All targets</option>
          </NativeSelect>
        </>
      ) : null}
      <Button size="xs" variant="ghost" onClick={() => setAdding(null)}>Cancel</Button>
    </div>
  );

  const addBtn = (parent: string) => (
    <Button size="xs" variant="ghost" data-testid={`vqb-add-join-${parent}`} aria-label={`Add join under ${parent}`}
      onClick={() => setAdding(adding === parent ? null : parent)}>
      <Plus className="size-3" /> Join
    </Button>
  );

  const node = (parent: string, depth: number): React.ReactNode =>
    query.steps.filter((s) => s.parent === parent).map((s) => {
      const bad = broken[s.id];
      const morphStar = s.morphTarget === "*";
      return (
        <div key={s.id} style={{ marginLeft: depth * 16 }}>
          <div data-testid={`vqb-step-${s.id}`} tabIndex={0}
            onKeyDown={(e) => { if (e.key === "Delete" && e.target === e.currentTarget) onChange(removeStep(query, s.id)); }}
            className="flex items-center gap-2 rounded-md px-1 py-0.5 text-xs hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
            <span className="text-muted-foreground">└</span>
            <span className="font-medium">{s.label ?? s.id}</span>
            <span className="text-muted-foreground">{scope.find((x) => x.step === s.id)?.table.name ?? ""}</span>
            {bad ? <span className="rounded bg-destructive/10 px-1 text-destructive" title={bad}>broken: {bad}</span> : null}
            <NativeSelect aria-label={`Join type for ${s.label ?? s.id}`} data-testid={`vqb-step-join-${s.id}`}
              className={sel} value={s.join} onChange={(e) => patch(s, { join: e.target.value as "left" | "inner" })}>
              <option value="left">LEFT</option>
              <option value="inner" disabled={morphStar}>INNER</option>
            </NativeSelect>
            {addBtn(s.id)}
            <IconTip label="Remove join">
              <Button size="icon-xs" variant="ghost" aria-label={`Remove ${s.label ?? s.id}`} data-testid={`vqb-step-remove-${s.id}`}
                onClick={() => onChange(removeStep(query, s.id))}><X className="size-3" /></Button>
            </IconTip>
          </div>
          {adding === s.id ? adder(s.id) : null}
          {node(s.id, depth + 1)}
        </div>
      );
    });

  const rootTable = scope[0]?.table ?? query.root;
  return (
    <div data-testid="vqb-join-tree" className="grid gap-0.5">
      <div data-testid="vqb-step-root" className="flex items-center gap-2 text-xs">
        <span className="font-medium">{refKey(rootTable)}</span><span className="text-muted-foreground">t0</span>
        {addBtn("root")}
      </div>
      {adding === "root" ? adder("root") : null}
      {node("root", 1)}
    </div>
  );
}

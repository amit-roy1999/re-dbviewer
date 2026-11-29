import { useEffect, useMemo, useState } from "react";
import { Info, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";
import type { ColumnInfo } from "@/types";
import {
  type ColRef, type CompareCondition, type Condition, type ConditionGroup, type CountOp,
  type HasCondition, type HasStrategy, type TableRef, type VisualQuery,
  newId, removeAt, updateAt, emptyGroup,
} from "@/lib/vqb/model";
import type { RelationOption } from "@/lib/vqb/relations";
import { strategyOptions, type GenContext } from "@/lib/vqb/sqlgen";
import type { ScopeStep } from "./scope";

export type { ScopeStep } from "./scope";

export type ConditionsPanelProps = {
  group: ConditionGroup;
  query: VisualQuery;
  scope: ScopeStep[];
  engine: string;
  ctx: GenContext;
  optionsFor(step: "root" | string): Promise<RelationOption[]>;
  columnsOf(t: TableRef): Promise<ColumnInfo[]>;
  onChange(g: ConditionGroup): void;
  onAddRelation(from: TableRef): void;
  /** Optional HAVING editor (shown only when `query.select` has aggregates). */
  having?: ConditionGroup;
  onHavingChange?(g: ConditionGroup): void;
};

const MAX_DEPTH = 6;
const NUM = /int|dec|num|float|double|real|money|serial/i;
const SEP = "\u001f";
const OPS: [CompareCondition["op"], string][] = [
  ["eq", "="], ["ne", "≠"], ["gt", ">"], ["gte", "≥"], ["lt", "<"], ["lte", "≤"],
  ["like", "LIKE"], ["not_like", "NOT LIKE"], ["in", "IN"], ["not_in", "NOT IN"],
  ["is_null", "IS NULL"], ["is_not_null", "IS NOT NULL"],
];
const COUNT_OPS: CountOp[] = [">=", ">", "=", "!=", "<=", "<"];
const STRATEGY_HELP: Record<HasStrategy, string> = {
  exists: "EXISTS (subquery): correlated, works anywhere.",
  in: "IN (subquery): key list from the related table.",
  join: "JOIN: top-level AND only; may duplicate rows.",
  derived: "Derived: LEFT JOIN of per-key counts; top-level only.",
};

type Mode = "has" | "not_has" | "count";
const modeOf = (c: HasCondition): Mode =>
  c.count.op === ">=" && c.count.n === 1 ? "has" : c.count.op === "=" && c.count.n === 0 ? "not_has" : "count";

const colKey = (r: ColRef) => [r.step, r.target ?? "", r.column].join(SEP);
const parseKey = (k: string): ColRef => {
  const [step, target, column] = k.split(SEP);
  return { step, ...(target ? { target } : {}), column };
};
const sameRel = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Env = Omit<ConditionsPanelProps, "group" | "onChange" | "having" | "onHavingChange"> & {
  selects?: { id: string; label: string }[];
};

function GroupEditor(p: {
  env: Env; group: ConditionGroup; root: ConditionGroup; path: string; depth: number;
  scope: ScopeStep[]; parent: "root" | string; onRoot(g: ConditionGroup): void; testId?: string; nestedIn?: boolean;
}) {
  const { env, group, root, path, depth, scope, parent, onRoot } = p;
  const patch = (id: string, fn: (c: Condition) => Condition) => onRoot(updateAt(root, id, fn));
  const add = (c: Condition) => patch(group.id, (g) => ({ ...(g as ConditionGroup), items: [...(g as ConditionGroup).items, c] }));
  const first = scope[0]?.columns[0];
  const addCompare = () => {
    if (env.selects) {
      if (!env.selects[0]) return;
      add({ id: newId("c"), kind: "compare", left: { select: env.selects[0].id }, op: "gte", value: "", valueType: "number" });
    } else if (scope[0] && first) {
      add({
        id: newId("c"), kind: "compare", left: { step: scope[0].step, ...(scope[0].target ? { target: scope[0].target } : {}), column: first.name },
        op: "eq", value: "", valueType: NUM.test(first.dataType) ? "number" : "string",
      });
    }
  };
  const addHas = async () => {
    const opts = await env.optionsFor(parent);
    const o = opts[0];
    if (!o) return env.onAddRelation(scope[0]?.table ?? env.query.root);
    add({
      id: newId("h"), kind: "has", parent, relation: o.ref, count: { op: ">=", n: 1 },
      strategy: env.ctx.engine === "clickhouse" ? "in" : "exists",
      ...(o.morphTargets?.[0] ? { morphTarget: o.morphTargets[0].value } : {}),
    });
  };
  const canNest = depth < MAX_DEPTH;
  return (
    <div className="space-y-1 rounded-md border border-border p-1.5" data-testid={p.testId ?? `vqb-cond-${group.id}`}>
      <div className="flex flex-wrap items-center gap-1">
        <NativeSelect
          aria-label="Group operator" data-testid={`vqb-group-op-${group.id}`} value={group.op}
          onChange={(e) => patch(group.id, (g) => ({ ...(g as ConditionGroup), op: e.target.value as "and" | "or" }))}
        >
          <option value="and">AND</option>
          <option value="or">OR</option>
        </NativeSelect>
        <label className="flex items-center gap-1 text-xs">
          <input
            type="checkbox" data-testid={`vqb-group-not-${group.id}`} checked={!!group.not}
            onChange={(e) => patch(group.id, (g) => ({ ...(g as ConditionGroup), not: e.target.checked }))}
          />
          NOT
        </label>
        <Button size="xs" variant="outline" data-testid={p.nestedIn ? `vqb-cond-add-${group.id}` : env.selects ? "vqb-having-add" : "vqb-cond-add"} onClick={addCompare}>
          <Plus className="size-3" /> Condition
        </Button>
        {!env.selects && (
          <Button size="xs" variant="outline" data-testid={p.nestedIn ? `vqb-cond-add-has-${group.id}` : "vqb-cond-add-has"} onClick={() => void addHas()}>
            <Plus className="size-3" /> Relation condition
          </Button>
        )}
        {canNest && (
          <Button
            size="xs" variant="outline" data-testid={p.nestedIn ? `vqb-cond-add-group-${group.id}` : "vqb-cond-add-group"}
            onClick={() => add(emptyGroup(newId("g")))}
          >
            <Plus className="size-3" /> Group
          </Button>
        )}
      </div>
      {group.items.map((c, i) => {
        const cp = `${path}.items[${i}]`;
        const remove = group.id !== c.id && (
          <IconTip label="Remove condition">
            <Button size="icon-xs" variant="ghost" aria-label="Remove condition" data-testid={`vqb-cond-remove-${c.id}`} onClick={() => onRoot(removeAt(root, c.id))}>
              <X className="size-3" />
            </Button>
          </IconTip>
        );
        if (c.kind === "group")
          return (
            <div key={c.id} className="flex items-start gap-1 pl-3">
              <div className="min-w-0 flex-1">
                <GroupEditor {...p} group={c} path={cp} depth={depth + 1} testId={undefined} nestedIn />
              </div>
              {remove}
            </div>
          );
        if (c.kind === "compare")
          return (
            <CompareRow key={c.id} c={c} scope={scope} selects={env.selects} onChange={(n) => patch(c.id, () => n)} remove={remove} />
          );
        return (
          <HasRow key={c.id} env={env} c={c} path={cp} depth={depth} remove={remove} root={root} onRoot={onRoot} />
        );
      })}
    </div>
  );
}

function CompareRow(p: {
  c: CompareCondition; scope: ScopeStep[]; selects?: { id: string; label: string }[];
  onChange(c: CompareCondition): void; remove: React.ReactNode;
}) {
  const { c } = p;
  const isSel = "select" in c.left;
  const list = c.op === "in" || c.op === "not_in";
  const noVal = c.op === "is_null" || c.op === "is_not_null";
  const set = (v: Partial<CompareCondition>) => p.onChange({ ...c, ...v });
  const chips = list ? (c.values ?? []) : [];
  return (
    <div className="flex flex-wrap items-center gap-1 pl-3" data-testid={`vqb-cond-${c.id}`}>
      {isSel ? (
        <NativeSelect aria-label="Aggregate" data-testid={`vqb-cmp-left-${c.id}`} value={(c.left as { select: string }).select}
          onChange={(e) => set({ left: { select: e.target.value } })}>
          {p.selects?.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </NativeSelect>
      ) : (
        <NativeSelect aria-label="Column" data-testid={`vqb-cmp-left-${c.id}`} value={colKey(c.left as ColRef)}
          onChange={(e) => {
            const ref = parseKey(e.target.value);
            const ci = p.scope.find((s) => s.step === ref.step && s.target === ref.target)?.columns.find((x) => x.name === ref.column);
            set({ left: ref, valueType: ci && NUM.test(ci.dataType) ? "number" : "string" });
          }}>
          {p.scope.map((s) => (
            <optgroup key={`${s.step}${s.target ?? ""}`} label={s.label}>
              {s.columns.map((col) => (
                <option key={col.name} value={colKey({ step: s.step, target: s.target, column: col.name })}>{col.name}</option>
              ))}
            </optgroup>
          ))}
        </NativeSelect>
      )}
      <NativeSelect aria-label="Operator" data-testid={`vqb-cmp-op-${c.id}`} value={c.op}
        onChange={(e) => set({ op: e.target.value as CompareCondition["op"] })}>
        {OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </NativeSelect>
      {!noVal && (
        <Input
          aria-label={list ? "Values (comma separated)" : "Value"} data-testid={`vqb-cmp-value-${c.id}`}
          className="h-8 w-40 text-xs" placeholder={list ? "a, b, c" : "value"}
          value={list ? (c.values ?? []).join(", ") : (c.value ?? "")}
          onChange={(e) =>
            list
              ? set({ values: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })
              : set({ value: e.target.value })
          }
        />
      )}
      {chips.map((v, i) => (
        <span key={i} className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{v}</span>
      ))}
      {p.remove}
    </div>
  );
}

function HasRow(p: {
  env: Env; c: HasCondition; path: string; depth: number; remove: React.ReactNode;
  root: ConditionGroup; onRoot(g: ConditionGroup): void;
}) {
  const { env, c, root, onRoot } = p;
  const [opts, setOpts] = useState<RelationOption[]>([]);
  const [cols, setCols] = useState<ColumnInfo[]>([]);
  const [open, setOpen] = useState(!!c.where?.items.length);
  useEffect(() => {
    let live = true;
    void env.optionsFor(c.parent).then((o) => live && setOpts(o));
    return () => { live = false; };
  }, [env, c.parent]);
  const opt = opts.find((o) => sameRel(o.ref, c.relation));
  const target: TableRef | null = c.morphTarget
    ? opt?.morphTargets?.find((m) => m.value === c.morphTarget)?.table ?? opt?.target ?? null
    : opt?.target ?? null;
  const tKey = target ? `${target.schema}.${target.name}` : "";
  useEffect(() => {
    let live = true;
    if (target) void env.columnsOf(target).then((x) => live && setCols(x));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tKey]);
  const set = (v: Partial<HasCondition>) => onRoot(updateAt(root, c.id, (x) => ({ ...(x as HasCondition), ...v })));
  const mode = modeOf(c);
  const strategies = useMemo(
    () => strategyOptions(env.query, p.path, env.ctx),
    [env.query, p.path, env.ctx],
  );
  const nestedScope: ScopeStep[] = target
    ? [{ step: c.id, label: opt?.label ?? target.name, table: target, columns: cols }]
    : [];
  const k = c.where?.items.length ?? 0;
  const cur = strategies.find((s) => s.strategy === c.strategy);
  return (
    <div className="space-y-1 pl-3" data-testid={`vqb-cond-${c.id}`}>
      <div className="flex flex-wrap items-center gap-1">
        <NativeSelect aria-label="Relation condition mode" data-testid={`vqb-has-mode-${c.id}`} value={mode}
          onChange={(e) => {
            const m = e.target.value as Mode;
            set({ count: m === "has" ? { op: ">=", n: 1 } : m === "not_has" ? { op: "=", n: 0 } : { op: ">=", n: 2 } });
          }}>
          <option value="has">has</option>
          <option value="not_has">doesn't have</option>
          <option value="count">count</option>
        </NativeSelect>
        <NativeSelect aria-label="Relation" data-testid={`vqb-has-relation-${c.id}`} value={opt?.key ?? ""}
          onChange={(e) => {
            const o = opts.find((x) => x.key === e.target.value);
            if (o) set({ relation: o.ref, morphTarget: o.morphTargets?.[0]?.value, where: undefined });
          }}>
          {!opt && <option value="">(select relation)</option>}
          {opts.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </NativeSelect>
        {opt?.morphTargets && (
          <NativeSelect aria-label="Polymorphic target" data-testid={`vqb-has-morph-${c.id}`} value={c.morphTarget ?? ""}
            onChange={(e) => set({ morphTarget: e.target.value })}>
            {opt.morphTargets.map((m) => <option key={m.value} value={m.value}>{m.value}</option>)}
          </NativeSelect>
        )}
        {mode === "count" && (
          <>
            <NativeSelect aria-label="Count operator" data-testid={`vqb-has-op-${c.id}`} value={c.count.op}
              onChange={(e) => set({ count: { ...c.count, op: e.target.value as CountOp } })}>
              {COUNT_OPS.map((o) => <option key={o} value={o}>{o === ">=" ? "≥" : o === "<=" ? "≤" : o === "!=" ? "≠" : o}</option>)}
            </NativeSelect>
            <Input
              aria-label="Count" data-testid={`vqb-has-n-${c.id}`} type="number" min={0} className="h-8 w-20 text-xs"
              value={c.count.n}
              onChange={(e) => set({ count: { ...c.count, n: Math.max(0, Math.floor(Number(e.target.value) || 0)) } })}
            />
          </>
        )}
        <Button size="xs" variant="ghost" data-testid={`vqb-has-where-toggle-${c.id}`} aria-expanded={open} onClick={() => {
          if (!open && !c.where) set({ where: emptyGroup(`${c.id}-w`) });
          setOpen(!open);
        }}>
          where ({k})
        </Button>
        <NativeSelect aria-label="Strategy" data-testid={`vqb-has-strategy-${c.id}`} value={c.strategy}
          title={cur && !cur.enabled ? cur.reason : undefined}
          onChange={(e) => set({ strategy: e.target.value as HasStrategy })}>
          {strategies.map((s) => (
            <option key={s.strategy} value={s.strategy} disabled={!s.enabled} title={s.reason}>
              {s.strategy.toUpperCase()}{!s.enabled && s.reason ? ` (${s.reason})` : ""}
            </option>
          ))}
        </NativeSelect>
        <IconTip label={STRATEGY_HELP[c.strategy]}>
          <span tabIndex={0} aria-label={STRATEGY_HELP[c.strategy]} className="text-muted-foreground"><Info className="size-3.5" /></span>
        </IconTip>
        {p.remove}
      </div>
      {cur && !cur.enabled && cur.reason && (
        <p className="text-xs text-destructive" data-testid={`vqb-has-strategy-reason-${c.id}`}>{cur.reason}</p>
      )}
      {open && c.where && (
        <GroupEditor
          env={env} group={c.where} root={root} path={`${p.path}.where`} depth={p.depth + 1}
          scope={nestedScope} parent={c.id} nestedIn testId={`vqb-has-where-${c.id}`}
          onRoot={onRoot}
        />
      )}
    </div>
  );
}

export function ConditionsPanel(p: ConditionsPanelProps) {
  const { group, onChange, having, onHavingChange, query } = p;
  const selects = useMemo(
    () => query.select
      .filter((s) => s.kind === "relationAggregate" || (s.kind === "column" && s.agg))
      .map((s) => ({ id: s.id, label: s.kind === "relationAggregate" ? s.alias : (s.kind === "column" ? (s.alias ?? `${s.agg}(${s.ref.column})`) : s.id) })),
    [query.select],
  );
  const env: Env = { ...p };
  return (
    <div className="space-y-1.5" data-testid="vqb-conditions">
      <div className="text-xs font-medium text-muted-foreground">WHERE</div>
      <GroupEditor env={env} group={group} root={group} path="where" depth={0} scope={p.scope} parent="root" onRoot={onChange} testId="vqb-cond-root" />
      {having && onHavingChange && selects.length > 0 && (
        <div className="space-y-1" data-testid="vqb-having">
          <div className="text-xs font-medium text-muted-foreground">HAVING</div>
          <GroupEditor env={{ ...env, selects }} group={having} root={having} path="having" depth={0} scope={[]} parent="root" onRoot={onHavingChange} testId="vqb-having-root" />
        </div>
      )}
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { addStep, refKey, removeStep, type TableRef, type VisualQuery } from "@/lib/vqb/model";
import type { RelationOption } from "@/lib/vqb/relations";
import { edgePath, layoutGraph, type GNode } from "@/lib/vqb/graphLayout";
import type { ScopeStep } from "./scope";

type Props = {
  query: VisualQuery;
  scope: ScopeStep[];
  broken: Record<string, string>;
  optionsFor(table: TableRef): Promise<RelationOption[]>;
  onChange(q: VisualQuery): void;
  /** identity changes when custom relations change → refetch suggestions */
  relations?: unknown;
};

const act = (fn: () => void) => ({
  role: "button" as const,
  tabIndex: 0,
  onClick: (e: React.MouseEvent) => { e.stopPropagation(); fn(); },
  onKeyDown: (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); fn(); }
  },
});

/** Table-box graph of the query: root + joined tables, dashed boxes are relations you can click to include. */
export function JoinGraph({ query, scope, broken, optionsFor, onChange, relations }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(["root"]));
  const [opts, setOpts] = useState<Record<string, RelationOption[]>>({});
  const tableOf = (id: string) => scope.find((s) => s.step === id)?.table;
  const expandedKey = [...expanded].join("|");

  useEffect(() => setOpts({}), [optionsFor, relations]); // relations changed → refetch

  useEffect(() => {
    let off = false;
    for (const id of expanded) {
      const t = tableOf(id);
      if (!t || opts[refKey(t)]) continue;
      optionsFor(t).then((o) => !off && setOpts((p) => ({ ...p, [refKey(t)]: o }))).catch(() => {});
    }
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedKey, scope, opts]);

  const ghosts = useMemo(() => {
    const out: { parent: string; key: string; label: string; table: string; virtual: boolean }[] = [];
    for (const id of expanded) {
      const t = tableOf(id);
      if (!t) continue;
      const used = new Set(query.steps.filter((s) => s.parent === id).map((s) => JSON.stringify(s.relation)));
      for (const o of opts[refKey(t)] ?? []) {
        if (used.has(JSON.stringify(o.ref))) continue;
        out.push({ parent: id, key: o.key, label: o.label.split(" → ")[0], table: o.target ? refKey(o.target) : `${o.morphTargets?.length ?? 0} targets`, virtual: o.badge === "virtual" });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedKey, opts, query.steps, scope]);

  const g = useMemo(() => layoutGraph({ scope, steps: query.steps, ghosts, broken }), [scope, query.steps, ghosts, broken]);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));

  const include = (n: GNode) => {
    const o = (opts[refKey(tableOf(n.parent!) ?? query.root)] ?? []).find((x) => x.key === n.ghost?.key);
    if (!o) return;
    onChange(addStep(query, { parent: n.parent!, relation: o.ref, join: "left", label: n.label, ...(o.morphTargets ? { morphTarget: "*" } : {}) }));
  };
  const toggleExpand = (id: string) =>
    setExpanded((p) => { const s = new Set(p); if (!s.delete(id)) s.add(id); return s; });
  const toggleJoin = (stepId: string) =>
    onChange({ ...query, steps: query.steps.map((s) => s.id !== stepId ? s : { ...s, join: s.join === "left" ? "inner" : "left" }) });

  return (
    <div data-testid="vqb-graph" className="min-h-48 max-h-96 overflow-auto rounded-md border border-border bg-muted/20">
      <svg width={g.w} height={g.h} className="block" role="group" aria-label="Query tables and relations">
        {g.edges.map((e) => {
          const a = byId.get(e.from), b = byId.get(e.to);
          if (!a || !b) return null;
          const step = e.stepId ? query.steps.find((s) => s.id === e.stepId) : undefined;
          const mx = (a.x + a.w + b.x) / 2, my = (a.y + b.y) / 2 + 13;
          return (
            <g key={e.id} data-testid={`vqb-edge-${e.id}`} data-dashed={e.dashed ? "1" : "0"}>
              <path d={edgePath(a, b)} fill="none" strokeWidth={1.5} strokeDasharray={e.dashed ? "5 4" : undefined}
                className={b.kind === "ghost" ? "stroke-border" : "stroke-primary"} />
              {step ? (
                <g {...act(() => step.morphTarget !== "*" && toggleJoin(step.id))} aria-label={`Join type ${step.join}; toggle`} className="cursor-pointer">
                  <rect x={mx - 22} y={my - 9} width={44} height={16} rx={4} className="fill-card stroke-border" />
                  <text x={mx} y={my + 3} textAnchor="middle" className="fill-foreground font-mono text-xs">{step.join === "left" ? "LEFT" : "INNER"}</text>
                </g>
              ) : null}
            </g>
          );
        })}
        {g.nodes.map((n) => (
          <g key={n.id} transform={`translate(${n.x},${n.y})`} data-testid={`vqb-node-${n.id}`} data-kind={n.kind}
            {...(n.kind === "ghost" ? act(() => include(n)) : {})}
            aria-label={n.kind === "ghost" ? `Include ${n.label} (${n.sub})` : `${n.label} table`}
            onKeyDownCapture={(ev) => { if (ev.key === "Delete" && n.kind === "step" && ev.target === ev.currentTarget) onChange(removeStep(query, n.id)); }}
            tabIndex={n.kind === "step" ? 0 : undefined}
            className={n.kind === "ghost" ? "cursor-pointer outline-none focus-visible:[&>rect]:stroke-ring" : "outline-none"}>
            <rect width={n.w} height={n.h} rx={6} strokeDasharray={n.kind === "ghost" ? "5 4" : undefined}
              className={n.broken ? "fill-destructive/10 stroke-destructive"
                : n.kind === "ghost" ? "fill-card/60 stroke-border hover:stroke-primary"
                : n.kind === "root" ? "fill-primary/10 stroke-primary stroke-2" : "fill-card stroke-primary"} />
            <title>{n.broken ?? (n.kind === "ghost" ? "Click to include" : n.label)}</title>
            <text x={8} y={17} className="fill-foreground font-mono text-xs font-semibold">{n.label}</text>
            <text x={n.w - (n.kind === "step" ? 44 : 8)} y={17} textAnchor="end" className="fill-muted-foreground font-mono text-xs">{n.kind === "ghost" ? `+ ${n.sub}` : n.sub}</text>
            {n.columns.map((c, i) => (
              <text key={c.name} x={8} y={HEAD_Y + i * 15} className="fill-muted-foreground font-mono text-xs">{c.isPk ? "● " : "  "}{c.name}</text>
            ))}
            {n.more > 0 ? <text x={8} y={HEAD_Y + n.columns.length * 15} className="fill-muted-foreground font-mono text-xs">+{n.more} more</text> : null}
            {n.kind !== "ghost" ? (
              <g {...act(() => toggleExpand(n.id))} aria-label={`${expanded.has(n.id) ? "Hide" : "Show"} relations of ${n.label}`}
                data-testid={`vqb-expand-${n.id}`} transform={`translate(${n.w - 22},${n.h - 20})`} className="cursor-pointer">
                <rect width={16} height={16} rx={4} className="fill-card stroke-border" />
                <text x={8} y={12} textAnchor="middle" className="fill-foreground font-mono text-xs">{expanded.has(n.id) ? "−" : "+"}</text>
              </g>
            ) : null}
            {n.kind === "step" ? (
              <g {...act(() => onChange(removeStep(query, n.id)))} aria-label={`Remove ${n.label}`} data-testid={`vqb-node-remove-${n.id}`}
                transform={`translate(${n.w - 24},5)`} className="cursor-pointer">
                <rect width={16} height={16} rx={4} className="fill-card stroke-border" />
                <text x={8} y={12} textAnchor="middle" className="fill-foreground font-mono text-xs">×</text>
              </g>
            ) : null}
          </g>
        ))}
      </svg>
    </div>
  );
}
const HEAD_Y = 38;

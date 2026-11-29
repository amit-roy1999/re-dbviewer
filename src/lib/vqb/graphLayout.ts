import type { ColumnInfo } from "@/types";
import type { RelationStep } from "./model";

export const NODE_W = 190;
export const COL_GAP = 90;
export const ROW_GAP = 14;
const HEAD = 26;
const LINE = 15;
const MAX_COLS = 6;

export type GhostIn = { parent: string; key: string; label: string; table: string; virtual: boolean };
export type GNode = {
  id: string; kind: "root" | "step" | "ghost"; parent: string | null;
  label: string; sub: string; x: number; y: number; w: number; h: number;
  columns: ColumnInfo[]; more: number; dashed: boolean; broken?: string; ghost?: GhostIn;
};
export type GEdge = { id: string; from: string; to: string; label: string; join?: "left" | "inner"; dashed: boolean; stepId?: string };
export type GraphInput = {
  scope: { step: string; label: string; table: { name: string }; columns: ColumnInfo[] }[];
  steps: RelationStep[];
  ghosts: GhostIn[];
  broken: Record<string, string>;
};

/** Columns by depth (root → children), rows stacked in DFS order. Pure, so it is unit-testable. */
export function layoutGraph(inp: GraphInput): { nodes: GNode[]; edges: GEdge[]; w: number; h: number } {
  const nodes: GNode[] = [];
  const edges: GEdge[] = [];
  const nextY: number[] = [];
  const place = (n: Omit<GNode, "x" | "y" | "h" | "more"> & { columns: ColumnInfo[] }, depth: number) => {
    const shown = n.columns.slice(0, MAX_COLS);
    const h = HEAD + (shown.length ? shown.length * LINE + 8 : 4);
    const y = nextY[depth] ?? 8;
    nextY[depth] = y + h + ROW_GAP;
    const node: GNode = { ...n, columns: shown, more: n.columns.length - shown.length, x: 8 + depth * (NODE_W + COL_GAP), y, h };
    nodes.push(node);
    return node;
  };
  const visit = (id: string, depth: number) => {
    for (const s of inp.steps.filter((x) => x.parent === id)) {
      const sc = inp.scope.find((x) => x.step === s.id);
      place({ id: s.id, kind: "step", parent: id, label: s.label ?? s.id, sub: sc?.table.name ?? "", w: NODE_W,
        columns: sc?.columns ?? [], dashed: s.relation.source === "virtual", broken: inp.broken[s.id] }, depth);
      edges.push({ id: s.id, from: id, to: s.id, label: s.label ?? "", join: s.join, dashed: s.relation.source === "virtual", stepId: s.id });
      visit(s.id, depth + 1);
    }
    for (const g of inp.ghosts.filter((x) => x.parent === id)) {
      const gid = `ghost:${id}:${g.key}`;
      place({ id: gid, kind: "ghost", parent: id, label: g.label, sub: g.table, w: NODE_W, columns: [], dashed: true, ghost: g }, depth);
      edges.push({ id: gid, from: id, to: gid, label: "", dashed: true });
    }
  };
  const root = inp.scope.find((x) => x.step === "root");
  place({ id: "root", kind: "root", parent: null, label: root?.table.name ?? "", sub: "root", w: NODE_W,
    columns: root?.columns ?? [], dashed: false }, 0);
  visit("root", 1);
  const w = Math.max(...nodes.map((n) => n.x + n.w)) + 8;
  const h = Math.max(...nodes.map((n) => n.y + n.h)) + 8;
  return { nodes, edges, w, h };
}

export function edgePath(a: GNode, b: GNode): string {
  const x1 = a.x + a.w, y1 = a.y + HEAD / 2, x2 = b.x, y2 = b.y + HEAD / 2;
  const dx = Math.max(24, (x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

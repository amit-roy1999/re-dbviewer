import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Folder, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { redisApi } from "@/lib/redisApi";
import { addKeys, flattenVisible, newNode, type KeyTreeNode } from "@/lib/redisKeyTree";

export type RedisKeyTreeProps = {
  api: ReturnType<typeof redisApi>;
  pattern: string;
  delimiter: string;
  selected: string | null;
  onSelect: (key: string) => void;
  reloadToken: number;
};

const escapeGlob = (s: string) => s.replace(/[*?[\]\\]/g, "\\$&");

export default function RedisKeyTree({ api, pattern, delimiter, selected, onSelect, reloadToken }: RedisKeyTreeProps) {
  const root = useRef<KeyTreeNode>(newNode());
  const cursors = useRef(new Map<string, string>()); // folder path ("" = root) -> next SCAN cursor
  const gen = useRef(0);
  const [, bump] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (path: string, cursor: string) => {
      const g = gen.current;
      setLoading((s) => new Set(s).add(path));
      try {
        const match = path ? `${escapeGlob(path + delimiter)}*` : pattern || "*";
        const page = await api.scan(cursor, match, 1000, true);
        if (g !== gen.current) return;
        addKeys(root.current, page.keys, delimiter, path);
        cursors.current.set(path, page.cursor);
        setError(null);
      } catch (e) {
        if (g === gen.current) setError(String(e));
      } finally {
        if (g === gen.current) {
          setLoading((s) => {
            const n = new Set(s);
            n.delete(path);
            return n;
          });
          bump((n) => n + 1);
        }
      }
    },
    [api, pattern, delimiter],
  );

  useEffect(() => {
    gen.current++;
    root.current = newNode();
    cursors.current = new Map();
    setExpanded(new Set());
    setLoading(new Set());
    void load("", "0");
  }, [load, reloadToken]);

  const rows = useMemo(
    () => flattenVisible(root.current, expanded, delimiter),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [expanded, delimiter, loading],
  );

  const toggle = (node: KeyTreeNode) => {
    const open = expanded.has(node.path);
    setExpanded((s) => {
      const n = new Set(s);
      if (open) n.delete(node.path);
      else n.add(node.path);
      return n;
    });
    if (!open && !cursors.current.has(node.path)) void load(node.path, "0");
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-idx]");
    if (!el) return;
    const i = Number(el.dataset.idx);
    const row = rows[i];
    const focus = (j: number) => treeRef.current?.querySelector<HTMLElement>(`[data-idx="${j}"]`)?.focus();
    if (e.key === "ArrowDown") focus(Math.min(i + 1, rows.length - 1));
    else if (e.key === "ArrowUp") focus(Math.max(i - 1, 0));
    else if (e.key === "Home") focus(0);
    else if (e.key === "End") focus(rows.length - 1);
    else if (e.key === "ArrowRight" && row.type === "folder" && !row.expanded) toggle(row.node);
    else if (e.key === "ArrowRight" && row.type === "folder") focus(i + 1);
    else if (e.key === "ArrowLeft" && row.type === "folder" && row.expanded) toggle(row.node);
    else if (e.key === "ArrowLeft" && row.depth > 0) {
      for (let j = i - 1; j >= 0; j--) if (rows[j].type === "folder" && rows[j].depth < row.depth) return focus(j);
    } else if (e.key === "Enter" || e.key === " ") {
      if (row.type === "folder") toggle(row.node);
      else onSelect(row.key);
    } else return;
    e.preventDefault();
  };

  const more = (path: string, depth: number) => {
    const c = cursors.current.get(path);
    if (!c || c === "0") return null;
    return (
      <li role="none" key={`more:${path}`} style={{ paddingLeft: depth * 12 + 8 }}>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 text-xs"
          disabled={loading.has(path)}
          onClick={() => void load(path, c)}
        >
          {loading.has(path) ? "Loading…" : path ? `More in ${path}` : "More"}
        </Button>
      </li>
    );
  };

  const items: React.ReactNode[] = [];
  // "More" rows follow the last visible row of their folder; rendered after the folder's subtree.
  const pending: { path: string; depth: number }[] = [];
  const flushTo = (depth: number) => {
    while (pending.length && pending[pending.length - 1].depth >= depth) {
      const p = pending.pop()!;
      items.push(more(p.path, p.depth));
    }
  };
  rows.forEach((r, i) => {
    flushTo(r.depth + 1);
    if (r.type === "folder") {
      const n = r.node;
      items.push(
        <li
          key={`f:${n.path}`}
          role="treeitem"
          aria-expanded={r.expanded}
          aria-level={r.depth + 1}
          data-idx={i}
          tabIndex={i === 0 ? 0 : -1}
          onClick={() => toggle(n)}
          style={{ paddingLeft: r.depth * 12 + 8 }}
          className="flex h-6 cursor-pointer items-center gap-1 text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {r.expanded ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          <Folder className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{n.name}</span>
          <span className="ml-auto pr-2 text-muted-foreground tabular-nums">
            {n.seen}
            {n.complete || cursors.current.get(n.path) === "0" ? "" : "+"}
          </span>
        </li>,
      );
      if (r.expanded) pending.push({ path: n.path, depth: r.depth + 1 });
    } else {
      items.push(
        <li
          key={`k:${r.key}`}
          role="treeitem"
          aria-level={r.depth + 1}
          aria-selected={selected === r.key}
          data-idx={i}
          tabIndex={-1}
          onClick={() => onSelect(r.key)}
          style={{ paddingLeft: r.depth * 12 + 8 + 18 }}
          className={`flex h-6 cursor-pointer items-center gap-1 text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
            selected === r.key ? "bg-accent text-accent-foreground" : ""
          }`}
        >
          <KeyRound className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-mono">{r.name}</span>
        </li>,
      );
    }
  });
  flushTo(0);
  items.push(more("", 0));

  return (
    <div ref={treeRef} className="min-h-0 flex-1 overflow-auto" onKeyDown={onKeyDown}>
      {error && (
        <p role="alert" className="px-2 py-1 text-xs text-destructive">
          {error}
        </p>
      )}
      <ul role="tree" aria-label="Redis keys">
        {items}
      </ul>
      {!rows.length && !loading.size && !error && <p className="px-2 py-1 text-xs text-muted-foreground">No keys</p>}
    </div>
  );
}

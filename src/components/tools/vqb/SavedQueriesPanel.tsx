import { useState } from "react";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import { Copy, Download, Pencil, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IconTip } from "@/components/ui/tooltip";
import { notify } from "@/lib/notify";
import type { SavedQuery } from "@/lib/vqb/model";

export type SavedQueriesPanelProps = {
  items: SavedQuery[];
  activeId: string | null;
  dirty: boolean;
  onOpen(id: string): void;
  onRename(id: string, name: string): Promise<void>;
  onDuplicate(id: string): void;
  onDelete(id: string): void;
  onExport(id: string | "all"): void;
  onImport(): void;
};

export function relativeTime(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

async function confirmDelete(name: string): Promise<boolean> {
  const msg = `Delete saved query "${name}"? This cannot be undone.`;
  try {
    return await confirmNative(msg, { title: "Delete saved query", kind: "warning" });
  } catch {
    return window.confirm(msg);
  }
}

export function SavedQueriesPanel(p: SavedQueriesPanelProps) {
  const [search, setSearch] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const q = search.trim().toLowerCase();
  const shown = p.items.filter((i) => i.name.toLowerCase().includes(q));

  const commit = async (item: SavedQuery) => {
    const name = draft.trim();
    setRenaming(null);
    if (!name || name === item.name) return;
    try {
      await p.onRename(item.id, name);
    } catch (e) {
      notify.error(String(e));
    }
  };

  const act = (id: string, label: string, icon: React.ReactNode, fn: () => void) => (
    <IconTip label={label}>
      <Button size="icon-xs" variant="ghost" aria-label={label} data-testid={id} onClick={fn}>
        {icon}
      </Button>
    </IconTip>
  );

  return (
    <div data-testid="vqb-saved-panel" className="flex h-full w-[220px] flex-col gap-2 border-r border-border p-2">
      <div className="flex items-center gap-1">
        <Input
          aria-label="Search saved queries"
          placeholder="Search…"
          data-testid="vqb-saved-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <IconTip label="Import queries from JSON">
          <Button size="icon-sm" variant="ghost" aria-label="Import queries" data-testid="vqb-import" onClick={p.onImport}>
            <Upload />
          </Button>
        </IconTip>
        <IconTip label="Export all queries">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Export all queries"
            data-testid="vqb-export-all"
            disabled={p.items.length === 0}
            onClick={() => p.onExport("all")}
          >
            <Download />
          </Button>
        </IconTip>
      </div>
      <ul className="flex-1 space-y-0.5 overflow-auto" aria-label="Saved queries">
        {shown.length === 0 && <li className="px-1 text-xs text-muted-foreground">No saved queries</li>}
        {shown.map((i) => {
          const active = i.id === p.activeId;
          return (
            <li
              key={i.id}
              data-testid={`vqb-saved-item-${i.id}`}
              data-active={active || undefined}
              className={`group rounded-md px-1.5 py-1 ${active ? "bg-muted" : "hover:bg-muted/50"}`}
            >
              {renaming === i.id ? (
                <Input
                  autoFocus
                  aria-label={`Rename ${i.name}`}
                  data-testid={`vqb-saved-rename-input-${i.id}`}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => setRenaming(null)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void commit(i);
                    else if (e.key === "Escape") setRenaming(null);
                  }}
                />
              ) : (
                <>
                  <button
                    type="button"
                    className="block w-full truncate rounded-sm text-left text-sm focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => p.onOpen(i.id)}
                  >
                    {i.name}
                    {active && p.dirty && (
                      <span aria-label="unsaved changes" className="ml-1 text-primary">
                        ●
                      </span>
                    )}
                  </button>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">{relativeTime(i.updatedAt)}</span>
                    <span className="flex opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                      {act(`vqb-saved-rename-${i.id}`, "Rename", <Pencil />, () => {
                        setDraft(i.name);
                        setRenaming(i.id);
                      })}
                      {act(`vqb-saved-duplicate-${i.id}`, "Duplicate", <Copy />, () => p.onDuplicate(i.id))}
                      {act(`vqb-saved-export-${i.id}`, "Export", <Download />, () => p.onExport(i.id))}
                      {act(`vqb-saved-delete-${i.id}`, "Delete", <Trash2 />, async () => {
                        if (await confirmDelete(i.name)) p.onDelete(i.id);
                      })}
                    </span>
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

import { Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IconTip } from "@/components/ui/tooltip";
import { refKey, type VirtualRelation } from "@/lib/vqb/model";
import { relativeTime } from "./SavedQueriesPanel";

export type RelationsManagerProps = {
  open: boolean;
  relations: VirtualRelation[];
  usedBy: Record<string, number>;
  onNew(): void;
  onEdit(r: VirtualRelation): void;
  onDuplicate(r: VirtualRelation): void;
  onDelete(r: VirtualRelation): void;
  onClose(): void;
};

const target = (r: VirtualRelation) =>
  r.kind === "polymorphic-owner"
    ? `${r.morph?.targets?.length ?? 0} targets`
    : r.to ? refKey(r.to) : "?";

export function RelationsManager(p: RelationsManagerProps) {
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-3xl" data-testid="vqb-relations-manager">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <DialogTitle>Custom relations</DialogTitle>
            <Button size="sm" onClick={p.onNew} data-testid="vqb-rel-new"><Plus />New relation</Button>
          </div>
          <DialogDescription>Virtual relations for this connection. No foreign key needed.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-auto">
          {p.relations.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">No custom relations yet.</p>}
          <ul className="divide-y divide-border">
            {p.relations.map((r) => (
              <li key={r.id} data-testid={`vqb-rel-row-${r.id}`} className="flex items-center gap-2 py-2 text-xs">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{r.name}</span>{" "}
                  <Badge variant="secondary">{r.kind}</Badge>
                  <span className="ml-2 font-mono text-muted-foreground">{refKey(r.from)} → {target(r)}</span>
                </span>
                <span className="text-muted-foreground">used by {p.usedBy[r.id] ?? 0}</span>
                <span className="text-muted-foreground">{(r as { updatedAt?: number }).updatedAt ? relativeTime((r as { updatedAt?: number }).updatedAt!) : ""}</span>
                <IconTip label="Edit"><Button variant="ghost" size="icon-sm" aria-label={`Edit ${r.name}`} data-testid={`vqb-rel-edit-${r.id}`} onClick={() => p.onEdit(r)}><Pencil /></Button></IconTip>
                <IconTip label="Duplicate"><Button variant="ghost" size="icon-sm" aria-label={`Duplicate ${r.name}`} data-testid={`vqb-rel-duplicate-${r.id}`} onClick={() => p.onDuplicate(r)}><Copy /></Button></IconTip>
                <IconTip label="Delete"><Button variant="ghost" size="icon-sm" aria-label={`Delete ${r.name}`} data-testid={`vqb-rel-delete-${r.id}`} onClick={() => p.onDelete(r)}><Trash2 /></Button></IconTip>
              </li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}

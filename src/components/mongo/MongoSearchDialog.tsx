import { useState } from "react";
import { Loader2, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { MongoApi, MongoSearchHit } from "@/lib/mongoApi";
import { toShellInline } from "@/lib/mongoShell";

export function MongoSearchDialog({
  open,
  onClose,
  api,
  db,
  onOpen,
}: {
  open: boolean;
  onClose: () => void;
  api: MongoApi;
  db: string;
  /** Opens the collection filtered to the matching `_id`s. */
  onOpen: (db: string, coll: string, filter: string) => void;
}) {
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<MongoSearchHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    if (!term.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      setHits(await api.search(db, term.trim()));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl" data-testid="mongo-search">
        <DialogHeader>
          <DialogTitle>Search data · {db}</DialogTitle>
          <DialogDescription>
            Case-insensitive match over string fields in up to 20 collections, 5 documents each.
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input autoFocus value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void run()} placeholder="text to find" />
          <Button onClick={() => void run()} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null} Search
          </Button>
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        <div className="max-h-[50vh] space-y-2 overflow-auto text-xs">
          {hits?.length === 0 ? <p className="text-muted-foreground">No matches.</p> : null}
          {hits?.map((h) => (
            <div key={h.coll} className="rounded-md border border-border">
              <button
                type="button"
                className="flex w-full items-center gap-1.5 border-b border-border px-2 py-1 text-left font-medium hover:bg-muted"
                onClick={() => {
                  const ids = h.docs.map((d) => d._id);
                  onOpen(h.db, h.coll, toShellInline({ _id: { $in: ids } }));
                  onClose();
                }}
              >
                <Table2 className="size-3.5" /> {h.coll}
                <span className="ml-auto text-muted-foreground">{h.docs.length} match(es)</span>
              </button>
              {h.docs.map((d, i) => (
                <div key={i} className="truncate px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                  {toShellInline(d)}
                </div>
              ))}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

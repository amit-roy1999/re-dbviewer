import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MongoCodeEditor } from "@/components/mongo/MongoCodeEditor";
import { parseMongoLiteral, toShellText } from "@/lib/mongoShell";

export type DocEditRequest = {
  mode: "insert" | "edit" | "clone";
  coll: string;
  doc: Record<string, unknown>;
};

type Props = {
  request: DocEditRequest | null;
  onClose: () => void;
  /** Inserts accept one document or an array; edits get exactly one document. */
  onSave: (mode: DocEditRequest["mode"], docs: Record<string, unknown>[]) => Promise<void>;
};

const TITLES = { insert: "Insert document", edit: "Edit document", clone: "Clone document" };

export function MongoDocEditor({ request, onClose, onSave }: Props) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (request) {
      setText(toShellText(request.doc));
      setError("");
    }
  }, [request]);

  async function save() {
    if (!request) return;
    let parsed: unknown;
    try {
      parsed = parseMongoLiteral(text);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    const docs = Array.isArray(parsed) && request.mode !== "edit" ? parsed : [parsed];
    if (docs.some((d) => !d || typeof d !== "object" || Array.isArray(d))) {
      setError("Each document must be an object like { field: value }");
      return;
    }
    if (request.mode === "edit" && !("_id" in (docs[0] as object))) {
      setError("Edited document must keep its _id");
      return;
    }
    setBusy(true);
    try {
      await onSave(request.mode, docs as Record<string, unknown>[]);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={request != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl" data-testid="mongo-doc-editor">
        <DialogHeader>
          <DialogTitle>
            {request ? TITLES[request.mode] : ""} · {request?.coll}
          </DialogTitle>
          <DialogDescription>
            mongosh syntax: ObjectId("…"), ISODate("…"), NumberDecimal("…"), unquoted keys.
            {request?.mode === "insert" ? " Paste an array to insert many." : ""} Ctrl+Enter saves.
          </DialogDescription>
        </DialogHeader>
        <MongoCodeEditor
          value={text}
          onChange={setText}
          onRun={() => void save()}
          className="h-[50vh]"
          testId="mongo-doc-editor-text"
          ariaLabel="Document"
        />
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => void save()} data-testid="mongo-doc-save">
            {request?.mode === "edit" ? "Replace" : "Insert"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

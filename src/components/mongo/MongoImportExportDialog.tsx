import { notify } from "@/lib/notify";
import { NativeSelect } from "@/components/ui/native-select";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useElapsedSeconds } from "@/components/BusyBar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ExportFormat, MongoApi } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import type { Permissions } from "@/types";

export type TransferRequest = {
  mode: "export" | "import";
  db: string;
  coll: string;
  /** Current collection-tab filter, offered as an export scope. */
  filter?: unknown;
  sort?: unknown;
};

const EXT: Record<ExportFormat, string> = { json: "json", ndjson: "ndjson", csv: "csv" };

export function formatFromPath(path: string): ExportFormat {
  const p = path.toLowerCase();
  if (p.endsWith(".csv")) return "csv";
  if (p.endsWith(".ndjson") || p.endsWith(".jsonl")) return "ndjson";
  return "json";
}

export function MongoImportExportDialog({
  request,
  onClose,
  api,
  permissions,
  safeMode,
  onDone,
}: {
  request: TransferRequest | null;
  onClose: () => void;
  api: MongoApi;
  permissions: Permissions;
  safeMode: boolean;
  onDone?: (msg: string) => void;
}) {
  const [mode, setMode] = useState<"export" | "import">("export");
  const [format, setFormat] = useState<ExportFormat>("json");
  const [filtered, setFiltered] = useState(true);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const secs = useElapsedSeconds(busy);

  useEffect(() => {
    if (request) {
      setMode(request.mode);
      setMsg("");
      setReplace(false);
    }
  }, [request]);

  const hasFilter =
    !!request?.filter && typeof request.filter === "object" && Object.keys(request.filter as object).length > 0;

  async function doExport() {
    if (!request) return;
    const path = await saveDialog({
      defaultPath: `${request.coll}.${EXT[format]}`,
      filters: [{ name: format.toUpperCase(), extensions: [EXT[format]] }],
    });
    if (!path) return;
    setBusy(true);
    try {
      const text = await api.exportColl(
        request.db,
        request.coll,
        format,
        filtered && hasFilter ? request.filter : undefined,
        filtered ? request.sort : undefined,
      );
      await invoke("write_text_file", { path, contents: text });
      const done = `Exported ${request.db}.${request.coll} → ${path}`;
      setMsg(done);
      notify.success(done);
      onDone?.(done);
    } catch (e) {
      setMsg(String(e));
      notify.error(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doImport() {
    if (!request) return;
    const path = await openDialog({
      multiple: false,
      filters: [{ name: "JSON / NDJSON / CSV", extensions: ["json", "ndjson", "jsonl", "csv"] }],
    });
    if (typeof path !== "string") return;
    const fmt = formatFromPath(path);
    const ok = await confirmMongo(
      replace ? "destructive" : "write",
      `${replace ? "Replace all documents in" : "Append to"} ${request.db}.${request.coll} from ${path}?`,
      safeMode,
    );
    if (!ok) return;
    setBusy(true);
    try {
      const data = await invoke<string>("read_text_file", { path });
      const n = await api.importColl(request.db, request.coll, fmt, data, replace ? "replace" : "append");
      const done = `Imported ${n} document(s) into ${request.db}.${request.coll}`;
      setMsg(done);
      notify.success(done);
      onDone?.(done);
    } catch (e) {
      setMsg(String(e));
      notify.error(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={request != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="mongo-transfer">
        <DialogHeader>
          <DialogTitle>Import / Export · {request?.coll}</DialogTitle>
          <DialogDescription>JSON array, NDJSON (one document per line), or CSV. Extended JSON keeps BSON types.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 text-xs">
          <div className="flex gap-3">
            {(["export", "import"] as const).map((m) => (
              <label key={m} className="flex items-center gap-1 capitalize">
                <input type="radio" checked={mode === m} onChange={() => setMode(m)} disabled={m === "import" && !permissions.allowInsert} />
                {m}
              </label>
            ))}
          </div>
          {mode === "export" ? (
            <>
              <label className="flex items-center gap-2">
                Format
                <NativeSelect className="h-7 rounded border border-border bg-background px-1" value={format} onChange={(e) => setFormat(e.target.value as ExportFormat)}>
                  <option value="json">JSON array</option>
                  <option value="ndjson">NDJSON</option>
                  <option value="csv">CSV (top-level fields)</option>
                </NativeSelect>
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={filtered && hasFilter} disabled={!hasFilter} onChange={(e) => setFiltered(e.target.checked)} />
                Only documents matching the current filter
              </label>
            </>
          ) : (
            <>
              <p className="text-muted-foreground">The format is picked from the file extension (.json, .ndjson/.jsonl, .csv).</p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={replace}
                  disabled={!permissions.allowDelete}
                  onChange={(e) => setReplace(e.target.checked)}
                />
                Delete existing documents first
              </label>
            </>
          )}
          {busy ? (
            <Progress
              indeterminate
              label={mode === "export" ? "Exporting…" : "Importing…"}
              detail={`${secs}s`}
            />
          ) : null}
          {msg ? <p className="break-all text-muted-foreground">{msg}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button disabled={busy} onClick={() => void (mode === "export" ? doExport() : doImport())}>
            {mode === "export" ? "Export…" : "Choose file…"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

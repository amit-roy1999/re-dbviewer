import { useCallback, useEffect, useState } from "react";
import { Download, Pencil, RefreshCw, Trash2, Upload, X } from "lucide-react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { IconTip } from "@/components/ui/tooltip";
import { useElapsedSeconds } from "@/components/BusyBar";
import type { GridFsFile, MongoApi, Transfer, TransferProgress } from "@/lib/mongoApi";
import { confirmMongo } from "@/lib/mongoConfirm";
import { fmtBytes } from "@/lib/mongoGridfs";
import { notify } from "@/lib/notify";
import type { Permissions } from "@/types";

const PAGE = 50;
type Active = { label: string; p: TransferProgress | null; t: Transfer<unknown> | null };

export function MongoGridFsTab({
  api,
  db,
  bucket,
  permissions,
  safeMode,
}: {
  api: MongoApi;
  db: string;
  bucket: string;
  permissions: Permissions;
  safeMode: boolean;
}) {
  const [files, setFiles] = useState<GridFsFile[]>([]);
  const [total, setTotal] = useState(0);
  const [skip, setSkip] = useState(0);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState<Active | null>(null);
  const [renaming, setRenaming] = useState<{ key: string; id: unknown; name: string } | null>(null);
  const secs = useElapsedSeconds(!!active);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.gridfsList(db, bucket, filter.trim() || null, skip, PAGE);
      setFiles(r.files);
      setTotal(r.total);
    } catch (e) {
      notify.error(String(e));
    } finally {
      setLoading(false);
    }
  }, [api, db, bucket, filter, skip]);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(label: string, start: (onP: (p: TransferProgress) => void) => Transfer<unknown>, okMsg: string) {
    const t = start((p) => setActive((a) => (a ? { ...a, p } : a)));
    setActive({ label, p: null, t });
    try {
      await t.done;
      notify.success(okMsg);
      await load();
    } catch (e) {
      notify.error(String(e));
    } finally {
      setActive(null);
    }
  }

  async function upload() {
    const path = await openDialog({ multiple: false });
    if (typeof path !== "string") return;
    if (!(await confirmMongo("write", `Upload ${path} to ${db}.${bucket}?`, safeMode))) return;
    const name = path.split(/[\\/]/).pop() ?? path;
    await run(`Uploading ${name}`, (p) => api.gridfsUpload(db, bucket, path, p), `Uploaded ${name}`);
  }

  async function download(f: GridFsFile) {
    const path = await saveDialog({ defaultPath: f.filename });
    if (!path) return;
    await run(`Downloading ${f.filename}`, (p) => api.gridfsDownload(db, bucket, f.id, path, p), `Saved ${f.filename}`);
  }

  async function remove(f: GridFsFile) {
    if (!(await confirmMongo("destructive", `Delete file "${f.filename}" from ${db}.${bucket}?`, safeMode))) return;
    try {
      await api.gridfsDelete(db, bucket, f.id);
      notify.success(`Deleted ${f.filename}`);
      await load();
    } catch (e) {
      notify.error(String(e));
    }
  }

  async function commitRename() {
    if (!renaming) return;
    const r = renaming;
    setRenaming(null);
    const name = r.name.trim();
    if (!name) return;
    if (!(await confirmMongo("write", `Rename file to "${name}"?`, safeMode))) return;
    try {
      await api.gridfsRename(db, bucket, r.id, name);
      notify.success(`Renamed to ${name}`);
      await load();
    } catch (e) {
      notify.error(String(e));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2 text-xs" data-testid="gridfs-tab">
      <div className="flex items-center gap-2">
        <span className="font-medium">
          {db}.{bucket}
        </span>
        <Input
          className="h-8 max-w-64 text-xs"
          aria-label="Filter by file name"
          placeholder="Filter by file name"
          data-testid="gridfs-filter"
          value={filter}
          onChange={(e) => {
            setSkip(0);
            setFilter(e.target.value);
          }}
        />
        <IconTip label="Refresh">
          <Button size="sm" variant="outline" aria-label="Refresh" data-testid="gridfs-refresh" disabled={loading} onClick={() => void load()}>
            <RefreshCw className="size-3.5" />
          </Button>
        </IconTip>
        <Button size="sm" data-testid="gridfs-upload" disabled={!permissions.allowInsert || !!active} onClick={() => void upload()}>
          <Upload className="size-3.5" /> Upload…
        </Button>
      </div>
      {active ? (
        <div className="flex items-center gap-2" data-testid="gridfs-progress">
          <Progress
            className="flex-1"
            label={active.label}
            value={active.p ? active.p.done : null}
            max={active.p?.total || 100}
            indeterminate={!active.p || !active.p.total}
            detail={`${active.p ? `${fmtBytes(active.p.done)} / ${fmtBytes(active.p.total)} · ` : ""}${secs}s`}
          />
          <IconTip label="Cancel transfer">
            <Button size="sm" variant="outline" aria-label="Cancel transfer" data-testid="gridfs-cancel" onClick={() => void active.t?.cancel()}>
              <X className="size-3.5" />
            </Button>
          </IconTip>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto rounded border border-border">
        <table className="w-full text-left" data-testid="gridfs-table">
          <thead className="sticky top-0 bg-muted">
            <tr>
              <th className="px-2 py-1">Name</th>
              <th className="px-2 py-1">Size</th>
              <th className="px-2 py-1">Type</th>
              <th className="px-2 py-1">Uploaded</th>
              <th className="px-2 py-1" />
            </tr>
          </thead>
          <tbody>
            {files.map((f) => {
              const key = JSON.stringify(f.id);
              return (
                <tr key={key} className="border-t border-border" data-testid="gridfs-row">
                  <td className="px-2 py-1">
                    {renaming?.key === key ? (
                      <Input
                        autoFocus
                        className="h-7 text-xs"
                        aria-label="New file name"
                        data-testid="gridfs-rename-input"
                        value={renaming.name}
                        onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                        onBlur={() => setRenaming(null)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void commitRename();
                          if (e.key === "Escape") setRenaming(null);
                        }}
                      />
                    ) : (
                      f.filename
                    )}
                  </td>
                  <td className="px-2 py-1">{fmtBytes(f.length)}</td>
                  <td className="px-2 py-1 text-muted-foreground">{f.contentType ?? ""}</td>
                  <td className="px-2 py-1 text-muted-foreground">{f.uploadDate}</td>
                  <td className="flex justify-end gap-1 px-2 py-1">
                    <IconTip label="Download">
                      <Button size="sm" variant="ghost" aria-label={`Download ${f.filename}`} data-testid="gridfs-download" disabled={!!active} onClick={() => void download(f)}>
                        <Download className="size-3.5" />
                      </Button>
                    </IconTip>
                    <IconTip label="Rename">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Rename ${f.filename}`}
                        data-testid="gridfs-rename"
                        disabled={!permissions.allowUpdate}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setRenaming({ key, id: f.id, name: f.filename })}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                    </IconTip>
                    <IconTip label="Delete">
                      <Button size="sm" variant="ghost" aria-label={`Delete ${f.filename}`} data-testid="gridfs-delete" disabled={!permissions.allowDelete} onClick={() => void remove(f)}>
                        <Trash2 className="size-3.5" />
                      </Button>
                    </IconTip>
                  </td>
                </tr>
              );
            })}
            {!files.length && !loading ? (
              <tr>
                <td colSpan={5} className="px-2 py-4 text-center text-muted-foreground">
                  No files
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <div className="flex items-center gap-2" data-testid="gridfs-pager">
        <Button size="sm" variant="outline" disabled={skip === 0} onClick={() => setSkip(Math.max(0, skip - PAGE))}>
          Prev
        </Button>
        <span>
          {total ? skip + 1 : 0}–{Math.min(skip + PAGE, total)} of {total}
        </span>
        <Button size="sm" variant="outline" disabled={skip + PAGE >= total} onClick={() => setSkip(skip + PAGE)}>
          Next
        </Button>
      </div>
    </div>
  );
}

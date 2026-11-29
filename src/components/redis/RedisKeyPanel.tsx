import { useCallback, useEffect, useState } from "react";
import { Pencil, Timer, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { IconTip } from "@/components/ui/tooltip";
import { confirmMongo } from "@/lib/mongoConfirm";
import { notify } from "@/lib/notify";
import type { KeyMeta, KeyView, redisApi } from "@/lib/redisApi";
import type { Permissions } from "@/types";
import RedisMemberTable from "./RedisMemberTable";
import RedisStreamGroups from "./RedisStreamGroups";

export type RedisKeyPanelProps = {
  api: ReturnType<typeof redisApi>;
  keyName: string;
  safeMode: boolean;
  permissions: Permissions;
  onChanged(): void;
  onDeleted(): void;
};

const ttlLabel = (ms: number) => (ms < 0 ? "no ttl" : `ttl ${Math.round(ms / 1000)}s`);

export default function RedisKeyPanel({ api, keyName, safeMode, permissions, onChanged, onDeleted }: RedisKeyPanelProps) {
  const [meta, setMeta] = useState<KeyMeta | null>(null);
  const [view, setView] = useState<KeyView | null>(null);
  const [draft, setDraft] = useState("");
  const [tab, setTab] = useState<"entries" | "groups">("entries");
  const [dialog, setDialog] = useState<"ttl" | "rename" | null>(null);
  const [input, setInput] = useState("");

  const loadMeta = useCallback(async () => {
    try {
      const m = await api.keyMeta(keyName);
      setMeta(m);
      if (m.kind === "string") {
        const v = await api.key(keyName);
        setView(v);
        setDraft(v.text);
      }
    } catch (e) {
      notify.error(String(e));
    }
  }, [api, keyName]);

  useEffect(() => {
    setMeta(null);
    setView(null);
    setTab("entries");
    void loadMeta();
  }, [loadMeta]);

  const changed = () => {
    onChanged();
    void loadMeta();
  };

  async function run(label: string, fn: () => Promise<unknown>, kind: "write" | "destructive" = "write") {
    if (!(await confirmMongo(kind, `${label} ${keyName}?`, safeMode))) return false;
    try {
      await fn();
      return true;
    } catch (e) {
      notify.error(String(e));
      return false;
    }
  }

  async function saveString() {
    if (await run("SET", () => api.set(keyName, draft))) {
      notify.success("Key saved");
      changed();
    }
  }

  async function del() {
    if (await run("DEL", () => api.del(keyName), "destructive")) {
      notify.success("Key deleted");
      onDeleted();
    }
  }

  async function submitDialog() {
    const which = dialog;
    if (which === "ttl") {
      const secs = Number(input);
      if (input.trim() === "" || !(secs > 0)) return notify.error("TTL must be a positive number of seconds");
      if (await run("EXPIRE", () => api.expire(keyName, Math.round(secs * 1000)))) {
        setDialog(null);
        changed();
      }
    } else if (which === "rename") {
      const to = input.trim();
      if (!to || to === keyName) return;
      if (await run("RENAME", () => api.rename(keyName, to))) {
        setDialog(null);
        notify.success(`Renamed to ${to}`);
        onChanged();
        onDeleted(); // old key is gone; the parent re-selects
      }
    }
  }

  async function persist() {
    if (await run("PERSIST", () => api.expire(keyName, null))) {
      setDialog(null);
      changed();
    }
  }

  const kind = meta?.kind ?? "";
  const canUpdate = permissions.allowUpdate;
  const canDelete = permissions.allowDelete;
  const isMembers = ["hash", "list", "set", "zset", "stream"].includes(kind);

  return (
    <div data-testid="redis-key-panel" className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 truncate font-mono text-sm">{keyName}</span>
        {meta ? (
          <>
            <Badge variant="secondary">{kind}</Badge>
            <span className="text-xs text-muted-foreground">
              {meta.len} {kind === "string" ? "bytes" : "items"} · {ttlLabel(meta.ttlMs)}
              {meta.ttlMs === -2 ? " (key missing)" : ""}
            </span>
          </>
        ) : null}
        <div className="ml-auto flex gap-1">
          <IconTip label={canUpdate ? "Set TTL" : "Update permission is off"}>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Set TTL"
              disabled={!meta || !canUpdate}
              onClick={() => {
                setInput(meta && meta.ttlMs > 0 ? String(Math.round(meta.ttlMs / 1000)) : "");
                setDialog("ttl");
              }}
            >
              <Timer className="size-3" />
            </Button>
          </IconTip>
          <IconTip label={canUpdate ? "Rename key" : "Update permission is off"}>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Rename key"
              disabled={!meta || !canUpdate}
              onClick={() => {
                setInput(keyName);
                setDialog("rename");
              }}
            >
              <Pencil className="size-3" />
            </Button>
          </IconTip>
          <IconTip label={canDelete ? "Delete key" : "Delete permission is off"}>
            <Button size="icon-xs" variant="ghost" aria-label="Delete key" disabled={!canDelete} onClick={() => void del()}>
              <Trash2 className="size-3" />
            </Button>
          </IconTip>
        </div>
      </div>

      {kind === "stream" ? (
        <div className="flex gap-1" role="group" aria-label="Stream view">
          {(["entries", "groups"] as const).map((t) => (
            <Button key={t} size="sm" variant={tab === t ? "secondary" : "ghost"} aria-pressed={tab === t} onClick={() => setTab(t)}>
              {t === "entries" ? "Entries" : "Groups"}
            </Button>
          ))}
        </div>
      ) : null}

      {kind === "string" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          {view && !view.editable ? (
            <p className="text-xs text-muted-foreground">Read-only: value is truncated or binary.</p>
          ) : null}
          <textarea
            data-testid="redis-string-value"
            aria-label="String value"
            className="min-h-0 flex-1 resize-none rounded-lg border border-input bg-transparent p-2 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            value={draft}
            readOnly={!view?.editable || !canUpdate}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div>
            <Button size="sm" disabled={!view?.editable || !canUpdate} onClick={() => void saveString()}>
              Save
            </Button>
          </div>
        </div>
      ) : null}

      {isMembers && kind === "stream" && tab === "groups" ? (
        <div className="min-h-0 flex-1 overflow-auto rounded-md border border-border">
          <RedisStreamGroups api={api} keyName={keyName} />
        </div>
      ) : null}
      {isMembers && !(kind === "stream" && tab === "groups") ? (
        <RedisMemberTable
          api={api}
          keyName={keyName}
          kind={kind as "hash" | "list" | "set" | "zset" | "stream"}
          safeMode={safeMode}
          canUpdate={canUpdate}
          canDelete={canDelete}
          onChanged={changed}
        />
      ) : null}
      {meta && !isMembers && kind !== "string" ? (
        <p className="text-xs text-muted-foreground">Type "{kind}" has no editor; use the console.</p>
      ) : null}

      <Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitDialog();
            }}
          >
            <DialogHeader>
              <DialogTitle>{dialog === "ttl" ? "Set TTL" : "Rename key"}</DialogTitle>
              <DialogDescription>
                {dialog === "ttl" ? "Seconds until the key expires." : "Refuses if the target key already exists."}
              </DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label={dialog === "ttl" ? "TTL seconds" : "New key name"}
              className="my-3 font-mono text-xs"
            />
            <DialogFooter>
              {dialog === "ttl" ? (
                <Button type="button" variant="outline" onClick={() => void persist()}>
                  Persist
                </Button>
              ) : null}
              <Button type="button" variant="ghost" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button type="submit">{dialog === "ttl" ? "Set" : "Rename"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

import { useCallback, useEffect, useState } from "react";
import { confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import { ArrowDown, ArrowUp, FolderOpen, GitBranch, Minus, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconTip } from "@/components/ui/tooltip";
import { notify } from "@/lib/notify";
import * as git from "@/lib/gitApi";
import type { GitFile, GitStatus } from "@/lib/gitApi";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const staged = (f: GitFile) => f.index !== "." && f.index !== " " && f.index !== "?";
const absPath = (folder: string, rel: string) => `${folder.replace(/[\\/]$/, "")}/${rel}`;

function DiffView({ text }: { text: string }) {
  return (
    <pre data-testid="git-diff" className="max-h-64 overflow-auto border-t bg-muted/30 p-2 font-mono text-xs">
      {text.split("\n").map((l, i) => (
        <div
          key={i}
          className={
            l.startsWith("+") && !l.startsWith("+++")
              ? "text-emerald-600 dark:text-emerald-400"
              : l.startsWith("-") && !l.startsWith("---")
                ? "text-destructive"
                : l.startsWith("@@")
                  ? "text-primary"
                  : "text-muted-foreground"
          }
        >
          {l || " "}
        </div>
      ))}
    </pre>
  );
}

export function GitScriptsPanel({
  folder,
  onPickFolder,
  onOpenFile,
}: {
  folder: string | null;
  onPickFolder(): void;
  onOpenFile(absPath: string): void;
}) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<GitFile | null>(null);
  const [diff, setDiff] = useState("");
  const [message, setMessage] = useState("");

  const refresh = useCallback(async () => {
    if (!folder) return setStatus(null);
    try {
      setStatus(await git.gitStatus(folder));
    } catch (e) {
      notify.error(msg(e));
    }
  }, [folder]);

  useEffect(() => {
    setSelected(null);
    setDiff("");
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!folder || !selected) return setDiff("");
    let live = true;
    git
      .gitDiff(folder, selected.path, staged(selected))
      .then((d) => live && setDiff(d || "(no diff)"))
      .catch((e) => live && setDiff(msg(e)));
    return () => {
      live = false;
    };
  }, [folder, selected]);

  const run = async (fn: () => Promise<unknown>, ok?: (r: unknown) => string) => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) notify.success(ok(r));
      await refresh();
    } catch (e) {
      notify.error(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const commit = () =>
    run(
      async () => {
        const sha = await git.gitCommit(folder!, message);
        setMessage("");
        return sha;
      },
      (sha) => `Committed ${sha}`,
    );

  const push = async () => {
    if (!(await confirmNative(`Push ${status?.branch ?? "current branch"} to ${status?.upstream ?? "its remote"}?`, { title: "Git push", kind: "warning" }))) return;
    void run(() => git.gitPush(folder!), () => "Pushed");
  };

  if (!folder)
    return (
      <div data-testid="git-panel" className="flex flex-col items-start gap-2 p-3 text-xs">
        <p className="text-muted-foreground">Choose a scripts folder to track .sql files with Git.</p>
        <Button size="sm" onClick={onPickFolder} data-testid="git-pick-folder">
          <FolderOpen /> Choose folder
        </Button>
      </div>
    );

  const canCommit = !busy && message.trim() !== "" && !!status?.files.some(staged);

  return (
    <div data-testid="git-panel" className="flex h-full flex-col text-xs">
      <div className="flex items-center gap-1 border-b p-2">
        <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono" title={folder}>
          {status?.isRepo ? (status.branch ?? "(detached)") : folder}
        </span>
        {status?.isRepo && (
          <span className="text-muted-foreground" data-testid="git-ahead-behind">
            {status.ahead}↑ {status.behind}↓
          </span>
        )}
        <IconTip label="Refresh">
          <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={() => void refresh()} disabled={busy}>
            <RefreshCw />
          </Button>
        </IconTip>
        <IconTip label="Pull (fast-forward only)">
          <Button size="icon-sm" variant="ghost" aria-label="Pull" data-testid="git-pull" disabled={busy || !status?.upstream} onClick={() => void run(() => git.gitPull(folder), () => "Pulled")}>
            <ArrowDown />
          </Button>
        </IconTip>
        <IconTip label="Push">
          <Button size="icon-sm" variant="ghost" aria-label="Push" data-testid="git-push" disabled={busy || !status?.upstream} onClick={() => void push()}>
            <ArrowUp />
          </Button>
        </IconTip>
        <IconTip label="Change folder">
          <Button size="icon-sm" variant="ghost" aria-label="Change folder" onClick={onPickFolder}>
            <FolderOpen />
          </Button>
        </IconTip>
      </div>

      {status && !status.isRepo ? (
        <div className="flex flex-col items-start gap-2 p-3">
          <p className="text-muted-foreground">This folder is not a Git repository.</p>
          <Button size="sm" data-testid="git-init" disabled={busy} onClick={() => void run(() => git.gitInit(folder), () => "Repository initialised")}>
            Initialise repository
          </Button>
        </div>
      ) : (
        <>
          <ul className="min-h-0 flex-1 overflow-auto" aria-label="Changed SQL files">
            {status?.files.length === 0 && <li className="p-3 text-muted-foreground">No changes.</li>}
            {status?.files.map((f) => {
              const isStaged = staged(f);
              return (
                <li key={f.path} className={`flex items-center gap-1 px-2 py-0.5 ${selected?.path === f.path ? "bg-accent" : ""}`}>
                  <span className="w-8 shrink-0 font-mono text-muted-foreground">{f.index}{f.worktree}</span>
                  <button
                    type="button"
                    data-testid={`git-file-${f.path}`}
                    className="min-w-0 flex-1 truncate text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    onClick={() => setSelected(f)}
                    onDoubleClick={() => onOpenFile(absPath(folder, f.path))}
                  >
                    {f.path}
                  </button>
                  <IconTip label={isStaged ? "Unstage" : "Stage"}>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      data-testid={`git-stage-${f.path}`}
                      aria-label={`${isStaged ? "Unstage" : "Stage"} ${f.path}`}
                      disabled={busy}
                      onClick={() => void run(() => (isStaged ? git.gitUnstage : git.gitStage)(folder, [f.path]))}
                    >
                      {isStaged ? <Minus /> : <Plus />}
                    </Button>
                  </IconTip>
                </li>
              );
            })}
          </ul>
          {selected && <DiffView text={diff} />}
          <div className="flex flex-col gap-1 border-t p-2">
            <textarea
              data-testid="git-commit-msg"
              aria-label="Commit message"
              className="min-h-14 w-full resize-y rounded-md border bg-transparent p-1.5 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              placeholder="Commit message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <Button size="sm" data-testid="git-commit" disabled={!canCommit} onClick={() => void commit()}>
              Commit staged
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

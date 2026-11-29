import { useCallback, useEffect, useState } from "react";
import { open as openDialog, confirm as confirmNative } from "@tauri-apps/plugin-dialog";
import { Plus, Play, Square, Trash2, FolderOpen } from "lucide-react";
import type { SavedConnection } from "@/types";
import {
  onSchedulerRun,
  schedulerCancel,
  schedulerConfirmWrites,
  schedulerDeleteJob,
  schedulerListJobs,
  schedulerListRuns,
  schedulerRunNow,
  schedulerSaveJob,
  schedulerSetEnabled,
  type JobKind,
  type RunRecord,
  type RunStatus,
  type Schedule,
  type ScheduledJob,
} from "@/lib/schedulerApi";
import { describeSchedule, formatRelative } from "@/lib/scheduleText";
import { notify } from "@/lib/notify";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { IconTip } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SQL_ENGINES = ["sqlite", "postgres", "postgresql", "mysql", "mariadb", "mssql", "sqlserver"];
const NEW_ID = "";

const blankJob = (connectionId: string): ScheduledJob => ({
  id: NEW_ID,
  name: "",
  connectionId,
  enabled: true,
  schedule: { type: "daily", at: "02:00" },
  missed: "skip",
  kind: { type: "dump", tables: null, withData: true },
  outputDir: null,
  keepLast: 10,
  nextRunAt: null,
  lastStatus: null,
});

const statusMark = (s: RunStatus | null) =>
  s === "ok" ? "✓" : s === "error" ? "✗" : s === "skipped" ? "–" : s === "cancelled" ? "■" : "";

const statusVariant = (s: RunStatus) =>
  s === "ok" ? "secondary" : s === "error" ? "destructive" : "outline";

const switchKind = (kind: JobKind["type"], prev: JobKind): JobKind => {
  if (kind === prev.type) return prev;
  const sql = prev.type === "dump" ? "" : prev.sql;
  if (kind === "dump") return { type: "dump", tables: null, withData: true };
  if (kind === "query") return { type: "query", sql, allowWrites: false, confirmedHash: null };
  return { type: "export", sql, format: "csv" };
};

export function SchedulerDialog({
  open,
  onClose,
  connections,
  defaultConnectionId,
}: {
  open: boolean;
  onClose: () => void;
  connections: SavedConnection[];
  defaultConnectionId?: string;
}) {
  const firstConn = defaultConnectionId ?? connections[0]?.id ?? "";
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [draft, setDraft] = useState<ScheduledJob | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [running, setRunning] = useState<Set<string>>(new Set());
  const [err, setErr] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const reloadJobs = useCallback(async () => {
    try {
      setJobs(await schedulerListJobs());
    } catch (e) {
      setErr(String(e));
    }
  }, []);
  const selectedId = draft?.id ?? "";
  const reloadRuns = useCallback(async (id: string) => {
    if (!id) return setRuns([]);
    try {
      setRuns(await schedulerListRuns(id, 50));
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setErr("");
    setDraft(null);
    void reloadJobs();
  }, [open, reloadJobs]);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [open]);

  useEffect(() => {
    void reloadRuns(selectedId);
  }, [selectedId, reloadRuns]);

  useEffect(() => {
    if (!open) return;
    let off: (() => void) | undefined;
    let dead = false;
    onSchedulerRun((r) => {
      setRunning((p) => {
        const n = new Set(p);
        n.delete(r.jobId);
        return n;
      });
      void reloadJobs();
      void reloadRuns(r.jobId);
    })
      .then((u) => (dead ? u() : (off = u)))
      .catch(() => {});
    return () => {
      dead = true;
      off?.();
    };
  }, [open, reloadJobs, reloadRuns]);

  const patch = (p: Partial<ScheduledJob>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const setSchedule = (schedule: Schedule) => patch({ schedule });
  const conn = connections.find((c) => c.id === draft?.connectionId);
  const isSqlEngine = !conn || SQL_ENGINES.includes(String(conn.engine).toLowerCase());
  const kind = draft?.kind;
  const needsDir = kind?.type === "dump" || kind?.type === "export";
  const isRunning = !!draft && running.has(draft.id);
  const isNew = draft?.id === NEW_ID;

  async function save(): Promise<ScheduledJob | null> {
    if (!draft) return null;
    setErr("");
    try {
      const saved = await schedulerSaveJob(draft);
      setDraft(saved);
      await reloadJobs();
      notify.success(`Saved "${saved.name}"`);
      return saved;
    } catch (e) {
      setErr(String(e));
      return null;
    }
  }

  async function remove() {
    if (!draft || isNew) return;
    const ok = await confirmNative(
      `Delete scheduled task "${draft.name}" and its run history? Output files are kept.`,
      { title: "Delete task", kind: "warning" },
    );
    if (!ok) return;
    try {
      await schedulerDeleteJob(draft.id);
      setDraft(null);
      await reloadJobs();
    } catch (e) {
      setErr(String(e));
    }
  }

  async function runNow() {
    if (!draft || isNew) return;
    setErr("");
    try {
      await schedulerRunNow(draft.id);
      setRunning((p) => new Set(p).add(draft.id));
    } catch (e) {
      setErr(String(e));
    }
  }

  async function cancel() {
    if (!draft) return;
    try {
      notify.info(await schedulerCancel(draft.id));
    } catch (e) {
      setErr(String(e));
    }
  }

  async function confirmWrites() {
    if (!draft || isNew || draft.kind.type !== "query") return;
    const ok = await confirmNative(
      `I confirm this SQL runs unattended on "${conn?.name ?? "this connection"}":\n\n${draft.kind.sql.slice(0, 600)}`,
      { title: "Confirm unattended writes", kind: "warning" },
    );
    if (!ok) return;
    try {
      const j = await schedulerConfirmWrites(draft.id);
      setDraft(j);
      await reloadJobs();
      notify.success("Writes confirmed for the current SQL");
    } catch (e) {
      setErr(String(e));
    }
  }

  async function toggleEnabled(j: ScheduledJob) {
    try {
      await schedulerSetEnabled(j.id, !j.enabled);
      await reloadJobs();
      if (draft?.id === j.id) patch({ enabled: !j.enabled });
    } catch (e) {
      setErr(String(e));
    }
  }

  async function pickDir() {
    const p = await openDialog({ directory: true, multiple: false });
    if (typeof p === "string") patch({ outputDir: p });
  }

  const setSql = (sql: string) =>
    draft &&
    draft.kind.type !== "dump" &&
    patch({
      kind:
        draft.kind.type === "query"
          ? { ...draft.kind, sql, confirmedHash: null }
          : { ...draft.kind, sql },
    });

  const sched = draft?.schedule;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex h-[80vh] max-h-[80vh] w-[min(64rem,95vw)] max-w-none flex-col gap-3 sm:max-w-none"
        data-testid="scheduler-dialog"
      >
        <DialogHeader>
          <DialogTitle>Scheduled tasks</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground" data-testid="sched-banner">
          Tasks run only while re-dbviewer is open. Each run uses its own short-lived connection.
        </p>
        {err && (
          <p role="alert" className="text-xs text-destructive" data-testid="sched-error">
            {err}
          </p>
        )}
        <div className="grid min-h-0 flex-1 grid-cols-[18rem_1fr] gap-3">
          <div className="flex min-h-0 flex-col gap-2 border-r border-border pr-3">
            <Button
              size="sm"
              variant="outline"
              data-testid="sched-new"
              disabled={connections.length === 0}
              onClick={() => {
                setErr("");
                setDraft(blankJob(firstConn));
              }}
            >
              <Plus /> New task
            </Button>
            <ul className="min-h-0 flex-1 space-y-1 overflow-auto" aria-label="Scheduled tasks">
              {jobs.length === 0 && (
                <li className="text-xs text-muted-foreground">No scheduled tasks yet.</li>
              )}
              {jobs.map((j) => (
                <li
                  key={j.id}
                  data-testid={`sched-job-row-${j.id}`}
                  className={`flex items-start gap-2 rounded-md border px-2 py-1.5 text-xs ${
                    draft?.id === j.id ? "border-ring bg-muted" : "border-border"
                  }`}
                >
                  <Switch
                    aria-label={`${j.enabled ? "Pause" : "Enable"} ${j.name}`}
                    data-testid={`sched-enabled-${j.id}`}
                    checked={j.enabled}
                    onCheckedChange={() => void toggleEnabled(j)}
                  />
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left focus-visible:ring-3 focus-visible:ring-ring/50 rounded"
                    onClick={() => {
                      setErr("");
                      setDraft(j);
                    }}
                  >
                    <div className="truncate font-medium">{j.name}</div>
                    <div className="truncate text-muted-foreground">
                      {connections.find((c) => c.id === j.connectionId)?.name ?? "?"} ·{" "}
                      {describeSchedule(j.schedule)}
                    </div>
                    <div className="truncate text-muted-foreground">
                      {j.enabled && j.nextRunAt ? `next ${formatRelative(j.nextRunAt, now)}` : "paused"}
                      {j.lastStatus ? ` · last ${statusMark(j.lastStatus)}` : ""}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="min-h-0 overflow-auto pr-1">
            {!draft || !kind || !sched ? (
              <p className="text-xs text-muted-foreground">Select a task or create a new one.</p>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="sched-name">Name</Label>
                    <Input
                      id="sched-name"
                      data-testid="sched-name"
                      value={draft.name}
                      onChange={(e) => patch({ name: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="sched-conn">Connection</Label>
                    <NativeSelect
                      id="sched-conn"
                      className="w-full"
                      data-testid="sched-connection"
                      value={draft.connectionId}
                      onChange={(e) => patch({ connectionId: e.target.value })}
                    >
                      {connections.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.engine})
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="sched-kind">Kind</Label>
                    <NativeSelect
                      id="sched-kind"
                      className="w-full"
                      data-testid="sched-kind"
                      value={kind.type}
                      onChange={(e) =>
                        patch({ kind: switchKind(e.target.value as JobKind["type"], kind) })
                      }
                    >
                      <option value="dump" disabled={!isSqlEngine}>
                        Dump (SQL engines)
                      </option>
                      <option value="query">Query</option>
                      <option value="export">Export (CSV, JSON Lines, SQL INSERT)</option>
                    </NativeSelect>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="sched-when">When</Label>
                    <NativeSelect
                      id="sched-when"
                      className="w-full"
                      data-testid="sched-when"
                      value={sched.type}
                      onChange={(e) => {
                        const t = e.target.value;
                        setSchedule(
                          t === "interval"
                            ? { type: "interval", minutes: 15 }
                            : t === "daily"
                              ? { type: "daily", at: "02:00" }
                              : { type: "weekly", days: [0], at: "07:30" },
                        );
                      }}
                    >
                      <option value="interval">Every N minutes</option>
                      <option value="daily">Daily at</option>
                      <option value="weekly">Weekly on</option>
                    </NativeSelect>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {sched.type === "interval" && (
                    <>
                      <Label htmlFor="sched-minutes">Minutes (1–10080)</Label>
                      <Input
                        id="sched-minutes"
                        data-testid="sched-minutes"
                        type="number"
                        min={1}
                        max={10080}
                        className="w-24"
                        value={sched.minutes}
                        onChange={(e) =>
                          setSchedule({ type: "interval", minutes: Number(e.target.value) })
                        }
                      />
                    </>
                  )}
                  {sched.type === "weekly" && (
                    <div className="flex gap-1" role="group" aria-label="Days of week">
                      {DAY_NAMES.map((n, i) => {
                        const on = sched.days.includes(i);
                        return (
                          <Button
                            key={n}
                            size="xs"
                            type="button"
                            aria-pressed={on}
                            variant={on ? "default" : "outline"}
                            data-testid={`sched-day-${i}`}
                            onClick={() =>
                              setSchedule({
                                ...sched,
                                days: on ? sched.days.filter((d) => d !== i) : [...sched.days, i].sort(),
                              })
                            }
                          >
                            {n}
                          </Button>
                        );
                      })}
                    </div>
                  )}
                  {sched.type !== "interval" && (
                    <>
                      <Label htmlFor="sched-at">At</Label>
                      <Input
                        id="sched-at"
                        data-testid="sched-at"
                        type="time"
                        className="w-28"
                        value={sched.at}
                        onChange={(e) => setSchedule({ ...sched, at: e.target.value })}
                      />
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <Label htmlFor="sched-missed">If missed while the app was closed</Label>
                  <NativeSelect
                    id="sched-missed"
                    data-testid="sched-missed"
                    value={draft.missed}
                    onChange={(e) => patch({ missed: e.target.value as ScheduledJob["missed"] })}
                  >
                    <option value="skip">Skip</option>
                    <option value="runOnce">Run once at start-up</option>
                  </NativeSelect>
                </div>

                {needsDir && (
                  <div className="flex items-end gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <Label htmlFor="sched-dir">Output folder</Label>
                      <Input
                        id="sched-dir"
                        data-testid="sched-output-dir"
                        value={draft.outputDir ?? ""}
                        placeholder="/absolute/path"
                        onChange={(e) => patch({ outputDir: e.target.value || null })}
                      />
                    </div>
                    <IconTip label="Browse for folder">
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label="Browse for folder"
                        data-testid="sched-browse"
                        onClick={() => void pickDir()}
                      >
                        <FolderOpen />
                      </Button>
                    </IconTip>
                    <div className="space-y-1">
                      <Label htmlFor="sched-keep">Keep last</Label>
                      <Input
                        id="sched-keep"
                        data-testid="sched-keep"
                        type="number"
                        min={0}
                        max={1000}
                        className="w-20"
                        value={draft.keepLast}
                        onChange={(e) => patch({ keepLast: Number(e.target.value) })}
                      />
                    </div>
                  </div>
                )}

                {kind.type === "dump" && (
                  <label className="flex items-center gap-2">
                    <Switch
                      data-testid="sched-with-data"
                      checked={kind.withData}
                      onCheckedChange={(v) => patch({ kind: { ...kind, withData: v } })}
                    />
                    Include table data (all tables)
                  </label>
                )}

                {kind.type !== "dump" && (
                  <div className="space-y-1">
                    <Label htmlFor="sched-sql">SQL</Label>
                    <textarea
                      id="sched-sql"
                      data-testid="sched-sql"
                      spellCheck={false}
                      rows={6}
                      className="w-full rounded-md border border-input bg-background p-2 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                      value={kind.sql}
                      onChange={(e) => setSql(e.target.value)}
                    />
                  </div>
                )}

                {kind.type === "export" && (
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Label htmlFor="sched-format">Format</Label>
                      <NativeSelect
                        id="sched-format"
                        data-testid="sched-format"
                        value={kind.format}
                        onChange={(e) =>
                          patch({ kind: { ...kind, format: e.target.value as typeof kind.format } })
                        }
                      >
                        <option value="csv">CSV</option>
                        <option value="jsonl">JSON Lines</option>
                        <option value="sqlInserts">SQL INSERT</option>
                      </NativeSelect>
                    </div>
                    <p className="text-muted-foreground">
                      Read-only SELECT, up to 500000 rows. Other formats (xlsx, HTML, XML, Markdown) are
                      not available for scheduled exports.
                    </p>
                  </div>
                )}

                {kind.type === "query" && (
                  <div className="space-y-2">
                    <label className="flex items-center gap-2">
                      <Switch
                        data-testid="sched-allow-writes"
                        checked={kind.allowWrites}
                        onCheckedChange={(v) =>
                          patch({ kind: { ...kind, allowWrites: v, confirmedHash: null } })
                        }
                      />
                      Allows writes (needed for non-SELECT)
                    </label>
                    {kind.allowWrites && (
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid="sched-confirm-writes"
                          disabled={isNew}
                          onClick={() => void confirmWrites()}
                        >
                          I confirm this runs unattended
                        </Button>
                        <Badge
                          data-testid="sched-confirm-state"
                          variant={kind.confirmedHash ? "secondary" : "destructive"}
                        >
                          {kind.confirmedHash ? "Confirmed" : "Not confirmed"}
                        </Badge>
                        {isNew && <span className="text-muted-foreground">Save first, then confirm.</span>}
                      </div>
                    )}
                  </div>
                )}

                {isRunning && (
                  <Progress indeterminate label="Running…" data-testid="sched-progress" />
                )}

                <div className="flex items-center gap-2">
                  <Button size="sm" data-testid="sched-save" onClick={() => void save()}>
                    Save
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="sched-run-now"
                    disabled={isNew || isRunning}
                    onClick={() => void runNow()}
                  >
                    <Play /> Run now
                  </Button>
                  {isRunning && (
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="sched-cancel"
                      onClick={() => void cancel()}
                    >
                      <Square /> Cancel
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="destructive"
                    data-testid="sched-delete"
                    disabled={isNew}
                    onClick={() => void remove()}
                  >
                    <Trash2 /> Delete
                  </Button>
                </div>

                <div data-testid="sched-history" className="space-y-1">
                  <h3 className="font-medium">Run history (last 50)</h3>
                  {runs.length === 0 ? (
                    <p className="text-muted-foreground">No runs yet.</p>
                  ) : (
                    <ul className="space-y-1">
                      {runs.map((r) => (
                        <li
                          key={r.id}
                          data-testid={`sched-run-${r.id}`}
                          className="flex flex-wrap items-center gap-2 rounded border border-border px-2 py-1"
                        >
                          <Badge variant={statusVariant(r.status)}>{r.status}</Badge>
                          <span>{new Date(r.startedAt).toLocaleString()}</span>
                          <span className="text-muted-foreground">
                            {((r.finishedAt - r.startedAt) / 1000).toFixed(1)}s
                            {r.rows != null ? ` · ${r.rows} rows` : ""}
                            {r.bytes != null ? ` · ${r.bytes} B` : ""} · {r.trigger}
                          </span>
                          {r.outputPath && (
                            <span className="truncate font-mono text-muted-foreground">{r.outputPath}</span>
                          )}
                          {r.message && <span className="w-full break-words">{r.message}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

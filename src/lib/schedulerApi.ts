import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type Schedule =
  | { type: "interval"; minutes: number }
  | { type: "daily"; at: string }
  /** days: 0=Mon..6=Sun */
  | { type: "weekly"; days: number[]; at: string };

export type MissedPolicy = "skip" | "runOnce";
export type ExportFormat = "csv" | "jsonl" | "sqlInserts";
export type RunStatus = "ok" | "error" | "skipped" | "cancelled";

export type JobKind =
  | { type: "dump"; tables: string[] | null; withData: boolean }
  | { type: "query"; sql: string; allowWrites: boolean; confirmedHash: string | null }
  | { type: "export"; sql: string; format: ExportFormat };

export type ScheduledJob = {
  id: string;
  name: string;
  connectionId: string;
  enabled: boolean;
  schedule: Schedule;
  missed: MissedPolicy;
  kind: JobKind;
  outputDir: string | null;
  keepLast: number;
  nextRunAt: number | null;
  lastStatus: RunStatus | null;
};

export type RunRecord = {
  id: number;
  jobId: string;
  startedAt: number;
  finishedAt: number;
  status: RunStatus;
  message: string;
  outputPath: string | null;
  rows: number | null;
  bytes: number | null;
  trigger: "schedule" | "manual" | "missed" | string;
};

export const schedulerListJobs = () => invoke<ScheduledJob[]>("scheduler_list_jobs");
export const schedulerSaveJob = (job: ScheduledJob) =>
  invoke<ScheduledJob>("scheduler_save_job", { job });
export const schedulerDeleteJob = (id: string) => invoke<void>("scheduler_delete_job", { id });
export const schedulerSetEnabled = (id: string, enabled: boolean) =>
  invoke<ScheduledJob>("scheduler_set_enabled", { id, enabled });
export const schedulerRunNow = (id: string) => invoke<void>("scheduler_run_now", { id });
export const schedulerCancel = (id: string) => invoke<string>("scheduler_cancel", { id });
export const schedulerListRuns = (jobId?: string, limit?: number) =>
  invoke<RunRecord[]>("scheduler_list_runs", { jobId: jobId ?? null, limit: limit ?? null });
export const schedulerConfirmWrites = (id: string) =>
  invoke<ScheduledJob>("scheduler_confirm_writes", { id });

/** Subscribes to finished-run events (`scheduler://run`). */
export const onSchedulerRun = (cb: (r: RunRecord) => void): Promise<UnlistenFn> =>
  listen<RunRecord>("scheduler://run", (e) => cb(e.payload));

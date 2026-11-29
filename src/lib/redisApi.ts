import { Channel, invoke } from "@tauri-apps/api/core";

export type ScanPage = { cursor: string; keys: string[]; types?: string[] };

export type KeyMeta = {
  key: string;
  kind: string;
  /** -1 no TTL, -2 missing */
  ttlMs: number;
  len: number;
  encoding: string | null;
};

export type Member = {
  field?: string | null;
  value: string;
  score?: number | null;
  index?: number | null;
  id?: string | null;
  fields?: [string, string][] | null;
  binary?: boolean;
  truncated?: boolean;
};
export type MemberPage = { cursor: string; items: Member[]; ordered: boolean };

export type MemberOp =
  | { op: "hashSet"; field: string; value: string }
  | { op: "hashDel"; fields: string[] }
  | { op: "listPush"; head: boolean; values: string[] }
  | { op: "listSet"; index: number; value: string }
  | { op: "listRem"; value: string; count: number }
  | { op: "setAdd"; members: string[] }
  | { op: "setRem"; members: string[] }
  | { op: "zAdd"; member: string; score: number }
  | { op: "zRem"; members: string[] }
  | { op: "xAdd"; fields: [string, string][] }
  | { op: "xDel"; ids: string[] };

export type StreamConsumer = { name: string; pending: number; idleMs: number };
export type StreamGroup = {
  name: string;
  consumers: number;
  pending: number;
  lastDeliveredId: string;
  lag: number | null;
  consumerList: StreamConsumer[];
};

export type SlowlogEntry = {
  id: number;
  ts: number;
  durationUs: number;
  args: string[];
  client: string;
  name: string;
};

export type RedisCommandClass = {
  kind: "read" | "write" | "destructive" | "refused";
  reason?: string;
};

export type MemoryReport = {
  scanned: number;
  byType: { kind: string; count: number; bytes: number }[];
  topKeys: { key: string; kind: string; bytes: number }[];
  topPrefixes: { prefix: string; count: number; bytes: number }[];
  truncated: boolean;
};
export type BulkAction = "count" | "delete" | "expire" | "persist";
export type BulkResult = { matched: number; affected: number; cancelled: boolean };
export type MonitorResult = { lines: string[]; reason: string };

export type JobEvent =
  | { kind: "progress"; scanned: number; total: number }
  | { kind: "monitor"; lines: string[] }
  | { kind: "done"; reason: string };

export type JobCommand = "redis_memory_scan" | "redis_bulk" | "redis_monitor";

export type KeyView = {
  key: string;
  kind: string;
  ttl: number;
  text: string;
  editable: boolean;
};

/** Start a long job; progress arrives on a Tauri Channel. `cancel` flips the job's cancel flag. */
export function runJob<T>(
  cmd: JobCommand,
  args: object,
  onEvent: (e: JobEvent) => void,
): { jobId: string; done: Promise<T>; cancel: () => Promise<boolean> } {
  const jobId = crypto.randomUUID();
  const channel = new Channel<JobEvent>();
  channel.onmessage = onEvent;
  const done = invoke<T>(cmd, { ...args, jobId, onEvent: channel });
  const cancel = () =>
    invoke<boolean>("redis_job_cancel", {
      connectionId: (args as { connectionId?: string }).connectionId,
      jobId,
    });
  return { jobId, done, cancel };
}

export function redisApi(connectionId: string) {
  const id = { connectionId };
  return {
    ping: () => invoke<void>("redis_ping", id),
    info: () => invoke<string>("redis_info", id),
    dbsize: () => invoke<number>("redis_dbsize", id),
    scan: (cursor: string, pattern: string, count?: number, types?: boolean) =>
      invoke<ScanPage>("redis_scan", { ...id, cursor, pattern, count, types }),
    keyMeta: (key: string) => invoke<KeyMeta>("redis_key_meta", { ...id, key }),
    members: (key: string, kind: string, cursor: string, count: number, pattern?: string) =>
      invoke<MemberPage>("redis_members", { ...id, key, kind, cursor, count, pattern }),
    memberWrite: (key: string, op: MemberOp, create = false) =>
      invoke<number>("redis_member_write", { ...id, key, op, create }),
    expire: (key: string, ttlMs: number | null) =>
      invoke<boolean>("redis_expire", { ...id, key, ttlMs }),
    rename: (from: string, to: string) => invoke<void>("redis_rename", { ...id, from, to }),
    streamGroups: (key: string) => invoke<StreamGroup[]>("redis_stream_groups", { ...id, key }),
    slowlog: (count: number) => invoke<SlowlogEntry[]>("redis_slowlog", { ...id, count }),
    slowlogReset: () => invoke<void>("redis_slowlog_reset", id),
    infoRaw: (section?: string) => invoke<string>("redis_info_raw", { ...id, section }),
    classify: (line: string) =>
      invoke<RedisCommandClass>("redis_classify", { ...id, line }),
    memoryScan: (
      args: { pattern: string; delimiter: string; maxKeys?: number },
      onEvent: (e: JobEvent) => void,
    ) => runJob<MemoryReport>("redis_memory_scan", { ...id, ...args }, onEvent),
    bulk: (
      args: { pattern: string; action: BulkAction; ttlMs?: number; maxKeys?: number },
      onEvent: (e: JobEvent) => void,
    ) => runJob<BulkResult>("redis_bulk", { ...id, ...args }, onEvent),
    monitor: (args: { maxLines: number; maxSecs: number }, onEvent: (e: JobEvent) => void) =>
      runJob<MonitorResult>("redis_monitor", { ...id, ...args }, onEvent),
    jobCancel: (jobId: string) => invoke<boolean>("redis_job_cancel", { ...id, jobId }),
    key: (key: string) => invoke<KeyView>("redis_key", { ...id, key }),
    set: (key: string, value: string) => invoke<void>("redis_set", { ...id, key, value }),
    del: (key: string) => invoke<number>("redis_del", { ...id, key }),
    command: (line: string) => invoke<string>("redis_command", { ...id, line }),
  };
}

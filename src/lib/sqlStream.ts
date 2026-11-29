import { Channel, invoke } from "@tauri-apps/api/core";

export type StreamSummary = {
  rows: number;
  truncated: boolean;
  cancelled: boolean;
  rowsAffected: number | null;
  /** Mid-stream error (after >= 1 chunk). Errors before any chunk reject `done`. */
  error: string | null;
};

type StreamEvent =
  | { kind: "columns"; columns: string[] }
  | { kind: "rows"; seq: number; rows: unknown[][] };

export type StreamHandle = { streamId: string; done: Promise<StreamSummary> };

const FLUSH_MS = 100;

/**
 * Stream a SQL result. `onRows` receives NEW rows appended since the last call
 * (batched at most every 100 ms), plus the running total. Stop = invoke
 * `cancel_query` for the connection; `done` then resolves with `cancelled`.
 */
export function runSqlStream(opts: {
  sql: string;
  connectionId?: string | null;
  maxRows: number;
  maxBytes?: number;
  chunkRows?: number;
  onColumns(columns: string[]): void;
  onRows(rows: unknown[][], totalSoFar: number): void;
}): StreamHandle {
  const streamId = crypto.randomUUID(); // 36 chars, [0-9a-f-]
  let pending: unknown[][] = [];
  let total = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    opts.onRows(batch, total);
  };

  const onEvent = new Channel<StreamEvent>();
  onEvent.onmessage = (ev) => {
    if (ev.kind === "columns") {
      opts.onColumns(ev.columns);
      return;
    }
    for (const r of ev.rows) pending.push(r);
    total += ev.rows.length;
    void invoke("stream_ack", { streamId, seq: ev.seq }).catch(() => undefined);
    timer ??= setTimeout(flush, FLUSH_MS);
  };

  const done = invoke<StreamSummary>("run_sql_stream", {
    sql: opts.sql,
    connectionId: opts.connectionId ?? undefined,
    streamId,
    maxRows: opts.maxRows,
    maxBytes: opts.maxBytes,
    chunkRows: opts.chunkRows,
    onEvent,
  }).then(
    (s) => {
      flush();
      return s;
    },
    (e) => {
      flush();
      throw e;
    },
  );
  return { streamId, done };
}

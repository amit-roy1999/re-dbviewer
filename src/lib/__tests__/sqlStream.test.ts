import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ channel: null as any, resolve: null as any }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: any;
    constructor() {
      h.channel = this;
    }
  },
  invoke: vi.fn((cmd: string) =>
    cmd === "run_sql_stream"
      ? new Promise((res, rej) => (h.resolve = { res, rej }))
      : Promise.resolve(),
  ),
}));
import { invoke } from "@tauri-apps/api/core";
import { runSqlStream } from "../sqlStream";

describe("runSqlStream", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("acks each chunk, batches onRows, returns summary", async () => {
    const onColumns = vi.fn();
    const onRows = vi.fn();
    const { streamId, done } = runSqlStream({ sql: "select 1", maxRows: 10, onColumns, onRows });
    expect(streamId).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    h.channel.onmessage({ kind: "columns", columns: ["a"] });
    h.channel.onmessage({ kind: "rows", seq: 1, rows: [[1], [2]] });
    h.channel.onmessage({ kind: "rows", seq: 2, rows: [[3]] });
    expect(onColumns).toHaveBeenCalledWith(["a"]);
    expect(invoke).toHaveBeenCalledWith("stream_ack", { streamId, seq: 1 });
    expect(invoke).toHaveBeenCalledWith("stream_ack", { streamId, seq: 2 });
    expect(onRows).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(onRows).toHaveBeenCalledOnce();
    expect(onRows).toHaveBeenCalledWith([[1], [2], [3]], 3);
    h.channel.onmessage({ kind: "rows", seq: 3, rows: [[4]] });
    const s = { rows: 4, truncated: false, cancelled: false, rowsAffected: null, error: null };
    h.resolve.res(s);
    await expect(done).resolves.toEqual(s);
    expect(onRows).toHaveBeenLastCalledWith([[4]], 4); // flushed on completion
  });

  it("rejects when the command fails before any chunk", async () => {
    const { done } = runSqlStream({ sql: "x", maxRows: 1, onColumns: vi.fn(), onRows: vi.fn() });
    h.resolve.rej("syntax error");
    await expect(done).rejects.toBe("syntax error");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class { onmessage: ((e: unknown) => void) | null = null; },
}));

import { redisApi } from "../redisApi";

describe("redisApi", () => {
  beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(null); });

  it("wraps commands with connectionId", async () => {
    const api = redisApi("c1");
    await api.scan("0", "*", 1000, true);
    expect(invoke).toHaveBeenLastCalledWith("redis_scan", { connectionId: "c1", cursor: "0", pattern: "*", count: 1000, types: true });
    await api.members("k", "hash", "0", 200, "a*");
    expect(invoke).toHaveBeenLastCalledWith("redis_members", { connectionId: "c1", key: "k", kind: "hash", cursor: "0", count: 200, pattern: "a*" });
    await api.memberWrite("k", { op: "hashDel", fields: ["f"] });
    expect(invoke).toHaveBeenLastCalledWith("redis_member_write", { connectionId: "c1", key: "k", op: { op: "hashDel", fields: ["f"] }, create: false });
    await api.expire("k", null);
    expect(invoke).toHaveBeenLastCalledWith("redis_expire", { connectionId: "c1", key: "k", ttlMs: null });
    await api.rename("a", "b");
    expect(invoke).toHaveBeenLastCalledWith("redis_rename", { connectionId: "c1", from: "a", to: "b" });
    await api.slowlogReset();
    expect(invoke).toHaveBeenLastCalledWith("redis_slowlog_reset", { connectionId: "c1" });
    await api.classify("GET a");
    expect(invoke).toHaveBeenLastCalledWith("redis_classify", { connectionId: "c1", line: "GET a" });
  });

  it("runs and cancels jobs", async () => {
    const api = redisApi("c1");
    const onEvent = vi.fn();
    const job = api.bulk({ pattern: "a*", action: "count" }, onEvent);
    expect(job.jobId).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    const [cmd, args] = invoke.mock.calls[0];
    expect(cmd).toBe("redis_bulk");
    expect(args).toMatchObject({ connectionId: "c1", pattern: "a*", action: "count", jobId: job.jobId });
    args.onEvent.onmessage({ kind: "progress", scanned: 1, total: 2 });
    expect(onEvent).toHaveBeenCalledWith({ kind: "progress", scanned: 1, total: 2 });
    await job.cancel();
    expect(invoke).toHaveBeenLastCalledWith("redis_job_cancel", { connectionId: "c1", jobId: job.jobId });
  });
});

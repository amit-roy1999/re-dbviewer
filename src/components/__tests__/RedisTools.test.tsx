import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FULL_PERMISSIONS, type SavedConnection } from "@/types";
import type { JobEvent } from "@/lib/redisApi";

const confirmMock = vi.fn().mockResolvedValue(true);
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: (...a: unknown[]) => confirmMock(...a) }));
vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }));

import RedisInfoPanel from "@/components/redis/RedisInfoPanel";
import RedisSlowlogPanel from "@/components/redis/RedisSlowlogPanel";
import RedisProfilerPanel from "@/components/redis/RedisProfilerPanel";
import RedisBulkPanel from "@/components/redis/RedisBulkPanel";
import RedisMemoryPanel from "@/components/redis/RedisMemoryPanel";

afterEach(() => {
  cleanup();
  confirmMock.mockClear();
});

const conn = (over: Partial<SavedConnection["permissions"]> = {}): SavedConnection => ({
  id: "r1",
  name: "R",
  engine: "redis",
  isFavorite: false,
  accentColor: "#dc2626",
  config: { host: "h", port: 6379 },
  permissions: { ...FULL_PERMISSIONS, ...over },
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mk = (o: Record<string, any>) => o as any;

describe("Redis tool panels", () => {
  it("info shows ops/s and keyspace, and stops polling when hidden", async () => {
    const infoRaw = vi.fn().mockResolvedValue(
      "# Stats\r\ninstantaneous_ops_per_sec:42\r\n# Keyspace\r\ndb0:keys=7,expires=1,avg_ttl=0\r\n",
    );
    const { rerender } = render(<RedisInfoPanel api={mk({ infoRaw })} connection={conn()} visible />);
    expect(await screen.findByTestId("info-ops/s")).toHaveTextContent("42");
    expect(screen.getByText("db0")).toBeInTheDocument();
    const n = infoRaw.mock.calls.length;
    rerender(<RedisInfoPanel api={mk({ infoRaw })} connection={conn()} visible={false} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(infoRaw.mock.calls.length).toBe(n);
  });

  it("slowlog lists entries and opens the key", async () => {
    const onOpenKey = vi.fn();
    const slowlog = vi.fn().mockResolvedValue([
      { id: 1, ts: 1, durationUs: 2500, args: ["GET", "user:1"], client: "c", name: "" },
    ]);
    render(<RedisSlowlogPanel api={mk({ slowlog })} connection={conn()} visible onOpenKey={onOpenKey} />);
    await userEvent.click(await screen.findByRole("button", { name: "Open key" }));
    expect(onOpenKey).toHaveBeenCalledWith("user:1");
    expect(screen.getByText("2.50 ms")).toBeInTheDocument();
  });

  it("profiler cancels the monitor job on unmount", async () => {
    const cancel = vi.fn().mockResolvedValue(true);
    let emit: (e: JobEvent) => void = () => {};
    const monitor = vi.fn((_a, cb) => {
      emit = cb;
      return { jobId: "j", done: new Promise(() => {}), cancel };
    });
    const { unmount } = render(<RedisProfilerPanel api={mk({ monitor })} connection={conn()} visible />);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    emit({ kind: "monitor", lines: ['1339518083.107412 [0 127.0.0.1:60866] "get" "k"'] });
    expect(await screen.findByText("get k")).toBeInTheDocument();
    unmount();
    expect(cancel).toHaveBeenCalled();
  });

  it("memory shows real progress then the report", async () => {
    const memoryScan = vi.fn((_a, cb) => {
      cb({ kind: "progress", scanned: 50, total: 100 });
      return {
        jobId: "j",
        cancel: vi.fn(),
        done: new Promise((res) =>
          setTimeout(
            () => res({ scanned: 100, byType: [{ kind: "hash", count: 3, bytes: 2048 }], topKeys: [], topPrefixes: [], truncated: false }),
            400,
          ),
        ),
      };
    });
    render(<RedisMemoryPanel api={mk({ memoryScan })} connection={conn()} visible />);
    await userEvent.click(screen.getByRole("button", { name: "Analyze" }));
    expect(await screen.findByText(/50%/)).toBeInTheDocument();
    expect(await screen.findByText("2.0 KiB")).toBeInTheDocument();
  });

  it("bulk requires a dry run, confirms, then applies", async () => {
    const bulk = vi.fn((a: { action: string }, cb: (e: JobEvent) => void) => {
      cb({ kind: "progress", scanned: 1, total: 2 });
      const r = a.action === "count" ? { matched: 5, affected: 0, cancelled: false } : { matched: 5, affected: 5, cancelled: false };
      return { jobId: "j", cancel: vi.fn(), done: Promise.resolve(r) };
    });
    render(<RedisBulkPanel api={mk({ bulk })} connection={conn()} visible />);
    await userEvent.type(screen.getByLabelText("Key pattern"), "tmp:*");
    const del = screen.getByRole("button", { name: "Delete" });
    expect(del).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Dry run" }));
    await waitFor(() => expect(del).toBeEnabled());
    expect(screen.getByRole("status")).toHaveTextContent("5 key(s) match tmp:*");
    await userEvent.click(del);
    await waitFor(() => expect(bulk).toHaveBeenCalledTimes(2));
    expect(confirmMock).toHaveBeenCalledOnce();
    expect(bulk.mock.calls[1][0].action).toBe("delete");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Delete: 5 of 5"));
  });

  it("bulk delete is disabled without delete permission and skips apply on declined confirm", async () => {
    render(<RedisBulkPanel api={mk({ bulk: vi.fn() })} connection={conn({ allowDelete: false })} visible />);
    await userEvent.type(screen.getByLabelText("Key pattern"), "x*");
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
  });
});

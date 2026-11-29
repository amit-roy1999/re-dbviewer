import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn().mockResolvedValue(true) }));
vi.mock("@/components/mongo/MongoCodeEditor", () => ({ MongoCodeEditor: () => <textarea /> }));

import { MongoExplainDialog } from "@/components/mongo/MongoExplainDialog";
import { MongoStructure } from "@/components/mongo/MongoStructure";
import type { MongoApi } from "@/lib/mongoApi";
import { FULL_PERMISSIONS } from "@/types";

afterEach(cleanup);
const asApi = (m: unknown) => m as MongoApi;
const COLLSCAN = { queryPlanner: { winningPlan: { stage: "COLLSCAN" } }, executionStats: { nReturned: 1 } };

describe("MongoExplainDialog index advice", () => {
  const req = { filter: { status: "a" }, sort: { placedAt: -1 } };
  it("suggests an index and creates it after confirm", async () => {
    const api = { createIndex: vi.fn().mockResolvedValue("ok") };
    render(<MongoExplainDialog explain={COLLSCAN} onClose={() => {}} request={req} api={asApi(api)} db="d" coll="c" canCreateIndex safeMode />);
    expect(screen.getByTestId("mongo-explain-suggestion").textContent).toContain("status");
    await userEvent.click(screen.getByTestId("mongo-explain-create-index"));
    await waitFor(() => expect(api.createIndex).toHaveBeenCalledWith("d", "c", { keys: { status: 1, placedAt: -1 } }));
  });
  it("hides Create index without DDL permission", () => {
    render(<MongoExplainDialog explain={COLLSCAN} onClose={() => {}} request={req} api={asApi({})} db="d" coll="c" canCreateIndex={false} />);
    expect(screen.getByTestId("mongo-explain-suggestion")).toBeTruthy();
    expect(screen.queryByTestId("mongo-explain-create-index")).toBeNull();
  });
});

describe("MongoStructure usage + stats", () => {
  const base = { db: "d", coll: "c", onViewChange: () => {}, permissions: FULL_PERMISSIONS, safeMode: false };
  it("shows $indexStats usage per index", async () => {
    const api = {
      listIndexes: vi.fn().mockResolvedValue([{ name: "_id_", key: { _id: 1 } }, { name: "a_1", key: { a: 1 } }]),
      aggregate: vi.fn().mockResolvedValue({ docs: [{ name: "a_1", accesses: { ops: { $numberLong: "0" }, since: { $date: "2026-01-02T00:00:00Z" } } }] }),
    };
    render(<MongoStructure {...base} api={asApi(api)} view="indexes" />);
    await waitFor(() => expect(screen.getByTestId("mongo-index-usage-a_1").textContent).toContain("0 ops since 2026-01-02"));
    expect(api.aggregate.mock.calls[0][2]).toEqual([{ $indexStats: {} }]);
    expect(screen.getByTestId("mongo-index-usage-_id_").textContent).toBe("—");
  });
  it("shows capped and time-series options", async () => {
    const api = { collStats: vi.fn().mockResolvedValue({ capped: true, maxSize: 4096, max: 10, timeseries: { bucketsNs: "x" } }) };
    render(<MongoStructure {...base} api={asApi(api)} view="stats" />);
    await waitFor(() => expect(screen.getByTestId("mongo-stats-options").textContent).toContain("4,096"));
    expect(screen.getByTestId("mongo-stats-options").textContent).toContain("Time series bucketsNs");
  });
});

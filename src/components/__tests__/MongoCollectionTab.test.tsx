import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn().mockResolvedValue(true) }));
// CodeMirror needs layout APIs jsdom lacks; a textarea keeps the editor contract.
vi.mock("@/components/mongo/MongoCodeEditor", () => ({
  MongoCodeEditor: ({ value, onChange, testId }: { value: string; onChange: (v: string) => void; testId?: string }) => (
    <textarea data-testid={testId} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

import { MongoCollectionTab } from "@/components/mongo/MongoCollectionTab";
import { MongoDocEditor } from "@/components/mongo/MongoDocEditor";
import type { MongoApi } from "@/lib/mongoApi";
import { FULL_PERMISSIONS } from "@/types";

afterEach(cleanup);

const DOCS = [
  { _id: { $oid: "65a1b2c3d4e5f60718293a4b" }, name: "Ada", age: 36 },
  { _id: { $oid: "65a1b2c3d4e5f60718293a4c" }, name: "Alan", age: 41 },
];

function fakeApi() {
  return {
    find: vi.fn().mockResolvedValue({ docs: DOCS, total: 2, elapsedMs: 3, summary: null }),
    explain: vi.fn().mockResolvedValue({ queryPlanner: { winningPlan: { stage: "COLLSCAN" } }, executionStats: { nReturned: 2 } }),
    insert: vi.fn().mockResolvedValue({ insertedCount: 1 }),
    updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    deleteByIds: vi.fn().mockResolvedValue({ deletedCount: 1 }),
    cancel: vi.fn(),
  };
}
const asApi = (m: ReturnType<typeof fakeApi>) => m as unknown as MongoApi;

describe("MongoCollectionTab", () => {
  beforeEach(() => localStorage.clear());

  it("loads documents and applies a mongosh-style filter, sort and projection", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<MongoCollectionTab api={asApi(api)} db="shop" coll="users" readOnly={false} permissions={FULL_PERMISSIONS} safeMode={false} />);
    await waitFor(() => expect(screen.getByTestId("mongo-json-view")).toHaveTextContent("Ada")); // JSON is the default
    expect(screen.queryByTestId("result-grid")).toBeNull();
    await user.click(screen.getByTestId("mongo-view-table"));
    await waitFor(() => expect(screen.getByTestId("result-grid")).toHaveTextContent("Ada"));
    expect(screen.getByTestId("mongo-pager")).toHaveTextContent("1–2 of 2");

    await user.type(screen.getByTestId("mongo-filter"), "{{ age: {{ $gt: 40 } }");
    await user.type(screen.getByTestId("mongo-sort"), "{{ age: -1 }");
    await user.type(screen.getByTestId("mongo-project"), "{{ name: 1 }");
    await user.click(screen.getByTestId("mongo-find"));
    await waitFor(() => expect(api.find).toHaveBeenCalledTimes(2));
    expect(api.find.mock.calls[1][0]).toMatchObject({
      db: "shop",
      coll: "users",
      filter: { age: { $gt: 40 } },
      sort: { age: -1 },
      projection: { name: 1 },
      skip: 0,
    });
  });

  it("shows a parse error instead of querying", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<MongoCollectionTab api={asApi(api)} db="shop" coll="users" readOnly={false} permissions={FULL_PERMISSIONS} safeMode={false} />);
    await waitFor(() => expect(api.find).toHaveBeenCalledTimes(1));
    await user.type(screen.getByTestId("mongo-filter"), "{{ age: ");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/unexpected end/i);
    expect(api.find).toHaveBeenCalledTimes(1);
  });

  it("switches to the JSON view and hides Insert on read-only views", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<MongoCollectionTab api={asApi(api)} db="shop" coll="v" readOnly permissions={FULL_PERMISSIONS} safeMode={false} />);
    await waitFor(() => expect(api.find).toHaveBeenCalled());
    expect(screen.queryByTestId("mongo-insert")).toBeNull();
    await user.click(screen.getByTestId("mongo-view-table"));
    await user.click(screen.getByTestId("mongo-view-json"));
    expect(screen.getByTestId("mongo-json-view")).toHaveTextContent('ObjectId("65a1b2c3d4e5f60718293a4b")');
  });

  it("inserts through the document editor", async () => {
    const api = fakeApi();
    const user = userEvent.setup();
    render(<MongoCollectionTab api={asApi(api)} db="shop" coll="users" readOnly={false} permissions={FULL_PERMISSIONS} safeMode={false} />);
    await waitFor(() => expect(api.find).toHaveBeenCalled());
    await user.click(screen.getByTestId("mongo-insert"));
    const box = await screen.findByTestId("mongo-doc-editor-text");
    await user.clear(box);
    await user.type(box, '{{ name: "Grace", at: ISODate("2026-01-01") }');
    await user.click(screen.getByTestId("mongo-doc-save"));
    await waitFor(() => expect(api.insert).toHaveBeenCalled());
    expect(api.insert.mock.calls[0]).toEqual([
      "shop",
      "users",
      [{ name: "Grace", at: { $date: "2026-01-01T00:00:00.000Z" } }],
    ]);
  });
});

describe("MongoDocEditor", () => {
  it("requires _id when editing and reports parse errors", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <MongoDocEditor request={{ mode: "edit", coll: "users", doc: { _id: 1, a: 1 } }} onClose={vi.fn()} onSave={onSave} />,
    );
    const box = screen.getByTestId("mongo-doc-editor-text");
    expect(box).toHaveValue("{\n  _id: 1,\n  a: 1\n}");
    await user.clear(box);
    await user.type(box, "{{ a: 2 }");
    await user.click(screen.getByTestId("mongo-doc-save"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/keep its _id/);
    await user.clear(box);
    await user.type(box, "{{ _id: 1, a: }");
    await user.click(screen.getByTestId("mongo-doc-save"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/unexpected/);
    await user.clear(box);
    await user.type(box, "{{ _id: 1, a: 3 }");
    await user.click(screen.getByTestId("mongo-doc-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("edit", [{ _id: 1, a: 3 }]));
  });

  it("inserts many from an array", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<MongoDocEditor request={{ mode: "insert", coll: "c", doc: {} }} onClose={vi.fn()} onSave={onSave} />);
    const box = screen.getByTestId("mongo-doc-editor-text");
    await user.clear(box);
    await user.type(box, "[[{{ a: 1 }, {{ a: 2 }]");
    await user.click(screen.getByTestId("mongo-doc-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("insert", [{ a: 1 }, { a: 2 }]));
  });
});

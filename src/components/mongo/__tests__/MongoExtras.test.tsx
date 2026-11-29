import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const dlg = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
}));
vi.mock("@tauri-apps/plugin-dialog", () => dlg);
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { MongoGridFsTab } from "@/components/mongo/MongoGridFsTab";
import { MongoWatchTab } from "@/components/mongo/MongoWatchTab";
import { MongoCreateCollectionDialog } from "@/components/mongo/MongoCreateCollectionDialog";
import type { MongoApi, WatchEvent } from "@/lib/mongoApi";
import { FULL_PERMISSIONS } from "@/types";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const asApi = (m: unknown) => m as MongoApi;
const FILE = { id: { $oid: "a1" }, filename: "a.png", length: 2048, chunkSize: 255, uploadDate: "2026-01-01", contentType: "image/png", metadata: null };

describe("MongoGridFsTab", () => {
  it("lists, uploads with real progress, cancels, and deletes with confirm", async () => {
    let onP: (p: { done: number; total: number }) => void = () => {};
    let finish: () => void = () => {};
    const cancel = vi.fn().mockResolvedValue(true);
    const api = {
      gridfsList: vi.fn().mockResolvedValue({ files: [FILE], total: 1 }),
      gridfsUpload: vi.fn((_d, _b, _p, cb) => {
        onP = cb;
        return { transferId: "t", cancel, done: new Promise<void>((r) => (finish = r)) };
      }),
      gridfsDelete: vi.fn().mockResolvedValue(undefined),
    };
    dlg.open.mockResolvedValue("/tmp/x.bin");
    const user = userEvent.setup();
    render(<MongoGridFsTab api={asApi(api)} db="d" bucket="fs" permissions={FULL_PERMISSIONS} safeMode={false} />);
    await waitFor(() => expect(screen.getAllByTestId("gridfs-row")).toHaveLength(1));
    await user.click(screen.getByTestId("gridfs-upload"));
    await waitFor(() => expect(screen.getByTestId("gridfs-progress")).toBeInTheDocument());
    act(() => onP({ done: 50, total: 100 }));
    expect(screen.getByTestId("gridfs-progress")).toHaveTextContent("50%");
    await user.click(screen.getByTestId("gridfs-cancel"));
    expect(cancel).toHaveBeenCalled();
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByTestId("gridfs-progress")).toBeNull());
    await user.click(screen.getByTestId("gridfs-delete"));
    await waitFor(() => expect(api.gridfsDelete).toHaveBeenCalledWith("d", "fs", FILE.id));
  });

  it("disables write actions without permissions", async () => {
    const api = { gridfsList: vi.fn().mockResolvedValue({ files: [FILE], total: 1 }) };
    const p = { ...FULL_PERMISSIONS, allowInsert: false, allowUpdate: false, allowDelete: false };
    render(<MongoGridFsTab api={asApi(api)} db="d" bucket="fs" permissions={p} safeMode={false} />);
    await waitFor(() => expect(screen.getAllByTestId("gridfs-row")).toHaveLength(1));
    for (const id of ["gridfs-upload", "gridfs-rename", "gridfs-delete"]) expect(screen.getByTestId(id)).toBeDisabled();
  });
});

describe("MongoWatchTab", () => {
  it("streams events, filters by op, shows JSON detail, pauses and clears", async () => {
    let emit: (e: WatchEvent) => void = () => {};
    const stop = vi.fn().mockResolvedValue(true);
    const api = { watchStart: vi.fn((_r, cb) => ((emit = cb), { watchId: "w", stop, done: new Promise(() => {}) })) };
    const user = userEvent.setup();
    render(<MongoWatchTab api={asApi(api)} db="d" coll="c" />);
    await user.click(screen.getByTestId("watch-start"));
    act(() =>
      emit({
        type: "batch",
        events: [
          { operationType: "insert", ns: { db: "d", coll: "c" }, documentKey: { _id: 1 } },
          { operationType: "delete", ns: { db: "d", coll: "c" }, documentKey: { _id: 2 } },
        ],
      }),
    );
    expect(screen.getAllByTestId("watch-row")).toHaveLength(2);
    await user.selectOptions(screen.getByTestId("watch-op"), "delete");
    expect(screen.getAllByTestId("watch-row")).toHaveLength(1);
    await user.click(screen.getByTestId("watch-row"));
    expect(screen.getByTestId("watch-detail")).toHaveTextContent('"operationType": "delete"');
    await user.click(screen.getByTestId("watch-pause"));
    act(() => emit({ type: "batch", events: [{ operationType: "delete", documentKey: { _id: 3 } }] }));
    expect(screen.getAllByTestId("watch-row")).toHaveLength(1);
    await user.click(screen.getByTestId("watch-pause"));
    expect(screen.getAllByTestId("watch-row")).toHaveLength(2);
    await user.click(screen.getByTestId("watch-stop"));
    expect(stop).toHaveBeenCalled();
    await user.click(screen.getByTestId("watch-clear"));
    expect(screen.queryAllByTestId("watch-row")).toHaveLength(0);
  });

  it("shows a runtime error event (standalone server) even though the command resolves", async () => {
    const msg = "Change streams need a replica set or sharded cluster";
    const api = {
      watchStart: vi.fn((_r, cb) => {
        cb({ type: "error", message: msg });
        cb({ type: "ended", reason: "error" });
        return { watchId: "w", stop: vi.fn(), done: Promise.resolve() };
      }),
    };
    const user = userEvent.setup();
    render(<MongoWatchTab api={asApi(api)} db="d" coll="c" />);
    await user.click(screen.getByTestId("watch-start"));
    expect(screen.getByTestId("watch-error")).toHaveTextContent(msg);
    await waitFor(() => expect(screen.getByTestId("watch-start")).toBeInTheDocument());
    expect(screen.getByTestId("watch-error")).toHaveTextContent(msg);
  });

  it("rejects an invalid pipeline without starting", async () => {
    const api = { watchStart: vi.fn() };
    const user = userEvent.setup();
    render(<MongoWatchTab api={asApi(api)} db="d" />);
    await user.type(screen.getByTestId("watch-pipeline"), "{{}");
    await user.click(screen.getByTestId("watch-start"));
    expect(api.watchStart).not.toHaveBeenCalled();
    expect(screen.getByTestId("watch-error")).toBeInTheDocument();
  });
});

describe("MongoCreateCollectionDialog", () => {
  const mk = (api: unknown, p = FULL_PERMISSIONS) => (
    <MongoCreateCollectionDialog open db="d" api={asApi(api)} permissions={p} safeMode={false} onClose={() => {}} />
  );
  it("validates capped size and submits options", async () => {
    const api = { createCollection: vi.fn().mockResolvedValue(undefined) };
    const user = userEvent.setup();
    render(mk(api));
    await user.type(screen.getByTestId("cc-name"), "logs");
    await user.selectOptions(screen.getByTestId("cc-kind"), "capped");
    await user.type(screen.getByTestId("cc-size"), "100");
    expect(screen.getByTestId("cc-create")).toBeDisabled();
    await user.clear(screen.getByTestId("cc-size"));
    await user.type(screen.getByTestId("cc-size"), "8192");
    await user.click(screen.getByTestId("cc-create"));
    await waitFor(() => expect(api.createCollection).toHaveBeenCalledWith("d", "logs", { kind: "capped", sizeBytes: 8192, maxDocs: undefined }));
  });
  it("creates a standard collection with no options and is gated by DDL", async () => {
    const api = { createCollection: vi.fn().mockResolvedValue(undefined) };
    const user = userEvent.setup();
    const { unmount } = render(mk(api));
    await user.type(screen.getByTestId("cc-name"), "x");
    await user.click(screen.getByTestId("cc-create"));
    await waitFor(() => expect(api.createCollection).toHaveBeenCalledWith("d", "x", undefined));
    unmount();
    render(mk(api, { ...FULL_PERMISSIONS, allowDdl: false }));
    await user.type(screen.getByTestId("cc-name"), "y");
    expect(screen.getByTestId("cc-create")).toBeDisabled();
  });
});

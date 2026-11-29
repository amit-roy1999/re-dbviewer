import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
const confirmMock = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: (...a: unknown[]) => confirmMock(...a) }));

import { SavedQueriesPanel, relativeTime } from "../SavedQueriesPanel";

const mk = (id: string, name: string, updatedAt = Date.now()) =>
  ({ id, name, updatedAt, createdAt: updatedAt, connectionId: "c", engine: "sqlite", model: {}, sqlSnapshot: "" }) as never;

function setup(over = {}) {
  const p = {
    items: [mk("a", "Alpha"), mk("b", "Beta")],
    activeId: "a",
    dirty: true,
    onOpen: vi.fn(),
    onRename: vi.fn().mockResolvedValue(undefined),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onExport: vi.fn(),
    onImport: vi.fn(),
    ...over,
  };
  render(<SavedQueriesPanel {...p} />);
  return p;
}

describe("SavedQueriesPanel", () => {
  afterEach(() => { cleanup(); confirmMock.mockReset(); });

  it("lists, filters, opens, marks active+dirty", async () => {
    const p = setup();
    expect(screen.getByLabelText("unsaved changes")).toBeInTheDocument();
    await userEvent.type(screen.getByTestId("vqb-saved-search"), "bet");
    expect(screen.queryByTestId("vqb-saved-item-a")).toBeNull();
    await userEvent.click(screen.getByText("Beta"));
    expect(p.onOpen).toHaveBeenCalledWith("b");
  });

  it("renames with Enter, cancels with Escape", async () => {
    const p = setup();
    await userEvent.click(screen.getByTestId("vqb-saved-rename-a"));
    await userEvent.keyboard("{Escape}");
    expect(p.onRename).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("vqb-saved-rename-a"));
    const inp = screen.getByTestId("vqb-saved-rename-input-a");
    await userEvent.clear(inp);
    await userEvent.type(inp, "Gamma{Enter}");
    await waitFor(() => expect(p.onRename).toHaveBeenCalledWith("a", "Gamma"));
  });

  it("duplicate, export, export all, import", async () => {
    const p = setup();
    await userEvent.click(screen.getByTestId("vqb-saved-duplicate-a"));
    await userEvent.click(screen.getByTestId("vqb-saved-export-b"));
    await userEvent.click(screen.getByTestId("vqb-export-all"));
    await userEvent.click(screen.getByTestId("vqb-import"));
    expect(p.onDuplicate).toHaveBeenCalledWith("a");
    expect(p.onExport).toHaveBeenNthCalledWith(1, "b");
    expect(p.onExport).toHaveBeenNthCalledWith(2, "all");
    expect(p.onImport).toHaveBeenCalled();
  });

  it("delete only after confirm", async () => {
    const p = setup();
    confirmMock.mockResolvedValueOnce(false);
    await userEvent.click(screen.getByTestId("vqb-saved-delete-a"));
    expect(p.onDelete).not.toHaveBeenCalled();
    confirmMock.mockResolvedValueOnce(true);
    await userEvent.click(screen.getByTestId("vqb-saved-delete-a"));
    await waitFor(() => expect(p.onDelete).toHaveBeenCalledWith("a"));
  });

  it("relativeTime", () => {
    expect(relativeTime(0, 120_000)).toBe("2 min ago");
  });
});

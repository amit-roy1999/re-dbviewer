import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.mock("@/lib/saveFile", () => ({
  saveTextFile: vi.fn().mockResolvedValue("/tmp/x"),
  saveBytesFile: vi.fn().mockResolvedValue("/tmp/x"),
}));
vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));

import { ColumnCopyDialog } from "@/components/ColumnCopyDialog";
import { saveBytesFile, saveTextFile } from "@/lib/saveFile";

const base = { open: true, onClose: () => {}, column: "name", values: ["a", "b,c", null] };

describe("ColumnCopyDialog", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders values and no source switch without loadAll", () => {
    render(<ColumnCopyDialog {...base} />);
    expect(screen.getByText("3 values")).toBeInTheDocument();
    expect(screen.getByTestId("column-copy-preview")).toHaveTextContent('["a", "b,c", null]');
    expect(screen.queryByTestId("copy-source-all")).not.toBeInTheDocument();
  });

  it("loads whole table and unique, shows truncated note", async () => {
    const loadAll = vi
      .fn()
      .mockResolvedValueOnce({ values: [1, 2, 3, 4, 5], truncated: true })
      .mockResolvedValueOnce({ values: [1, 2], truncated: false });
    render(<ColumnCopyDialog {...base} loadAll={loadAll} />);
    expect(screen.getByTestId("copy-source-loaded")).toHaveTextContent("Loaded rows (3)");
    await userEvent.click(screen.getByTestId("copy-source-all"));
    expect(loadAll).toHaveBeenCalledWith("all");
    expect(await screen.findByText("5 values")).toBeInTheDocument();
    expect(screen.getByTestId("copy-truncated")).toHaveTextContent("Showing first 100,000");
    await userEvent.click(screen.getByTestId("copy-source-unique"));
    expect(loadAll).toHaveBeenLastCalledWith("unique");
    expect(await screen.findByText("2 values")).toBeInTheDocument();
    expect(screen.queryByTestId("copy-truncated")).not.toBeInTheDocument();
  });

  it("initialSource auto-loads", async () => {
    const loadAll = vi.fn().mockResolvedValue({ values: ["z"], truncated: false });
    render(<ColumnCopyDialog {...base} loadAll={loadAll} initialSource="unique" />);
    await waitFor(() => expect(loadAll).toHaveBeenCalledWith("unique"));
    expect(await screen.findByText("1 values")).toBeInTheDocument();
  });

  it("exports text, csv and xlsx", async () => {
    render(<ColumnCopyDialog {...base} />);
    await userEvent.click(screen.getByTestId("column-export-text"));
    await waitFor(() =>
      expect(saveTextFile).toHaveBeenCalledWith({
        defaultName: "name.json",
        extensions: ["json"],
        contents: '["a", "b,c", null]',
      }),
    );
    await userEvent.click(screen.getByTestId("column-export-csv"));
    await waitFor(() =>
      expect(saveTextFile).toHaveBeenLastCalledWith({
        defaultName: "name.csv",
        extensions: ["csv"],
        contents: 'name\na\n"b,c"\n',
      }),
    );
    await userEvent.click(screen.getByTestId("column-export-xlsx"));
    await waitFor(() => expect(saveBytesFile).toHaveBeenCalled());
    expect(vi.mocked(saveBytesFile).mock.calls[0][0].defaultName).toBe("name.xlsx");
  });
});

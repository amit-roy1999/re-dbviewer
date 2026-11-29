import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }));
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

import { RecordPanel, type RecordPanelProps } from "@/components/grid/RecordPanel";
import { copyText } from "@/lib/clipboard";

const result = {
  columns: ["id", "name", "owner_id"],
  rows: [
    [1, "Ada", 10],
    [2, "Alan", 20],
  ],
  rowsAffected: null,
};
const visibleCols = result.columns.map((name, index) => ({ name, index }));

function setup(over: Partial<RecordPanelProps> = {}) {
  const props: RecordPanelProps = {
    result,
    visibleCols,
    rowIndex: 0,
    offset: 0,
    columnsMeta: [
      { name: "id", dataType: "INT", nullable: false, defaultValue: null, isPk: true },
      { name: "name", dataType: "TEXT", nullable: true, defaultValue: null, isPk: false },
      { name: "owner_id", dataType: "INT", nullable: true, defaultValue: null, isPk: false },
    ],
    foreignKeys: [{ name: "fk", columns: ["owner_id"], refTable: "users", refColumns: ["id"] }],
    onCellEdit: vi.fn(),
    onSetNull: vi.fn(),
    onOpenReferenced: vi.fn(),
    onNavigate: vi.fn(),
    onFocusColumn: vi.fn(),
    ...over,
  };
  render(<RecordPanel {...props} />);
  return props;
}

describe("RecordPanel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders every visible column with its value", () => {
    setup();
    expect(screen.getByTestId("record-field-id")).toHaveValue("1");
    expect(screen.getByTestId("record-field-name")).toHaveValue("Ada");
    expect(screen.getByTestId("record-field-owner_id")).toHaveValue("10");
    expect(screen.getByTestId("record-title")).toHaveTextContent("Row 1 of 2");
  });

  it("next / prev call onNavigate", async () => {
    const p = setup({ rowIndex: 0 });
    await userEvent.click(screen.getByTestId("record-next"));
    expect(p.onNavigate).toHaveBeenCalledWith(1);
    expect(screen.getByTestId("record-prev")).toBeDisabled();
  });

  it("editing a field commits once with the new text", () => {
    const p = setup();
    const input = screen.getByTestId("record-field-name");
    fireEvent.change(input, { target: { value: "Grace" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(p.onCellEdit).toHaveBeenCalledTimes(1);
    expect(p.onCellEdit).toHaveBeenCalledWith(0, "name", "Grace");
  });

  it("PK field is read-only and all fields are disabled without onCellEdit", () => {
    setup();
    expect(screen.getByTestId("record-field-id")).toBeDisabled();
    cleanup();
    setup({ onCellEdit: undefined });
    expect(screen.getByTestId("record-field-name")).toBeDisabled();
  });

  it("FK Open calls onOpenReferenced with the filters", async () => {
    const p = setup();
    await userEvent.click(screen.getByTestId("record-open-owner_id"));
    expect(p.onOpenReferenced).toHaveBeenCalledWith("users", [
      { column: "id", op: "eq", value: "10", join: undefined },
    ]);
  });

  it("NULL button respects pk / nullable rules and calls onSetNull", async () => {
    const p = setup();
    expect(screen.queryByTestId("record-null-id")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("record-null-name"));
    expect(p.onSetNull).toHaveBeenCalledWith(0, "name");
  });

  it("shows queued override values and copies the row", async () => {
    setup({ cellOverride: (_r, c) => (c === "name" ? "Queued" : undefined) });
    expect(screen.getByTestId("record-field-name")).toHaveValue("Queued");
    await userEvent.click(screen.getByTestId("record-copy-tsv"));
    expect(copyText).toHaveBeenCalledWith("id\tname\towner_id\n1\tQueued\t10");
  });

  it("shows an empty state when the row does not exist", () => {
    setup({ rowIndex: 9 });
    expect(screen.getByTestId("record-panel")).toHaveTextContent("Select a cell");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

import { ResultGrid } from "@/components/ResultGrid";
import { sampleResult } from "@/lib/__tests__/fixtures";

describe("ResultGrid", () => {
  it("renders columns and rows", () => {
    render(<ResultGrid result={sampleResult} />);
    const grid = screen.getByTestId("result-grid");
    expect(grid).toBeInTheDocument();
    expect(grid).toHaveTextContent("id");
    expect(grid).toHaveTextContent("name");
    expect(grid).toHaveTextContent("Ada");
    expect(grid).toHaveTextContent("Alan");
  });
});

describe("ResultGrid empty / DML states", () => {
  afterEach(cleanup);

  it("shows the empty state for an empty SELECT", () => {
    render(<ResultGrid result={{ columns: ["id"], rows: [], rowsAffected: null }} />);
    expect(screen.getByTestId("result-empty")).toHaveTextContent("No rows");
    expect(screen.getByTestId("result-empty")).toHaveTextContent("Adjust filters");
  });

  it("shows rows affected for DML, without the filter hint", () => {
    render(<ResultGrid result={{ columns: [], rows: [], rowsAffected: 3 }} />);
    expect(screen.getByTestId("result-empty")).toHaveTextContent("3 rows affected");
    expect(screen.queryByText(/Adjust filters/)).not.toBeInTheDocument();
    cleanup();
    render(<ResultGrid result={{ columns: [], rows: [], rowsAffected: 1 }} />);
    expect(screen.getByTestId("result-empty")).toHaveTextContent("1 row affected");
  });

  it("summary shows the row count", () => {
    render(<ResultGrid result={sampleResult} />);
    expect(screen.getByTestId("result-summary")).toHaveTextContent("2 rows");
  });
});

describe("ResultGrid column menu", () => {
  afterEach(cleanup);
  const openMenu = () => fireEvent.contextMenu(screen.getByText("name"));
  const item = (name: string) => screen.getByRole("menuitem", { name });

  it("shows Copy values and Custom copy, hides statement/unique by default", () => {
    render(<ResultGrid result={sampleResult} />);
    openMenu();
    expect(item("Copy values")).toBeInTheDocument();
    expect(item("Custom copy…")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Copy as statement" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Show unique values…" })).toBeNull();
  });

  it("Copy as statement copies an IN clause", async () => {
    render(
      <ResultGrid result={sampleResult} exportContext={{ table: "t", engine: "mysql" }} />,
    );
    openMenu();
    await userEvent.click(item("Copy as statement"));
    expect(invoke).toHaveBeenCalledWith("write_clipboard", {
      text: "`name` IN ('Ada', 'Alan')",
    });
  });

  it("Custom copy dialog previews and switches presets", async () => {
    render(<ResultGrid result={sampleResult} />);
    openMenu();
    await userEvent.click(item("Custom copy…"));
    expect(screen.getByTestId("column-copy-preview")).toHaveTextContent('["Ada", "Alan"]');
    await userEvent.click(screen.getByTestId("copy-preset-sql-list"));
    expect(screen.getByTestId("column-copy-preview")).toHaveTextContent("('Ada', 'Alan')");
  });

  it("Show unique values loads, searches and adds a filter", async () => {
    const onLoadUnique = vi.fn().mockResolvedValue([
      { value: "Ada", count: 3 },
      { value: "Alan", count: 1 },
    ]);
    const onAddFilterValue = vi.fn();
    render(
      <ResultGrid
        result={sampleResult}
        onLoadUnique={onLoadUnique}
        onAddFilterValue={onAddFilterValue}
      />,
    );
    openMenu();
    await userEvent.click(item("Show unique values…"));
    expect(onLoadUnique).toHaveBeenCalledWith("name");
    await waitFor(() => expect(screen.getAllByTestId("unique-value-row")).toHaveLength(2));
    expect(screen.getAllByTestId("unique-value-row")[0]).toHaveTextContent("3");
    await userEvent.type(screen.getByTestId("unique-values-search"), "ALAN");
    expect(screen.getAllByTestId("unique-value-row")).toHaveLength(1);
    await userEvent.click(screen.getByTestId("unique-add-filter"));
    expect(onAddFilterValue).toHaveBeenCalledWith("name", "Alan");
  });
});

describe("ResultGrid column menu extras", () => {
  afterEach(cleanup);
  const openMenu = () => fireEvent.contextMenu(screen.getByText("name"));
  const item = (name: string | RegExp) => screen.getByRole("menuitem", { name });
  const none = (name: string | RegExp) =>
    expect(screen.queryByRole("menuitem", { name })).toBeNull();

  it("hides optional items without their props", () => {
    render(<ResultGrid result={sampleResult} />);
    openMenu();
    none(/Sort ascending/);
    none(/^Hide/);
    none("Filter by this column");
    none("Copy all values in table…");
    none(/^Show all columns/);
    expect(item("Reset layout")).toBeInTheDocument();
    expect(item("Resize all columns to fit content")).toBeInTheDocument();
  });

  it("sort / hide / filter / show-all call their handlers", async () => {
    const onSortTo = vi.fn();
    const onHideColumn = vi.fn();
    const onFilterColumn = vi.fn();
    const onResetLayout = vi.fn();
    render(
      <ResultGrid
        result={sampleResult}
        sort={{ column: "name", desc: false }}
        hiddenColumns={["x"]}
        onSortTo={onSortTo}
        onHideColumn={onHideColumn}
        onFilterColumn={onFilterColumn}
        onResetLayout={onResetLayout}
      />,
    );
    openMenu();
    await userEvent.click(item("Sort descending"));
    expect(onSortTo).toHaveBeenCalledWith("name", "desc");
    openMenu();
    await userEvent.click(item(/Sort ascending/));
    expect(onSortTo).toHaveBeenCalledWith("name", "asc");
    openMenu();
    await userEvent.click(item("Clear sort"));
    expect(onSortTo).toHaveBeenCalledWith("name", null);
    openMenu();
    await userEvent.click(item('Hide "name"'));
    expect(onHideColumn).toHaveBeenCalledWith("name");
    openMenu();
    await userEvent.click(item("Filter by this column"));
    expect(onFilterColumn).toHaveBeenCalledWith("name");
    openMenu();
    await userEvent.click(item("Show all columns (1 hidden)"));
    expect(onResetLayout).toHaveBeenCalledTimes(1);
  });

  it("resizes columns and resets layout", async () => {
    const onResetLayout = vi.fn();
    render(<ResultGrid result={sampleResult} onResetLayout={onResetLayout} />);
    const th = () => screen.getByText("name").closest("th")!;
    openMenu();
    await userEvent.click(item("Resize all columns to fixed width"));
    expect(th().style.width).toBe("160px");
    openMenu();
    await userEvent.click(item("Resize all columns to fit content"));
    expect(parseInt(th().style.width)).toBeGreaterThanOrEqual(80);
    openMenu();
    await userEvent.click(item("Reset layout"));
    expect(th().style.width).toBe("");
    expect(onResetLayout).toHaveBeenCalled();
  });

  it("Copy all values in table opens the dialog and loads all", async () => {
    const onLoadColumnValues = vi
      .fn()
      .mockResolvedValue({ values: ["a", "b"], truncated: false });
    render(<ResultGrid result={sampleResult} onLoadColumnValues={onLoadColumnValues} />);
    openMenu();
    await userEvent.click(item("Copy all values in table…"));
    await waitFor(() =>
      expect(onLoadColumnValues).toHaveBeenCalledWith("name", "all", 100000),
    );
    expect(screen.getByTestId("column-copy-preview")).toBeInTheDocument();
  });

  it("Copy all rows as TSV / CSV include the header", async () => {
    render(<ResultGrid result={sampleResult} />);
    openMenu();
    await userEvent.click(item("Copy all rows as TSV (Excel)"));
    expect(invoke).toHaveBeenCalledWith("write_clipboard", {
      text: "id\tname\n1\tAda\n2\tAlan",
    });
    openMenu();
    await userEvent.click(item("Copy all rows as CSV"));
    expect(invoke).toHaveBeenCalledWith("write_clipboard", {
      text: "id,name\n1,Ada\n2,Alan",
    });
  });
});

describe("ResultGrid Set as NULL", () => {
  afterEach(cleanup);
  const meta = (pk: boolean) => [
    { name: "id", dataType: "int", nullable: false, defaultValue: null, isPk: pk },
    { name: "name", dataType: "text", nullable: true, defaultValue: null, isPk: false },
  ];

  it("calls onSetNull for a nullable non-PK cell", async () => {
    const onSetNull = vi.fn();
    render(<ResultGrid result={sampleResult} columnsMeta={meta(true)} onSetNull={onSetNull} />);
    fireEvent.contextMenu(screen.getByText("Alan"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Set as NULL" }));
    expect(onSetNull).toHaveBeenCalledWith(1, "name");
  });

  it("is hidden for PK columns and without the prop", () => {
    const { unmount } = render(
      <ResultGrid result={sampleResult} columnsMeta={meta(true)} onSetNull={vi.fn()} />,
    );
    fireEvent.contextMenu(screen.getByText("Ada").closest("tr")!.querySelectorAll("td")[1]);
    expect(screen.queryByRole("menuitem", { name: "Set as NULL" })).toBeNull();
    unmount();
    render(<ResultGrid result={sampleResult} columnsMeta={meta(false)} />);
    fireEvent.contextMenu(screen.getByText("Ada"));
    expect(screen.queryByRole("menuitem", { name: "Set as NULL" })).toBeNull();
  });
});

describe("ResultGrid cell selection, keyboard and panels", () => {
  const numeric = {
    columns: ["a", "b"],
    rows: [
      [12.5, 7],
      ["40.00", null],
    ],
    rowsAffected: null,
  };
  const cellEl = (r: number, c: number) =>
    document.querySelector<HTMLElement>(`[data-row="${r}"][data-col="${c}"]`)!;
  const down = (r: number, c: number, init: MouseEventInit = {}) =>
    fireEvent.mouseDown(cellEl(r, c), init);
  const key = (k: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(screen.getByRole("grid"), { key: k, ...init });

  beforeEach(() => {
    localStorage.clear();
    vi.mocked(invoke).mockClear();
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("click selects one cell and shows the selection label", () => {
    const onSelectionChange = vi.fn();
    render(<ResultGrid result={sampleResult} onSelectionChange={onSelectionChange} />);
    down(1, 1);
    expect(screen.getByTestId("grid-sel")).toHaveTextContent("Sel 1×1");
    expect(cellEl(1, 1)).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("grid-agg-count")).toBeNull();
    expect(onSelectionChange).toHaveBeenLastCalledWith([1]);
  });

  it("shift-click selects a range with aggregates for numeric cells", () => {
    render(<ResultGrid result={numeric} />);
    down(0, 0);
    down(1, 1, { shiftKey: true });
    expect(screen.getByTestId("grid-sel")).toHaveTextContent("Sel 2×2");
    expect(screen.getByTestId("grid-agg-count")).toHaveTextContent("Count 4");
    expect(screen.getByTestId("grid-agg-nonnull")).toHaveTextContent("Non-null 3");
    expect(screen.getByTestId("grid-agg-sum")).toHaveTextContent("Sum 59.5");
  });

  it("omits numeric aggregates for text cells", () => {
    render(<ResultGrid result={sampleResult} />);
    down(0, 0);
    down(1, 1, { shiftKey: true });
    expect(screen.getByTestId("grid-agg-count")).toHaveTextContent("Count 4");
    expect(screen.queryByTestId("grid-agg-sum")).toBeNull();
  });

  it("drag extends the range", () => {
    render(<ResultGrid result={sampleResult} />);
    down(0, 0);
    fireEvent.mouseEnter(cellEl(1, 1));
    fireEvent.mouseUp(document);
    fireEvent.mouseEnter(cellEl(0, 1)); // after mouseup: no change
    expect(screen.getByTestId("grid-sel")).toHaveTextContent("Sel 2×2");
  });

  it("arrow keys, shift-extend and Tab move the active cell", () => {
    render(<ResultGrid result={sampleResult} />);
    down(0, 0);
    key("ArrowDown");
    expect(cellEl(1, 0)).toHaveAttribute("aria-selected", "true");
    key("ArrowRight");
    expect(cellEl(1, 1)).toHaveAttribute("aria-selected", "true");
    key("ArrowUp", { shiftKey: true });
    expect(screen.getByTestId("grid-sel")).toHaveTextContent("Sel 2×1");
    key("Escape");
    expect(screen.getByTestId("grid-sel")).toHaveTextContent("Sel 1×1");
    key("Tab", { shiftKey: true });
    expect(cellEl(0, 0)).toHaveAttribute("aria-selected", "true");
    key("Tab");
    expect(cellEl(0, 1)).toHaveAttribute("aria-selected", "true");
    key("End", { ctrlKey: true });
    expect(cellEl(1, 1)).toHaveAttribute("aria-selected", "true");
  });

  it("Ctrl+A then Ctrl+C copies TSV; Ctrl+Shift+C adds the header", () => {
    render(<ResultGrid result={sampleResult} />);
    down(0, 0);
    key("a", { ctrlKey: true });
    key("c", { ctrlKey: true });
    expect(invoke).toHaveBeenLastCalledWith("write_clipboard", { text: "1\tAda\n2\tAlan" });
    key("C", { ctrlKey: true, shiftKey: true });
    expect(invoke).toHaveBeenLastCalledWith("write_clipboard", {
      text: "id\tname\n1\tAda\n2\tAlan",
    });
  });

  it("# cell selects the whole row", () => {
    const onSelectionChange = vi.fn();
    render(<ResultGrid result={sampleResult} onSelectionChange={onSelectionChange} />);
    fireEvent.click(screen.getByTestId("row-header-1"));
    expect(onSelectionChange).toHaveBeenLastCalledWith([1]);
    expect(screen.getByTestId("grid-sel")).toHaveTextContent("Sel 1×2");
  });

  it("Copy selection menu copies the range as JSON", async () => {
    render(<ResultGrid result={sampleResult} />);
    down(0, 1);
    down(1, 1, { shiftKey: true });
    fireEvent.contextMenu(cellEl(1, 1));
    await userEvent.click(screen.getByRole("menuitem", { name: "Copy selection as JSON" }));
    const call = vi.mocked(invoke).mock.calls[vi.mocked(invoke).mock.calls.length - 1]!;
    expect(call[0]).toBe("write_clipboard");
    expect(JSON.parse((call[1] as { text: string }).text)).toEqual([
      { name: "Ada" },
      { name: "Alan" },
    ]);
  });

  it("record panel shows and follows the active row", async () => {
    render(<ResultGrid result={sampleResult} />);
    expect(screen.queryByTestId("grid-side-panel")).toBeNull();
    await userEvent.click(screen.getByTestId("btn-grid-record"));
    expect(screen.getByTestId("grid-side-panel")).toBeInTheDocument();
    down(1, 1);
    expect(screen.getByTestId("record-field-name")).toHaveValue("Alan");
    await userEvent.click(screen.getByTestId("btn-grid-record"));
    expect(screen.queryByTestId("grid-side-panel")).toBeNull();
  });

  it("value panel shows the active cell value", async () => {
    render(<ResultGrid result={sampleResult} />);
    await userEvent.click(screen.getByTestId("btn-grid-value"));
    expect(screen.getByTestId("value-panel")).toHaveTextContent("Select a cell");
    down(0, 1);
    expect(screen.getByTestId("value-text")).toHaveValue("Ada");
  });

  it("Open in value panel opens the panel from the cell menu", async () => {
    render(<ResultGrid result={sampleResult} />);
    fireEvent.contextMenu(cellEl(0, 1));
    await userEvent.click(screen.getByRole("menuitem", { name: "Open in value panel" }));
    expect(screen.getByTestId("value-text")).toHaveValue("Ada");
  });

  it("double-click edits only when onCellEdit is set (G2)", () => {
    const { unmount } = render(<ResultGrid result={sampleResult} />);
    fireEvent.doubleClick(cellEl(0, 1));
    expect(screen.getByTestId("result-grid").querySelector("input")).toBeNull();
    unmount();
    render(<ResultGrid result={sampleResult} onCellEdit={vi.fn()} />);
    fireEvent.doubleClick(cellEl(0, 1));
    expect(screen.getByTestId("result-grid").querySelector("input")).not.toBeNull();
  });

  it("Copy row excludes hidden columns (G1)", async () => {
    render(<ResultGrid result={sampleResult} hiddenColumns={["id"]} />);
    fireEvent.contextMenu(screen.getByTestId("row-header-0"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Copy row" }));
    expect(invoke).toHaveBeenLastCalledWith("write_clipboard", { text: "name\tAda" });
  });

  it("Edit cell is seeded with the queued value (G3)", async () => {
    render(
      <ResultGrid
        result={sampleResult}
        onCellEdit={vi.fn()}
        cellOverride={(r, c) => (r === 0 && c === "name" ? "Queued" : undefined)}
      />,
    );
    fireEvent.contextMenu(cellEl(0, 1));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit cell" }));
    expect(screen.getByTestId("result-grid").querySelector("input")).toHaveValue("Queued");
  });

  it("Enter opens the editor; Enter commits once and moves down", () => {
    const onCellEdit = vi.fn();
    render(<ResultGrid result={sampleResult} onCellEdit={onCellEdit} />);
    down(0, 1);
    key("Enter");
    const input = screen.getByTestId("result-grid").querySelector("input")!;
    expect(input).toHaveValue("Ada");
    fireEvent.change(input, { target: { value: "Ada L" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCellEdit).toHaveBeenCalledTimes(1);
    expect(onCellEdit).toHaveBeenCalledWith(0, "name", "Ada L");
    expect(cellEl(1, 1)).toHaveAttribute("aria-selected", "true");
  });
});

describe("ResultGrid JSON columns", () => {
  afterEach(cleanup);
  const res = {
    columns: ["id", "doc", "note"],
    rows: [
      [1, '{"a":{"b":[1,2]}}', "x"],
      [2, null, "y"],
    ],
    rowsAffected: null,
  };

  it("detects value-based JSON column, fixed width, button only on non-null", () => {
    render(<ResultGrid result={res} />);
    expect(screen.getAllByTestId("json-cell-btn")).toHaveLength(1);
    const cell = screen.getByTestId("json-cell-btn").closest("td")!;
    expect(cell.style.width).toBe("220px");
    expect(screen.getByTestId("json-cell-btn").className).toContain("opacity-0");
  });

  it("detects via columnsMeta and opens dialog with pretty JSON", async () => {
    const r = { columns: ["doc"], rows: [['{"a":1}']], rowsAffected: null };
    render(
      <ResultGrid result={r} columnsMeta={[{ name: "doc", dataType: "json" } as never]} />,
    );
    fireEvent.click(screen.getByTestId("json-cell-btn"));
    expect(await screen.findByTestId("json-cell-dialog")).toHaveTextContent("doc · row 1");
    await waitFor(() =>
      expect(screen.getByTestId("json-cell-editor")).toHaveTextContent('"a": 1'),
    );
  });
});

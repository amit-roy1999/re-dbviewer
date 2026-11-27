import { afterEach, describe, expect, it, vi } from "vitest";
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

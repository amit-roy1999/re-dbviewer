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

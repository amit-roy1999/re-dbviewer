import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }));
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

import { GridStatusStrip } from "@/components/grid/GridStatusStrip";
import { copyText } from "@/lib/clipboard";

const base = {
  rowCount: 100,
  offset: 0,
  stats: null,
  selLabel: null,
  onCopy: vi.fn(),
  panel: { open: false, tab: "record" as const },
  onTogglePanel: vi.fn(),
};

describe("GridStatusStrip", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the row count first and no aggregates without stats", () => {
    render(<GridStatusStrip {...base} />);
    expect(screen.getByTestId("result-summary")).toHaveTextContent(/^100 rows/);
    expect(screen.queryByTestId("grid-agg-count")).not.toBeInTheDocument();
  });

  it("shows numeric aggregates and copies one on click", async () => {
    const stats = { cells: 4, nonNull: 4, distinct: 4, numeric: true, sum: 47.25, avg: 11.8125, min: 7.25, max: 40 };
    render(<GridStatusStrip {...base} stats={stats} selLabel="2×2" />);
    expect(screen.getByTestId("grid-sel")).toHaveTextContent("2×2");
    expect(screen.getByTestId("grid-agg-count")).toHaveTextContent("Count 4");
    expect(screen.getByTestId("grid-agg-sum")).toHaveTextContent("Sum 47.25");
    await userEvent.click(screen.getByTestId("grid-agg-max"));
    expect(copyText).toHaveBeenCalledWith("40");
  });

  it("omits sum/avg/min/max when not numeric", () => {
    render(<GridStatusStrip {...base} stats={{ cells: 2, nonNull: 2, distinct: 2, numeric: false }} selLabel="1×2" />);
    expect(screen.getByTestId("grid-agg-distinct")).toBeInTheDocument();
    expect(screen.queryByTestId("grid-agg-sum")).not.toBeInTheDocument();
  });

  it("copy menu calls onCopy with the chosen format", async () => {
    const onCopy = vi.fn();
    render(<GridStatusStrip {...base} onCopy={onCopy} />);
    await userEvent.click(screen.getByTestId("btn-grid-copy"));
    await userEvent.click(await screen.findByTestId("grid-copy-csv"));
    expect(onCopy).toHaveBeenCalledWith("csv");
  });

  it("panel buttons toggle tabs and reflect state", async () => {
    const onTogglePanel = vi.fn();
    render(<GridStatusStrip {...base} onTogglePanel={onTogglePanel} panel={{ open: true, tab: "value" }} />);
    expect(screen.getByTestId("btn-grid-value")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("btn-grid-record")).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(screen.getByTestId("btn-grid-record"));
    expect(onTogglePanel).toHaveBeenCalledWith("record");
  });
});

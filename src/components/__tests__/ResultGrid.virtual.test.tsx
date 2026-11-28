import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

import { ResultGrid } from "@/components/ResultGrid";

const big = (n: number) => ({
  columns: ["id", "name"],
  rows: Array.from({ length: n }, (_, i) => [i, `n${i}`]),
  rowsAffected: null,
});
const trs = () => document.querySelectorAll("tbody tr").length;

describe("ResultGrid virtualization", () => {
  it("renders every row at or below the threshold", () => {
    render(<ResultGrid result={big(200)} />);
    expect(trs()).toBe(200);
  });

  it("renders a window plus spacers above the threshold", () => {
    render(<ResultGrid result={big(100_000)} />);
    expect(trs()).toBeLessThan(80);
    expect(document.querySelector('[data-row="0"]')).not.toBeNull();
    expect(document.querySelector('[data-row="99999"]')).toBeNull();
    expect(document.querySelectorAll("tbody tr[aria-hidden]").length).toBe(1); // bottom only
    expect(screen.getByRole("grid")).toHaveAttribute("aria-rowcount", "100001");
  });

  it("keyboard Ctrl+End scrolls the last row into the window", () => {
    render(<ResultGrid result={big(1000)} />);
    const grid = screen.getByRole("grid");
    fireEvent.mouseDown(document.querySelector('[data-row="0"][data-col="0"]')!);
    fireEvent.keyDown(grid, { key: "End", ctrlKey: true });
    expect(grid.scrollTop).toBeGreaterThan(0);
  });

  it("shows banner and load-more sentinel", () => {
    render(<ResultGrid result={big(5)} banner="Row limit reached" onLoadMore={() => {}} loadingMore />);
    expect(screen.getByTestId("result-banner")).toHaveTextContent("Row limit reached");
    expect(screen.getByTestId("load-more-sentinel")).toHaveTextContent("Loading more");
  });

  it("calls onLoadMore once per row count when the sentinel intersects", () => {
    let cb: (e: { isIntersecting: boolean }[]) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(f: typeof cb) {
          cb = f;
        }
        observe() {}
        disconnect() {}
      },
    );
    const onLoadMore = vi.fn();
    render(<ResultGrid result={big(5)} onLoadMore={onLoadMore} />);
    cb([{ isIntersecting: true }]);
    cb([{ isIntersecting: true }]);
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

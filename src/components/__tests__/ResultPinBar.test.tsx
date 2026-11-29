import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResultPinBar } from "@/components/ResultPinBar";
import type { QueryResult } from "@/types";

const r = (n: number) => ({ columns: ["a"], rows: Array.from({ length: n }, (_, i) => [i]) }) as unknown as QueryResult;

describe("ResultPinBar", () => {
  const base = { current: r(2), currentSql: "select 1", onPin: vi.fn(), onUnpin: vi.fn() };

  it("pins and unpins", () => {
    const onPin = vi.fn();
    const onUnpin = vi.fn();
    render(<ResultPinBar {...base} onPin={onPin} onUnpin={onUnpin} pinned={{ sql: "x", result: r(1) }} />);
    fireEvent.click(screen.getByText("Pin result"));
    fireEvent.click(screen.getByText("Unpin"));
    expect(onPin).toHaveBeenCalled();
    expect(onUnpin).toHaveBeenCalled();
  });

  it("shows side-by-side only with a pin and a handler", () => {
    const onSideBySide = vi.fn();
    const { rerender } = render(<ResultPinBar {...base} pinned={null} onSideBySide={onSideBySide} />);
    expect(screen.queryByText("Compare side by side")).toBeNull();
    rerender(<ResultPinBar {...base} pinned={{ sql: "x", result: r(1) }} onSideBySide={onSideBySide} />);
    fireEvent.click(screen.getByText("Compare side by side"));
    expect(onSideBySide).toHaveBeenCalled();
  });

  it("orientation toggle fires callback", () => {
    const onToggle = vi.fn();
    render(<ResultPinBar {...base} pinned={null} onToggleOrientation={onToggle} />);
    fireEvent.click(screen.getByLabelText("Toggle results pane (bottom/right)"));
    expect(onToggle).toHaveBeenCalled();
  });
});

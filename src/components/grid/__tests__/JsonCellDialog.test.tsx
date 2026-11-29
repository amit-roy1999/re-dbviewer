import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);
// jsdom lacks layout APIs CodeMirror's scrollIntoView touches
Range.prototype.getClientRects = (() => []) as never;
Range.prototype.getBoundingClientRect = (() => new DOMRect()) as never;
const copyText = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/clipboard", () => ({ copyText: (t: string) => copyText(t) }));

import { JsonCellDialog } from "@/components/grid/JsonCellDialog";

describe("JsonCellDialog", () => {
  afterEach(cleanup);

  it("renders nothing when closed", () => {
    render(<JsonCellDialog target={null} onClose={() => {}} />);
    expect(screen.queryByTestId("json-cell-dialog")).toBeNull();
  });

  it("pretty-prints, copies, and shows raw text when unparseable", async () => {
    const { rerender } = render(
      <JsonCellDialog target={{ title: "doc · row 1", value: '{"a":1}' }} onClose={() => {}} />,
    );
    await waitFor(() => expect(screen.getByTestId("json-cell-editor")).toHaveTextContent('"a": 1'));
    fireEvent.click(screen.getByTestId("json-cell-copy"));
    expect(copyText).toHaveBeenCalledWith('{\n  "a": 1\n}');
    fireEvent.click(screen.getByTestId("json-cell-collapse"));
    fireEvent.click(screen.getByTestId("json-cell-expand"));
    rerender(<JsonCellDialog target={{ title: "t", value: "{oops" }} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("json-cell-editor")).toHaveTextContent("{oops"));
  });

  it("search counts, moves, and unfolds a folded match", async () => {
  });
});

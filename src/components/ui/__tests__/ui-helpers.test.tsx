import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NativeSelect } from "@/components/ui/native-select";
import { IconTip } from "@/components/ui/tooltip";

// jsdom lacks ResizeObserver, which Radix popper (tooltip) needs.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

describe("ui helpers", () => {
  afterEach(cleanup);

  it("NativeSelect forwards aria-label, className, value and onChange", async () => {
    const onChange = vi.fn();
    render(
      <NativeSelect aria-label="Pick" className="w-40" value="a" onChange={onChange}>
        <option value="a">A</option>
        <option value="b">B</option>
      </NativeSelect>,
    );
    const sel = screen.getByLabelText("Pick");
    expect(sel).toHaveValue("a");
    expect(sel).toHaveClass("w-40");
    await userEvent.selectOptions(sel, "b");
    expect(onChange).toHaveBeenCalled();
  });

  it("IconTip renders its child and shows the label on focus", async () => {
    render(
      <IconTip label="Do it">
        <button type="button" aria-label="Do it now">x</button>
      </IconTip>,
    );
    const btn = screen.getByRole("button", { name: "Do it now" });
    expect(btn).toBeInTheDocument();
    await userEvent.tab();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Do it");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

import { ValuePanel } from "@/components/grid/ValuePanel";

const json = '{"a":1,"b":{"c":[1,2]}}';
const base = { column: "doc", rowIndex: 0, editable: true };

describe("ValuePanel", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("JSON defaults to Pretty and the Tree shows keys", async () => {
    render(<ValuePanel {...base} value={json} onSave={vi.fn()} />);
    expect(screen.getByTestId("value-mode-pretty")).toHaveAttribute("aria-pressed", "true");
    expect((screen.getByTestId("value-text") as HTMLTextAreaElement).value).toContain('\n  "a": 1');
    await userEvent.click(screen.getByTestId("value-mode-tree"));
    expect(screen.getByTestId("value-tree")).toHaveTextContent("a");
    expect(screen.getByTestId("value-tree")).toHaveTextContent("b");
  });

  it("plain text has only Raw and saves through onSave", async () => {
    const onSave = vi.fn();
    render(<ValuePanel {...base} value="Ada" onSave={onSave} />);
    expect(screen.queryByTestId("value-mode-pretty")).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("value-text"), { target: { value: "Grace" } });
    await userEvent.click(screen.getByTestId("value-save"));
    expect(onSave).toHaveBeenCalledWith("Grace");
  });

  it("invalid JSON shows an error; Save anyway calls onSave", async () => {
    const onSave = vi.fn();
    render(<ValuePanel {...base} value={json} onSave={onSave} />);
    fireEvent.change(screen.getByTestId("value-text"), { target: { value: "{oops" } });
    await userEvent.click(screen.getByTestId("value-save"));
    expect(screen.getByTestId("value-error")).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("value-save-anyway"));
    expect(onSave).toHaveBeenCalledWith("{oops");
  });

  it("Minify compacts the JSON", async () => {
    const onSave = vi.fn();
    render(<ValuePanel {...base} value={json} onSave={onSave} />);
    await userEvent.click(screen.getByTestId("value-minify"));
    expect(screen.getByTestId("value-text")).toHaveValue(json);
  });

  it("binary shows Hex and is read-only", () => {
    render(<ValuePanel {...base} value={"\\x89504e470d0a1a0a"} onSave={vi.fn()} />);
    expect(screen.getByTestId("value-mode-hex")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("value-text")).toHaveTextContent("89 50 4e 47");
    expect(screen.queryByTestId("value-save")).not.toBeInTheDocument();
    expect(screen.getByTestId("value-panel")).toHaveTextContent("Binary — editing not supported");
  });

  it("not editable: textarea is read-only, no Save", () => {
    render(<ValuePanel {...base} editable={false} value="Ada" />);
    expect(screen.getByTestId("value-text")).toHaveAttribute("readonly");
    expect(screen.queryByTestId("value-save")).not.toBeInTheDocument();
  });

  it("Wrap toggle flips the textarea wrap and is remembered", async () => {
    render(<ValuePanel {...base} value="Ada" />);
    expect(screen.getByTestId("value-text")).toHaveAttribute("wrap", "soft");
    await userEvent.click(screen.getByTestId("value-wrap"));
    expect(screen.getByTestId("value-text")).toHaveAttribute("wrap", "off");
    expect(localStorage.getItem("re-dbviewer:value-panel-wrap")).toBe("0");
  });
});

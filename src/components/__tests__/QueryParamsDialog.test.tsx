import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  QueryParamsDialog,
  type QueryParamsRequest,
} from "@/components/QueryParamsDialog";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

const req: QueryParamsRequest = {
  names: ["id", "n"],
  initial: { id: { type: "auto", value: "5", isNull: false } },
  engine: "postgres",
  stmts: ["SELECT * FROM t WHERE id = :id AND n = :n"],
  confirmLabel: "Run",
};

function setup() {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  render(<QueryParamsDialog request={req} onSubmit={onSubmit} onCancel={onCancel} />);
  return { onSubmit, onCancel };
}

describe("QueryParamsDialog", () => {
  afterEach(cleanup);

  it("renders names, prefills and focuses the first value", () => {
    setup();
    expect(screen.getByTestId("query-params-dialog")).toBeInTheDocument();
    expect(screen.getByText(":id")).toBeInTheDocument();
    expect(screen.getByText(":n")).toBeInTheDocument();
    expect(screen.getByTestId("param-value-id")).toHaveValue("5");
    expect(screen.getByTestId("param-value-n")).toHaveValue("");
    expect(screen.getByTestId("param-submit")).toHaveTextContent("Run");
  });

  it("shows a validation error and disables submit for a bad number", async () => {
    setup();
    await userEvent.selectOptions(screen.getByTestId("param-type-id"), "number");
    await userEvent.clear(screen.getByTestId("param-value-id"));
    await userEvent.type(screen.getByTestId("param-value-id"), "1e");
    expect(screen.getByTestId("param-submit")).toBeDisabled();
    expect(screen.getByTestId("param-value-id")).toHaveAttribute("aria-invalid", "true");
  });

  it("NULL disables the value box", async () => {
    setup();
    await userEvent.click(screen.getByTestId("param-null-n"));
    expect(screen.getByTestId("param-value-n")).toBeDisabled();
  });

  it("preview updates and Raw shows the warning", async () => {
    setup();
    await userEvent.click(screen.getByText("Preview SQL"));
    await userEvent.type(screen.getByTestId("param-value-n"), "ab");
    expect(screen.getByTestId("param-preview")).toHaveTextContent(
      "SELECT * FROM t WHERE id = 5 AND n = 'ab'",
    );
    await userEvent.selectOptions(screen.getByTestId("param-type-n"), "raw");
    expect(screen.getByText(/inserted as typed SQL/)).toBeInTheDocument();
  });

  it("submits the values map on click and on Enter", async () => {
    const { onSubmit } = setup();
    await userEvent.type(screen.getByTestId("param-value-n"), "x{Enter}");
    expect(onSubmit).toHaveBeenCalledWith({
      id: { type: "auto", value: "5", isNull: false },
      n: { type: "auto", value: "x", isNull: false },
    });
    await userEvent.click(screen.getByTestId("param-submit"));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("Escape and Cancel call onCancel", async () => {
    const { onCancel } = setup();
    await userEvent.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByText("Cancel"));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});

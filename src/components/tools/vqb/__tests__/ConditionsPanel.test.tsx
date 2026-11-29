import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.mock("@/lib/vqb/sqlgen", () => ({
  strategyOptions: () => [
    { strategy: "exists", enabled: true },
    { strategy: "in", enabled: true },
    { strategy: "join", enabled: false, reason: "join needs top-level AND" },
    { strategy: "derived", enabled: true },
  ],
}));

import { ConditionsPanel } from "../ConditionsPanel";
import { QueryOptionsBar } from "../QueryOptionsBar";
import { emptyQuery, type ConditionGroup, type HasCondition } from "@/lib/vqb/model";

const T = { schema: null, name: "products" };
const col = (name: string, dataType = "text") => ({ name, dataType, nullable: true, defaultValue: null, isPk: false });
const scope = [{ step: "root", label: "products", table: T, columns: [col("id", "integer"), col("name")] }];
const rel = { source: "fk", owner: T, columns: ["id"], ref: { schema: null, name: "comments" }, refColumns: ["pid"], direction: "in" } as never;
const opt = { key: "k", label: "comments", badge: "FK", kind: "one-to-many", hint: "", ref: rel, target: { schema: null, name: "comments" } };

function setup(where: ConditionGroup) {
  const q = { ...emptyQuery(T), where };
  const onChange = vi.fn();
  render(
    <ConditionsPanel
      group={where} query={q} scope={scope as never} engine="sqlite" ctx={{ engine: "sqlite", relations: {} }}
      optionsFor={async () => [opt] as never} columnsOf={async () => [col("body")] as never}
      onChange={onChange} onAddRelation={vi.fn()}
    />,
  );
  return onChange;
}
afterEach(cleanup);

describe("ConditionsPanel", () => {
  it("adds a compare condition with number type", async () => {
    const onChange = setup({ id: "w", kind: "group", op: "and", items: [] });
    await userEvent.click(screen.getByTestId("vqb-cond-add"));
    const g = onChange.mock.calls[0][0] as ConditionGroup;
    expect(g.items[0]).toMatchObject({ kind: "compare", left: { step: "root", column: "id" }, valueType: "number" });
  });

  it("toggles group op and adds a has condition", async () => {
    const onChange = setup({ id: "w", kind: "group", op: "and", items: [] });
    await userEvent.selectOptions(screen.getByTestId("vqb-group-op-w"), "or");
    expect(onChange.mock.calls[0][0].op).toBe("or");
    await userEvent.click(screen.getByTestId("vqb-cond-add-has"));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    expect(onChange.mock.calls[1][0].items[0]).toMatchObject({ kind: "has", count: { op: ">=", n: 1 }, strategy: "exists" });
  });

  it("count mode shows op/n and disabled strategy shows reason", async () => {
    const has: HasCondition = { id: "h1", kind: "has", parent: "root", relation: rel, count: { op: ">=", n: 5 }, strategy: "join" };
    const onChange = setup({ id: "w", kind: "group", op: "and", items: [has] });
    expect(screen.getByTestId("vqb-has-op-h1")).toBeTruthy();
    expect((screen.getByTestId("vqb-has-n-h1") as HTMLInputElement).value).toBe("5");
    expect(screen.getByTestId("vqb-has-strategy-reason-h1").textContent).toContain("top-level AND");
    expect((screen.getByRole("option", { name: /JOIN/ }) as HTMLOptionElement).disabled).toBe(true);
    await userEvent.selectOptions(screen.getByTestId("vqb-has-mode-h1"), "not_has");
    expect(onChange.mock.calls[0][0].items[0].count).toEqual({ op: "=", n: 0 });
  });

  it("removes a condition", async () => {
    const c = { id: "c1", kind: "compare", left: { step: "root", column: "name" }, op: "eq", value: "x" } as const;
    const onChange = setup({ id: "w", kind: "group", op: "and", items: [c] });
    await userEvent.click(screen.getByTestId("vqb-cond-remove-c1"));
    expect(onChange.mock.calls[0][0].items).toHaveLength(0);
  });

  it("expands nested where on has", async () => {
    const has: HasCondition = { id: "h1", kind: "has", parent: "root", relation: rel, count: { op: ">=", n: 1 }, strategy: "exists" };
    const onChange = setup({ id: "w", kind: "group", op: "and", items: [has] });
    await userEvent.click(screen.getByTestId("vqb-has-where-toggle-h1"));
    expect(onChange.mock.calls[0][0].items[0].where.id).toBe("h1-w");
  });
});

describe("QueryOptionsBar", () => {
  it("edits limit/distinct/order", async () => {
    const onChange = vi.fn();
    render(<QueryOptionsBar query={emptyQuery(T)} scope={scope as never} onChange={onChange} />);
    await userEvent.click(screen.getByTestId("vqb-distinct"));
    expect(onChange).toHaveBeenLastCalledWith({ distinct: true });
    await userEvent.type(screen.getByTestId("vqb-limit"), "5");
    expect(onChange).toHaveBeenLastCalledWith({ limit: 5 });
    await userEvent.click(screen.getByTestId("vqb-orderby-add"));
    expect(onChange.mock.lastCall![0].orderBy[0]).toEqual({ by: { step: "root", column: "id" }, dir: "asc" });
  });
});

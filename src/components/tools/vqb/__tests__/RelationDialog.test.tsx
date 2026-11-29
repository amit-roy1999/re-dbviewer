import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
const runSql = vi.fn();
vi.mock("@/lib/dbApi", async (orig) => ({ ...(await orig<object>()), runSql: (...a: unknown[]) => runSql(...a) }));
vi.mock("@/lib/vqb/sqlgen", () => ({
  relationSampleSql: () => "SELECT 1 /*sample*/",
  distinctValuesSql: (t: { name: string }, c: string) => `SELECT DISTINCT ${c} FROM ${t.name}`,
}));

import { RelationDialog } from "../RelationDialog";
import { RelationPicker } from "../RelationPicker";
import { RelationsManager } from "../RelationsManager";

const tables = ["comments", "products", "users"].map((name) => ({ schema: "main", name, ref: name, kind: "table" }));
const cols = (...n: string[]) => ({ columns: n.map((name) => ({ name, dataType: "int", nullable: false, defaultValue: null, isPk: false })), foreignKeys: [], indexes: [] });
const details = vi.fn(async () => cols("id", "commentable_type", "commentable_id"));

function setup(over = {}) {
  const p = { open: true, engine: "sqlite" as const, connectionId: "c1", tables, details, initial: null, onSave: vi.fn().mockResolvedValue(undefined), onClose: vi.fn(), ...over };
  render(<RelationDialog {...p} />);
  return p;
}
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const pick = (id: string, v: string) => userEvent.selectOptions(screen.getByTestId(id), v);

describe("RelationDialog", () => {
  it("save is disabled until valid, then saves a many-to-one", async () => {
    const p = setup();
    expect(screen.getByTestId("vqb-rel-save")).toBeDisabled();
    await userEvent.type(screen.getByTestId("vqb-rel-name"), "author");
    await pick("vqb-rel-to", "users");
    await waitFor(() => expect(screen.getByTestId("vqb-rel-key-from-0").querySelectorAll("option").length).toBeGreaterThan(1));
    await pick("vqb-rel-key-from-0", "commentable_id");
    await pick("vqb-rel-key-to-0", "id");
    await waitFor(() => expect(screen.getByTestId("vqb-rel-save")).toBeEnabled());
    await userEvent.click(screen.getByTestId("vqb-rel-save"));
    await waitFor(() => expect(p.onSave).toHaveBeenCalled());
    expect(p.onSave.mock.calls[0][0]).toMatchObject({ kind: "many-to-one", name: "author", keys: [{ from: "commentable_id", to: "id" }] });
  });

  it("polymorphic owner: laravel preset fills class, detect values adds targets", async () => {
    runSql.mockResolvedValue({ columns: ["t"], rows: [["App\\Models\\User"], ["App\\Models\\Product"]], rowsAffected: null });
    setup({ initial: { from: { schema: null, name: "comments" } } });
    await pick("vqb-rel-kind", "polymorphic-owner");
    await pick("vqb-rel-preset", "laravel-class");
    await waitFor(() => expect(screen.getByTestId("vqb-rel-type-col").querySelectorAll("option").length).toBeGreaterThan(1));
    await pick("vqb-rel-type-col", "commentable_type");
    await userEvent.click(screen.getByTestId("vqb-rel-detect-values"));
    await waitFor(() => expect(screen.getByTestId("vqb-rel-target-value-1")).toBeInTheDocument());
    expect(runSql.mock.calls[0][0]).toMatch(/^SELECT DISTINCT commentable_type/);
    expect(screen.getByTestId("vqb-rel-target-value-0")).toHaveValue("App\\Models\\User");
    expect(screen.getByTestId("vqb-rel-target-table-0")).toHaveValue("users");
    expect(screen.getByTestId("vqb-rel-target-table-1")).toHaveValue("products");
  });

  it("Test runs the sample SQL only on click", async () => {
    runSql.mockResolvedValue({ columns: ["x"], rows: [[1]], rowsAffected: null });
    setup({ initial: { name: "r", kind: "one-to-many", from: { schema: null, name: "users" }, to: { schema: null, name: "comments" }, keys: [{ from: "id", to: "commentable_id" }] } });
    await waitFor(() => expect(screen.getByTestId("vqb-rel-test")).toBeEnabled());
    expect(runSql).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("vqb-rel-test"));
    await waitFor(() => expect(screen.getByTestId("vqb-rel-sample-result")).toBeInTheDocument());
  });
});

describe("RelationPicker / Manager", () => {
  it("picker emits new", async () => {
    const onChange = vi.fn();
    render(<RelationPicker options={[]} value={null} onChange={onChange} />);
    await userEvent.selectOptions(screen.getByTestId("vqb-relation-picker"), "Add relation…");
    expect(onChange).toHaveBeenCalledWith("new");
  });
  it("manager row actions", async () => {
    const r = { version: 1, id: "r1", name: "comments", kind: "one-to-many", from: { schema: null, name: "a" }, to: { schema: null, name: "b" } } as never;
    const p = { onNew: vi.fn(), onEdit: vi.fn(), onDuplicate: vi.fn(), onDelete: vi.fn(), onClose: vi.fn() };
    render(<RelationsManager open relations={[r]} usedBy={{ r1: 2 }} {...p} />);
    await userEvent.click(screen.getByTestId("vqb-rel-edit-r1"));
    await userEvent.click(screen.getByTestId("vqb-rel-delete-r1"));
    expect(p.onEdit).toHaveBeenCalledWith(r);
    expect(p.onDelete).toHaveBeenCalledWith(r);
    expect(screen.getByText("used by 2")).toBeInTheDocument();
  });
});

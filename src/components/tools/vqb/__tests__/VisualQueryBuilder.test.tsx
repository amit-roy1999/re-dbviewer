import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SavedConnection } from "@/types";
import { FULL_PERMISSIONS } from "@/types";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn(), open: vi.fn(), save: vi.fn() }));

import { VisualQueryBuilder } from "@/components/tools/VisualQueryBuilder";

const conn: SavedConnection = {
  id: "c1", name: "Demo", engine: "mysql", isFavorite: false, accentColor: "#2563eb",
  config: { host: "127.0.0.1", database: "demo" }, permissions: FULL_PERMISSIONS,
} as SavedConnection;

const col = (name: string, isPk = false) => ({ name, dataType: "INT", nullable: false, defaultValue: null, isPk });

beforeEach(() => {
  localStorage.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { table?: string }) => {
    if (cmd === "list_schema")
      return [{ name: "demo", kind: "schema", children: [
        { name: "orders", kind: "table", children: [] }, { name: "users", kind: "table", children: [] }] }];
    if (cmd === "describe_table")
      return args.table === "demo.orders"
        ? { columns: [col("id", true), col("user_id")], indexes: [],
            foreignKeys: [{ name: "fk", columns: ["user_id"], refTable: "demo.users", refColumns: ["id"] }] }
        : { columns: [col("id", true), col("name")], foreignKeys: [], indexes: [] };
    if (cmd === "builder_list") return [];
    if (cmd === "run_sql") return { columns: ["id"], rows: [[1]], rowsAffected: null };
    return null;
  });
});
afterEach(() => cleanup());

describe("VisualQueryBuilder", () => {
  it("joins via FK, previews SQL, caps preview at 100, stores a draft", async () => {
    const user = userEvent.setup();
    render(<VisualQueryBuilder connection={conn} />);
    const root = await screen.findByTestId("vqb-root-table");
    await waitFor(() => expect(screen.getByTestId("vqb-sql").textContent).toContain("orders"));
    expect(root).toBeInTheDocument();

    await user.click(await screen.findByTestId("vqb-add-join-root"));
    const picker = await screen.findByTestId("vqb-relation-picker");
    await waitFor(() => expect(picker.querySelectorAll("option").length).toBeGreaterThan(1));
    const fk = [...picker.querySelectorAll("option")].find((o) => /users/.test(o.textContent ?? ""))!;
    await user.selectOptions(picker, fk.value);
    await waitFor(() => expect(screen.getByTestId("vqb-sql").textContent).toMatch(/JOIN\s+`demo`\.`users`/));

    await waitFor(() => expect(screen.getByTestId("vqb-dirty")).toBeInTheDocument());
    expect(localStorage.getItem("re-dbviewer:vqb-draft:c1")).toContain("steps");

    await user.click(screen.getByTestId("vqb-run-preview"));
    await waitFor(() =>
      expect(invoke.mock.calls.some(([c, a]) => c === "run_sql" && /LIMIT 100/.test(a.sql))).toBe(true));
  });
});

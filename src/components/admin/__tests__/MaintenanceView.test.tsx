import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SavedConnection } from "@/types";
import { FULL_PERMISSIONS } from "@/types";

const runSql = vi.fn();
vi.mock("@/lib/dbApi", () => ({ runSql: (...a: unknown[]) => runSql(...a), runScript: vi.fn() }));
const confirm = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: (...a: unknown[]) => confirm(...a) }));
const invoke = vi.fn().mockResolvedValue("ok");
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { MaintenanceView } from "@/components/admin/MaintenanceView";

const tables = {
  columns: ["schema", "table", "live_tuples", "dead_tuples", "last_vacuum", "last_autovacuum", "last_analyze", "last_autoanalyze"],
  rows: ["a", "b", "c"].map((t) => ["public", t, 1, 0, null, null, null, null]),
  rowsAffected: null,
};
const conn = (allowDdl = true): SavedConnection => ({
  id: "c1",
  name: "PG",
  engine: "postgres",
  isFavorite: false,
  accentColor: "#000",
  config: { host: "h", port: 5432 },
  permissions: { ...FULL_PERMISSIONS, allowDdl },
});
const maintCalls = () => runSql.mock.calls.map((c) => c[0] as string).filter((s) => s.startsWith("VACUUM"));

describe("MaintenanceView", () => {
  beforeEach(() => {
    runSql.mockReset();
    confirm.mockReset();
    invoke.mockClear();
    confirm.mockResolvedValue(true);
    runSql.mockImplementation(async (sql: string) =>
      sql.startsWith("VACUUM") ? { columns: [], rows: [], rowsAffected: 0 } : tables,
    );
  });

  it("runs VACUUM per ticked table and reports results", async () => {
    render(<MaintenanceView connection={conn()} />);
    await userEvent.click(await screen.findByLabelText("Select all tables"));
    await userEvent.click(screen.getByRole("button", { name: /Run/ }));
    await waitFor(() => expect(maintCalls()).toEqual(['VACUUM "public"."a"', 'VACUUM "public"."b"', 'VACUUM "public"."c"']));
    expect(confirm.mock.calls[0][0]).toContain('VACUUM "public"."a"');
    expect(await screen.findAllByText(/^OK public\./)).toHaveLength(3);
  });

  it("shows i / n progress while a batch runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    runSql.mockImplementation(async (sql: string) => {
      if (!sql.startsWith("VACUUM")) return tables;
      if (first) {
        first = false;
        return { columns: [], rows: [], rowsAffected: 0 };
      }
      await gate;
      return { columns: [], rows: [], rowsAffected: 0 };
    });
    render(<MaintenanceView connection={conn()} />);
    await userEvent.click(await screen.findByLabelText("Select all tables"));
    await userEvent.click(screen.getByRole("button", { name: /Run/ }));
    expect(await screen.findByText(/1 \/ 3/)).toBeInTheDocument();
    release();
    await screen.findAllByText(/^OK public\./);
  });

  it("Cancel stops further statements", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    runSql.mockImplementation(async (sql: string) => {
      if (!sql.startsWith("VACUUM")) return tables;
      await gate;
      return { columns: [], rows: [], rowsAffected: 0 };
    });
    render(<MaintenanceView connection={conn()} />);
    await userEvent.click(await screen.findByLabelText("Select all tables"));
    await userEvent.click(screen.getByRole("button", { name: /Run/ }));
    await userEvent.click(await screen.findByRole("button", { name: /Cancel/ }));
    release();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Cancel/ })).toBeNull());
    expect(maintCalls()).toHaveLength(1);
    expect(invoke).toHaveBeenCalledWith("cancel_query", { connectionId: "c1" });
  });

  it("does nothing when the confirm is declined", async () => {
    confirm.mockResolvedValue(false);
    render(<MaintenanceView connection={conn()} />);
    await userEvent.click(await screen.findByLabelText("Select public.a"));
    await userEvent.click(screen.getByRole("button", { name: /Run/ }));
    expect(maintCalls()).toHaveLength(0);
  });

  it("disables Run without DDL permission", async () => {
    render(<MaintenanceView connection={conn(false)} />);
    await userEvent.click(await screen.findByLabelText("Select public.a"));
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
  });
});

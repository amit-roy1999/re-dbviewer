import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invoke = vi.fn();
const openFile = vi.fn();
const runSql = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...a: unknown[]) => openFile(...a),
  save: vi.fn(),
}));
vi.mock("@/lib/dbApi", () => ({
  exportTableSql: vi.fn(),
  runSql: (...a: unknown[]) => runSql(...a),
}));

import { DumpTablesDialog } from "@/components/DumpTablesDialog";

describe("DumpTablesDialog progress", () => {
  it("shows a determinate progressbar while restoring", async () => {
    openFile.mockResolvedValue("/tmp/x.sql");
    invoke.mockResolvedValue("SELECT 1; SELECT 2;");
    let release: () => void = () => {};
    runSql
      .mockResolvedValueOnce({ columns: [], rows: [], rowsAffected: 0 })
      .mockImplementationOnce(() => new Promise((r) => (release = () => r({ columns: [], rows: [], rowsAffected: 0 }))));
    render(
      <DumpTablesDialog
        open
        engine="sqlite"
        connectionId="c1"
        connectionName="Demo"
        tables={["a"]}
        initialMode="restore"
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    await userEvent.click(screen.getByTestId("dump-restore-run"));
    const bar = await screen.findByRole("progressbar");
    await waitFor(() => expect(bar.getAttribute("aria-valuenow")).toBe("50"));
    release();
  });
});

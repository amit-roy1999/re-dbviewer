import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SavedConnection } from "@/types";
import { FULL_PERMISSIONS } from "@/types";

const runSql = vi.fn();
vi.mock("@/lib/dbApi", () => ({ runSql: (...a: unknown[]) => runSql(...a), runScript: vi.fn() }));
const confirm = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: (...a: unknown[]) => confirm(...a) }));

import { LocksView, buildLockTree, lockRows } from "@/components/admin/LocksView";

const cols = ["id", "blocked_by", "user", "state", "wait", "duration", "query"];
const row = (id: string, by: string) => [id, by, "u", "active", "", "1s", `q${id}`];
const conn = (allowDdl = true): SavedConnection => ({
  id: "c1",
  name: "PG",
  engine: "postgres",
  isFavorite: false,
  accentColor: "#000",
  config: { host: "h", port: 5432 },
  permissions: { ...FULL_PERMISSIONS, allowDdl },
});

describe("buildLockTree", () => {
  it("nests blocked sessions under blockers", () => {
    const t = buildLockTree(lockRows({ columns: cols, rows: [row("3", "2"), row("2", "1"), row("1", "")], rowsAffected: null }));
    expect(t.map((x) => [x.row.id, x.depth])).toEqual([["1", 0], ["2", 1], ["3", 2]]);
  });
  it("survives a cycle", () => {
    const t = buildLockTree(lockRows({ columns: cols, rows: [row("1", "2"), row("2", "1")], rowsAffected: null }));
    expect(t.map((x) => x.row.id).sort()).toEqual(["1", "2"]);
  });
});

describe("LocksView", () => {
  beforeEach(() => {
    runSql.mockReset();
    confirm.mockReset();
    runSql.mockResolvedValue({ columns: cols, rows: [row("10", ""), row("11", "10")], rowsAffected: null });
  });

  it("terminates after confirm", async () => {
    confirm.mockResolvedValue(true);
    render(<LocksView connection={conn()} />);
    await userEvent.click(await screen.findByLabelText("Terminate 10"));
    await waitFor(() => expect(runSql).toHaveBeenCalledWith("SELECT pg_terminate_backend(10)", "c1"));
    expect(confirm).toHaveBeenCalled();
  });

  it("does not terminate when declined", async () => {
    confirm.mockResolvedValue(false);
    render(<LocksView connection={conn()} />);
    await userEvent.click(await screen.findByLabelText("Terminate 10"));
    expect(runSql).toHaveBeenCalledTimes(1); // only the initial load
  });

  it("disables Terminate without DDL permission", async () => {
    render(<LocksView connection={conn(false)} />);
    expect(await screen.findByLabelText("Terminate 10")).toBeDisabled();
    expect(screen.getAllByTestId("lock-row").map((r) => r.getAttribute("data-depth"))).toEqual(["0", "1"]);
  });
});

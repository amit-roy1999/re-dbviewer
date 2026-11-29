import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invoke = vi.fn();
const confirmFn = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  confirm: (...a: unknown[]) => confirmFn(...a),
}));

import { SchedulerDialog } from "@/components/SchedulerDialog";
import type { ScheduledJob } from "@/lib/schedulerApi";
import type { SavedConnection } from "@/types";

const conns = [{ id: "c1", name: "Demo", engine: "sqlite" }] as unknown as SavedConnection[];
const job: ScheduledJob = {
  id: "j1",
  name: "Nightly",
  connectionId: "c1",
  enabled: true,
  schedule: { type: "daily", at: "02:00" },
  missed: "skip",
  kind: { type: "query", sql: "DELETE FROM t", allowWrites: true, confirmedHash: null },
  outputDir: null,
  keepLast: 10,
  nextRunAt: Date.now() + 3_600_000,
  lastStatus: "ok",
};

beforeEach(() => {
  invoke.mockReset();
  confirmFn.mockReset();
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "scheduler_list_jobs") return [job];
    if (cmd === "scheduler_list_runs") return [];
    if (cmd === "scheduler_confirm_writes") return { ...job, kind: { ...job.kind, confirmedHash: "abc" } };
    if (cmd === "scheduler_save_job") return { ...job, id: "j2", name: "New" };
    return undefined;
  });
});

const ui = () => (
  <SchedulerDialog open onClose={() => {}} connections={conns} defaultConnectionId="c1" />
);

describe("SchedulerDialog", () => {
  it("lists jobs and confirms writes after native confirm", async () => {
    confirmFn.mockResolvedValue(true);
    render(ui());
    await userEvent.click(await screen.findByText("Nightly"));
    await userEvent.click(screen.getByTestId("sched-confirm-writes"));
    await waitFor(() => expect(screen.getByTestId("sched-confirm-state").textContent).toBe("Confirmed"));
    expect(invoke).toHaveBeenCalledWith("scheduler_confirm_writes", { id: "j1" });
  });

  it("does not confirm when the native dialog is declined", async () => {
    confirmFn.mockResolvedValue(false);
    render(ui());
    await userEvent.click(await screen.findByText("Nightly"));
    await userEvent.click(screen.getByTestId("sched-confirm-writes"));
    expect(invoke).not.toHaveBeenCalledWith("scheduler_confirm_writes", expect.anything());
  });

  it("creates a new task and saves it", async () => {
    render(ui());
    await userEvent.click(await screen.findByTestId("sched-new"));
    await userEvent.type(screen.getByTestId("sched-name"), "New");
    await userEvent.type(screen.getByTestId("sched-output-dir"), "/tmp");
    await userEvent.click(screen.getByTestId("sched-save"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "scheduler_save_job",
        expect.objectContaining({ job: expect.objectContaining({ id: "", name: "New", outputDir: "/tmp" }) }),
      ),
    );
    expect(screen.getByTestId("sched-run-now")).toBeEnabled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: vi.fn().mockResolvedValue(true) }));

import { GitScriptsPanel } from "@/components/GitScriptsPanel";

const repo = (files: { path: string; index: string; worktree: string }[]) => ({
  isRepo: true, branch: "main", upstream: "origin/main", ahead: 1, behind: 0, files,
});

beforeEach(() => invoke.mockReset());

describe("GitScriptsPanel", () => {
  it("asks for a folder when none is set", async () => {
    const pick = vi.fn();
    render(<GitScriptsPanel folder={null} onPickFolder={pick} onOpenFile={vi.fn()} />);
    await userEvent.click(screen.getByTestId("git-pick-folder"));
    expect(pick).toHaveBeenCalled();
  });

  it("offers init for a non-repo", async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "git_status" ? { isRepo: false, branch: null, upstream: null, ahead: 0, behind: 0, files: [] } : undefined);
    render(<GitScriptsPanel folder="/s" onPickFolder={vi.fn()} onOpenFile={vi.fn()} />);
    await userEvent.click(await screen.findByTestId("git-init"));
    expect(invoke).toHaveBeenCalledWith("git_init", { folder: "/s" });
  });

  it("stages, shows diff, commits", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "git_status") return repo([{ path: "a.sql", index: ".", worktree: "M" }, { path: "b.sql", index: "A", worktree: "." }]);
      if (cmd === "git_diff") return "@@ -1 +1 @@\n-old\n+new";
      if (cmd === "git_commit") return "abc1234";
    });
    const open = vi.fn();
    render(<GitScriptsPanel folder="/s" onPickFolder={vi.fn()} onOpenFile={open} />);
    await userEvent.click(await screen.findByTestId("git-stage-a.sql"));
    expect(invoke).toHaveBeenCalledWith("git_stage", { folder: "/s", paths: ["a.sql"] });
    await userEvent.click(screen.getByTestId("git-stage-b.sql"));
    expect(invoke).toHaveBeenCalledWith("git_unstage", { folder: "/s", paths: ["b.sql"] });
    await userEvent.click(screen.getByTestId("git-file-a.sql"));
    await waitFor(() => expect(screen.getByTestId("git-diff").textContent).toContain("+new"));
    await userEvent.dblClick(screen.getByTestId("git-file-a.sql"));
    expect(open).toHaveBeenCalledWith("/s/a.sql");
    expect(screen.getByTestId("git-commit")).toBeDisabled();
    await userEvent.type(screen.getByTestId("git-commit-msg"), "msg");
    await userEvent.click(screen.getByTestId("git-commit"));
    expect(invoke).toHaveBeenCalledWith("git_commit", { folder: "/s", message: "msg" });
  });
});

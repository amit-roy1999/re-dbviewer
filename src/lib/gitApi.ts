import { invoke } from "@tauri-apps/api/core";

export type GitFile = { path: string; index: string; worktree: string };
export type GitStatus = {
  isRepo: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFile[];
};

export const gitStatus = (folder: string) => invoke<GitStatus>("git_status", { folder });
export const gitListSql = (folder: string) => invoke<string[]>("git_list_sql", { folder });
export const gitDiff = (folder: string, path: string, staged: boolean) =>
  invoke<string>("git_diff", { folder, path, staged });
export const gitStage = (folder: string, paths: string[]) => invoke<void>("git_stage", { folder, paths });
export const gitUnstage = (folder: string, paths: string[]) => invoke<void>("git_unstage", { folder, paths });
export const gitCommit = (folder: string, message: string) => invoke<string>("git_commit", { folder, message });
export const gitInit = (folder: string) => invoke<void>("git_init", { folder });
export const gitPull = (folder: string) => invoke<string>("git_pull", { folder });
export const gitPush = (folder: string) => invoke<string>("git_push", { folder });

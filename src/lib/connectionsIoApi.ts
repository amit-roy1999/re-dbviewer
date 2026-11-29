import { invoke } from "@tauri-apps/api/core";
import type { ConnectionConfig, Engine, Permissions } from "@/types";
import type { NetworkConfig } from "@/lib/sshApi";

export type ExportedConnection = {
  name: string;
  engine: Engine;
  isFavorite: boolean;
  accentColor: string;
  config: ConnectionConfig & NetworkConfig;
  permissions: Permissions;
};

export type ConnectionsFile = {
  format: "re-dbviewer-connections";
  version: 1;
  exportedAt: string;
  connections: ExportedConnection[];
};

export type ImportReport = {
  imported: number;
  skipped: { name: string; reason: string }[];
  renamed: { from: string; to: string }[];
  errors: string[];
};

/** Writes JSON (never any secrets) to `path`; returns the number exported. */
export const exportConnections = (path: string, ids?: string[]) =>
  invoke<number>("export_connections", { path, ids: ids ?? null });

export const importConnections = (json: string) =>
  invoke<ImportReport>("import_connections", { json });

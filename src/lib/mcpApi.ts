import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** Mirrors src-tauri/src/mcp/config.rs (camelCase). */
export const MCP_HARD_MAX_ROWS = 300;
export const MCP_DEFAULT_MAX_ROWS = 100;
export const MCP_DEFAULT_PORT = 47821;
export const MCP_DEFAULT_MASKS = ["*password*", "*passwd*", "*secret*", "*token*", "*api_key*", "*apikey*"];

export type McpAccess = "schema" | "data";
export type McpTableMode = "all" | "allow" | "deny";

export type McpConnSettings = {
  enabled: boolean;
  access: McpAccess;
  maxRows: number;
  allowQueries: boolean;
  tableMode: McpTableMode;
  tables: string[];
  maskedColumns: string[];
};

export type McpSettings = {
  version: number;
  enabled: boolean;
  port: number;
  connections: Record<string, McpConnSettings>;
};

export type McpStatus = {
  enabled: boolean;
  running: boolean;
  port: number;
  url: string;
  error: string | null;
  tokenSet: boolean;
  enabledConnectionIds: string[];
  lastActivity: { at: number; client: string; tool: string; connectionName: string; status: string } | null;
  callsLastHour: number;
};

export type McpClientConfig = {
  url: string;
  port: number;
  token: string | null;
  tokenHint: string;
  keptSecurely: boolean;
  claudeCode: string;
  cursor: string;
  claudeDesktop: string;
};

export type McpAuditEntry = {
  id: number;
  at: number;
  client: string;
  tool: string;
  connectionId: string;
  connectionName: string;
  target: string;
  rows: number;
  truncated: boolean;
  durationMs: number;
  status: "ok" | "error" | "denied";
  message: string;
};

export const defaultMcpConn = (): McpConnSettings => ({
  enabled: false,
  access: "data",
  maxRows: MCP_DEFAULT_MAX_ROWS,
  allowQueries: false,
  tableMode: "all",
  tables: [],
  maskedColumns: [...MCP_DEFAULT_MASKS],
});

export const mcpStatus = () => invoke<McpStatus>("mcp_status");
export const mcpGetSettings = () => invoke<McpSettings>("mcp_get_settings");
export const mcpSaveSettings = (settings: McpSettings) => invoke<McpStatus>("mcp_save_settings", { settings });
export const mcpClientConfig = () => invoke<McpClientConfig>("mcp_client_config");
export const mcpRegenerateToken = () => invoke<McpClientConfig>("mcp_regenerate_token");
export const mcpAuditList = (connectionId?: string, limit?: number) =>
  invoke<McpAuditEntry[]>("mcp_audit_list", { connectionId: connectionId ?? null, limit: limit ?? null });
export const mcpAuditClear = () => invoke<null>("mcp_audit_clear");

/** Subscribes to server status changes (`mcp://status`). */
export const onMcpStatus = (cb: (s: McpStatus) => void): Promise<UnlistenFn> =>
  listen<McpStatus>("mcp://status", (e) => cb(e.payload));

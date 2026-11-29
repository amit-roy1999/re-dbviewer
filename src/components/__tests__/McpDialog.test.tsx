import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/mcpApi", async (orig) => ({
  ...(await orig<typeof import("@/lib/mcpApi")>()),
  mcpGetSettings: vi.fn(),
  mcpStatus: vi.fn(),
  mcpSaveSettings: vi.fn(),
  mcpClientConfig: vi.fn(),
  mcpRegenerateToken: vi.fn(),
  mcpAuditList: vi.fn(),
  mcpAuditClear: vi.fn(),
  onMcpStatus: vi.fn().mockResolvedValue(() => {}),
}));

import { McpDialog } from "@/components/McpDialog";
import * as api from "@/lib/mcpApi";
import { copyText } from "@/lib/clipboard";
import type { SavedConnection } from "@/types";

const perms = { allowSelect: true, allowInsert: true, allowUpdate: true, allowDelete: true, allowDdl: true };
const conn = (id: string, allowSelect = true) =>
  ({ id, name: id, engine: "postgres", permissions: { ...perms, allowSelect } }) as unknown as SavedConnection;
const conns = [conn("a"), conn("b", false)];

const status = (o = {}): api.McpStatus => ({
  enabled: true, running: true, port: 47821, url: "http://127.0.0.1:47821/mcp", error: null,
  tokenSet: true, enabledConnectionIds: [], lastActivity: null, callsLastHour: 0, ...o,
});
const cfg = (o = {}): api.McpClientConfig => ({
  url: "u", port: 47821, token: "redbv_tok", tokenHint: "redbv_…tok", keptSecurely: true,
  claudeCode: "claude mcp add X", cursor: "CURSOR", claudeDesktop: "DESKTOP", ...o,
});
const settings = (c: Record<string, Partial<api.McpConnSettings>> = {}): api.McpSettings => ({
  version: 1, enabled: true, port: 47821,
  connections: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, { ...api.defaultMcpConn(), ...v }])),
});

let auditRows: api.McpAuditEntry[] = [];
function setup(s = settings(), c = cfg()) {
  vi.mocked(api.mcpGetSettings).mockResolvedValue(s);
  vi.mocked(api.mcpStatus).mockResolvedValue(status());
  vi.mocked(api.mcpClientConfig).mockResolvedValue(c);
  vi.mocked(api.mcpAuditList).mockResolvedValue(auditRows);
  vi.mocked(api.mcpSaveSettings).mockResolvedValue(status());
  render(<McpDialog open onClose={() => {}} connections={conns} initialConnectionId="a" />);
}

describe("McpDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auditRows = [];
  });
  afterEach(cleanup);

  it("shows status, disables switch without SELECT, consent then saves enabled", async () => {
    setup();
    expect(await screen.findByTestId("mcp-status")).toHaveTextContent("Running");
    expect(screen.getByTestId("mcp-conn-switch-b")).toBeDisabled();
    await userEvent.click(screen.getByTestId("mcp-conn-switch-a"));
    expect(screen.getByTestId("mcp-consent-dialog")).toHaveTextContent("Up to 100 rows");
    await userEvent.click(screen.getByTestId("mcp-consent-accept"));
    await waitFor(() => expect(api.mcpSaveSettings).toHaveBeenCalled());
    expect(vi.mocked(api.mcpSaveSettings).mock.calls[0][0].connections.a.enabled).toBe(true);
  });

  it("turning a connection off saves without consent", async () => {
    setup(settings({ a: { enabled: true } }));
    await userEvent.click(await screen.findByTestId("mcp-conn-switch-a"));
    await waitFor(() => expect(api.mcpSaveSettings).toHaveBeenCalled());
    expect(screen.queryByTestId("mcp-consent-dialog")).not.toBeInTheDocument();
    expect(vi.mocked(api.mcpSaveSettings).mock.calls[0][0].connections.a.enabled).toBe(false);
  });

  it("rejects max rows above 300", async () => {
    setup();
    const input = await screen.findByTestId("mcp-max-rows");
    fireEvent.change(input, { target: { value: "301" } });
    expect(screen.getByTestId("mcp-max-rows-error")).toBeInTheDocument();
    expect(screen.getByTestId("mcp-save")).toBeDisabled();
    fireEvent.change(input, { target: { value: "300" } });
    expect(screen.getByTestId("mcp-save")).toBeEnabled();
  });

  it("blocks Save when free queries conflict with masks until cleared", async () => {
    setup();
    await screen.findByTestId("mcp-masked");
    await userEvent.click(screen.getByTestId("mcp-allow-queries"));
    expect(screen.getByTestId("mcp-save")).toBeDisabled();
    await userEvent.click(screen.getByTestId("mcp-clear-lists"));
    expect(screen.getByTestId("mcp-save")).toBeEnabled();
    await userEvent.click(screen.getByTestId("mcp-save"));
    await waitFor(() => expect(api.mcpSaveSettings).toHaveBeenCalled());
    const saved = vi.mocked(api.mcpSaveSettings).mock.calls[0][0].connections.a;
    expect(saved).toMatchObject({ allowQueries: true, maskedColumns: [], tableMode: "all", maxRows: 100 });
  });

  it("copies the snippet of the selected tab", async () => {
    setup();
    await userEvent.click(await screen.findByTestId("mcp-snippet-copy"));
    expect(copyText).toHaveBeenCalledWith("claude mcp add X");
    await userEvent.click(screen.getByTestId("mcp-snippet-tab-cursor"));
    await userEvent.click(screen.getByTestId("mcp-snippet-copy"));
    expect(copyText).toHaveBeenLastCalledWith("CURSOR");
  });

  it("shows token-once banner and audit entries; clear log", async () => {
    auditRows = [
      { id: 1, at: 0, client: "Claude Code", tool: "read_table", connectionId: "a", connectionName: "a",
        target: "public.users", rows: 5, truncated: false, durationMs: 3, status: "ok", message: "" },
    ];
    setup(settings(), cfg({ keptSecurely: false }));
    expect(await screen.findByTestId("mcp-token-once")).toBeInTheDocument();
    expect(await screen.findByText("read_table")).toBeInTheDocument();
    vi.mocked(api.mcpAuditClear).mockResolvedValue(null);
    await userEvent.click(screen.getByTestId("mcp-audit-clear"));
    await waitFor(() => expect(api.mcpAuditClear).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("read_table")).not.toBeInTheDocument());
  });
});

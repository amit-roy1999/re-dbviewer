import { useCallback, useEffect, useMemo, useState } from "react";
import { Bot, Copy, RefreshCw } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { IconTip } from "@/components/ui/tooltip";
import { copyText } from "@/lib/clipboard";
import { notify } from "@/lib/notify";
import {
  MCP_HARD_MAX_ROWS,
  defaultMcpConn,
  mcpAuditClear,
  mcpAuditList,
  mcpClientConfig,
  mcpGetSettings,
  mcpRegenerateToken,
  mcpSaveSettings,
  mcpStatus,
  onMcpStatus,
  type McpAuditEntry,
  type McpClientConfig,
  type McpConnSettings,
  type McpSettings,
  type McpStatus,
} from "@/lib/mcpApi";
import type { SavedConnection } from "@/types";
import { cn } from "@/lib/utils";

type Props = {
  open: boolean;
  onClose: () => void;
  connections: SavedConnection[];
  initialConnectionId?: string;
};

const SNIPPETS = [
  ["claude-code", "Claude Code", "claudeCode"],
  ["cursor", "Cursor", "cursor"],
  ["claude-desktop", "Claude Desktop", "claudeDesktop"],
] as const;

const splitList = (s: string) =>
  s
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour12: false });

export function McpDialog({ open, onClose, connections, initialConnectionId }: Props) {
  const [settings, setSettings] = useState<McpSettings | null>(null);
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [cfg, setCfg] = useState<McpClientConfig | null>(null);
  const [audit, setAudit] = useState<McpAuditEntry[]>([]);
  const [selId, setSelId] = useState<string | null>(null);
  const [draft, setDraft] = useState<McpConnSettings>(defaultMcpConn());
  const [tablesText, setTablesText] = useState("");
  const [maskedText, setMaskedText] = useState("");
  const [consentId, setConsentId] = useState<string | null>(null);
  const [portText, setPortText] = useState("");
  const [snippet, setSnippet] = useState<string>("claude-code");

  const refreshAudit = useCallback(() => {
    mcpAuditList(undefined, 100).then(setAudit).catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    Promise.all([mcpGetSettings(), mcpStatus(), mcpClientConfig()])
      .then(([s, st, c]) => {
        if (!alive) return;
        setSettings(s);
        setStatus(st);
        setCfg(c);
        setPortText(String(s.port));
      })
      .catch((e) => notify.error(String(e)));
    refreshAudit();
    setSelId(initialConnectionId ?? connections[0]?.id ?? null);
    const un = onMcpStatus((s) => {
      setStatus(s);
      refreshAudit();
    });
    return () => {
      alive = false;
      un.then((f) => f()).catch(() => {});
    };
  }, [open, initialConnectionId, connections, refreshAudit]);

  // Load the per-connection form from saved settings whenever selection or saved data changes.
  useEffect(() => {
    if (!settings || !selId) return;
    const c = settings.connections[selId] ?? defaultMcpConn();
    setDraft(c);
    setTablesText(c.tables.join(", "));
    setMaskedText(c.maskedColumns.join(", "));
  }, [settings, selId]);

  const persist = async (next: McpSettings) => {
    try {
      const st = await mcpSaveSettings(next);
      setStatus(st);
      setSettings(next);
      setPortText(String(next.port));
      mcpClientConfig().then(setCfg).catch(() => {});
      return true;
    } catch (e) {
      notify.error(String(e));
      return false;
    }
  };

  const setConnEnabled = (id: string, enabled: boolean) => {
    if (!settings) return;
    const cur = settings.connections[id] ?? defaultMcpConn();
    void persist({ ...settings, connections: { ...settings.connections, [id]: { ...cur, enabled } } });
  };

  const onConnSwitch = (id: string, on: boolean) => (on ? setConsentId(id) : setConnEnabled(id, false));

  const rowsNum = Number(draft.maxRows);
  const rowsErr =
    !Number.isInteger(rowsNum) || rowsNum < 1
      ? "Enter a whole number of at least 1"
      : rowsNum > MCP_HARD_MAX_ROWS
        ? `At most ${MCP_HARD_MAX_ROWS} rows per call`
        : null;
  const listsSet = draft.tableMode !== "all" || splitList(maskedText).length > 0;
  const conflict = draft.allowQueries && listsSet;

  const clearLists = () => {
    setDraft((d) => ({ ...d, tableMode: "all", tables: [] }));
    setTablesText("");
    setMaskedText("");
  };

  const saveConn = () => {
    if (!settings || !selId) return;
    const entry: McpConnSettings = {
      ...draft,
      maxRows: rowsNum,
      tables: draft.tableMode === "all" ? [] : splitList(tablesText),
      maskedColumns: splitList(maskedText),
    };
    void persist({ ...settings, connections: { ...settings.connections, [selId]: entry } }).then(
      (ok) => ok && notify.success("MCP settings saved"),
    );
  };

  const commitPort = () => {
    if (!settings) return;
    const p = Number(portText);
    if (p === settings.port) return;
    if (!Number.isInteger(p) || p < 1024 || p > 65535) {
      notify.error("Port must be between 1024 and 65535");
      setPortText(String(settings.port));
      return;
    }
    void persist({ ...settings, port: p });
  };

  const copy = (text: string) =>
    copyText(text).then(
      () => notify.success("Copied"),
      (e) => notify.error(String(e)),
    );

  const regenerate = () =>
    mcpRegenerateToken().then(setCfg, (e) => notify.error(String(e)));

  const clearAudit = () =>
    mcpAuditClear().then(
      () => setAudit([]),
      (e) => notify.error(String(e)),
    );

  const consentConn = connections.find((c) => c.id === consentId);
  const consentCfg = consentId && settings ? (settings.connections[consentId] ?? defaultMcpConn()) : null;
  const selConn = connections.find((c) => c.id === selId);
  const connName = useMemo(() => new Map(connections.map((c) => [c.id, c.name])), [connections]);
  const last = status?.lastActivity;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="mcp-dialog" className="flex max-h-[90vh] flex-col gap-3 overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>MCP server - read-only AI access</DialogTitle>
          <DialogDescription>
            Lets AI clients such as Claude Code or Cursor read the connections you enable. Nothing can be written.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Label className="flex items-center gap-2">
            <Switch
              data-testid="mcp-master-switch"
              aria-label="Enable MCP server"
              checked={settings?.enabled ?? false}
              disabled={!settings}
              onCheckedChange={(v) => settings && void persist({ ...settings, enabled: v })}
            />
            {settings?.enabled ? "On" : "Off"}
          </Label>
          <span data-testid="mcp-status" className="text-xs text-muted-foreground">
            {status?.error
              ? `Error: ${status.error}`
              : status?.running
                ? `Running - ${status.url}`
                : "Stopped"}
            {last ? ` - last call ${fmtTime(last.at)} ${last.client}` : ""}
          </span>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="mcp-port" className="text-xs">Port</Label>
            <Input
              id="mcp-port"
              data-testid="mcp-port"
              className="h-8 w-24"
              inputMode="numeric"
              value={portText}
              onChange={(e) => setPortText(e.target.value)}
              onBlur={commitPort}
              onKeyDown={(e) => e.key === "Enter" && commitPort()}
            />
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">Token</span>
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono">{cfg?.token ?? cfg?.tokenHint ?? "-"}</code>
            <IconTip label="Copy token">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Copy token"
                data-testid="mcp-token-copy"
                disabled={!cfg?.token}
                onClick={() => cfg?.token && copy(cfg.token)}
              >
                <Copy className="size-3.5" />
              </Button>
            </IconTip>
            <IconTip label="Regenerate token (disconnects existing clients)">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Regenerate token"
                data-testid="mcp-token-regenerate"
                onClick={regenerate}
              >
                <RefreshCw className="size-3.5" />
              </Button>
            </IconTip>
          </div>
        </div>

        {cfg && !cfg.keptSecurely && (
          <Alert data-testid="mcp-token-once">
            <AlertDescription>
              The token is shown once and is not stored on this machine. Copy it now; regenerate it if you lose it.
            </AlertDescription>
          </Alert>
        )}

        {cfg && (
          <Tabs value={snippet} onValueChange={setSnippet}>
            <div className="flex items-center justify-between gap-2">
              <TabsList>
                {SNIPPETS.map(([id, label]) => (
                  <TabsTrigger key={id} value={id} data-testid={`mcp-snippet-tab-${id}`} className="text-xs">
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
              <Button
                variant="outline"
                size="sm"
                data-testid="mcp-snippet-copy"
                onClick={() => copy(cfg[SNIPPETS.find((s) => s[0] === snippet)![2]])}
              >
                <Copy className="size-3.5" /> Copy
              </Button>
            </div>
            {SNIPPETS.map(([id, , key]) => (
              <TabsContent key={id} value={id}>
                <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-muted/40 p-2 font-mono text-xs">
                  {cfg[key]}
                </pre>
              </TabsContent>
            ))}
          </Tabs>
        )}

        <div className="grid min-h-48 gap-3 sm:grid-cols-[14rem_1fr]">
          <div className="flex flex-col gap-1 overflow-auto" role="list" aria-label="Connections">
            {connections.map((c) => {
              const noSelect = !c.permissions.allowSelect;
              const on = settings?.connections[c.id]?.enabled ?? false;
              return (
                <div
                  key={c.id}
                  role="listitem"
                  data-testid={`mcp-conn-row-${c.id}`}
                  className={cn(
                    "flex items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-sm",
                    selId === c.id && "border-border bg-muted",
                  )}
                >
                  <IconTip label={noSelect ? "SELECT is disabled on this connection, so MCP cannot expose it" : "Share read-only with AI clients"}>
                    <span>
                      <Switch
                        data-testid={`mcp-conn-switch-${c.id}`}
                        aria-label={`Share ${c.name} with AI clients`}
                        checked={on}
                        disabled={noSelect || !settings}
                        onCheckedChange={(v) => onConnSwitch(c.id, v)}
                      />
                    </span>
                  </IconTip>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    onClick={() => setSelId(c.id)}
                  >
                    <span className="truncate">{c.name}</span>
                    <span className="text-xs text-muted-foreground">{c.engine}</span>
                    {on && <Badge variant="secondary" className="text-xs">MCP</Badge>}
                  </button>
                </div>
              );
            })}
          </div>

          {selConn && (
            <div className="flex flex-col gap-3 text-sm" data-testid="mcp-conn-form">
              <div className="flex items-center gap-1.5 font-medium">
                <Bot className="size-4 text-primary" /> {selConn.name}
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="mcp-access" className="text-xs">AI can see</Label>
                  <NativeSelect
                    id="mcp-access"
                    data-testid="mcp-access"
                    value={draft.access}
                    onChange={(e) => setDraft({ ...draft, access: e.target.value as McpConnSettings["access"] })}
                  >
                    <option value="schema">Schema only</option>
                    <option value="data">Schema and rows</option>
                  </NativeSelect>
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="mcp-max-rows" className="text-xs">Max rows per call (1-{MCP_HARD_MAX_ROWS})</Label>
                  <Input
                    id="mcp-max-rows"
                    data-testid="mcp-max-rows"
                    type="number"
                    min={1}
                    max={MCP_HARD_MAX_ROWS}
                    className="h-8 w-24"
                    aria-invalid={!!rowsErr}
                    value={draft.maxRows}
                    onChange={(e) => setDraft({ ...draft, maxRows: e.target.value === "" ? NaN : Number(e.target.value) })}
                  />
                </div>
              </div>
              {rowsErr && (
                <p role="alert" data-testid="mcp-max-rows-error" className="text-xs text-destructive">
                  {rowsErr}
                </p>
              )}
              <Label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  data-testid="mcp-allow-queries"
                  className="mt-0.5 accent-primary"
                  checked={draft.allowQueries}
                  onChange={(e) => setDraft({ ...draft, allowQueries: e.target.checked })}
                />
                <span>Allow free read queries (run_select, mongo_aggregate)</span>
              </Label>
              {conflict && (
                <Alert data-testid="mcp-conflict">
                  <AlertDescription className="flex flex-wrap items-center gap-2">
                    Free queries cannot honour table lists or masked columns. Clear them to continue.
                    <Button size="sm" variant="outline" data-testid="mcp-clear-lists" onClick={clearLists}>
                      Clear lists and masks
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="mcp-table-mode" className="text-xs">Tables</Label>
                  <NativeSelect
                    id="mcp-table-mode"
                    data-testid="mcp-table-mode"
                    value={draft.tableMode}
                    onChange={(e) => setDraft({ ...draft, tableMode: e.target.value as McpConnSettings["tableMode"] })}
                  >
                    <option value="all">All</option>
                    <option value="allow">Only these</option>
                    <option value="deny">All except</option>
                  </NativeSelect>
                </div>
                <Input
                  data-testid="mcp-tables"
                  aria-label="Table patterns"
                  placeholder="public.*, orders"
                  className="h-8 min-w-40 flex-1"
                  disabled={draft.tableMode === "all"}
                  value={tablesText}
                  onChange={(e) => setTablesText(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="mcp-masked" className="text-xs">Hide values of columns (comma separated patterns)</Label>
                <Input
                  id="mcp-masked"
                  data-testid="mcp-masked"
                  className="h-8"
                  value={maskedText}
                  onChange={(e) => setMaskedText(e.target.value)}
                />
              </div>
              <div>
                <Button data-testid="mcp-save" disabled={!!rowsErr || conflict} onClick={saveConn}>
                  Save
                </Button>
              </div>
            </div>
          )}
        </div>

        <div data-testid="mcp-audit" className="flex flex-col gap-1">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Activity (newest first)</span>
            <Button variant="ghost" size="sm" data-testid="mcp-audit-clear" onClick={clearAudit} disabled={!audit.length}>
              Clear log
            </Button>
          </div>
          <ul className="max-h-40 overflow-auto font-mono text-xs">
            {audit.length === 0 && <li className="text-muted-foreground">No calls yet.</li>}
            {audit.map((a) => (
              <li key={a.id} className="flex flex-wrap gap-x-3 border-b border-border/50 py-0.5">
                <span>{fmtTime(a.at)}</span>
                <span>{a.client}</span>
                <span>{a.tool}</span>
                <span>{a.connectionName || connName.get(a.connectionId) || a.connectionId}</span>
                <span className="truncate">{a.target || "-"}</span>
                <span>{a.rows} rows{a.truncated ? " (truncated)" : ""}</span>
                <span>{a.durationMs} ms</span>
                <span
                  className={cn(
                    a.status === "ok" ? "text-primary" : "text-destructive",
                  )}
                >
                  {a.status}
                  {a.message ? `: ${a.message}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <Dialog open={!!consentId} onOpenChange={(o) => !o && setConsentId(null)}>
          <DialogContent data-testid="mcp-consent-dialog">
            <DialogHeader>
              <DialogTitle>Share {consentConn?.name} with AI clients?</DialogTitle>
              <DialogDescription>
                AI clients will be able to read this connection, read-only.
              </DialogDescription>
            </DialogHeader>
            {consentCfg && (
              <ul className="list-disc pl-5 text-sm">
                <li>Access: {consentCfg.access === "schema" ? "schema only" : "schema and rows"}</li>
                <li>Up to {consentCfg.maxRows} rows per call</li>
                <li>Free read queries: {consentCfg.allowQueries ? "yes" : "no"}</li>
              </ul>
            )}
            <p className="text-sm text-muted-foreground">
              Anything returned can be forwarded elsewhere by the AI client. Only share data you are comfortable sending
              to it.
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConsentId(null)}>Cancel</Button>
              <Button
                data-testid="mcp-consent-accept"
                onClick={() => {
                  if (consentId) setConnEnabled(consentId, true);
                  setConsentId(null);
                }}
              >
                Share read-only
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}

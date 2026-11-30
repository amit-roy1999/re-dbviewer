import { NativeSelect } from "@/components/ui/native-select";
import { Fragment, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  MoreHorizontal,
  Plus,
  Database,
  Star,
  HardDrive,
  Server,
  Leaf,
  Zap,
  Feather,
  BarChart3,
  Search,
  ChevronDown,
  Download,
  Upload,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  ConnectionConfig,
  Engine,
  Permissions,
  SavedConnection,
  VaultStatus,
} from "@/types";
import {
  FULL_PERMISSIONS,
  connectionSummary,
  isRestricted,
} from "@/types";
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  buildConnectionUrl,
  parseConnectionUrl,
} from "@/lib/connectionUrl";
import { ThemeToggle } from "@/components/ThemeToggle";
import { AppLogo } from "@/components/AppLogo";
import { logError } from "@/lib/diagnostics";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { mcpGetSettings, mcpSaveSettings } from "@/lib/mcpApi";
import { engineSupport } from "@/lib/dbApi";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ACCESS_PRESETS, describeAccess } from "@/lib/accessPresets";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { deleteStoredSqlTabs } from "@/lib/queryTabsStore";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { NetworkFields } from "@/components/connection/NetworkFields";
import { AuthMethodFields, usesPasswordAuth } from "@/components/connection/AuthMethodFields";
import { exportConnections, importConnections, type ImportReport } from "@/lib/connectionsIoApi";
import { importDbeaver } from "@/lib/importDbeaver";
import { readTextFile } from "@/lib/fileApi";
import { notify } from "@/lib/notify";
import { engineCaps, engineLabel } from "@/lib/engineCaps";

const ENGINE_ICONS: Record<Engine, LucideIcon> = {
  sqlite: HardDrive,
  postgres: Database,
  mysql: Server,
  mariadb: Server,
  mssql: Server,
  duckdb: Feather,
  clickhouse: BarChart3,
  mongodb: Leaf,
  redis: Zap,
};

function needsVaultUnlock(err: unknown): boolean {
  const s = String(err).toLowerCase();
  return s.includes("vault is locked") || s.includes("unlock the vault");
}

type Props = {
  onOpen: (conn: SavedConnection) => void;
  mcpConnectionIds?: string[];
};

type Draft = {
  id?: string;
  name: string;
  engine: Engine;
  isFavorite: boolean;
  accentColor: string;
  url: string;
  config: ConnectionConfig;
  permissions: Permissions;
};

const ENGINES: { id: Engine; label: string; defaultPort?: number }[] = [
  { id: "sqlite", label: "SQLite" },
  { id: "postgres", label: "PostgreSQL", defaultPort: 5432 },
  { id: "mysql", label: "MySQL", defaultPort: 3306 },
  { id: "mariadb", label: "MariaDB", defaultPort: 3306 },
  { id: "mssql", label: "SQL Server", defaultPort: 1433 },
  { id: "duckdb", label: "DuckDB" },
  { id: "clickhouse", label: "ClickHouse", defaultPort: 8123 },
  { id: "mongodb", label: "MongoDB", defaultPort: 27017 },
  { id: "redis", label: "Redis", defaultPort: 6379 },
];

function emptyDraft(): Draft {
  const engine: Engine = "sqlite";
  const config: ConnectionConfig = { path: "", storePassword: true };
  return {
    name: "",
    engine,
    isFavorite: false,
    accentColor: DEFAULT_ACCENT,
    url: buildConnectionUrl(engine, config),
    config,
    permissions: { ...FULL_PERMISSIONS },
  };
}

function fromSaved(c: SavedConnection): Draft {
  const engine = c.engine as Engine;
  const config: ConnectionConfig = {
    ...c.config,
    storePassword: c.config.storePassword !== false,
  };
  // Editing: don't echo hydrated password into the form; blank keeps stored secret.
  if (config.passwordInKeyring || config.passwordInVault) {
    config.password = "";
  }
  return {
    id: c.id,
    name: c.name,
    engine,
    isFavorite: c.isFavorite,
    accentColor: c.accentColor || DEFAULT_ACCENT,
    url: buildConnectionUrl(engine, config),
    config,
    permissions: { ...c.permissions },
  };
}

function syncUrl(d: Draft): Draft {
  return { ...d, url: buildConnectionUrl(d.engine, d.config) };
}

export default function Home({ onOpen, mcpConnectionIds = [] }: Props) {
  const [list, setList] = useState<SavedConnection[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Optional engines compiled into this build; assume present until the backend answers (older mocks / browser).
  const [support, setSupport] = useState({ duckdb: true });
  useEffect(() => {
    engineSupport().then((s) => { if (s && typeof s.duckdb === "boolean") setSupport(s); }).catch(() => {});
  }, []);
  // MCP access for the connection being edited (null = unknown / new connection). Can only be turned off here.
  const [mcp, setMcp] = useState<{ was: boolean; on: boolean } | null>(null);
  const draftId = draft?.id;
  useEffect(() => {
    setMcp(null);
    if (!draftId) return;
    let off = false;
    mcpGetSettings().then((st) => {
      const on = !!st.connections[draftId]?.enabled;
      if (!off) setMcp({ was: on, on });
    }).catch(() => {});
    return () => { off = true; };
  }, [draftId]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [dialogStatus, setDialogStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);
  const [vault, setVault] = useState<VaultStatus | null>(null);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [masterPw, setMasterPw] = useState("");
  const [pendingAfterUnlock, setPendingAfterUnlock] = useState<
    null | "save" | "clear" | { openId: string }
  >(null);

  async function reloadVault() {
    try {
      setVault(await invoke<VaultStatus>("vault_status"));
    } catch {
      /* ignore */
    }
  }

  async function reload() {
    setList(await invoke<SavedConnection[]>("list_connections"));
    await reloadVault();
  }

  useEffect(() => {
    reload().catch((e) => setError(String(e)));
  }, []);

  const favorites = useMemo(() => list.filter((c) => c.isFavorite), [list]);
  const [connQuery, setConnQuery] = useState("");
  const library = useMemo(() => {
    const q = connQuery.trim().toLowerCase();
    if (!q || list.length <= 4) return list;
    return list.filter((c) =>
      [c.name, c.engine, c.config.host, c.config.database].some((v) => v?.toLowerCase().includes(q)),
    );
  }, [list, connQuery]);

  async function pickFile() {
    const file = await open({
      multiple: false,
      filters: [
        draft?.engine === "duckdb"
          ? { name: "DuckDB", extensions: ["duckdb", "db"] }
          : { name: "SQLite", extensions: ["db", "sqlite", "sqlite3"] },
      ],
    });
    if (typeof file === "string" && draft) {
      setDraft(
        syncUrl({ ...draft, config: { ...draft.config, path: file } }),
      );
    }
  }

  function applyUrl(raw: string) {
    if (!draft) return;
    try {
      const parsed = parseConnectionUrl(raw);
      setDraft({
        ...draft,
        engine: parsed.engine,
        config: parsed.config,
        url: raw.trim(),
      });
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }

  function setEngine(engine: Engine) {
    if (!draft) return;
    const meta = ENGINES.find((e) => e.id === engine);
    if (engineCaps(engine).fileBased) {
      setDraft(
        syncUrl({
          ...draft,
          engine,
          config: { path: draft.config.path ?? "" },
        }),
      );
    } else {
      setDraft(
        syncUrl({
          ...draft,
          engine,
          config: {
            host: draft.config.host ?? "127.0.0.1",
            port:
              engineCaps(draft.engine).fileBased ||
              ENGINES.some((e) => e.defaultPort === draft.config.port)
                ? (meta?.defaultPort ?? 5432)
                : (draft.config.port ?? meta?.defaultPort ?? 5432),
            authSource: draft.config.authSource,
            replicaSet: draft.config.replicaSet,
            srv: draft.config.srv,
            tlsAllowInvalid: draft.config.tlsAllowInvalid,
            directConnection: draft.config.directConnection,
            dbIndex: draft.config.dbIndex,
            safeMode: draft.config.safeMode,
            sshUseAgent: draft.config.sshUseAgent,
            user: draft.config.user ?? "",
            password: draft.config.password ?? "",
            database: draft.config.database ?? "",
            sslMode: draft.config.sslMode,
            sslCert: draft.config.sslCert,
            sslKey: draft.config.sslKey,
            sslCa: draft.config.sslCa,
            socketPath: draft.config.socketPath,
            sshHost: draft.config.sshHost,
            sshPort: draft.config.sshPort,
            sshUser: draft.config.sshUser,
            sshKeyPath: draft.config.sshKeyPath,
            sshAuth: draft.config.sshAuth,
            sshPassword: draft.config.sshPassword,
            sshPasswordInKeyring: draft.config.sshPasswordInKeyring,
            sshPasswordInVault: draft.config.sshPasswordInVault,
            sshJumpHosts: draft.config.sshJumpHosts,
            sshHostKeyPolicy: draft.config.sshHostKeyPolicy,
            sslKeyPassword: draft.config.sslKeyPassword,
            sslKeyPasswordInKeyring: draft.config.sslKeyPasswordInKeyring,
            sslKeyPasswordInVault: draft.config.sslKeyPasswordInVault,
            authMethod: draft.config.authMethod,
            awsRegion: draft.config.awsRegion,
            awsProfile: draft.config.awsProfile,
            passwordInKeyring: draft.config.passwordInKeyring,
            passwordInVault: draft.config.passwordInVault,
            storePassword: draft.config.storePassword ?? true,
          },
        }),
      );
    }
  }

  async function saveDraft() {
    if (!draft?.name.trim()) {
      setError("Name is required.");
      return;
    }
    const fileBased = engineCaps(draft.engine).fileBased;
    if (draft.engine === "sqlite" && !draft.config.path?.trim()) {
      setError("SQLite path is required.");
      return;
    }
    if (!fileBased && !draft.config.host?.trim()) {
      setError("Host is required (or paste a connection URL).");
      return;
    }
    setBusy(true);
    setError("");
    setDialogStatus("");
    try {
      const payload = {
        name: draft.name.trim(),
        engine: draft.engine,
        isFavorite: draft.isFavorite,
        accentColor: draft.accentColor,
        config: {
          ...draft.config,
          storePassword: draft.config.storePassword !== false,
        },
        permissions: draft.permissions,
      };
      if (draft.id) {
        await invoke("update_connection", { id: draft.id, ...payload });
        if (mcp?.was && !mcp.on) {
          const st = await mcpGetSettings();
          const c = st.connections[draft.id];
          if (c) await mcpSaveSettings({ ...st, connections: { ...st.connections, [draft.id]: { ...c, enabled: false } } });
        }
      } else {
        await invoke("save_connection", payload);
      }
      setDraft(null);
      setStatus("Connection saved.");
      await reload();
    } catch (e) {
      if (needsVaultUnlock(e)) {
        setPendingAfterUnlock("save");
        setUnlockOpen(true);
        setError("");
      } else {
        setError(String(e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function exportAll() {
    try {
      // The backend writes the file; secrets are never included.
      const path = await save({
        defaultPath: "re-dbviewer-connections.json",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!path) return;
      const n = await exportConnections(path);
      notify.success(`Exported ${n} connection${n === 1 ? "" : "s"} (passwords not included)`);
    } catch (e) {
      notify.error(`Export failed: ${String(e)}`);
    }
  }

  async function importFromFile() {
    try {
      const file = await open({
        multiple: false,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof file !== "string") return;
      const text = await readTextFile(file);
      let json = text;
      let dbeaverSkipped: { name: string; reason: string }[] = [];
      let parsed: { format?: string; connections?: unknown };
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("Not a valid JSON file");
      }
      if (parsed?.format !== "re-dbviewer-connections") {
        // DBeaver data-sources.json: connections keyed by id, each with `configuration`.
        const r = importDbeaver(text);
        json = JSON.stringify(r.file);
        dbeaverSkipped = r.skipped;
      }
      const rep = await importConnections(json);
      const merged = { ...rep, skipped: [...dbeaverSkipped, ...rep.skipped] };
      setImportReport(merged);
      notify.success(`Imported ${merged.imported} connection${merged.imported === 1 ? "" : "s"}`);
      await reload();
    } catch (e) {
      notify.error(`Import failed: ${String(e)}`);
    }
  }

  async function clearStoredPassword() {
    if (!draft?.id) return;
    setBusy(true);
    setError("");
    try {
      await invoke("clear_connection_password", { id: draft.id });
      setDraft({
        ...draft,
        config: {
          ...draft.config,
          password: "",
          passwordInKeyring: false,
          passwordInVault: false,
          storePassword: false,
        },
      });
      setStatus("Stored password cleared.");
      await reload();
    } catch (e) {
      if (needsVaultUnlock(e)) {
        setPendingAfterUnlock("clear");
        setUnlockOpen(true);
      } else {
        setError(String(e));
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmUnlock() {
    setBusy(true);
    setError("");
    try {
      const st = await invoke<VaultStatus>("vault_unlock", {
        masterPassword: masterPw,
      });
      setVault(st);
      setMasterPw("");
      setUnlockOpen(false);
      const pending = pendingAfterUnlock;
      setPendingAfterUnlock(null);
      if (pending === "save") {
        await saveDraft();
      } else if (pending === "clear") {
        await clearStoredPassword();
      } else if (pending && "openId" in pending) {
        await openConn(pending.openId);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function testDraft() {
    if (!draft) return;
    setBusy(true);
    setTesting(true);
    setError("");
    setDialogStatus("");
    try {
      setDialogStatus(
        await invoke<string>("test_connection", {
          engine: draft.engine,
          config: draft.config,
        }),
      );
    } catch (e) {
      setError(String(e));
      logError(`test_connection failed engine=${draft.engine}`);
    } finally {
      setBusy(false);
      setTesting(false);
    }
  }

  async function openConn(id: string) {
    setBusy(true);
    setError("");
    try {
      onOpen(await invoke<SavedConnection>("open_connection", { id }));
    } catch (e) {
      if (needsVaultUnlock(e)) {
        setPendingAfterUnlock({ openId: id });
        setUnlockOpen(true);
        setError("");
      } else {
        setError(String(e));
        logError("open_connection failed");
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError("");
    try {
      await invoke("delete_connection", { id });
      deleteStoredSqlTabs(id);
      try {
        localStorage.removeItem(`re-dbviewer:vqb-draft:${id}`);
      } catch {
        /* storage unavailable */
      }
      setStatus("Connection deleted.");
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function duplicate(c: SavedConnection) {
    setBusy(true);
    setError("");
    try {
      const copy = await invoke<SavedConnection>("duplicate_connection", {
        id: c.id,
      });
      setStatus(`Duplicated as "${copy.name}".`);
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function copyUrl(c: SavedConnection) {
    try {
      await invoke("write_clipboard", {
        text: buildConnectionUrl(c.engine as Engine, c.config),
      });
      setStatus("Connection URL copied.");
    } catch (e) {
      setError(String(e));
    }
  }

  async function toggleFavorite(c: SavedConnection) {
    setBusy(true);
    try {
      await invoke("set_favorite", { id: c.id, isFavorite: !c.isFavorite });
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function renderConnCard(c: SavedConnection) {
    const accent = c.accentColor || DEFAULT_ACCENT;
    return (
      <Card
        data-testid={`connection-card-${c.id}`}
        className="overflow-hidden py-3"
        style={{ borderLeftWidth: 4, borderLeftColor: accent }}
      >
        <CardHeader className="flex flex-row items-center justify-between gap-3 px-4 py-0">
          <div className="min-w-0 flex-1">
            <CardTitle className="flex items-center gap-2 text-base">
              {(() => {
                const EngineIcon = ENGINE_ICONS[c.engine as Engine] ?? Database;
                return (
                  <EngineIcon
                    className="size-4 shrink-0"
                    style={{ color: accent }}
                    aria-hidden="true"
                  />
                );
              })()}
              <span className="truncate">{c.name}</span>
              <Badge variant="secondary" className="font-mono text-xs">
                {c.engine}
              </Badge>
              {c.isFavorite ? (
                <Star className="size-3.5 fill-amber-400 text-amber-400" />
              ) : null}
              {mcpConnectionIds.includes(c.id) ? (
                <Badge variant="outline" className="text-xs" data-testid={`mcp-badge-${c.id}`}>
                  MCP
                </Badge>
              ) : null}
              {isRestricted(c.permissions) ? (
                <Badge variant="outline" className="text-xs">
                  restricted
                </Badge>
              ) : null}
            </CardTitle>
            <CardDescription className="truncate font-mono text-xs">
              {connectionSummary(c)}
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              data-testid={`btn-open-connection-${c.id}`}
              size="sm"
              disabled={busy}
              onClick={() => openConn(c.id)}
            >
              Open
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="outline"
                  disabled={busy}
                  data-testid={`btn-conn-menu-${c.id}`}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => toggleFavorite(c)}>
                  {c.isFavorite ? "Unfavorite" : "Favorite"}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={async () => {
                    try {
                      setStatus(
                        await invoke<string>("test_connection", {
                          engine: c.engine,
                          config: c.config,
                        }),
                      );
                    } catch (e) {
                      setError(String(e));
                      logError(`test_connection failed engine=${c.engine}`);
                    }
                  }}
                >
                  Test connection
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    setError("");
                    setStatus("");
                    setDialogStatus("");
                    setDraft(fromSaved(c));
                  }}
                >
                  Edit
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void duplicate(c)}>
                  Duplicate
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void copyUrl(c)}>
                  Copy URL
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => remove(c.id)}
                >
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </CardHeader>
      </Card>
    );
  }

  function patchConfig(p: Partial<ConnectionConfig>) {
    setDraft((d) => (d ? syncUrl({ ...d, config: { ...d.config, ...p } }) : d));
  }

  function mongoFields() {
    if (!draft) return null;
    const patch = (p: Partial<ConnectionConfig>) =>
      setDraft(syncUrl({ ...draft, config: { ...draft.config, ...p } }));
    const check = (
      label: string,
      key: "srv" | "directConnection" | "tlsAllowInvalid",
      testId: string,
    ) => (
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          data-testid={testId}
          checked={!!draft.config[key]}
          onChange={(e) => patch({ [key]: e.target.checked })}
        />
        {label}
      </label>
    );
    return (
      <div
        data-testid="mongo-fields"
        className="grid gap-2 rounded-md border border-border p-2.5 sm:grid-cols-2"
      >
        <div className="grid gap-1.5">
          <Label>Auth source</Label>
          <Input
            value={draft.config.authSource ?? ""}
            placeholder="admin"
            onChange={(e) => patch({ authSource: e.target.value || null })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label>Replica set</Label>
          <Input
            value={draft.config.replicaSet ?? ""}
            placeholder="rs0"
            onChange={(e) => patch({ replicaSet: e.target.value || null })}
          />
        </div>
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          {check("SRV record (mongodb+srv, e.g. Atlas)", "srv", "mongo-srv")}
          {check(
            "Direct connection (skip replica set discovery)",
            "directConnection",
            "mongo-direct",
          )}
          {check(
            "Allow invalid TLS certificates",
            "tlsAllowInvalid",
            "mongo-tls-insecure",
          )}
        </div>
        <p className="text-xs text-muted-foreground sm:col-span-2">
          With SRV, the port is ignored and TLS is on by default. SSH tunnels
          need a plain host:port connection.
        </p>
      </div>
    );
  }

  function passwordStoreControls() {
    if (!draft || engineCaps(draft.engine).fileBased) return null;
    const storeOn = draft.config.storePassword !== false;
    const stored =
      !!draft.config.passwordInKeyring || !!draft.config.passwordInVault;
    const storeLabel = vault?.keyringAvailable
      ? "Store in Vault (OS Keychain / Credential Manager)"
      : "Store in Vault (encrypted app vault)";
    return (
      <div className="grid gap-1.5 md:col-span-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid="store-password-checkbox"
            checked={storeOn}
            onChange={(e) =>
              setDraft({
                ...draft,
                config: {
                  ...draft.config,
                  storePassword: e.target.checked,
                },
              })
            }
          />
          {storeLabel}
        </label>
        {stored ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              Password stored securely
              {draft.config.passwordInKeyring
                ? " (OS keyring)"
                : " (app vault)"}
              .
            </span>
            {draft.id ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                data-testid="clear-stored-password"
                disabled={busy}
                onClick={() => void clearStoredPassword()}
              >
                Clear stored password
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {storeOn
              ? "Password is never saved as plaintext. Leave blank when editing to keep the current stored secret."
              : "Password will not be persisted — enter it again when connecting."}
          </p>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="home-root"
      className="mx-auto flex h-full max-w-4xl flex-col gap-5 overflow-auto p-6"
    >
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <AppLogo className="size-7 rounded-md" />
            re-dbviewer
          </h1>
          <p className="text-sm text-muted-foreground">
            Favorites and multi-engine connections.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" data-testid="btn-connections-io">
                Import / Export
                <ChevronDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem data-testid="menu-import-connections" onClick={() => void importFromFile()}>
                <Upload className="size-4" />
                Import connections…
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="menu-export-connections" onClick={() => void exportAll()}>
                <Download className="size-4" />
                Export connections…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            data-testid="btn-new-connection"
            disabled={busy}
            onClick={() => {
              setError("");
              setStatus("");
              setDialogStatus("");
              setDraft(emptyDraft());
            }}
          >
            <Plus className="size-4" />
            Add
          </Button>
        </div>
      </header>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {status && !error ? (
        <Alert>
          <AlertDescription>{status}</AlertDescription>
        </Alert>
      ) : null}

      {favorites.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">
            Favorites
          </h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {favorites.map((c) => (
              <Fragment key={c.id}>{renderConnCard(c)}</Fragment>
            ))}
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-sm font-medium text-muted-foreground">
            Library
          </h2>
        </div>
        {list.length > 4 ? (
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Filter connections"
              placeholder="Filter connections"
              className="pl-8"
              value={connQuery}
              onChange={(e) => setConnQuery(e.target.value)}
            />
          </div>
        ) : null}
        <ul className="flex flex-col gap-2">
          {library.map((c) => (
            <li key={c.id}>
              {renderConnCard(c)}
            </li>
          ))}
        </ul>
        {library.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {connQuery.trim() && list.length > 4 ? (
              <>
                No connections match "{connQuery.trim()}"{" "}
                <Button size="sm" variant="ghost" onClick={() => setConnQuery("")}>
                  Clear
                </Button>
              </>
            ) : (
              "No connections here."
            )}
          </p>
        ) : null}
      </section>

      <Dialog open={importReport != null} onOpenChange={(o) => !o && setImportReport(null)}>
        <DialogContent data-testid="import-report" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Import result</DialogTitle>
            <DialogDescription>
              Imported {importReport?.imported ?? 0}. Passwords are never imported; enter them when you connect.
            </DialogDescription>
          </DialogHeader>
          <div className="grid max-h-64 gap-2 overflow-auto text-sm">
            {importReport?.renamed?.length ? (
              <div>
                <p className="font-medium">Renamed</p>
                <ul className="text-xs text-muted-foreground">
                  {importReport.renamed.map((r, i) => (
                    <li key={i}>{r.from} → {r.to}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {importReport?.skipped.length ? (
              <div>
                <p className="font-medium">Skipped</p>
                <ul className="text-xs text-muted-foreground">
                  {importReport.skipped.map((s, i) => (
                    <li key={i}>{s.name}: {s.reason}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {importReport?.errors?.length ? (
              <Alert variant="destructive">
                <AlertDescription>{importReport.errors.join("; ")}</AlertDescription>
              </Alert>
            ) : null}
          </div>
          <DialogFooter>
            <Button onClick={() => setImportReport(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={draft != null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-3xl">
          <DialogHeader className="px-4 pt-4 pb-3">
            <DialogTitle>
              {draft?.id ? "Edit connection" : "New connection"}
            </DialogTitle>
          </DialogHeader>
          {error ? (
            <Alert variant="destructive" role="alert" aria-live="assertive" className="mx-4 mb-2 w-auto">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {dialogStatus && !error ? (
            <Alert role="status" aria-live="polite" className="mx-4 mb-2 w-auto">
              <AlertDescription>{dialogStatus}</AlertDescription>
            </Alert>
          ) : null}
          {draft ? (
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
              <section className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2">
                <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase md:col-span-2">Connection</h3>
                <div className="grid gap-1.5">
                  <Label htmlFor="conn-name">Name</Label>
                  <Input
                    id="conn-name"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder="My database"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="conn-engine">Engine</Label>
                  <NativeSelect
                    id="conn-engine"
                    data-testid="conn-engine"
                    className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[color-scheme:dark]"
                    value={draft.engine}
                    onChange={(e) => setEngine(e.target.value as Engine)}
                  >
                    {ENGINES.filter((e) => e.id !== "duckdb" || support.duckdb || draft.engine === "duckdb").map((engine) => (
                      <option key={engine.id} value={engine.id} className="bg-popover text-popover-foreground">
                        {engine.label}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="grid gap-1.5 md:col-span-2">
                  <Label htmlFor="conn-url">Connection URL</Label>
                  <Input
                    id="conn-url"
                    className="font-mono text-xs"
                    value={draft.url}
                    onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                    onBlur={(e) => {
                      if (e.target.value.trim()) applyUrl(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyUrl(draft.url);
                      }
                    }}
                    placeholder="postgresql://user:pass@host:5432/dbname"
                  />
                  <p className="text-xs text-muted-foreground">
                    Paste a URL and press Enter / blur to fill fields. Supports
                    postgresql, mysql, mariadb, mssql, sqlite, duckdb, clickhouse, mongodb,
                    mongodb+srv, redis, and rediss.
                  </p>
                </div>
              <div className="grid gap-1.5 md:col-span-2">
                <Label>Accent color</Label>
                <div className="flex flex-wrap items-center gap-2">
                  {ACCENT_PRESETS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      title={color}
                      className="size-6 rounded-full border-2"
                      style={{
                        backgroundColor: color,
                        borderColor:
                          draft.accentColor === color
                            ? "var(--foreground)"
                            : "transparent",
                      }}
                      onClick={() =>
                        setDraft({ ...draft, accentColor: color })
                      }
                    />
                  ))}
                  <Input
                    type="color"
                    className="h-8 w-12 cursor-pointer p-1"
                    value={draft.accentColor}
                    onChange={(e) =>
                      setDraft({ ...draft, accentColor: e.target.value })
                    }
                  />
                </div>
              </div>

                <div className="flex items-center gap-2">
                  <Switch
                    id="conn-favorite"
                    checked={draft.isFavorite}
                    onCheckedChange={(v) => setDraft({ ...draft, isFavorite: v })}
                  />
                  <Label htmlFor="conn-favorite">Favorite</Label>
                </div>
              </section>

              <section className="grid grid-cols-1 gap-x-4 gap-y-3 border-t pt-3 md:grid-cols-2">
                <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase md:col-span-2">Server</h3>
                {engineCaps(draft.engine).fileBased ? (
                <div className="grid gap-1.5 md:col-span-2">
                  <Label htmlFor="conn-path">{engineLabel(draft.engine)} path</Label>
                  <div className="flex gap-2">
                    <Input
                      id="conn-path"
                      data-testid="conn-path"
                      className="font-mono text-xs"
                      value={draft.config.path ?? ""}
                      onChange={(e) =>
                        setDraft(
                          syncUrl({
                            ...draft,
                            config: { ...draft.config, path: e.target.value },
                          }),
                        )
                      }
                      placeholder={draft.engine === "duckdb" ? "/path/to/file.duckdb (empty = in-memory)" : "/path/to/file.sqlite"}
                    />
                    <Button type="button" variant="outline" onClick={pickFile}>
                      Browse
                    </Button>
                  </div>
                  {draft.engine === "duckdb" && !draft.config.path?.trim() ? (
                    <p className="text-xs text-muted-foreground" data-testid="duckdb-memory-hint">
                      No file: an in-memory database is used and its data is lost on disconnect.
                    </p>
                  ) : null}
                </div>
                ) : (
                <>
                  <div className="grid gap-1.5 md:col-span-2">
                    <Label>Host</Label>
                    <Input
                      value={draft.config.host ?? ""}
                      onChange={(e) =>
                        setDraft(
                          syncUrl({
                            ...draft,
                            config: { ...draft.config, host: e.target.value },
                          }),
                        )
                      }
                      placeholder="127.0.0.1"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label>Port</Label>
                    <Input
                      type="number"
                      value={draft.config.port ?? ""}
                      onChange={(e) =>
                        setDraft(
                          syncUrl({
                            ...draft,
                            config: {
                              ...draft.config,
                              port: e.target.value
                                ? Number(e.target.value)
                                : null,
                            },
                          }),
                        )
                      }
                    />
                  </div>
                  {draft.engine === "redis" ? (
                    <div className="grid gap-1.5">
                      <Label htmlFor="conn-db-index">DB index</Label>
                      <Input
                        id="conn-db-index"
                        type="number"
                        min={0}
                        value={draft.config.dbIndex ?? 0}
                        onChange={(e) =>
                          setDraft(
                            syncUrl({
                              ...draft,
                              config: {
                                ...draft.config,
                                dbIndex: e.target.value ? Number(e.target.value) : 0,
                              },
                            }),
                          )
                        }
                      />
                    </div>
                  ) : (
                    <div className="grid gap-1.5">
                      <Label>Database</Label>
                      <Input
                        value={draft.config.database ?? ""}
                        onChange={(e) =>
                          setDraft(
                            syncUrl({
                              ...draft,
                              config: {
                                ...draft.config,
                                database: e.target.value,
                              },
                            }),
                          )
                        }
                      />
                    </div>
                  )}
                  <div className="grid gap-1.5">
                    <Label>{draft.engine === "redis" ? "ACL user" : "User"}</Label>
                    <Input
                      value={draft.config.user ?? ""}
                      onChange={(e) =>
                        setDraft(
                          syncUrl({
                            ...draft,
                            config: { ...draft.config, user: e.target.value },
                          }),
                        )
                      }
                    />
                  </div>
                  {["postgres", "mysql", "mariadb", "mssql"].includes(draft.engine) ? (
                    <div className="md:col-span-2">
                      <AuthMethodFields
                        engine={draft.engine}
                        config={draft.config}
                        onChange={patchConfig}
                      />
                    </div>
                  ) : null}
                  {usesPasswordAuth(draft.config) ? (
                  <>
                  <div className="grid gap-1.5">
                    <Label htmlFor="conn-password">Password</Label>
                    <Input
                      id="conn-password"
                      type="password"
                      value={draft.config.password ?? ""}
                      onChange={(e) =>
                        setDraft(
                          syncUrl({
                            ...draft,
                            config: {
                              ...draft.config,
                              password: e.target.value,
                            },
                          }),
                        )
                      }
                      placeholder={
                        draft.config.passwordInKeyring ||
                        draft.config.passwordInVault
                          ? "(stored securely)"
                          : undefined
                      }
                    />
                  </div>
                  {passwordStoreControls()}
                  </>
                  ) : null}
                </>
                )}
                {draft.engine === "mongodb" ? <div className="md:col-span-2">{mongoFields()}</div> : null}
                {engineCaps(draft.engine).fileBased ? null : (
                  <div className="md:col-span-2">
                    <NetworkFields engine={draft.engine} config={draft.config} onChange={patchConfig} />
                  </div>
                )}
              </section>

              <section className="grid gap-3 border-t pt-3">
                <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Access</h3>
                {!engineCaps(draft.engine).fileBased ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="grid gap-0.5">
                      <Label htmlFor="conn-safe-mode">Safe mode</Label>
                      <p className="text-xs text-muted-foreground">
                        Ask for confirmation before INSERT / UPDATE / DELETE / DROP
                      </p>
                    </div>
                    <Switch
                      id="conn-safe-mode"
                      data-testid="safe-mode-checkbox"
                      checked={!!draft.config.safeMode}
                      onCheckedChange={(v) =>
                        setDraft({ ...draft, config: { ...draft.config, safeMode: v } })
                      }
                    />
                  </div>
                ) : null}
                {mcp ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="grid gap-0.5">
                      <Label htmlFor="conn-mcp">MCP access</Label>
                      <p className="text-xs text-muted-foreground">
                        {mcp.was
                          ? "AI tools can read this connection through the MCP server. Turn off to block them."
                          : "Off. Enable it in Tools → MCP server."}
                      </p>
                    </div>
                    <Switch id="conn-mcp" data-testid="conn-mcp-switch" checked={mcp.on} disabled={!mcp.was}
                      onCheckedChange={(v) => setMcp({ ...mcp, on: v })} />
                  </div>
                ) : null}
                <Collapsible data-testid="custom-access" className="rounded-md border border-border">
                  <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 px-3 py-2 text-sm font-medium">
                    Custom access
                    <span className="flex items-center gap-2">
                      <Badge variant="secondary" data-testid="access-summary" className="text-xs">
                        {describeAccess(draft.permissions)}
                      </Badge>
                      <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
                    </span>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="grid gap-3 border-t px-3 py-3">
                    <div className="flex flex-wrap gap-2">
                      {ACCESS_PRESETS.map((pr) => (
                        <Button
                          key={pr.id}
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setDraft({ ...draft, permissions: { ...pr.permissions } })}
                        >
                          {pr.label}
                        </Button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                      {(
                        [
                          ["allowSelect", "SELECT / read"],
                          ["allowInsert", "INSERT"],
                          ["allowUpdate", "UPDATE"],
                          ["allowDelete", "DELETE"],
                          ["allowDdl", "DDL"],
                        ] as const
                      ).map(([key, label]) => (
                        <div key={key} className="flex items-center gap-2">
                          <Switch
                            id={`perm-${key}`}
                            data-testid={`perm-${key}`}
                            checked={draft.permissions[key]}
                            onCheckedChange={(v) =>
                              setDraft({
                                ...draft,
                                permissions: { ...draft.permissions, [key]: v },
                              })
                            }
                          />
                          <Label htmlFor={`perm-${key}`}>{label}</Label>
                        </div>
                      ))}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </section>
            </div>
          ) : null}
          {busy ? (
            <div className="px-4 pb-2">
              <Progress indeterminate label={testing ? "Testing connection…" : "Saving…"} />
            </div>
          ) : null}
          <DialogFooter className="m-0 rounded-b-xl px-4 py-3">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={testDraft}
            >
              Test
            </Button>
            <Button type="button" disabled={busy} onClick={saveDraft}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={unlockOpen}
        onOpenChange={(o) => {
          if (!o) {
            setUnlockOpen(false);
            setMasterPw("");
            setPendingAfterUnlock(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md" data-testid="vault-unlock-dialog">
          <DialogHeader>
            <DialogTitle>
              {vault?.exists ? "Unlock password vault" : "Create password vault"}
            </DialogTitle>
            <DialogDescription>
              {vault?.exists
                ? "Enter your vault master password. It stays in memory for this session only."
                : "OS keyring is unavailable. Choose a master password to create a local encrypted vault (never synced)."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="vault-master">Master password</Label>
            <Input
              id="vault-master"
              type="password"
              value={masterPw}
              autoFocus
              onChange={(e) => setMasterPw(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void confirmUnlock();
                }
              }}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setUnlockOpen(false);
                setMasterPw("");
                setPendingAfterUnlock(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={busy || !masterPw.trim()}
              onClick={() => void confirmUnlock()}
            >
              {vault?.exists ? "Unlock" : "Create & unlock"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

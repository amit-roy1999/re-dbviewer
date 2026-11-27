import { NativeSelect } from "@/components/ui/native-select";
import { Fragment, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  MoreHorizontal,
  Plus,
  Database,
  Star,
  FolderOpen,
  HardDrive,
  Server,
  Leaf,
  Zap,
  Search,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  Category,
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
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
import { Alert, AlertDescription } from "@/components/ui/alert";

const ENGINE_ICONS: Record<Engine, LucideIcon> = {
  sqlite: HardDrive,
  postgres: Database,
  mysql: Server,
  mariadb: Server,
  mssql: Server,
  mongodb: Leaf,
  redis: Zap,
};

function needsVaultUnlock(err: unknown): boolean {
  const s = String(err).toLowerCase();
  return s.includes("vault is locked") || s.includes("unlock the vault");
}

type Props = {
  onOpen: (conn: SavedConnection) => void;
};

type Draft = {
  id?: string;
  name: string;
  engine: Engine;
  categoryId: string | null;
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
  { id: "mongodb", label: "MongoDB", defaultPort: 27017 },
  { id: "redis", label: "Redis", defaultPort: 6379 },
];

function emptyDraft(): Draft {
  const engine: Engine = "sqlite";
  const config: ConnectionConfig = { path: "", storePassword: true };
  return {
    name: "",
    engine,
    categoryId: null,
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
    categoryId: c.categoryId,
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

export default function Home({ onOpen }: Props) {
  const [list, setList] = useState<SavedConnection[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [filterCat, setFilterCat] = useState<string | "all" | "none">("all");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [catDialog, setCatDialog] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [dialogStatus, setDialogStatus] = useState("");
  const [busy, setBusy] = useState(false);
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
    const [conns, cats] = await Promise.all([
      invoke<SavedConnection[]>("list_connections"),
      invoke<Category[]>("list_categories"),
    ]);
    setList(conns);
    setCategories(cats);
    await reloadVault();
  }

  useEffect(() => {
    reload().catch((e) => setError(String(e)));
  }, []);

  const favorites = useMemo(() => list.filter((c) => c.isFavorite), [list]);
  const [connQuery, setConnQuery] = useState("");
  const library = useMemo(() => {
    let l = list;
    if (filterCat === "none") l = list.filter((c) => !c.categoryId);
    else if (filterCat !== "all") l = list.filter((c) => c.categoryId === filterCat);
    const q = connQuery.trim().toLowerCase();
    if (!q || list.length <= 4) return l;
    return l.filter((c) =>
      [c.name, c.engine, c.categoryName, c.config.host, c.config.database].some((v) => v?.toLowerCase().includes(q)),
    );
  }, [list, filterCat, connQuery]);

  async function pickFile() {
    const file = await open({
      multiple: false,
      filters: [{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3"] }],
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
    if (engine === "sqlite") {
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
              draft.engine === "sqlite" ||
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
    if (draft.engine === "sqlite" && !draft.config.path?.trim()) {
      setError("SQLite path is required.");
      return;
    }
    if (draft.engine !== "sqlite" && !draft.config.host?.trim()) {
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
        categoryId: draft.categoryId,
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

  async function addCategory() {
    if (!newCatName.trim()) return;
    setBusy(true);
    try {
      await invoke("save_category", { name: newCatName.trim() });
      setNewCatName("");
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function removeCategory(id: string) {
    setBusy(true);
    try {
      await invoke("delete_category", { id });
      if (filterCat === id) setFilterCat("all");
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
              {isRestricted(c.permissions) ? (
                <Badge variant="outline" className="text-xs">
                  restricted
                </Badge>
              ) : null}
            </CardTitle>
            <CardDescription className="truncate font-mono text-xs">
              {c.categoryName ? `${c.categoryName} · ` : ""}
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

  function cfgField(
    label: string,
    key: keyof ConnectionConfig,
    placeholder = "",
    type: "text" | "number" = "text",
    browse?: boolean,
  ) {
    if (!draft) return null;
    const v = draft.config[key];
    return (
      <div className="grid gap-1.5">
        <Label>{label}</Label>
        <div className={browse ? "flex gap-2" : undefined}>
          <Input
            type={type}
            className="font-mono text-xs"
            placeholder={placeholder}
            value={typeof v === "string" || typeof v === "number" ? v : ""}
            onChange={(e) =>
              setDraft(
                syncUrl({
                  ...draft,
                  config: {
                    ...draft.config,
                    [key]:
                      type === "number"
                        ? e.target.value
                          ? Number(e.target.value)
                          : null
                        : e.target.value,
                  },
                }),
              )
            }
          />
          {browse ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={async () => {
                const file = await open({ multiple: false });
                if (typeof file === "string") {
                  setDraft(
                    syncUrl({
                      ...draft,
                      config: { ...draft.config, [key]: file },
                    }),
                  );
                }
              }}
            >
              Browse
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  function networkFields() {
    if (!draft) return null;
    const mysqlLike = draft.engine === "mysql" || draft.engine === "mariadb";
    const hasSsh = !!draft.config.sshHost?.trim();
    return (
      <details
        className="rounded-md border border-border p-2.5"
        open={
          !!(
            draft.config.sslMode ||
            draft.config.sslCa ||
            draft.config.socketPath ||
            hasSsh
          )
        }
      >
        <summary className="cursor-pointer text-sm font-medium">
          SSL, socket &amp; SSH tunnel
        </summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <div className="grid gap-1.5 sm:col-span-2">
            <Label>SSL mode</Label>
            <NativeSelect
              className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[color-scheme:dark]"
              value={draft.config.sslMode ?? ""}
              onChange={(e) =>
                setDraft(
                  syncUrl({
                    ...draft,
                    config: { ...draft.config, sslMode: e.target.value || null },
                  }),
                )
              }
            >
              <option value="">Off</option>
              <option value="require">require (no verify)</option>
              <option value="verify-ca">verify-ca</option>
              <option value="verify-full">verify-full</option>
            </NativeSelect>
          </div>
          {cfgField("SSL CA file (PEM)", "sslCa", "/path/ca.pem", "text", true)}
          {cfgField(
            "SSL client cert (PEM)",
            "sslCert",
            mysqlLike ? "saved; not used by MySQL driver" : "/path/client.pem",
            "text",
            true,
          )}
          {cfgField(
            "SSL client key (PEM)",
            "sslKey",
            mysqlLike ? "saved; not used by MySQL driver" : "/path/client.key",
            "text",
            true,
          )}
          {draft.engine === "postgres" || mysqlLike ? (
            <div className="sm:col-span-2">
              {cfgField(
                mysqlLike ? "Unix socket file" : "Unix socket directory",
                "socketPath",
                mysqlLike ? "/var/run/mysqld/mysqld.sock" : "/var/run/postgresql",
              )}
            </div>
          ) : null}
          <div className="sm:col-span-2">
            {cfgField("SSH host", "sshHost", "bastion.example.com")}
          </div>
          {cfgField("SSH user", "sshUser")}
          {cfgField("SSH port", "sshPort", "22", "number")}
          <div className="sm:col-span-2">
            {cfgField(
              "SSH private key file",
              "sshKeyPath",
              "~/.ssh/id_ed25519",
              "text",
              true,
            )}
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input
              type="checkbox"
              data-testid="ssh-use-agent"
              checked={!!draft.config.sshUseAgent}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  config: { ...draft.config, sshUseAgent: e.target.checked },
                })
              }
            />
            Prefer ssh-agent (key must already be loaded; no password prompt)
          </label>
          <p className="text-xs text-muted-foreground sm:col-span-2">
            {hasSsh
              ? "SSH tunnel uses system `ssh -N -L` (BatchMode). Browse for SSL/SSH files. MySQL client cert/key are stored but not applied by the driver."
              : "Optional. Leave SSH host empty for a direct connection. Use Browse for SSL PEMs."}{" "}
            Prefer Store in Vault for DB passwords.
          </p>
        </div>
      </details>
    );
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
    if (!draft || draft.engine === "sqlite") return null;
    const storeOn = draft.config.storePassword !== false;
    const stored =
      !!draft.config.passwordInKeyring || !!draft.config.passwordInVault;
    const storeLabel = vault?.keyringAvailable
      ? "Store in Vault (OS Keychain / Credential Manager)"
      : "Store in Vault (encrypted app vault)";
    return (
      <div className="grid gap-1.5 sm:col-span-2">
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
            Favorites, categories, and multi-engine connections.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setCatDialog(true)}
          >
            <FolderOpen className="size-4" />
            Categories
          </Button>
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
          <Button
            size="sm"
            variant={filterCat === "all" ? "default" : "outline"}
            aria-pressed={filterCat === "all"}
            onClick={() => setFilterCat("all")}
          >
            All
          </Button>
          <Button
            size="sm"
            variant={filterCat === "none" ? "default" : "outline"}
            aria-pressed={filterCat === "none"}
            onClick={() => setFilterCat("none")}
          >
            Uncategorized
          </Button>
          {categories.map((cat) => (
            <Button
              key={cat.id}
              size="sm"
              variant={filterCat === cat.id ? "default" : "outline"}
            aria-pressed={filterCat === cat.id}
              onClick={() => setFilterCat(cat.id)}
            >
              {cat.name}
            </Button>
          ))}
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

      <Dialog open={draft != null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {draft?.id ? "Edit connection" : "New connection"}
            </DialogTitle>
          </DialogHeader>
          {error ? (
            <Alert variant="destructive" role="alert" aria-live="assertive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {dialogStatus && !error ? (
            <Alert role="status" aria-live="polite">
              <AlertDescription>{dialogStatus}</AlertDescription>
            </Alert>
          ) : null}
          {draft ? (
            <div className="flex flex-col gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="conn-name">Name</Label>
                <Input
                  id="conn-name"
                  value={draft.name}
                  onChange={(e) =>
                    setDraft({ ...draft, name: e.target.value })
                  }
                  placeholder="My database"
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="conn-engine">Connection</Label>
                <NativeSelect
                  id="conn-engine"
                  data-testid="conn-engine"
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[color-scheme:dark]"
                  value={draft.engine}
                  onChange={(e) => setEngine(e.target.value as Engine)}
                >
                  {ENGINES.map((engine) => (
                    <option key={engine.id} value={engine.id} className="bg-popover text-popover-foreground">
                      {engine.label}
                    </option>
                  ))}
                </NativeSelect>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="conn-url">Connection URL</Label>
                <Input
                  id="conn-url"
                  className="font-mono text-xs"
                  value={draft.url}
                  onChange={(e) =>
                    setDraft({ ...draft, url: e.target.value })
                  }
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
                  postgresql, mysql, mariadb, mssql, sqlite, mongodb,
                  mongodb+srv, redis, and rediss.
                </p>
              </div>

              <div className="grid gap-1.5">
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

              {draft.engine === "sqlite" ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="conn-path">SQLite path</Label>
                  <div className="flex gap-2">
                    <Input
                      id="conn-path"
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
                      placeholder="/path/to/file.sqlite"
                    />
                    <Button type="button" variant="outline" onClick={pickFile}>
                      Browse
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="grid gap-1.5 sm:col-span-2">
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
                </div>
              )}

              {draft.engine === "mongodb" ? mongoFields() : null}
              {draft.engine !== "sqlite" ? networkFields() : null}

              <div className="grid gap-1.5">
                <Label htmlFor="conn-category">Category</Label>
                <NativeSelect
                  id="conn-category"
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:[color-scheme:dark]"
                  value={draft.categoryId ?? ""}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      categoryId: e.target.value || null,
                    })
                  }
                >
                  <option value="" className="bg-popover text-popover-foreground">
                    Uncategorized
                  </option>
                  {categories.map((cat) => (
                    <option
                      key={cat.id}
                      value={cat.id}
                      className="bg-popover text-popover-foreground"
                    >
                      {cat.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>

              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={draft.isFavorite}
                  onChange={(e) =>
                    setDraft({ ...draft, isFavorite: e.target.checked })
                  }
                />
                Favorite
              </label>

              {draft.engine !== "sqlite" ? (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    data-testid="safe-mode-checkbox"
                    checked={!!draft.config.safeMode}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        config: {
                          ...draft.config,
                          safeMode: e.target.checked,
                        },
                      })
                    }
                  />
                  Safe mode (confirm INSERT / UPDATE / DELETE / DROP)
                </label>
              ) : null}

              <div className="grid gap-1.5">
                <Label>Allowed actions</Label>
                <div className="grid grid-cols-2 gap-1.5 text-sm">
                  {(
                    [
                      ["allowSelect", "SELECT / read"],
                      ["allowInsert", "INSERT"],
                      ["allowUpdate", "UPDATE"],
                      ["allowDelete", "DELETE"],
                      ["allowDdl", "DDL"],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={draft.permissions[key]}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            permissions: {
                              ...draft.permissions,
                              [key]: e.target.checked,
                            },
                          })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
          <DialogFooter>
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

      <Dialog open={catDialog} onOpenChange={setCatDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Categories</DialogTitle>
          </DialogHeader>
          <div className="flex gap-2">
            <Input
              placeholder="New category name"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
            />
            <Button disabled={busy} onClick={addCategory}>
              Add
            </Button>
          </div>
          <ul className="flex flex-col gap-1">
            {categories.map((cat) => (
              <li
                key={cat.id}
                className="flex items-center justify-between rounded border px-3 py-2 text-sm"
              >
                <span>{cat.name}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => removeCategory(cat.id)}
                >
                  Delete
                </Button>
              </li>
            ))}
            {categories.length === 0 ? (
              <p className="text-sm text-muted-foreground">No categories yet.</p>
            ) : null}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}

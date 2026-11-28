import type { ConnectionsFile, ExportedConnection } from "@/lib/connectionsIoApi";
import type { Engine } from "@/types";
import { FULL_PERMISSIONS } from "@/types";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
};

const DEFAULT_PORT: Partial<Record<Engine, number>> = {
  postgres: 5432,
  mysql: 3306,
  mariadb: 3306,
  mssql: 1433,
  mongodb: 27017,
  redis: 6379,
};

function engineOf(provider: string, driver: string): Engine | null {
  const s = `${provider} ${driver}`.toLowerCase();
  if (s.includes("mariadb")) return "mariadb";
  if (s.includes("mysql")) return "mysql";
  if (s.includes("postgres")) return "postgres";
  if (/sqlserver|mssql|jtds/.test(s)) return "mssql";
  if (s.includes("sqlite")) return "sqlite";
  if (s.includes("mongo")) return "mongodb";
  if (s.includes("redis")) return "redis";
  return null;
}

const SSH_AUTH = { PASSWORD: "password", PUBLIC_KEY: "key", AGENT: "agent" } as const;

/**
 * Maps a DBeaver `data-sources.json` to the re-dbviewer export format.
 * Passwords are never read (DBeaver keeps them encrypted in credentials-config.json).
 */
export function importDbeaver(text: string): {
  file: ConnectionsFile;
  skipped: { name: string; reason: string }[];
} {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw new Error("Not valid JSON");
  }
  const conns = isObj(root) && isObj(root.connections) ? root.connections : null;
  if (!conns) throw new Error("No \"connections\" object — is this a DBeaver data-sources.json?");

  const out: ExportedConnection[] = [];
  const skipped: { name: string; reason: string }[] = [];

  for (const [id, raw] of Object.entries(conns)) {
    if (!isObj(raw)) continue;
    const name = str(raw.name) ?? id;
    const cfg = isObj(raw.configuration) ? raw.configuration : {};
    const engine = engineOf(str(raw.provider) ?? "", str(raw.driver) ?? "");
    if (!engine) {
      skipped.push({ name, reason: `Unsupported driver "${str(raw.driver) ?? str(raw.provider) ?? "?"}"` });
      continue;
    }
    const url = str(cfg.url) ?? "";
    const config: ExportedConnection["config"] = { storePassword: true };

    if (engine === "sqlite") {
      const path = str(cfg.database) ?? /^jdbc:sqlite:(.+)$/i.exec(url)?.[1] ?? null;
      if (!path) {
        skipped.push({ name, reason: "No database file path" });
        continue;
      }
      config.path = path;
    } else {
      // Fallback host/port/db from a jdbc:sub://host:port/db or mongodb://host:port/db URL.
      const m = /^(?:jdbc:)?[a-z0-9+:]+:\/\/([^/:?;]+)(?::(\d+))?(?:\/([^?;]*))?/i.exec(url);
      const host = str(cfg.host) ?? m?.[1] ?? null;
      if (!host) {
        skipped.push({ name, reason: "No host" });
        continue;
      }
      config.host = host;
      config.port = num(cfg.port) ?? num(m?.[2]) ?? DEFAULT_PORT[engine] ?? null;
      config.database = str(cfg.database) ?? str(m?.[3]);
      config.user = str(cfg.user);
    }

    const handlers = isObj(cfg.handlers) ? cfg.handlers : isObj(raw.handlers) ? raw.handlers : {};
    const ssh = isObj(handlers.ssh_tunnel) ? handlers.ssh_tunnel : null;
    if (ssh && ssh.enabled !== false) {
      const p = isObj(ssh.properties) ? ssh.properties : {};
      config.sshHost = str(p.host);
      config.sshPort = num(p.port) ?? 22;
      config.sshUser = str(p.user);
      config.sshKeyPath = str(p.keyPath);
      config.sshAuth = SSH_AUTH[String(p.authType).toUpperCase() as keyof typeof SSH_AUTH] ?? null;
    }

    out.push({
      name,
      engine,
      isFavorite: raw.favorite === true,
      accentColor: "#0d9488",
      config,
      permissions: { ...FULL_PERMISSIONS },
    });
  }

  return {
    file: {
      format: "re-dbviewer-connections",
      version: 1,
      exportedAt: new Date().toISOString(),
      connections: out,
    },
    skipped,
  };
}

import type { ConnectionConfig, Engine } from "@/types";

const SCHEME_TO_ENGINE: Record<string, Engine> = {
  sqlite: "sqlite",
  postgres: "postgres",
  postgresql: "postgres",
  mysql: "mysql",
  mariadb: "mariadb",
  mssql: "mssql",
  sqlserver: "mssql",
  mongodb: "mongodb",
  "mongodb+srv": "mongodb",
  redis: "redis",
  rediss: "redis",
  duckdb: "duckdb",
  clickhouse: "clickhouse",
  clickhouses: "clickhouse",
};

const ENGINE_SCHEME: Record<Engine, string> = {
  sqlite: "sqlite",
  postgres: "postgresql",
  mysql: "mysql",
  mariadb: "mariadb",
  mssql: "mssql",
  mongodb: "mongodb",
  redis: "redis",
  duckdb: "duckdb",
  clickhouse: "clickhouse",
};

export type ParsedConnectionUrl = {
  engine: Engine;
  config: ConnectionConfig;
};

function truthy(v: string | null): boolean {
  return v != null && /^(1|true|yes)$/i.test(v);
}

/** Beekeeper-style URL → engine + config fields */
export function parseConnectionUrl(raw: string): ParsedConnectionUrl {
  const input = raw.trim();
  if (!input) throw new Error("URL is empty");

  // sqlite file paths without scheme
  if (input === "duckdb::memory:") return { engine: "duckdb", config: { path: "" } };
  if (!input.includes("://") && /\.(duckdb|ddb)$/i.test(input)) {
    return { engine: "duckdb", config: { path: input } };
  }
  if (!input.includes("://") && (input.endsWith(".db") || input.endsWith(".sqlite") || input.endsWith(".sqlite3") || input.startsWith("/"))) {
    return { engine: "sqlite", config: { path: input } };
  }

  const scheme = input.slice(0, input.indexOf("://")).toLowerCase();
  const engine = SCHEME_TO_ENGINE[scheme];
  if (!engine) {
    throw new Error(`Unsupported URL scheme: ${scheme || "(none)"}`);
  }

  if (engine === "mongodb") return parseMongoUrl(input, scheme === "mongodb+srv");

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Invalid connection URL");
  }

  if (engine === "duckdb") {
    // duckdb:///abs/x.duckdb; empty path / "duckdb://" / duckdb://:memory: = in-memory
    let path = decodeURIComponent(url.pathname || "");
    if (url.hostname && url.hostname !== "localhost" && url.hostname !== ":memory:") {
      path = `/${url.hostname}${path}`;
    }
    return { engine, config: { path: path === "/" || path === ":memory:" ? "" : path } };
  }

  if (engine === "sqlite") {
    // sqlite:///tmp/x.db → pathname /tmp/x.db
    // sqlite://localhost/tmp/x.db → /tmp/x.db (ignore host)
    let path = decodeURIComponent(url.pathname || "");
    if (url.hostname && url.hostname !== "localhost" && url.hostname !== "") {
      path = `/${url.hostname}${path}`;
    }
    if (!path || path === "/") {
      throw new Error("SQLite URL needs a file path");
    }
    return { engine, config: { path } };
  }

  const tls = scheme === "clickhouses";
  const port = url.port ? Number(url.port) : defaultPort(engine, tls);
  const pathPart = decodeURIComponent(url.pathname.replace(/^\//, ""));

  if (engine === "redis") {
    const idx = pathPart ? Number(pathPart) : 0;
    return {
      engine,
      config: {
        host: url.hostname || "127.0.0.1",
        port,
        user: decodeURIComponent(url.username || "") || null,
        password: decodeURIComponent(url.password || "") || null,
        dbIndex: Number.isFinite(idx) ? idx : 0,
        sslMode: scheme === "rediss" ? "require" : null,
      },
    };
  }

  const database = pathPart || null;
  const sslMode =
    url.searchParams.get("sslmode") ?? url.searchParams.get("ssl") ?? (tls ? "require" : null);

  return {
    engine,
    config: {
      host: url.hostname || "127.0.0.1",
      port,
      user: decodeURIComponent(url.username || "") || null,
      password: decodeURIComponent(url.password || "") || null,
      database,
      sslMode,
      ...(engine === "postgres"
        ? {
            sslCert: url.searchParams.get("sslcert"),
            sslKey: url.searchParams.get("sslkey"),
            sslCa: url.searchParams.get("sslrootcert"),
          }
        : {}),
    },
  };
}

/**
 * mongodb://user:pass@h1:27017,h2/db?authSource=admin&replicaSet=rs0&tls=true
 * Multi-host seed lists keep the first host (others are discovered from the replica set).
 */
function parseMongoUrl(input: string, srv: boolean): ParsedConnectionUrl {
  const rest = input.slice(input.indexOf("://") + 3);
  const at = rest.lastIndexOf("@", rest.search(/[/?]/) === -1 ? rest.length : rest.search(/[/?]/));
  const auth = at >= 0 ? rest.slice(0, at) : "";
  const afterAuth = at >= 0 ? rest.slice(at + 1) : rest;
  const cut = afterAuth.search(/[/?]/);
  const hostsPart = cut === -1 ? afterAuth : afterAuth.slice(0, cut);
  const tail = cut === -1 ? "" : afterAuth.slice(cut);
  if (!hostsPart) throw new Error("MongoDB URL needs a host");

  const [firstHost] = hostsPart.split(",");
  const hostMatch = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(firstHost);
  const host = hostMatch?.[1] ?? firstHost;
  const port = srv ? null : hostMatch?.[2] ? Number(hostMatch[2]) : 27017;

  const qIndex = tail.indexOf("?");
  const pathStr = (qIndex === -1 ? tail : tail.slice(0, qIndex)).replace(/^\//, "");
  const params = new URLSearchParams(qIndex === -1 ? "" : tail.slice(qIndex + 1));

  const [userRaw, ...passParts] = auth ? auth.split(":") : [""];
  const tls = truthy(params.get("tls")) || truthy(params.get("ssl"));

  return {
    engine: "mongodb",
    config: {
      host,
      port,
      user: userRaw ? decodeURIComponent(userRaw) : null,
      password: passParts.length ? decodeURIComponent(passParts.join(":")) : null,
      database: pathStr ? decodeURIComponent(pathStr) : null,
      authSource: params.get("authSource"),
      replicaSet: params.get("replicaSet"),
      srv,
      directConnection: truthy(params.get("directConnection")),
      tlsAllowInvalid:
        truthy(params.get("tlsAllowInvalidCertificates")) ||
        truthy(params.get("tlsInsecure")),
      sslMode: tls || srv ? "require" : null,
    },
  };
}

export function buildConnectionUrl(engine: Engine, config: ConnectionConfig): string {
  if (engine === "sqlite") {
    const path = config.path?.trim() || "";
    if (!path) return "sqlite:///";
    return path.startsWith("/")
      ? `sqlite://${path}`
      : `sqlite:///${path}`;
  }

  if (engine === "duckdb") {
    const path = config.path?.trim() || "";
    return !path ? "duckdb://" : path.startsWith("/") ? `duckdb://${path}` : `duckdb:///${path}`;
  }

  const user = config.user ? encodeURIComponent(config.user) : "";
  const pass = config.password ? encodeURIComponent(config.password) : "";
  const auth =
    user || pass ? `${user}${pass ? `:${pass}` : ""}@` : "";
  const host = config.host?.trim() || "127.0.0.1";

  if (engine === "mongodb") {
    const scheme = config.srv ? "mongodb+srv" : "mongodb";
    const hostPort = config.srv ? host : `${host}:${config.port ?? 27017}`;
    const db = config.database ? `/${encodeURIComponent(config.database)}` : "/";
    const params = new URLSearchParams();
    if (config.authSource) params.set("authSource", config.authSource);
    if (config.replicaSet) params.set("replicaSet", config.replicaSet);
    if (config.directConnection) params.set("directConnection", "true");
    if (config.sslMode && !config.srv) params.set("tls", "true");
    if (config.tlsAllowInvalid) params.set("tlsAllowInvalidCertificates", "true");
    const q = params.toString();
    return `${scheme}://${auth}${hostPort}${db}${q ? `?${q}` : ""}`;
  }

  const port = config.port ?? defaultPort(engine, engine === "clickhouse" && !!config.sslMode);

  if (engine === "redis") {
    const scheme = config.sslMode ? "rediss" : "redis";
    return `${scheme}://${auth}${host}:${port}/${config.dbIndex ?? 0}`;
  }

  const chTls = engine === "clickhouse" && !!config.sslMode;
  const scheme = chTls ? "clickhouses" : ENGINE_SCHEME[engine];
  const db = config.database ? `/${encodeURIComponent(config.database)}` : "";
  // SSH settings are never encoded in URLs.
  const params = new URLSearchParams();
  if (config.sslMode && !chTls) params.set("sslmode", config.sslMode);
  if (engine === "postgres") {
    if (config.sslCert) params.set("sslcert", config.sslCert);
    if (config.sslKey) params.set("sslkey", config.sslKey);
    if (config.sslCa) params.set("sslrootcert", config.sslCa);
  }
  const q = params.toString();
  return `${scheme}://${auth}${host}:${port}${db}${q ? `?${q}` : ""}`;
}

export function defaultPort(engine: Engine, tls = false): number {
  switch (engine) {
    case "clickhouse":
      return tls ? 8443 : 8123;
    case "postgres":
      return 5432;
    case "mysql":
    case "mariadb":
      return 3306;
    case "mssql":
      return 1433;
    case "mongodb":
      return 27017;
    case "redis":
      return 6379;
    default:
      return 0;
  }
}

export const ACCENT_PRESETS = [
  "#2563eb",
  "#0891b2",
  "#059669",
  "#ca8a04",
  "#ea580c",
  "#dc2626",
  "#db2777",
  "#7c3aed",
  "#4b5563",
];

export const DEFAULT_ACCENT = "#2563eb";

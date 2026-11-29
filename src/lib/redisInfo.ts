export type ParsedInfo = Record<string, Record<string, string>>;

/** Parse `INFO` text: `# Section` headers, `key:value` lines. */
export function parseRedisInfo(text: string): ParsedInfo {
  const out: ParsedInfo = {};
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      section = line.slice(1).trim().toLowerCase();
      out[section] ??= {};
      continue;
    }
    const i = line.indexOf(":");
    if (i < 0) continue;
    (out[section] ??= {})[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}

export function hitRate(hits: number, misses: number): number | null {
  const t = hits + misses;
  return t > 0 ? hits / t : null;
}

export type InfoSummary = {
  server: { version: string; mode: string; role: string; uptimeSeconds: number };
  clients: { connected: number; blocked: number };
  memory: { used: number; peak: number; max: number; fragmentation: number };
  stats: { opsPerSec: number; hitRate: number | null; evicted: number; expired: number };
  keyspace: { db: string; keys: number; expires: number; avgTtl: number }[];
};

export function infoSummary(p: ParsedInfo): InfoSummary {
  const n = (s: Record<string, string> | undefined, k: string) => Number(s?.[k] ?? 0) || 0;
  const { server, clients, memory, stats, replication, keyspace } = p;
  return {
    server: {
      version: server?.redis_version ?? "",
      mode: server?.redis_mode ?? "",
      role: replication?.role ?? "",
      uptimeSeconds: n(server, "uptime_in_seconds"),
    },
    clients: { connected: n(clients, "connected_clients"), blocked: n(clients, "blocked_clients") },
    memory: {
      used: n(memory, "used_memory"),
      peak: n(memory, "used_memory_peak"),
      max: n(memory, "maxmemory"),
      fragmentation: n(memory, "mem_fragmentation_ratio"),
    },
    stats: {
      opsPerSec: n(stats, "instantaneous_ops_per_sec"),
      hitRate: hitRate(n(stats, "keyspace_hits"), n(stats, "keyspace_misses")),
      evicted: n(stats, "evicted_keys"),
      expired: n(stats, "expired_keys"),
    },
    keyspace: Object.entries(keyspace ?? {})
      .filter(([k]) => /^db\d+$/.test(k))
      .map(([db, v]) => {
        const f = Object.fromEntries(v.split(",").map((kv) => kv.split("=")));
        return { db, keys: Number(f.keys) || 0, expires: Number(f.expires) || 0, avgTtl: Number(f.avg_ttl) || 0 };
      }),
  };
}

export type MonitorLine = { ts: number; db: number; client: string; command: string };

/** `1339518083.107412 [0 127.0.0.1:60866] "keys" "a\"b"` -> parsed; null if not a monitor line. */
export function parseMonitorLine(line: string): MonitorLine | null {
  const m = /^(\d+(?:\.\d+)?) \[(\d+) ([^\]]*)\] ?(.*)$/s.exec(line.trim());
  if (!m) return null;
  const args: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let a: RegExpExecArray | null;
  while ((a = re.exec(m[4]))) {
    args.push(
      a[1].replace(/\\(x([0-9a-fA-F]{2})|.)/g, (_, c: string, hex?: string) =>
        hex ? String.fromCharCode(parseInt(hex, 16)) : ({ n: "\n", r: "\r", t: "\t" } as Record<string, string>)[c] ?? c,
      ),
    );
  }
  return { ts: Number(m[1]), db: Number(m[2]), client: m[3], command: args.join(" ") };
}

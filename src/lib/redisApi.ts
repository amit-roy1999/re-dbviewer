import { invoke } from "@tauri-apps/api/core";

export type ScanPage = { cursor: string; keys: string[] };

export type KeyView = {
  key: string;
  kind: string;
  ttl: number;
  text: string;
  editable: boolean;
};

const READ = new Set([
  "GET", "MGET", "GETRANGE", "STRLEN", "SCAN", "KEYS", "TYPE", "TTL", "PTTL", "EXISTS",
  "DBSIZE", "INFO", "PING", "ECHO", "TIME", "RANDOMKEY", "OBJECT", "MEMORY", "HGET",
  "HGETALL", "HKEYS", "HVALS", "HLEN", "HEXISTS", "LRANGE", "LLEN", "LINDEX", "SMEMBERS",
  "SCARD", "SISMEMBER", "ZRANGE", "ZCARD", "ZSCORE", "XRANGE", "XLEN", "XINFO", "SLOWLOG",
]);

const DESTRUCTIVE = new Set([
  "DEL", "UNLINK", "HDEL", "LREM", "LPOP", "RPOP", "SREM", "ZREM", "XDEL", "FLUSHDB", "FLUSHALL",
]);

export function redisCommandKind(line: string): "read" | "write" | "destructive" {
  const name = line.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
  if (READ.has(name)) return "read";
  if (DESTRUCTIVE.has(name)) return "destructive";
  return "write";
}

export function redisApi(connectionId: string) {
  const id = { connectionId };
  return {
    ping: () => invoke<void>("redis_ping", id),
    info: () => invoke<string>("redis_info", id),
    dbsize: () => invoke<number>("redis_dbsize", id),
    scan: (cursor: string, pattern: string) =>
      invoke<ScanPage>("redis_scan", { ...id, cursor, pattern }),
    key: (key: string) => invoke<KeyView>("redis_key", { ...id, key }),
    set: (key: string, value: string) => invoke<void>("redis_set", { ...id, key, value }),
    del: (key: string) => invoke<number>("redis_del", { ...id, key }),
    command: (line: string) => invoke<string>("redis_command", { ...id, line }),
  };
}

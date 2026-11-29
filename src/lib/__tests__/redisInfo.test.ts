import { describe, expect, it } from "vitest";
import { hitRate, infoSummary, parseMonitorLine, parseRedisInfo } from "../redisInfo";

const INFO = `# Server\r
redis_version:7.2.4\r
redis_mode:standalone\r
uptime_in_seconds:90\r
\r
# Clients\r
connected_clients:3\r
blocked_clients:1\r
\r
# Memory\r
used_memory:1000\r
used_memory_peak:2000\r
maxmemory:0\r
mem_fragmentation_ratio:1.5\r
\r
# Stats\r
instantaneous_ops_per_sec:42\r
keyspace_hits:75\r
keyspace_misses:25\r
evicted_keys:2\r
expired_keys:5\r
\r
# Replication\r
role:master\r
\r
# Keyspace\r
db0:keys=3,expires=1,avg_ttl=0\r
`;

describe("redisInfo", () => {
  it("parses sections", () => {
    const p = parseRedisInfo(INFO);
    expect(p.server.redis_version).toBe("7.2.4");
    expect(p.keyspace.db0).toBe("keys=3,expires=1,avg_ttl=0");
  });
  it("summarises", () => {
    const s = infoSummary(parseRedisInfo(INFO));
    expect(s.server).toEqual({ version: "7.2.4", mode: "standalone", role: "master", uptimeSeconds: 90 });
    expect(s.clients).toEqual({ connected: 3, blocked: 1 });
    expect(s.memory.fragmentation).toBe(1.5);
    expect(s.stats).toEqual({ opsPerSec: 42, hitRate: 0.75, evicted: 2, expired: 5 });
    expect(s.keyspace).toEqual([{ db: "db0", keys: 3, expires: 1, avgTtl: 0 }]);
  });
  it("handles empty", () => {
    expect(infoSummary(parseRedisInfo("")).keyspace).toEqual([]);
    expect(hitRate(0, 0)).toBeNull();
  });
  it("parses monitor lines", () => {
    expect(parseMonitorLine('1339518083.107412 [0 127.0.0.1:60866] "set" "k" "a\\"b"')).toEqual({
      ts: 1339518083.107412,
      db: 0,
      client: "127.0.0.1:60866",
      command: 'set k a"b',
    });
    expect(parseMonitorLine("OK")).toBeNull();
  });
});

# Plan 04 — Redis depth (type editors, key tree, tools)

Status: Planned
Priority: P1 (biggest gap vs RedisInsight / TablePlus / Navicat Redis)
Depends on: nothing outside this plan. Shares `src-tauri/src/lib.rs` (one handler-list edit) and `e2e/fixtures/tauriMock.ts` (Redis `case`s only) with plans 05/06 — see §8.

## 1. Goal & user-visible behaviour

Make Redis a first-class workspace: edit every core type in place, browse keys as a `:` tree, and get the four tools people open RedisInsight for (Info, Slowlog, Profiler, Memory) plus safe bulk delete/expire.

Layout of `RedisWorkspace` (dense, theme tokens, `text-xs` minimum):

```
┌ Keys | Info | Slowlog | Profiler | Memory | Bulk ───────────── (ui/tabs) ┐
│ Keys tab:                                                                  │
│ ┌ sidebar w-72 ─────────┐ ┌ key panel ──────────────────────────────────┐ │
│ │ [pattern*] [Scan]     │ │ user:1  hash · 12 fields · ttl 3600s [⏱][✎] │ │
│ │ (List|Tree) delim [:] │ │ [filter members…]              [+ Add]      │ │
│ │ ▸ cache (31)          │ │ field │ value                     │ ⋯ │       │ │
│ │ ▾ user (≥200)         │ │ name  │ Ada                       │ ✎ ✕ │     │ │
│ │    user:1  hash       │ │ … virtual list of members …                │ │
│ │ ▸ queue (2)           │ │ [Load more] 200 of 12 · cursor done         │ │
│ │ [More] scanned 1.2k/5k│ ├ console (unchanged) ────────────────────────┤ │
│ │ [new key] [type▾][Add]│ │ > HGETALL user:1                [Run]       │ │
│ └───────────────────────┘ └─────────────────────────────────────────────┘ │
└ footer: SessionInfoStrip · status ─────────────────────────────────────────┘
```

- **Key header**: name, type badge, size (`HLEN`/`LLEN`/`SCARD`/`ZCARD`/`XLEN`/`STRLEN`), TTL. **TTL** button opens a small popover: seconds input + *Persist* (no TTL). **Rename** (pencil) opens a dialog; uses `RENAMENX` and refuses if the target exists.
- **Per-type editors** (all paged, 200 per page, *Load more* continues):
  - string: textarea as today; Save disabled + notice when the value was truncated (>256 KB).
  - hash: field/value table; inline edit value, add field, delete field(s), filter by glob (HSCAN MATCH).
  - list: index/value table; edit by index (`LSET`), push head/tail, remove by value (`LREM count`).
  - set: member list; add, remove, filter (SSCAN MATCH).
  - zset: member/score table ordered by rank; edit score, add, remove; filter (ZSCAN MATCH switches to unordered mode, labelled).
  - stream: entry id + fields table (`XRANGE` pages oldest→newest), add entry (`*` id), delete entries; **Groups** sub-tab: groups (name, consumers, pending, last-delivered-id, lag) → expand to consumers (name, pending, idle).
- **Key tree**: toggle *List | Tree*; delimiter input (default `:`, saved per connection in `localStorage`). Folders show counts of keys seen so far (`≥n` until the SCAN for that prefix is complete, then exact `n`). Expanding a folder scans `prefix + delim + *` lazily. Leaf shows key + type badge.
- **Info tab**: cards — Server (version, mode, role, uptime), Clients (connected, blocked), Memory (used / peak / maxmemory / fragmentation), Stats (ops/s with 60-sample inline SVG sparkline, hit rate, evicted, expired), Keyspace (per db keys/expires/avg_ttl). Polls every 2 s while visible; *Pause* switch.
- **Slowlog tab**: table (id, time, duration µs, command, client); *Refresh*, count NativeSelect (25/128/512), *Reset* (DDL permission, confirm).
- **Profiler tab** (MONITOR): warning banner ("MONITOR slows the server; use briefly; shows commands from all clients"). *Start* (limits: max lines NativeSelect 1k/5k/10k, max seconds 30/60/300). Live table (time, db, client, command), BusyBar + elapsed while running, *Stop*. Auto-stops at limits; status shows why.
- **Memory tab**: pattern (default `*`), *Analyze* → determinate `Progress` (scanned / DBSIZE) + Cancel. Results: type distribution (count + bytes), top 50 keys by `MEMORY USAGE`, top 20 prefixes (first delimiter segment) by bytes. Click a key → opens it in Keys tab.
- **Bulk tab**: pattern (required, non-empty), action *Delete* | *Set TTL* (seconds) | *Persist*. Step 1 *Count matches* (dry run, Progress) → "N keys match". Step 2 *Apply* enabled only after a dry run for the same pattern+action; confirm dialog always (independent of Safe mode); if `N > 1000` or pattern is `*` the user must type the pattern to confirm. Progress + Cancel; result toast via `notify`.
- States: empty db → "No keys match"; loading → BusyBar under tabs; errors → `notify.error` + status line; permission-denied → disabled buttons with IconTip explaining which permission is off.

## 2. Current state (verified)

- `src-tauri/src/redis_cmds.rs` (114 lines): `redis_ping/info/dbsize/scan/key/set/del/command`; async; `with_redis` clones `MultiplexedConnection` and checks `assert_op_allowed`.
- `src-tauri/src/db/engines/redis.rs`:
  - `scan` fixed `COUNT 200` (l.120-144).
  - `key_view` (l.146-187): hash `HGETALL` (whole hash), list/zset first 500, set `SMEMBERS` (whole set), stream → "shown in the console". Read-only for non-strings.
  - `cap` truncates at 256 KB (l.363) **but string keys stay `editable: true`** → saving a truncated value silently loses data. Fix in this plan.
  - `classify` (l.230-255): many commands fall to `Ddl` (HSCAN, SSCAN, ZSCAN, ZRANGEBYSCORE, XPENDING, LINSERT, ZINCRBY, RENAMENX, COPY…). `SLOWLOG` is `Read` even for `SLOWLOG RESET`; `MEMORY` is `Read` even for `MEMORY PURGE`. `MONITOR`, `SUBSCRIBE`, blocking `BLPOP`/`XREAD BLOCK` are accepted and would wedge the shared multiplexed connection until the 15 s response timeout. `OpKind::Insert` is never used.
  - `RedisConn` holds only `conn` (l.15) — no `redis::Client`, so no dedicated connection for MONITOR.
- `src/lib/redisApi.ts`: TS mirror of the classifier (`READ`/`DESTRUCTIVE` sets) — already drifts from Rust (`OBJECT`, `MEMORY` etc. duplicated by hand).
- `src/components/redis/RedisWorkspace.tsx` (308 lines): flat key list, single textarea, console; `confirmMongo` (`src/lib/mongoConfirm.ts`) used for Safe mode.
- Tests: `src-tauri/tests/redis_it.rs` (live, `REDBV_REDIS_URL`), `src/components/__tests__/RedisWorkspace.test.tsx`, `e2e/redis.spec.ts`, mock `tauriMock.ts` l.622-645 (`store.redisKeys` string-only).
- Guide: `docs/USER_GUIDE.md` §Redis l.603-642 ("editors for hashes and lists are not in this workspace yet").
- Reusable: `Progress` (`src/components/ui/progress.tsx`), `BusyBar`/`useElapsedSeconds` (`src/components/BusyBar.tsx`), `Tabs`, `Dialog`, `NativeSelect`, `Switch`, `IconTip`, `notify`.

## 3. Design

### 3.1 Rust — new/changed engine functions (`db/engines/redis.rs`)

`RedisConn { conn: MultiplexedConnection, client: redis::Client }` — `connect` keeps the `Client` (built from the already-tunnelled config, so MONITOR rides the same SSH tunnel).

```rust
#[derive(Serialize)] #[serde(rename_all="camelCase")]
pub struct KeyMeta { key: String, kind: String, ttl_ms: i64 /* -1 none, -2 missing */, len: i64, encoding: Option<String> }

#[derive(Serialize)] #[serde(rename_all="camelCase")]
pub struct Member { field: Option<String>, value: String, score: Option<f64>, index: Option<i64>,
                    id: Option<String>, fields: Option<Vec<(String,String)>> }
#[derive(Serialize)] #[serde(rename_all="camelCase")]
pub struct MemberPage { cursor: String /* "0" = done */, items: Vec<Member>, ordered: bool }

#[derive(Deserialize)] #[serde(tag="op", rename_all="camelCase")]
pub enum MemberOp {
  HashSet{field:String,value:String}, HashDel{fields:Vec<String>},
  ListPush{head:bool,values:Vec<String>}, ListSet{index:i64,value:String}, ListRem{value:String,count:i64},
  SetAdd{members:Vec<String>}, SetRem{members:Vec<String>},
  ZAdd{member:String,score:f64}, ZRem{members:Vec<String>},
  XAdd{fields:Vec<(String,String)>}, XDel{ids:Vec<String>},
}
impl MemberOp { pub fn op_kind(&self) -> OpKind } // *Del/*Rem → Delete, rest → Update
```

Paging per type in `members(conn, key, kind, cursor, count, pattern)`; `count` clamped 10..=1000; `value` strings capped at 64 KB each (`…truncated` + item flagged read-only by UI when `value.len()==CAP`):
- hash: `HSCAN key cursor [MATCH p] COUNT n` → `field/value`.
- set: `SSCAN …` → `value`.
- zset: no pattern → `ZRANGE key off off+n-1 WITHSCORES`, cursor = next offset (`"0"` when fewer than n), `ordered: true`; with pattern → `ZSCAN`, `ordered: false`.
- list: `LRANGE key off off+n-1`, `index` filled; pattern ignored (UI hides filter).
- stream: cursor `"0"` start → `XRANGE key - + COUNT n`; next cursor = `(<lastId>`; done → `"0"`.
`stream_groups(conn,key) -> Vec<StreamGroup{name,consumers,pending,last_delivered_id,lag:Option<i64>, consumer_list: Vec<{name,pending,idle_ms}>}>` via `XINFO GROUPS` + `XINFO CONSUMERS` (map replies parsed by field name; RESP2 arrays and RESP3 maps both handled).

Also: `expire(key, ttl_ms: Option<i64>)` (`PEXPIRE` or `PERSIST`; ttl_ms must be > 0), `rename(from,to)` (`RENAMENX`; returns Err("target key exists") on 0), `scan(…, count: u32)` (clamp 10..=5000) + `types: bool` (pipeline `TYPE` per returned key), `slowlog(n)`, `slowlog_reset`, `info_raw(section: Option<&str>)` (allowlist: server clients memory stats keyspace replication persistence cpu all), `key_view` sets `editable = false` when the string was truncated.

### 3.2 Long jobs (memory, bulk, monitor) — one registry

`src-tauri/src/redis_jobs.rs` (new): `static JOBS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>>`; `register(job_id) -> Arc<AtomicBool>`, `cancel(job_id)`, guard removes on drop. `job_id` comes from the UI (`crypto.randomUUID()`), validated `^[A-Za-z0-9-]{8,64}$`.

Progress goes over `tauri::ipc::Channel<T>` (ordered, per call). Batches are flushed at most every 250 ms.

```rust
#[serde(tag="kind", rename_all="camelCase")]
enum JobEvent { Progress{scanned:u64,total:u64}, Monitor{lines:Vec<String>}, Done{reason:String} }
```

- **Memory**: `SCAN cursor MATCH p COUNT 500` → pipeline `TYPE k` + `MEMORY USAGE k SAMPLES 5` for the batch. Accumulate `by_type`, keep top-50 min-heap, prefix map (first segment by `delimiter`, max 10 000 distinct prefixes, else "(other)"). `total` = `DBSIZE` at start; UI shows `min(scanned,total)/total`, 100 % only on cursor 0. Hard cap `max_keys` (default 1 000 000). Returns `MemoryReport{scanned, by_type: Vec<{kind,count,bytes}>, top_keys: Vec<{key,kind,bytes}>, top_prefixes: Vec<{prefix,count,bytes}>, truncated: bool}`.
- **Bulk**: `bulk(pattern, action: "count"|"delete"|"expire"|"persist", ttl_ms, max_keys)`; SCAN batches of 500 → `UNLINK` / `PEXPIRE` / `PERSIST` per batch (pipeline). Empty or whitespace pattern → Err. Returns `BulkResult{matched, affected, cancelled}`. Permission checked **before** scanning: count→Read, delete→Delete, expire/persist→Update.
- **Monitor**: `client.get_async_monitor()` → `monitor()`; stream `on_message::<String>()`; each line truncated to 1 KB; stop on cancel flag, `max_lines` (≤10 000), `max_secs` (≤300), stream end, or channel send error (window closed). Dropping the monitor connection ends MONITOR server-side. Max one monitor per connection id (second start → Err). Never log lines.

### 3.3 Tauri commands (`redis_cmds.rs`; all `async`, all `connection_id: Option<String>`)

| Command | Args (JS camelCase) | Returns | OpKind |
|---|---|---|---|
| `redis_scan` (changed) | `cursor, pattern, count?, types?` | `ScanPage{cursor, keys, types?: string[]}` | Read |
| `redis_key_meta` | `key` | `KeyMeta` | Read |
| `redis_members` | `key, kind, cursor, count, pattern?` | `MemberPage` | Read |
| `redis_member_write` | `key, op: MemberOp, create: bool` | `i64` | per op; `create` → Err if key exists |
| `redis_expire` | `key, ttlMs: number \| null` | `bool` | Update |
| `redis_rename` | `from, to` | `()` | Update |
| `redis_stream_groups` | `key` | `StreamGroup[]` | Read |
| `redis_slowlog` | `count` (1..=1024) | `SlowlogEntry[]{id,ts,durationUs,args,client,name}` | Read |
| `redis_slowlog_reset` | — | `()` | Ddl |
| `redis_info_raw` | `section?` | `string` | Read |
| `redis_classify` | `line` | `"read"\|"write"\|"destructive"\|"refused"` + `reason?` | — (pure) |
| `redis_memory_scan` | `jobId, pattern, delimiter, maxKeys?, onEvent: Channel` | `MemoryReport` | Read |
| `redis_bulk` | `jobId, pattern, action, ttlMs?, maxKeys?, onEvent: Channel` | `BulkResult` | see 3.2 |
| `redis_monitor` | `jobId, maxLines, maxSecs, onEvent: Channel` | `{lines, reason}` (resolves when stopped) | Ddl |
| `redis_job_cancel` | `jobId` | `bool` | — |

All registered in `lib.rs` `generate_handler![]`. Errors never contain the URL/password (use `e.to_string()` of redis errors only; `build_url` output never formatted into errors).

### 3.4 Classification update (`classify`, single source of truth)

`redis_classify` exposes it; `redisApi.redisCommandKind` becomes `api.classify(line)` (async) and the TS `READ`/`DESTRUCTIVE` sets are deleted. Subcommand-aware: `classify(args: &[String])`.

- Read add: `HSCAN SSCAN ZSCAN ZRANGEBYSCORE ZRANGEBYLEX ZREVRANGE ZREVRANGEBYSCORE ZRANK ZREVRANK ZCOUNT ZLEXCOUNT ZMSCORE ZRANDMEMBER SRANDMEMBER SMISMEMBER SINTER SUNION SDIFF HSTRLEN HRANDFIELD HMGET LPOS XREVRANGE XPENDING XREAD(without BLOCK) EXPIRETIME PEXPIRETIME TOUCH BITCOUNT BITPOS GETBIT PFCOUNT GEOPOS GEODIST GEOSEARCH GEOHASH LASTSAVE ROLE COMMAND`; `MEMORY USAGE|STATS|DOCTOR|MALLOC-STATS`, `SLOWLOG GET|LEN`, `CLIENT LIST|INFO|GETNAME|ID`, `OBJECT *`.
- Update add: `INCRBYFLOAT HINCRBYFLOAT ZINCRBY LINSERT LMOVE SMOVE RENAMENX COPY PEXPIREAT GETEX SETRANGE SETBIT PFADD PFMERGE GEOADD XACK XCLAIM XAUTOCLAIM XSETID XGROUP(CREATE|SETID|CREATECONSUMER) SINTERSTORE SUNIONSTORE SDIFFSTORE ZUNIONSTORE ZINTERSTORE`.
- Delete add: `GETDEL LTRIM XTRIM ZREMRANGEBYSCORE ZREMRANGEBYRANK ZREMRANGEBYLEX ZPOPMIN ZPOPMAX SPOP LMPOP ZMPOP`, `XGROUP DESTROY|DELCONSUMER`.
- Ddl: `SLOWLOG RESET`, `MEMORY PURGE`, `CLIENT KILL|PAUSE|…`, `CONFIG *`, `ACL *`, `EVAL*`, `FUNCTION *`, `SCRIPT *`, everything unknown.
- Refused (console): existing list + `MONITOR SUBSCRIBE PSUBSCRIBE SSUBSCRIBE UNSUBSCRIBE SYNC PSYNC WAIT WAITAOF BLPOP BRPOP BRPOPLPUSH BLMOVE BLMPOP BZPOPMIN BZPOPMAX BZMPOP`, `XREAD/XREADGROUP … BLOCK`, `CLIENT REPLY`, `RESET`, `QUIT`, `HELLO`, `AUTH` (would change the shared session). Reason text: "use the Profiler tab" for MONITOR.
- UI mapping: Read→read, Update/Insert→write, Delete→destructive.

### 3.5 TypeScript contract (`src/lib/redisApi.ts`)

Mirror types: `KeyMeta`, `Member`, `MemberPage`, `MemberOp` (discriminated union on `op`), `StreamGroup`, `SlowlogEntry`, `MemoryReport`, `BulkResult`, `JobEvent`. Long jobs:

```ts
runJob<T>(cmd: "redis_memory_scan"|"redis_bulk"|"redis_monitor", args: object,
          onEvent: (e: JobEvent) => void): { jobId: string; done: Promise<T>; cancel: () => Promise<boolean> }
```
(creates `new Channel<JobEvent>()` from `@tauri-apps/api/core`).

Pure helpers:
- `src/lib/redisInfo.ts`: `parseRedisInfo(text): Record<string, Record<string,string>>`; `infoSummary(parsed)` → typed card values; `hitRate(hits, misses)`.
- `src/lib/redisKeyTree.ts`: `type KeyTreeNode = { name: string; path: string; keys: string[]; children: Map<string, KeyTreeNode>; seen: number; complete: boolean }`; `addKeys(root, keys, delimiter, prefix)`; `flattenVisible(root, expanded): Row[]` (for a flat, windowed render). Folder `seen` counts keys under it; `complete` set when that prefix's SCAN cursor returns `"0"`.
- `parseMonitorLine(line) → {ts:number, db:number, client:string, command:string} | null`.

## 4. Work breakdown

Contract first (task 1, S), then 2–5 in parallel, then 6.

1. **TS contract + pure libs** — S. Owns `src/lib/redisApi.ts`, `src/lib/redisInfo.ts`, `src/lib/redisKeyTree.ts`, `src/lib/__tests__/redisInfo.test.ts`, `src/lib/__tests__/redisKeyTree.test.ts`, `src/lib/__tests__/redisApi.test.ts`. Keep `redisCommandKind` exported (sync, deprecated) until task 6 removes callers.
2. **Rust backend** — M. Owns `src-tauri/src/db/engines/redis.rs`, `src-tauri/src/redis_cmds.rs`, `src-tauri/src/redis_jobs.rs` (new, `mod` in `lib.rs`), `src-tauri/src/lib.rs` (only `mod redis_jobs;` + handler entries), `src-tauri/tests/redis_it.rs`. Includes the truncation-editable fix and §3.4. Depends on: none (implements §3.3 verbatim).
3. **Type editors** — M. Owns `src/components/redis/RedisKeyPanel.tsx` (header, TTL popover, rename dialog, dispatch by type), `src/components/redis/RedisMemberTable.tsx` (hash/list/set/zset/stream table with paging, filter, inline edit, add/remove), `src/components/redis/RedisStreamGroups.tsx`, `src/components/__tests__/RedisKeyPanel.test.tsx`. Props: `{ api: ReturnType<typeof redisApi>; keyName: string; safeMode: boolean; permissions: Permissions; onChanged(): void; onDeleted(): void }`. Member list ≤ 1000 loaded rows is rendered plainly; beyond that use the windowing hook from plan 06 if merged, otherwise cap at 5 000 loaded and show "refine filter" (no dependency). Depends on 1.
4. **Key tree** — S. Owns `src/components/redis/RedisKeyTree.tsx`, `src/components/__tests__/RedisKeyTree.test.tsx`. Props: `{ api; pattern: string; delimiter: string; selected: string|null; onSelect(key): void; reloadToken: number }`. Root load: `scan("0", pattern, 1000, true)`; expanding folder `p` scans `p+delim+"*"` (escape glob chars `*?[]\\` in `p`). *More* per folder while cursor ≠ "0". Depends on 1.
5. **Tools panels** — M. Owns `src/components/redis/RedisInfoPanel.tsx`, `RedisSlowlogPanel.tsx`, `RedisProfilerPanel.tsx`, `RedisMemoryPanel.tsx`, `RedisBulkPanel.tsx`, `src/components/__tests__/RedisTools.test.tsx`. Each takes `{ api; connection: SavedConnection; visible: boolean; onOpenKey?(key): void }`. Polling/monitor stop when `visible` false or on unmount (cancel job). Depends on 1.
6. **Integration** — S. Owns `src/components/redis/RedisWorkspace.tsx`, `src/components/__tests__/RedisWorkspace.test.tsx`, `e2e/fixtures/tauriMock.ts` (Redis `case`s + `store.redis*` only), `e2e/redis.spec.ts`, `docs/USER_GUIDE.md` §Redis. Tabs, List/Tree toggle, delimiter persistence (`re-dbviewer.redis.delim.<connId>`), typed *Add* (type NativeSelect → `redis_member_write{create:true}` or `redis_set`), switch console to `api.classify`, remove `redisCommandKind`. Depends on 2–5.

## 5. Testing

**Rust unit (`redis.rs` tests, no server)**: classification table test (≥ 1 case per bucket incl. `SLOWLOG RESET`→Ddl, `MEMORY USAGE k`→Read, `MEMORY PURGE`→Ddl, `XREAD COUNT 1 STREAMS s 0`→Read, `XREAD BLOCK 0 STREAMS s $`→refused, `MONITOR`→refused, `ZINCRBY`→Update, `LTRIM`→Delete); `MemberOp::op_kind` matrix; glob escaping for tree prefixes; `job_id` validation; truncated string → `editable=false` (factor `string_view(text)` helper to test without server).

**Rust live (`tests/redis_it.rs`, skipped without `REDBV_REDIS_URL`)**: create hash/list/set/zset/stream under `redbv:it:<pid>:*`; page each with count 2 and assert full coverage; member ops round-trip; `expire`/`persist`; `rename` refuses existing target; `stream_groups` after `XGROUP CREATE`; `bulk count` = 5 then `delete` affected 5; memory scan reports the 5 keys; monitor with `max_lines=3` while issuing `PING`s from another conn returns ≥1 line and ends with reason `"maxLines"`; cancel via `redis_jobs::cancel` stops a long memory scan. Cleanup with `UNLINK`.

**Vitest**: `redisInfo` parsing (sample INFO text with `# Keyspace db0:keys=3,expires=1,avg_ttl=0`); `redisKeyTree` (`a:b:c`, `a:b`, `a` as both key and folder, custom delimiter `/`, `seen` vs `complete`); `parseMonitorLine` (quoted args with escaped quotes); `RedisKeyPanel` hash edit/add/delete calls `redis_member_write` with the right `op` and confirms under Safe mode; `RedisBulkPanel` disables Apply until dry run, requires typed pattern for `*`; Profiler Stop calls `redis_job_cancel`.

**E2E (`e2e/redis.spec.ts`)** — mock additions in `tauriMock.ts` (plain JS inside a template literal: double every backslash, no backticks, no `${`): `store.redisTypes` with `user:1` string, `user:2` hash `{name:"Grace"}`, `queue:jobs` list, `events:orders` stream with one group; cases for `redis_key_meta`, `redis_members` (single page, cursor "0"), `redis_member_write`, `redis_expire`, `redis_rename`, `redis_stream_groups`, `redis_slowlog`, `redis_info_raw` (fixed INFO text), `redis_classify`, `redis_memory_scan`/`redis_bulk`/`redis_monitor` (post 2 events to `args.onEvent.id` through the `callbacks` map: `{index:0,message:{kind:"progress",scanned:1,total:2}}` …, then `{index:n,end:true}`), `redis_job_cancel`. Specs:
1. Tree mode shows folder `user (2)`, expand, open `user:2` hash, edit `name` → `Ada`, value updated.
2. Add list member at tail; delete it (confirm accepted).
3. TTL: set 60 s → header shows `ttl 60s`; Persist → no TTL.
4. Stream Groups sub-tab lists group `g1`.
5. Info tab shows ops/s and Keyspace db0.
6. Bulk: pattern `user:*` → Count shows 2 → Apply delete with confirm → toast "2 keys deleted".
7. Console `MONITOR` → error mentions Profiler.
8. Restricted (Delete off) connection: Delete buttons disabled.

**Real DB** (seeds: `cd ~/Projects/re-dbviewer-seeds && bin/start.sh redis && bin/seed.sh --engines redis --size medium`):
```bash
REDBV_REDIS_URL='redis://default:redev@127.0.0.1:6379/0' npm run test:rust -- --test redis_it
docker exec redbv-redis redis-cli -a redev --no-auth-warning DBSIZE
docker exec redbv-redis redis-cli -a redev --no-auth-warning XINFO GROUPS events:orders
```
Manual in `npm run tauri dev`: tree on db 0 (`user`, `session`, `cache`, `queue`) and db 3 (`scratch:*`, thousands of keys — tree stays responsive, counts go `≥n` → `n`); open `leaderboard:global` (zset ordered paging), `events:orders` (stream + groups), the 1 MB value (Save disabled, notice shown); Memory on db 0 — progress moves monotonically and the 1 MB key is in the top list; Profiler while running `docker exec redbv-redis redis-cli -a redev --no-auth-warning PING` in a loop; Bulk count `scratch:*` on db 3 then delete, re-check `DBSIZE`; verify a `viewer`-style connection with Delete/DDL off refuses Bulk delete, Slowlog reset, Profiler.

## 6. Docs

`docs/USER_GUIDE.md` §Redis: rewrite *Layout* (tabs, tree, per-type editors, paging 200, TTL/rename), new subsections *Info*, *Slowlog*, *Profiler* (limits, warning), *Memory* (sampling, `MEMORY USAGE SAMPLES 5`, approximations), *Bulk* (dry run, confirmations, caps); update permission table with examples per bucket and the refused list; delete the "editors … not yet" sentence (keep "Cluster mode, Redis modules not supported"). Release notes entry when the version is cut.

## 7. Acceptance criteria

- [ ] Every type (string/hash/list/set/zset/stream) can be viewed past the first 500 items via paging, and edited (add/edit/remove) with the right Redis command.
- [ ] Saving a truncated string is impossible; the UI says why.
- [ ] TTL set/persist and rename (RENAMENX) work and refresh the header.
- [ ] Stream consumer groups and consumers are visible.
- [ ] Tree mode with configurable delimiter, lazy per-folder SCAN, counts marked approximate until complete.
- [ ] Info, Slowlog, Profiler, Memory, Bulk tabs work against the seeded Redis; Memory and Bulk show determinate progress and can be cancelled; Profiler auto-stops at its limits and on tab close.
- [ ] Every new command is permission-checked in Rust with the table in §3.3/§3.4; console refuses MONITOR/SUBSCRIBE/blocking commands; TS classifier lists are gone.
- [ ] Safe mode confirms every write; bulk always confirms; typed confirmation for `*` or > 1000 keys.
- [ ] `npm test`, `npm run test:rust`, `npm run build`, `npm run test:e2e` green; guide updated.

## 8. Risks, non-goals, deferrals

- **Shared files**: `lib.rs` handler list (plans 05/06 may also add commands — append-only, one line per command, resolve by union); `tauriMock.ts` (edit only the Redis `case`s and add Redis fixtures next to `redisKeys`). `ResultGrid.tsx`/`Workspace.tsx` not touched.
- MONITOR load on busy servers — mitigated by hard limits, warning, DDL permission, single instance.
- `MEMORY USAGE` per key is O(1) sampled but a 1M-key db is still ~2 000 round-trip batches; pipelining + COUNT 500 keeps it to tens of seconds; capped by `maxKeys`.
- SCAN can return duplicates; tree dedups via `Set`; bulk counts are "matched (approx.)" if keys change during the run.
- RESP3 vs RESP2 reply shapes for XINFO — parse both.
- Non-UTF-8 keys/values are shown lossy (`from_utf8_lossy`) and editing them is disabled (flag `binary: true` on `Member` when lossy). Binary-safe editing deferred.
- Non-goals: Cluster/Sentinel, RedisJSON/Search/TimeSeries modules, Pub/Sub viewer, ACL editor, CLIENT LIST/kill UI, key import/export. Deferred to a later plan.

## 9. Effort & order

Overall **M** (~8–10 dev days). Order: 1 (S) → 2 ∥ 3 ∥ 4 ∥ 5 (2 = M, 3 = M, 4 = S, 5 = M) → 6 (S) → real-DB pass. Ship value early: tasks 2+3+6 alone (editors) are releasable; tree and tools can follow in the same release branch.

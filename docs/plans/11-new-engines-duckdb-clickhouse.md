# Plan 11 — New engines: DuckDB, ClickHouse (+ Oracle note, Postgres-compatible check)

Status: Planned
Priority: P2 (DuckDB first, then ClickHouse)
Depends on: none functionally. Shares `db/session.rs`, `db/tunnel.rs` (one line), `db/permissions.rs` (one line), `Cargo.toml`, `src/types.ts`, `src/pages/Home.tsx`, `src/pages/Workspace.tsx`, `e2e/fixtures/tauriMock.ts` with plans 07/08. Land after plan 08's T2/T1 if they run at the same time (see §4 notes).

---

## 1. Goal & user-visible behaviour

- **DuckDB** in the engine picker (icon `Feather`). The form looks like SQLite: **File** (`.duckdb`/`.db`, Browse) or leave it empty for **in-memory**.
  - In the workspace, normal SQL tabs work. Users can query files directly: `SELECT * FROM 'orders.parquet'`, `read_csv('x.csv')`, `read_json_auto('x.json')`.
  - Command palette → **DuckDB: Query a file…** picks a Parquet/CSV/JSON file and inserts `SELECT * FROM read_parquet('<path>') LIMIT 100;` into the active tab.
  - The schema tree shows schemas/tables/views. Table data view, filters, sort, export, Explain (text plan) and Stop are available.
- **ClickHouse** in the picker (icon `BarChart3`): host, port (8123; 8443 when TLS), user, password, database, TLS mode, SSH tunnel.
  - URL `clickhouse://default:pw@127.0.0.1:8123/app_demo` (`clickhouses://` = TLS).
  - Browse, query, filters, export, Explain (`EXPLAIN indexes = 1`), Stop (`KILL QUERY`). Table editor, EER FK editing, fake data, transactions and migration target are hidden (ClickHouse has no FKs or transactions).
- **CockroachDB / YugabyteDB / Redshift**: no new engine. Pick **PostgreSQL**. The session strip shows the detected flavour (`PostgreSQL · CockroachDB v24.x`), and features that flavour lacks (JSON Explain, `pg_cancel_backend`) are disabled with a tooltip.
- **Oracle**: not added (deferred, §8).

## 2. Current state (verified)

**Rust:**
- `db/engines/mod.rs:1-6` lists six engine modules.
- `db/session.rs:17-24` `enum LiveDb` has one variant per engine.
- Every operation is a `match db` with an arm per variant. The arms are:
  - `list_schema_on` `:207`
  - `describe_table_inner` ~`:767`
  - `preview_table_inner` ~`:910`
  - `run_sql_inner` ~`:929`
  - `begin_cancel_token` ~`:939`
  - `cancel_via_side_connection` ~`:983`
  - `fetch_all_inner` ~`:1022`
  - `open_engine` ~`:1054`
  - `test_engine` ~`:1066`
  - `export_table_sql_on` `:323-346`
- `CancelToken` (`:50-60`) has `Sqlite`, `Server{backend_id}` and `Mongo{tag}` variants.
- SQLite (`engines/sqlite.rs`) is the sync, file-based template: `open`, `test`, `list_schema`, `describe_table`, `preview_table` with `LIMIT ? OFFSET ?` (`:139`), `run_sql`.
- `db/types.rs`: `QueryResult { columns, rows: Vec<Vec<serde_json::Value>>, rows_affected }`, `PlaceholderStyle { Question, Dollar, Inline }` (`:85-89`), `build_filter_sort`, `quote_ident` (`"`).
- `db/permissions.rs:66-77` `classify_sql`: the first keyword decides. `from`/`summarize` are not listed, so they are `Other` and need DDL.
- `db/tunnel.rs:115-123` `default_port` falls back to 3306. `:27` skips the tunnel only for sqlite.
- `Cargo.toml`: `reqwest 0.13.5` is already in `Cargo.lock` as a dependency of `tauri`. There is no direct HTTP client dep.

**TS:**
- `src/types.ts:1-8` `Engine` union.
- `src/lib/engineCaps.ts:1-34` holds only `engineFamily`/`isSqlEngine`/`engineLabel`.
- `src/lib/connectionUrl.ts:3-25` `SCHEME_TO_ENGINE`/`ENGINE_SCHEME` and `:198` `defaultPort`.
- `src/pages/Home.tsx:73-81` `ENGINE_ICONS` and `:103-111` `ENGINES`; sqlite-specific branches use `engine === "sqlite"` (`:226,242`).
- `src/lib/explainSql.ts:20-44` `buildExplainSql` switch; `src/lib/tableStats.ts:21-60`.
- About 40 `"mssql"` literals across 19 frontend files (`grep -rn '"mssql"' src`). Those are the places to check per engine.

**Tests and CI:**
- `e2e/fixtures/tauriMock.ts:233-240` seeds 4 connections.
- `.github/workflows/ci.yml` runs vitest + cargo test with mongo/redis services and **no Rust cache**.
- `release.yml` builds 3 OSes with `swatinem/rust-cache`.
- Seeds: `~/Projects/re-dbviewer-seeds/docker-compose.yml` (mysql/postgres/mongo/redis); `seeder/index.mjs:31` hard-codes the engine list; engine loaders live in `seeder/engines/*.mjs`.

## 3. Design

### 3.1 Shared engine plumbing

**`src/types.ts`:** `Engine` gains `"duckdb" | "clickhouse"`.

**`src/lib/engineCaps.ts`:** add a caps table so new engines gate features in one place:

```ts
export type EngineCaps = {
  fileBased: boolean;          // path field instead of host (sqlite, duckdb)
  explain: "json" | "text" | "none";
  explainAnalyze: boolean;
  transactions: boolean;
  ddlEditor: boolean;          // table/view/routine editors, EER FK edit
  fakeData: boolean;
  migrationTarget: boolean;
  sshTunnel: boolean;
};
export function engineCaps(engine: Engine | string): EngineCaps;
```

| Engine | fileBased | explain | explainAnalyze | transactions | ddlEditor | fakeData | migrationTarget | sshTunnel |
|---|---|---|---|---|---|---|---|---|
| duckdb | true | text | true | true | true | false | false | false |
| clickhouse | false | text | false | false | false | false | false | true |

Existing engines keep today's behaviour. New gating code uses `engineCaps`, and existing `engine === …` branches are left alone (smallest diff).

**`connectionUrl.ts`:**
- `duckdb:///abs/path.duckdb`, and `duckdb://` or `duckdb::memory:` for in-memory.
- `clickhouse://` and `clickhouses://` (TLS → `sslMode: "require"`); `defaultPort` gives 8123 (8443 when TLS).
- A bare path ending `.duckdb` maps to duckdb.

**`explainSql.ts`:**
- duckdb → `EXPLAIN` / `EXPLAIN ANALYZE`.
- clickhouse → `EXPLAIN indexes = 1 <sql>`.
- Both are text plans shown in the Table view; the Visual tab is hidden when `explain === "text"`.

**`tableStats.ts`:**
- duckdb → `SELECT estimated_size FROM duckdb_tables() WHERE schema_name=? AND table_name=?` (approx).
- clickhouse → `SELECT total_rows FROM system.tables WHERE database=? AND name=?` (exact for MergeTree).

**CodeMirror dialect** (where Workspace picks the `@codemirror/lang-sql` dialect): duckdb → `PostgreSQL`, clickhouse → `StandardSQL`.

**Permissions** (`db/permissions.rs:67`): add `"from" | "summarize"` to the `Select` arm. DuckDB FROM-first queries and `SUMMARIZE` are reads. This is a one-word change; plan 08 states permissions stay untouched, and this does not conflict.
- DuckDB `COPY … TO`, `INSTALL`, `LOAD`, `EXPORT DATABASE` stay `Other`, so they need DDL. These are the file-writing and extension-loading statements.
- ClickHouse `ALTER TABLE … DELETE/UPDATE` (mutations) classify as DDL. That is stricter, which is acceptable and documented.
- ClickHouse `SYSTEM`, `OPTIMIZE`, `KILL` stay `Other`.

**`tunnel.rs`:** `default_port("clickhouse") = 8123`; `"duckdb"` skips the tunnel like sqlite (`:27`). These are two one-line hunks. Plan 08 T1 owns `tunnel.rs` — whoever lands second rebases.

### 3.2 DuckDB (`src-tauri/src/db/engines/duckdb.rs`)

**Crate:** `duckdb` (duckdb-rs, MIT, maintained by DuckDB Labs). crates.io latest at writing is `1.20001.0`; pin the exact version found at implementation with `=`.
- Features: `["bundled", "parquet", "json"]`. **No** `httpfs` (network) and **no** `extensions-full`.
- `bundled` compiles the DuckDB C++ amalgamation with `cc`. That works on ubuntu-22.04 (g++), windows-latest (MSVC) and macos-latest (clang) with no system packages.
- Rejected: `download-lib` / system libduckdb. Those need shipping a shared library inside the AppImage/MSI/DMG resources and handling rpath per OS. Not worth it.

**Cost (estimates; T1 must measure and record in the PR):**
- Release binary +20–35 MB.
- Clean compile +5–10 min per OS. With rust-cache, only the first build pays.
- License MIT, compatible.
- Behind a Cargo feature: `[features] default = ["engine-duckdb"]`, `engine-duckdb = ["dep:duckdb"]`, so `cargo test --no-default-features` stays fast for local loops. When the feature is off, `open_engine("duckdb")` returns `"DuckDB support not compiled in"`.

**Functions** (same signatures as `sqlite.rs`, sync):
- `open(cfg)`:
  - Empty path → `Connection::open_in_memory()`; else `Connection::open_with_flags(path, Config::default().access_mode(ReadOnly if perms all-writes-off))`. Pass the read-only flag from `open_engine` via a `read_only: bool` arg computed from `connection.permissions`. That gives a second line of defence and allows reading a file another process holds open.
  - Then `SET autoinstall_known_extensions=false; SET autoload_known_extensions=false;`. No network downloads; parquet and json are built in.
- `test(cfg)` → `SELECT version()` → `"ok (duckdb vX)"`.
- `list_schema`:
  - `SELECT table_catalog, table_schema, table_name, table_type FROM information_schema.tables WHERE table_catalog = current_database() AND table_schema NOT IN ('information_schema','pg_catalog') ORDER BY 2,3`
  - Group into schema nodes; `table_type = 'VIEW'` → `view`. Attached databases are deferred.
- `describe_table`:
  - columns from `information_schema.columns` (`data_type`, `is_nullable`, `column_default`).
  - PK/FK from `duckdb_constraints()` (`constraint_type`, `constraint_column_names`, `referenced_table`, `referenced_column_names`).
  - indexes from `duckdb_indexes()` (name, is_unique, `expressions` text → columns best-effort).
- `preview_table`: `SELECT * FROM {schema}.{table}{where}{order} LIMIT ? OFFSET ?` with `PlaceholderStyle::Question` and `quote_ident`.
- `run_sql`: `prepare` → if `is_result_query` → `query` (column names from `stmt.column_names()`), else `execute` → `rows_affected`.

**Value mapping** `duckdb::types::ValueRef` → `serde_json::Value`:
- Null.
- Boolean.
- Ints up to 53 bits → number; i64/u64 beyond ±2^53, HugeInt, UHugeInt and Decimal → string.
- Float/Double: non-finite → string.
- Text.
- Blob → same encoding helper sqlite.rs uses for blobs.
- Date/Time/Timestamp* → ISO-8601 string; Interval → string.
- List/Array/Struct/Map/Union → recursive JSON array/object.
- Enum → string.
- Anything else → `format!("{:?}")`.

**Cancel:** `CancelToken::Duckdb(Arc<duckdb::InterruptHandle>)` via `conn.interrupt_handle()`. Check the method exists in the pinned version. If it does not, the token is `None`-like and Stop shows "Stop is not supported for DuckDB" (still an honest UI).

**Export DDL** (`export_table_sql_on`): `SELECT sql FROM duckdb_tables() WHERE schema_name=? AND table_name=?`.

**Edge cases:**
- File locked by another process → show DuckDB's message.
- `.db` extension ambiguity → URL/paste maps `.db` to sqlite (unchanged); DuckDB needs explicit engine choice or `.duckdb`.
- Big Parquet scans are paginated by the grid's LIMIT as usual.

### 3.3 ClickHouse (`src-tauri/src/db/engines/clickhouse.rs`), HTTP interface

**Choice:** HTTP via `reqwest`, which is already compiled into the app through tauri. Add it as a direct dep with the **same TLS backend tauri already enables** (check `cargo tree -i reqwest -e features`; do not add a second TLS stack). Expected cost is about 0 MB.

Rejected:
- the official `clickhouse` crate: typed RowBinary rows needing a Rust struct per query, so a poor fit for ad-hoc SQL.
- native-protocol crates (`klickhouse`, `clickhouse-rs`): less maintained, port 9000 often firewalled, and no ClickHouse Cloud HTTPS story.

```rust
pub struct ChConn { http: reqwest::Client, base: String /* http(s)://h:p/ */, user: String, key: String,
                    database: String, read_only: bool }
```

**Request:** `POST {base}?database=<db>&query_id=<uuid>&default_format=JSONCompact&output_format_json_quote_64bit_integers=1&output_format_json_quote_decimals=1[&readonly=2]`.
- Body = SQL. Headers `X-ClickHouse-User` and `X-ClickHouse-Key`. Credentials never go in the URL, so they are never in logs.
- `readonly=2` (read queries + settings) is sent when INSERT/UPDATE/DELETE/DDL are all disabled. That is server-side enforcement on top of `assert_sql_allowed`.
- Connect timeout 10 s; no total timeout (Stop cancels).

**Response:**
- `is_result_query(sql)` and the body parses as `{meta:[{name,type}], data:[[…]]}` → `QueryResult`.
- Otherwise `rows_affected` = `written_rows` from the `X-ClickHouse-Summary` header JSON.
- If the user added their own `FORMAT x`, a non-JSON body becomes a single `result` text column.
- HTTP ≥ 400 → error = body text, first 2 KB, with `Code: NNN. DB::Exception:` kept. Bodies do not contain the password.

**Other operations:**
- `test` → `SELECT version()`.
- `list_schema`: `SELECT database, name, engine FROM system.tables WHERE database NOT IN ('system','INFORMATION_SCHEMA','information_schema') ORDER BY 1,2`. `engine IN ('View','MaterializedView','LiveView')` → `view`.
- `describe_table`: `SELECT name, type, default_kind, default_expression, is_in_primary_key FROM system.columns WHERE database={db:String} AND table={t:String} ORDER BY position`.
  - nullable = `type LIKE 'Nullable(%'`.
  - indexes = `system.data_skipping_indices`.
  - FKs = empty.
  - `generated` = `default_expression` when `default_kind IN ('MATERIALIZED','ALIAS')`.
- **Parameters:** use ClickHouse HTTP query parameters (`{p1:String}` in SQL + `param_p1=` URL arg). ClickHouse string literals treat `\` as an escape, so the existing `Inline` style is unsafe there. Add `PlaceholderStyle::ClickHouse` to `db/types.rs::next_placeholder` (one arm) and use it in `build_filter_sort`. A comparison of a numeric column against a `String` param relies on ClickHouse's implicit conversion; this is covered by a live test.
- `preview_table`: `SELECT * FROM db.tbl{where}{order} LIMIT n OFFSET m`. Without ORDER BY, page order is not stable; this is documented. The grid shows an "unordered" hint when no sort is set.
- **Cancel:** new `CancelToken::ClickHouse { conn: ChConn(clone), query_id: String }`. Cancel sends `KILL QUERY WHERE query_id = {q:String} SYNC` on a separate request.
- **Export DDL:** `SHOW CREATE TABLE db.tbl`.
- **TLS:** `sslMode` set → `https`, CA via `reqwest::Certificate::from_pem` (`add_root_certificate`), `require` → `danger_accept_invalid_certs(true)`. Client certs are deferred.

### 3.4 Postgres-compatible flavours (no new engine)

- `src/lib/pgFlavor.ts`: `detectPgFlavor(version: string): "postgres" | "cockroach" | "yugabyte" | "redshift"`. Rules: `/CockroachDB/`, `/-YB-/`, `/Redshift/`. Called once after open via `runSql("SELECT version()")`, which the session strip already does or adds.
- `engineCaps`-style override: `pgFlavorCaps(f)` → cockroach/redshift `explain: "text"` (no `FORMAT JSON`), redshift `explainAnalyze: false`.
- `SessionInfoStrip.tsx` shows the flavour label.
- Rust `begin_cancel_token` (Postgres arm): if `SELECT pg_backend_pid()` fails, return a no-op token instead of failing the query (Cockroach/Redshift differences). Cancel then reports "Stop is not supported by this server".
- Docs list "tested" vs "should work" per flavour (§5).

### 3.5 Docker dev DBs (`~/Projects/re-dbviewer-seeds`)

`docker-compose.yml` adds:

```yaml
  clickhouse:
    image: clickhouse/clickhouse-server:24.8
    container_name: redbv-clickhouse
    ports: ["${CLICKHOUSE_PORT:-8123}:8123"]
    environment: { CLICKHOUSE_DB: app_demo, CLICKHOUSE_USER: default, CLICKHOUSE_PASSWORD: "${DB_PASSWORD:-redev}", CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: "1" }
    ulimits: { nofile: { soft: 262144, hard: 262144 } }
    volumes: [clickhouse_data:/var/lib/clickhouse]
    healthcheck: { test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:8123/ping | grep -q Ok"], interval: 5s, retries: 30 }
  cockroach:   # profile pgcompat
    image: cockroachdb/cockroach:latest-v24.2
    profiles: [pgcompat]
    container_name: redbv-cockroach
    command: start-single-node --insecure
    ports: ["26257:26257"]
  yugabyte:    # profile pgcompat
    image: yugabytedb/yugabyte:latest
    profiles: [pgcompat]
    container_name: redbv-yugabyte
    command: bin/yugabyted start --background=false
    ports: ["5433:5433"]
```
Plus `clickhouse_data:` in volumes.

**Seeder:**
- `seeder/engines/clickhouse.mjs` uses Node's built-in `fetch` (no new npm dep). It creates `app_demo.users/orders/...` as `MergeTree ORDER BY id` from `gen/tables.mjs` specs and inserts via `INSERT INTO t FORMAT JSONEachRow` in 10k-row batches.
- `seeder/engines/files.mjs` writes `out/files/<table>.csv` and `.jsonl` for DuckDB file-query testing (no deps).
- `index.mjs`: add `clickhouse` and `files` to the allowed engine list (`:31`) and the dispatch; the default list gains `clickhouse,files`.

## 4. Work breakdown

| # | Task | Owns (exclusive) | Depends | Size |
|---|---|---|---|---|
| T1 | DuckDB driver | `src-tauri/src/db/engines/duckdb.rs` (+ tests inside) | — | M |
| T2 | ClickHouse driver | `src-tauri/src/db/engines/clickhouse.rs` (+ tests inside) | — | M |
| T3 | Session wiring | `src-tauri/src/db/session.rs` (LiveDb/CancelToken variants, all match arms, open/test, PG cancel-token tolerance), `src-tauri/src/db/engines/mod.rs`, `src-tauri/src/db/types.rs` (ClickHouse placeholder arm), `src-tauri/src/db/permissions.rs` (`from`,`summarize`), `src-tauri/src/db/tunnel.rs` (2 lines), `src-tauri/Cargo.toml` (+ `Cargo.lock`) | T1/T2 signatures (agree in §3 up front, stub bodies OK) | S |
| T4 | TS engine core | `src/types.ts` (Engine union), `src/lib/engineCaps.ts`, `src/lib/connectionUrl.ts`, `src/lib/explainSql.ts`, `src/lib/tableStats.ts`, `src/lib/pgFlavor.ts`, tests in `src/lib/__tests__/` (`engineCaps`, `connectionUrl`, `explainSql`, `pgFlavor`) | — | S |
| T5 | UI | `src/pages/Home.tsx` (ENGINES, ENGINE_ICONS, `engineCaps(e).fileBased` for the path field, in-memory hint), `src/pages/Workspace.tsx` (dialect, hide ddl/tx/fake/visual explain via caps, "unordered" hint), `src/components/SessionInfoStrip.tsx` (flavour), `src/lib/appCommands.ts` (`duckdb.query-file`), `src/components/tools/MigrationWizard.tsx` (filter targets by `migrationTarget`) | T4 | M |
| T6 | Mock + e2e | `e2e/fixtures/tauriMock.ts` (`DUCKDB_CONNECTION`, `CLICKHOUSE_CONNECTION`; `run_sql` text-explain rows for them), `e2e/duckdb.spec.ts`, `e2e/clickhouse.spec.ts`; adjust any connection-count assertion in `e2e/home.spec.ts` | T5 ids | S |
| T7 | Seeds | `~/Projects/re-dbviewer-seeds/docker-compose.yml`, `seeder/engines/clickhouse.mjs`, `seeder/engines/files.mjs`, `seeder/index.mjs`, seeds `README.md` | — | S |
| T8 | CI + docs | `.github/workflows/ci.yml` (add `swatinem/rust-cache@v2` with workspace `./src-tauri -> target`; `clickhouse` service + `REDBV_CLICKHOUSE_URL=http://default:redev@127.0.0.1:8123/default`), `docs/USER_GUIDE.md`, `README.md` engine list, `GOALS.md` multi-engine line, `docs/FEATURE_GAP_ROADMAP.md` (move Oracle/ClickHouse row out of Skip), release `releaseBody` engine list in `release.yml` | T1–T6 | S |

Conflict notes:
- `session.rs` hunks for plan 08 T4 (`open`/`test_engine`/`cancel_via_side_connection`) touch the same functions as T3 here. Land plan 08 T4 first or rebase; both are small.
- `types.ts` and `Home.tsx` are also edited by plan 08 T8. The edits are in different regions (Engine union / ENGINES vs ConnectionConfig / network fields).

Order: T1 ∥ T2 ∥ T4 ∥ T7 → T3 → T5 → T6 → T8. ClickHouse may slip without blocking DuckDB (T2/T3 ClickHouse arms behind `todo` → keep the variant out until ready).

## 5. Testing

**Rust unit** (no network):
- `duckdb.rs`, in-memory:
  - create tables with PK/FK/index → `list_schema`, `describe_table` (PK flag, FK refs).
  - `preview_table` with a filter + sort + offset.
  - value mapping for HUGEINT, DECIMAL(18,3), TIMESTAMP, LIST, STRUCT, MAP, BLOB, NaN.
  - write a CSV to `temp_dir` and `SELECT count(*) FROM read_csv(...)`.
  - `COPY … TO` blocked by read-only perms via `assert_sql_allowed`.
  - read-only open rejects `CREATE TABLE`.
  - interrupt cancels `SELECT count(*) FROM range(10000000000)` within 2 s.
- `clickhouse.rs`:
  - pure tests for URL/param building (credentials not in URL; `readonly=2` when restricted; param naming).
  - JSONCompact parsing (incl. quoted UInt64, Array, Map, Nullable null).
  - summary header parsing; HTTP error body extraction.
- `permissions.rs`: `FROM t` and `SUMMARIZE t` → Select.
- `types.rs`: ClickHouse placeholder rendering.
- Live tests, `#[ignore]` and gated on `REDBV_CLICKHOUSE_URL` (same pattern as `mysql_export_import_smoke` in `session.rs`):
  - connect, list, describe, preview with a numeric filter param.
  - INSERT `rows_affected`.
  - cancel of `SELECT sleepEachRow(1) FROM numbers(30)` returns within 3 s.
  - restricted perms → server rejects INSERT with readonly.

**TS (vitest):**
- `connectionUrl` round-trips for `duckdb:///x.duckdb`, in-memory, `clickhouse://`, `clickhouses://` → port 8443 + ssl.
- `engineCaps` table.
- `explainSql` for both engines.
- `pgFlavor` with real version strings:
  - `CockroachDB CCL v24.2.0 (x86_64-pc-linux-gnu, …)`
  - `PostgreSQL 11.2-YB-2.20.0.0-b0 on x86_64…`
  - `PostgreSQL 8.0.2 on i686-pc-linux-gnu, compiled by GCC gcc (GCC) 3.4.2 20041017 (Red Hat 3.4.2-6.fc3), Redshift 1.0.77467`

**e2e** (mock rules: `tauriMock.ts` is a template literal — double every backslash, no backticks, no `${` in code or comments):
- `duckdb.spec.ts`:
  - create a DuckDB connection with an empty path → card shows "in-memory".
  - open → run `SELECT 42` → grid shows 42.
  - palette "DuckDB: Query a file…" (dialogOpenResult `/tmp/e2e.parquet`) inserts `read_parquet('/tmp/e2e.parquet')`.
  - table editor button hidden? No: DuckDB has `ddlEditor: true`, so it is visible.
- `clickhouse.spec.ts`:
  - URL paste fills host/port 8123.
  - open → schema tree from mock.
  - Explain shows a text plan and no Visual tab.
  - Table editor/transactions/fake data hidden.

**Real-database verification:**
- `cd ~/Projects/re-dbviewer-seeds && bin/start.sh && bin/seed.sh --engines clickhouse,files`
- `curl -s -u default:redev 'http://127.0.0.1:8123/?query=SELECT%20count()%20FROM%20app_demo.users'`, then:
  `REDBV_CLICKHOUSE_URL=http://default:redev@127.0.0.1:8123/app_demo cargo test --manifest-path src-tauri/Cargo.toml clickhouse -- --ignored`
- DuckDB manual in `npm run tauri dev`:
  - in-memory connection → `SELECT * FROM read_csv('~/Projects/re-dbviewer-seeds/out/files/users.csv') LIMIT 5`.
  - `COPY (FROM read_csv('…/orders.csv')) TO '/tmp/orders.parquet'` → query the parquet.
  - Open a `.duckdb` file twice (two windows) to see the lock message.
- PG flavours:
  - `docker compose --profile pgcompat up -d cockroach yugabyte`.
  - Connect PostgreSQL engine to `postgresql://root@127.0.0.1:26257/defaultdb` (sslMode off) and `postgresql://yugabyte@127.0.0.1:5433/yugabyte`.
  - Check: schema tree, preview, run, Explain (text on Cockroach), Stop message, table editor create table.
  - Record results in the USER_GUIDE "tested" table.
- **Not verifiable locally:**
  - Redshift: needs an AWS cluster or Redshift Serverless trial. The owner runs connect/browse/query/explain once.
  - ClickHouse Cloud HTTPS 8443: owner check with a free trial.
  - Installer size and build time per OS: read from the `release.yml` run artifacts (workflow_dispatch on the release branch) and compare with v0.1.0 assets.

## 6. Docs to update

- `docs/USER_GUIDE.md`:
  - Connection URLs table (duckdb, clickhouse).
  - New `## DuckDB` section: file vs in-memory, querying Parquet/CSV/JSON, no network extensions, read-only open when the connection is read-only, `COPY/INSTALL/LOAD` need DDL permission.
  - New `## ClickHouse` section: HTTP port, TLS, readonly enforcement, mutations need DDL, unordered pagination, no FKs/transactions/table editor.
  - New "Postgres-compatible databases" table: CockroachDB/YugabyteDB tested, Redshift "should work, owner-verified", plus known gaps.
  - Explain engine notes table.
  - Limits.
- `README.md` and `GOALS.md` engine lists; the `release.yml` release body engine line.
- `docs/FEATURE_GAP_ROADMAP.md`: replace the "Oracle/ClickHouse/etc. | Separate engine epic" skip row with E1 DuckDB / E2 ClickHouse rows plus Oracle deferred.

## 7. Acceptance criteria

- [ ] DuckDB: file + in-memory open, schema tree, describe (PK/FK), preview with filters/sort/paging, run, export, text Explain, Stop (or an honest "not supported"), Parquet/CSV/JSON queries; no network extension loads.
- [ ] Read-only connection opens DuckDB read-only; `FROM t` works for SELECT-only users; `COPY … TO` blocked without DDL.
- [ ] ClickHouse: connect (http/https), browse, describe, preview with parameterised filters, INSERT rows_affected, Explain text, Stop via `KILL QUERY`, readonly enforced server-side for restricted connections; credentials only in headers.
- [ ] Unsupported tools hidden via `engineCaps` for ClickHouse (and fake data/migration target for DuckDB).
- [ ] Cockroach/Yugabyte verified against docker and the flavour label shown; JSON Explain disabled where unsupported; queries no longer fail if `pg_backend_pid()` is missing.
- [ ] `tauriMock` + 2 e2e specs green; seeds have a ClickHouse container + loader; CI has a Rust cache and the ClickHouse service.
- [ ] No new `#[tauri::command]` is needed (engines plug into existing commands). If one is added, it goes in `generate_handler!` with a TS wrapper.
- [ ] Binary size and build time deltas recorded in the PR; vitest, cargo test, playwright green; docs updated.

## 8. Risks, non-goals, deferrals

- **DuckDB size/compile time** is the main cost (+20–35 MB, +5–10 min cold build per OS). Mitigations: the Cargo feature (`engine-duckdb`) and rust-cache. If the measured installer delta exceeds +40 MB, the owner decides (see questions).
- DuckDB crate version churn (the version scheme changed recently): pin exactly; upgrades are deliberate.
- **ClickHouse:** pagination without ORDER BY is non-deterministic. Mutations are async (rows_affected may be 0 for `ALTER … DELETE`). Very large results are capped by the existing row caps. Client-certificate TLS and the native protocol are deferred.
- DuckDB attached databases, MotherDuck (network) and the `httpfs`/S3 extensions are deferred (network, size, credentials).
- **Oracle: deferred.**
  - `oracle` crate (rust-oracle, UPL/Apache-2.0) wraps ODPI-C and needs Oracle Instant Client at runtime. Instant Client is ~80–150 MB, its OTN licence limits redistribution, and users would have to install it themselves.
  - No mature pure-Rust thin driver exists.
  - Cheapest future path: build with rust-oracle (ODPI-C dlopens OCI lazily, so the app builds and starts without it) and enable Oracle only when Instant Client is found. Revisit when there is user demand.
- Redshift can't be verified locally; it is labelled "should work" until the owner confirms. Admin views (pg_stat_activity etc.) may error there; acceptable, documented.

## 9. Effort & order

- DuckDB **M** (~5–7 days incl. CI/installer measurement).
- ClickHouse **M** (~5 days).
- PG-flavour check **S** (~1 day).
- Oracle 0 (deferred).

Order: DuckDB (T1, T3-duckdb, T4, T5, T6-duckdb), then ClickHouse (T2, T3-ch, T6-ch, T7), then PG flavours, with T8 last.

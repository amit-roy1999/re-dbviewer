# Plan 06 — Large results: grid virtualization, load more, streamed query results

Status: Planned
Priority: P1 (GOALS: "low resource usage"; today a 4M-row `SELECT *` loads everything into one IPC reply)
Depends on: plan 02 task 3 (sole writer of `ResultGrid.tsx` first; owns keyboard nav + cell-range selection). Workspace task merges **after** plan 05 task 7 (§8).

## 1. Goal & user-visible behaviour

- **Any result scrolls smoothly.** Query results and table data render only the visible rows (+ overscan). 100 000 rows × 20 columns scroll at 60 fps; the webview stays under 200 MB above its idle baseline.
- **Query tab streams.** Run shows the first rows as soon as the server sends them; the footer reads `Fetching… 42,000 rows · 3s` with the existing BusyBar + elapsed time + **Stop**. Streaming stops at the **row limit** (Preferences → *Query result limit*, default 100 000) or a 64 MB payload budget; the grid then shows a banner: `Showing the first 100,000 rows (limit). [Export all…] [Raise limit]` — *Export all…* opens the existing Export data dialog for the statement; *Raise limit* opens Preferences.
- **Table data loads more.** Data tabs keep the pager. Page sizes become 25/50/100/200/500/1 000/5 000. A **Load more** row at the end of the grid (auto-triggered when it scrolls into view) appends the next page up to the same row limit; the footer then reads `rows 1–3,000`. Prev/Next and filter/sort changes reset to a single page.
- States: empty → existing "No rows"; streaming with 0 rows yet → header + "Waiting for rows…"; mid-stream error → rows received so far stay, error banner `Stopped after 12,000 rows: <message>`; cancelled → `Cancelled after N rows`.

## 2. Current state (verified)

- `src/components/ResultGrid.tsx` (1 389 lines, not 36K): renders **every** row: `result.rows.map` (l.586) into shadcn `Table` (`src/components/ui/table.tsx`, whose wrapper is `relative w-full overflow-x-auto`); sticky header via `sticky top-0` on `TableHead` (l.482, 492) inside the scrolling `div[data-testid=result-grid]` (l.474, `overflow-auto`). Interplay to preserve:
  - selection: `selectedRowIndexes: number[]`, `isSelected` uses `Array.includes` (l.332) → O(n²) for large selections; shift-range builds arrays (l.338-345).
  - inline edit `editingCell` (l.228, 653-676), queued overrides `cellOverride` (l.620), FK hover actions (l.682-718).
  - FK peek: extra variable-height `<TableRow data-testid="fk-peek-row">` after row `i` (l.725-802), closed on `offset` change (l.273).
  - draft row after all rows (l.806-854); column resize/fit (`fitWidth` samples first 200 rows, l.249); context menus at `clientX/Y` (l.878+); header menu collects all column values (l.500).
  - No keyboard row navigation today (only `Escape` for menus).
- "Find in loaded rows" filters rows **in Workspace** (`findView`, l.3609-3626) before passing them to the grid; `mapIdx` maps back for edits.
- Grid call sites in Workspace: explain l.4708, script results l.4776, query result l.4863, data tab l.5102; JSON view `src/components/JsonResultView.tsx`.
- Paging: `PAGE_SIZES = [25, 50, 100, 200, 500]` (l.390), `pageSize` from `loadPreferences().defaultLimit` (100), `loadTable` → `preview_table` (l.1418-1446), pager l.5600-5670.
- Query run: `execute()` (l.1893) → `invoke("run_sql")` → `session.run_sql_on` → engine `run_sql` which **collects all rows** (PG `client.query`, `postgres.rs` l.348; MySQL `query_iter` loop, `mysql.rs` l.283-299; SQLite `sqlite.rs` l.171; MSSQL `mssql.rs` l.252). **No row cap** on query tabs. `run_sql` is a **sync** `#[tauri::command]` (`lib.rs` l.427), i.e. it runs on the main thread for its whole duration.
- Cancel: `with_target_cancellable` + `cancel_query_on` (session.rs l.170-287): SQLite interrupt, PG `pg_cancel_backend`, MySQL `KILL QUERY`, MSSQL `KILL <spid>` (ends the session).
- Exports are already chunked/capped (`EXPORT_CHUNK`, `EXPORT_ROW_CAP = 500_000`, `transfer.rs` l.5).
- No virtualization library in `node_modules` (no `@tanstack/*`, `react-window`, `react-virtuoso`).
- Seeds (`~/Projects/re-dbviewer-seeds/seeder/seed.config.json`): `events = users × 4` → small 4 000, medium 200 000, **large 2 000 000** (not 4M); 4M needs `--rows events=4000000`. `events` has 5 columns; `wide_samples` has 60.

## 3. Design

### 3.1 Windowing — in-house hook (no dependency)

Justification: rows are single-line (`whitespace-nowrap`, fixed `h-7`), so fixed-height math covers all but one variable item (FK peek). A ~80-line hook beats adding `@tanstack/react-virtual` (~15 KB) and keeps native `<table>` layout (sticky header, shared column widths, existing tests/selectors).

`src/lib/useWindowedRows.ts`:
```ts
export type WindowedRows = {
  start: number; end: number;          // [start, end) row indexes to render
  padTop: number; padBottom: number;   // px for spacer <tr>s
  scrollToIndex(i: number): void;
  onScroll(): void;                    // attach to the scroll container
};
export function useWindowedRows(opts: {
  count: number; rowHeight: number;               // 28
  scrollRef: React.RefObject<HTMLElement | null>;
  overscan?: number;                              // default 12
  extra?: { afterIndex: number; height: number } | null; // FK peek row
  enabled: boolean;                               // false → start 0, end count, pads 0
}): WindowedRows;
```
- Reads `scrollTop`/`clientHeight` in a rAF-throttled scroll handler + `ResizeObserver` on the container; when `clientHeight` is 0 (jsdom) uses 40 rows.
- Offsets: `top(i) = i*rowHeight + (extra && i > extra.afterIndex ? extra.height : 0)`; start found by division (adjusted once for `extra`). O(1) per scroll.
- The header `<thead>` stays sticky because spacers are `<tr aria-hidden style={{height}}>` inside the same `<tbody>`.

`ResultGrid` changes:
- `enabled = result.rows.length > VIRTUALIZE_AT` (200) — small results render exactly as today (no test churn).
- Rows get fixed `h-7` (cell `py-1` instead of `py-1.5`; visual diff ~2px) so height is deterministic; `rowHeight` constant 28 (multiplied by nothing — zoom is CSS `zoom` on root, scroll math stays in CSS px).
- FK peek height measured by `ResizeObserver` on the peek row → `extra`. The peek row renders only if `rowIndex ∈ [start,end)`; otherwise its height still counts in `extra`.
- Draft row: rendered after the bottom spacer; starting a draft calls `scrollToIndex(count)`.
- Editing cell: when `editingCell.rowIndex` leaves the window the input unmounts → treat as blur (commit), matching today's blur behaviour.
- Selection: `const selected = useMemo(() => new Set(selectedRowIndexes), [selectedRowIndexes])`.
- Keyboard: owned by plan 02 (arrows, Page/Home/End, Shift-extend, Enter/F2). This plan only exposes `scrollToIndex` so plan 02's active-cell moves call it to keep the active cell inside the window; plan 02's `aria-rowcount` must use the full row count, and `data-row` keeps the absolute index.
- Row number column uses `offset + i + 1` unchanged (append mode keeps `offset` = first page offset).
- New optional props:
```ts
onLoadMore?: () => void;      // renders sentinel row; IntersectionObserver (root = scroll container) calls it once per `result.rows.length`
loadingMore?: boolean;
banner?: React.ReactNode;     // e.g. truncation / stream status, rendered above the table, sticky left
```
- Column virtualization: **not** in this plan (60-column `wide_samples` renders 40 rows × 60 cells = 2 400 cells — fine). Deferred.

### 3.2 Streaming contract (Rust → TS)

New async command (`lib.rs`, implemented in `src-tauri/src/db/stream.rs`):

```rust
#[tauri::command]
async fn run_sql_stream(
    state: State<'_, AppState>, sql: String, connection_id: Option<String>,
    stream_id: String,       // ^[A-Za-z0-9-]{8,64}$
    max_rows: u32,           // clamp 1..=1_000_000
    max_bytes: u64,          // clamp 1 MiB..=256 MiB, default 64 MiB
    chunk_rows: u32,         // clamp 100..=10_000, default 2_000
    on_event: tauri::ipc::Channel<StreamEvent>,
) -> Result<StreamSummary, String>

#[derive(Serialize)] #[serde(tag = "kind", rename_all = "camelCase")]
enum StreamEvent { Columns { columns: Vec<String> }, Rows { seq: u32, rows: Vec<Vec<serde_json::Value>> } }

#[derive(Serialize)] #[serde(rename_all = "camelCase")]
struct StreamSummary { rows: u64, truncated: bool /* hit max_rows/max_bytes */, cancelled: bool,
                       rows_affected: Option<u64>, error: Option<String> /* mid-stream error after ≥1 chunk */ }

#[tauri::command] fn stream_ack(stream_id: String, seq: u32) -> Result<(), String>
```
- Body runs in `tauri::async_runtime::spawn_blocking` and uses `with_target_cancellable` (so the existing **Stop → `cancel_query`** works unchanged and the main thread is never blocked).
- Permission: `assert_sql_allowed` exactly like `run_sql_on`. Non-result statements (`!is_result_query`) delegate to `run_sql_inner` and return `rows_affected` with no `Rows` events.
- Chunking: flush when `chunk_rows` rows buffered **or** 100 ms since last flush (first chunk ASAP so the user sees rows fast). `bytes` = sum of `serde_json::to_string(row).len()` (estimate on the Rust side, avoids double serialization by serializing the chunk once and counting its length).
- **Backpressure**: credit window of 4 unacked chunks. Registry `static STREAMS: OnceLock<Mutex<HashMap<String, Arc<(Mutex<u32 /*acked seq*/>, Condvar)>>>>`; producer waits on the condvar (timeout 30 s → treat as cancelled: webview gone). `stream_ack` is cheap and sync.
- Stopping at a cap while the server is still sending:
  - SQLite: stop stepping, drop the statement.
  - PostgreSQL: `client.query_raw(sql, std::iter::empty::<i32>())` → `RowStream`; at cap send `pg_cancel_backend(pid)` via the existing side-connection path, then drain the stream (ends quickly with SQLSTATE `57014`, which is mapped to `truncated: true`, not an error).
  - MySQL/MariaDB: `conn.query_iter(sql)`; at cap `KILL QUERY <id>` via side connection, then `result.drop_result().await` (drains the remainder; required by mysql_async before the next query). Error 1317 (query interrupted) → truncated.
  - SQL Server: `SET ROWCOUNT <max_rows+1>` as its own batch before the query and `SET ROWCOUNT 0` after (our own fixed statements; never concatenated with user SQL) — avoids `KILL` which would end the session. The `+1` row only flags `truncated`.
  - Byte cap hits use the same per-engine stop path.
- Row conversion reuses engine helpers made `pub(crate)`: PG `row_to_json`, MySQL `mysql_row_to_json`, SQLite/MSSQL row converters (visibility-only edits in engine files).
- Errors never include connection strings (engine messages only, same as today).

TS client `src/lib/sqlStream.ts`:
```ts
export type StreamHandle = { done: Promise<StreamSummary>; streamId: string };
export function runSqlStream(opts: {
  sql: string; connectionId?: string | null; maxRows: number; maxBytes?: number; chunkRows?: number;
  onColumns(columns: string[]): void;
  onRows(rows: unknown[][], totalSoFar: number): void;   // already batched
}): StreamHandle;
```
- Creates `new Channel<StreamEvent>()`; for each `rows` event pushes into one growing array, calls `invoke("stream_ack", {streamId, seq})` immediately, and notifies `onRows` at most every 100 ms via rAF (so React re-renders ≤ 10×/s).
- Cancel = existing `cancel_query` for the connection (no new command).

### 3.3 Workspace integration

- `execute()` (query tabs, single statement): if `prefs.streamResults && isSqlEngine(engine)` → `runSqlStream` with `maxRows = prefs.resultRowCap`; `setQ(id, { result: { columns, rows: liveArray, rowsAffected: null }, stream: { rows, done, truncated, error } })` on each throttled update (new rows array identity per update, same backing data via `rows.slice()` avoided — store a version counter in `QState.stream` and pass `result` with a new object wrapping the same array; ResultGrid reads `result.rows.length`). Otherwise the existing `run_sql` path (fallback; also used by scripts, explain, internal metadata queries).
- `QState` gains `stream: { fetched: number; done: boolean; truncated: boolean; cancelled: boolean; error: string | null } | null`.
- `detectEditMeta` runs after `done` (unchanged logic).
- History message uses final row count (+ " (limit)" when truncated).
- Data tab: `PAGE_SIZES = [25, 50, 100, 200, 500, 1000, 5000]`; `DataTab` gains `loaded: number` (rows appended beyond the first page). `loadMore()` calls `preview_table` with `offset = tab.offset + dataResult.rows.length`, `limit = pageSize`, appends rows (pending edits stay valid because indexes only grow), stops when a page returns `< pageSize` rows or `rows.length >= resultRowCap`. Pager Next is disabled while appended pages exist; any filter/sort/page change resets to one page.
- Banner text in `ResultGrid.banner` (truncated / cancelled / mid-stream error).

### 3.4 Preferences (`src/lib/preferences.ts`, `PreferencesDialog.tsx`)

`resultRowCap: number` (NativeSelect 10 000 / 50 000 / 100 000 / 250 000 / 1 000 000; default 100 000) and `streamResults: boolean` (Switch; default per §9 rollout).

### 3.5 Performance budget

| Metric (release build, seeded local DB) | Budget |
|---|---|
| First rows visible after Run, `SELECT * FROM events` (PG/MySQL, large) | ≤ 400 ms |
| 100 000 × 20 stream complete (PG local) | ≤ 4 s |
| Scroll frame time p95 while auto-scrolling 100k × 20 | ≤ 16.7 ms (p99 ≤ 33 ms) |
| DOM `<tr>` count with 100k rows | ≤ 80 |
| WebKit web process RSS growth for 100k × 20 | ≤ 200 MB |
| Idle main thread during a 30 s query | UI stays interactive (menus open, tabs switch) |

## 4. Work breakdown

1. **Windowing hook** — S. Owns `src/lib/useWindowedRows.ts`, `src/lib/__tests__/useWindowedRows.test.ts`.
2. **ResultGrid virtualization + load-more/banner props** — M. Starts after plan 02 task 3 has merged (rebase onto it; keep its selection model, call `scrollToIndex` from its active-cell effect). Owns `src/components/ResultGrid.tsx`, `src/components/__tests__/ResultGrid.test.tsx`, `src/components/__tests__/ResultGrid.virtual.test.tsx` (new). Depends on 1.
3. **Rust streaming** — M. Owns `src-tauri/src/db/stream.rs` (new), `src-tauri/src/db/mod.rs` (`pub mod stream;`), `src-tauri/src/db/session.rs` (`run_sql_stream_on`, reuse cancel token; no other edits), `pub(crate)` visibility edits in `src-tauri/src/db/engines/{postgres,mysql,sqlite,mssql}.rs`, `src-tauri/src/lib.rs` (2 commands + handler lines). No dependency.
4. **TS stream client + prefs** — S. Owns `src/lib/sqlStream.ts`, `src/lib/__tests__/sqlStream.test.ts`, `src/lib/preferences.ts` (2 fields), `src/components/PreferencesDialog.tsx` (2 controls). Depends on 3's contract only (§3.2).
5. **Workspace wiring** — M. Owns `src/pages/Workspace.tsx` (execute try-path, `QState.stream`, data-tab `loadMore`, `PAGE_SIZES`, banner props at l.4863/5102). Depends on 2, 4 and **plan 05 task 7 merged**.
6. **Mock, e2e, perf harness, docs** — S. Owns `e2e/fixtures/tauriMock.ts` (`run_sql_stream`, `stream_ack`, big-result flag), `e2e/large-results.spec.ts` (new), `src/lib/perfProbe.ts` (dev-only, see §5), `docs/USER_GUIDE.md`. Depends on 5.

Tasks 1, 3, 4 run in parallel; then 2; then 5; then 6.

## 5. Testing

**Vitest**
- `useWindowedRows`: count 100 000, height 28, viewport 560 → `start/end` around scrollTop 28 000 = rows ~988–1 032; `extra` shifts later rows; disabled → full range; `scrollToIndex` sets scrollTop.
- `ResultGrid.virtual.test.tsx`: 10 000 rows → `getAllByRole("row").length < 100`; shift-click range across window then scroll keeps `aria-selected`; FK peek opens on row 5 and renders `fk-peek-row`; draft row present after scroll; plan 02's ArrowDown past the window edge scrolls (active row stays rendered); `onLoadMore` fires once when the sentinel intersects (mock `IntersectionObserver`). Existing `ResultGrid.test.tsx` (≤ 200 rows) unchanged and green.
- `sqlStream`: fake `Channel` + mocked `invoke`; batches 3 `rows` events into ≤ 2 `onRows` calls under fake timers; acks each seq; summary resolves.

**Rust** (`stream.rs` tests, SQLite in-memory/temp file — no server): `WITH RECURSIVE` 50 000 rows, `max_rows 10 000` → 10 000 rows, `truncated`; chunk sizes ≤ `chunk_rows`; byte cap with wide text rows; ack window — a sink that never acks stops after 4 chunks and the 30 s timeout is injectable (pass `Duration` param, use 50 ms in tests); permission denial (`allow_select=false`) → Err before any event; DML → `rows_affected`. Live PG/MySQL (env `REDBV_PG_URL`, `REDBV_MYSQL_URL`, skip when unset) in `src-tauri/tests/stream_it.rs`: `SELECT * FROM events` with `max_rows 1000` → truncated, then `SELECT 1` on the same session succeeds immediately (proves cancel + drain left the connection usable).

**E2E** (`e2e/large-results.spec.ts`; mock is JS in a template literal — double backslashes, no backticks, no `${`): `run_sql_stream` mock reads `args.onEvent.id`, posts `{index:0,message:{kind:"columns",columns:[...20 names]}}`, then `rows` chunks generated in a loop (`flags.bigRows`, e.g. 100 000) via the `callbacks` map, then `{index:n,end:true}`, and returns the summary; `stream_ack` → null.
1. Run with `bigRows=100000` → footer shows `100,000 rows`; `page.locator("[data-testid=result-grid] tbody tr").count() < 120`.
2. Scroll to bottom (`el.scrollTop = el.scrollHeight`) → last row number `100000` visible.
3. Limit: set pref `resultRowCap` 10 000 → banner "Showing the first 10,000 rows".
4. Stop during a slow stream (`flags.slowStream`) → `Cancelled after` banner; `cancel_query` invoked.
5. Data tab Load more: mock `preview_table` returns `limit` rows for offset < 300 → scroll to sentinel → footer `rows 1–200` then `1–300`.
6. Perf smoke (Chromium, not a hard gate in CI: `test.skip(!!process.env.CI)`): probe below reports p95 < 33 ms.

**Perf probe** `src/lib/perfProbe.ts` (dev builds only, `import.meta.env.DEV`; exposed as `window.__perf.scroll(selector, ms)`): auto-scrolls the grid by 600 px per rAF for `ms`, returns `{frames, p50, p95, p99, longFrames}` from rAF deltas.

**Real DB benchmark procedure** (record results in the PR description):
```bash
cd ~/Projects/re-dbviewer-seeds && bin/start.sh mysql postgres
bin/seed.sh --engines mysql,postgres --size large            # events = 2,000,000
# optional 4M: bin/seed.sh --engines mysql,postgres --size medium --rows events=4000000
docker exec redbv-postgres psql -U postgres -d app_demo -c "SELECT count(*) FROM events"
cd ~/Projects/re-dbviewer && npm run tauri build -- --bundles appimage   # release build for numbers
```
In the app (PG `postgresql://postgres:redev@127.0.0.1:5432/app_demo`, MySQL `mysql://root:redev@127.0.0.1:3306/app_demo`):
1. 100k × 20 synthetic (PG): `SELECT g AS id, md5(g::text) AS c1, md5((g+1)::text) AS c2, … /* c1..c19 */ FROM generate_series(1,100000) g` — time to first rows, total time (footer), then DevTools console `await __perf.scroll('[data-testid=result-grid]', 5000)` (dev build) for frame stats.
2. Memory: before/after run `ps -o rss= -p $(pgrep -f WebKitWebProcess | head -1)`; also `ps -o rss= -p $(pgrep -f re-dbviewer | head -1)` for the Rust process.
3. `SELECT * FROM events` on large (2M): stops at 100 000 with banner, ≤ 400 ms to first rows; immediately run `SELECT 1` → returns instantly (connection not stuck draining). Check server: `docker exec redbv-postgres psql -U postgres -c "SELECT state, query FROM pg_stat_activity WHERE datname='app_demo'"` shows no active `events` query; MySQL: `docker exec redbv-mysql mysql -uroot -predev -e "SHOW PROCESSLIST"`.
4. Stop mid-stream on `SELECT * FROM events ORDER BY payload` (slow sort) → cancelled within 1 s.
5. Data tab `events`, page size 5 000, Load more ×10 → smooth scroll, footer `rows 1–55,000`.
6. Compare with `streamResults` off (legacy) for the same queries — note the legacy freeze as the baseline.

## 6. Docs

`docs/USER_GUIDE.md`: §Browse l.243 — page sizes up to 5 000, **Load more** / auto-load on scroll, row limit; §Grid — note that large results render only visible rows (no behaviour change); §SQL editor — streamed results, *Fetching…* footer, row limit banner, Stop; §Preferences — *Query result limit*, *Stream query results*; §Limits — "Query tabs keep at most the configured row limit (default 100 000) in memory; use Export data for full results. SQL Server enforces the limit with `SET ROWCOUNT`."

## 7. Acceptance criteria

- [ ] Grids with > 200 rows render ≤ 80 `<tr>`; selection, inline edit, FK peek, draft row, resize, header/cell/row menus, find-in-loaded-rows all behave as before (existing unit + e2e suites green).
- [ ] Plan 02's keyboard navigation keeps the active cell rendered and scrolled into view in virtual mode.
- [ ] Query results stream in chunks with ack-based backpressure, honour Stop, row and byte caps; the connection is immediately reusable after a cap on PG, MySQL, MSSQL, SQLite.
- [ ] `run_sql_stream` is async (UI never blocks); permission checks identical to `run_sql`.
- [ ] Data tab page sizes up to 5 000 and Load more up to the row limit.
- [ ] Budget table (§3.5) met on the seeded DBs and numbers recorded; legacy path available via the preference.
- [ ] Guide updated; `npm test`, `npm run test:rust`, `npm run build`, `npm run test:e2e` green.

## 8. Risks, non-goals, deferrals

- **Shared files**: `Workspace.tsx` (plan 05 edits editor setup, `execute()` *catch*, persistence effect, result layout; this plan edits `execute()` *try*, `QState`, data-tab paging, grid props) → run plan 05 task 7 first, then task 5 here on top. `ResultGrid.tsx`: plan 02 task 3 writes it first, then this plan's task 2 (never in parallel); plan 05 only renders an extra read-only `<ResultGrid>`; plan 04 does not touch it. `preferences.ts`/`PreferencesDialog.tsx` also get plan 05's `editorLiveCheck` — append-only fields, merge by union. `lib.rs` handler list and `tauriMock.ts` — append-only. Engine files `postgres.rs`/`sqlite.rs`/`mysql.rs` get plan 05's error-position edits; this plan only changes `fn` visibility there.
- Fixed row height: multi-line cell content is already truncated (`whitespace-nowrap`); app zoom changes CSS pixels uniformly — no issue. If a future feature adds wrapped cells, measure-based windowing is needed.
- IPC payload: Tauri channel messages above a size threshold go through the fetch-based IPC path automatically; chunk size 2 000 rows keeps messages ~0.5–2 MB.
- Legacy `run_sql` stays unbounded (used by internal metadata queries and scripts). Adding a cap there is a follow-up once streaming is default.
- Script runs (`run_sql_script` per statement) don't stream; each statement result still uses `run_sql`. Deferred.
- Non-goals: column virtualization, server-side cursors kept open between user actions (would hold the single session lock), MongoDB/Redis streaming, editing beyond loaded rows.

## 9. Effort & order (staged rollout)

Overall **M** (~8–10 dev days).
- **Stage 1 (S–M, low risk, after plan 02 task 3):** tasks 1 + 2 + `PAGE_SIZES` change — virtualization only. Ship.
- **Stage 2 (M):** tasks 3 + 4 + 5 + 6 with `streamResults` default **off**; run the §5 benchmark on PG, MySQL, SQLite (and MSSQL if available).
- **Stage 3 (S):** flip `streamResults` default **on** when budgets pass; legacy path remains as the preference fallback for one minor version, then remove the switch.

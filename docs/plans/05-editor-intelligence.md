# Plan 05 — SQL editor intelligence (lint, autocomplete, split panes, tab persistence)

Status: Planned
Priority: P1 (lint + autocomplete + persistence fix), P2 (split panes)
Depends on: none. Touches `src/pages/Workspace.tsx` in four small regions also near plan 06's edits — see §8 for the merge rule.

## 1. Goal & user-visible behaviour

1. **Inline errors.** After a failed Run (all SQL engines), the failing token or line gets a red squiggle, a gutter marker, and a hover tooltip with the server message. With **Live check** on (default for SQLite / PostgreSQL / MySQL / MariaDB), the statement under the cursor is parse-checked 800 ms after typing stops, **without executing it**. Markers clear on the next edit of that statement or after a successful run.
2. **Smarter autocomplete.** Columns for every table in the active schema (not only the first 30), `alias.` and CTE / subquery columns, FK-aware `JOIN … ON` suggestions (`o.user_id = u.id`), FK-related tables ranked first after `JOIN`, engine function lists with signatures, and snippet expansion (`sel`, `ins`, `upd`, `cte`, `join` + user snippets) from the completion popup with Tab between fields.
3. **Results right or bottom.** A toggle in the query toolbar places results under (default) or beside the editor; the splitter size persists per orientation. The existing **Pin result** gains **Side by side**: the pinned result renders read-only next to the current one.
4. **Query tabs survive restarts reliably.** Every query tab (title, SQL text, linked file path, active tab, selected schema) is restored per connection after a restart or crash — including text typed seconds before closing.

States: lint popover shows "Checking…" never — checks are silent; on check transport failure nothing is shown. Autocomplete shows "loading columns…" detail on tables whose columns are still loading. If tab storage hits the quota, one `notify.warning`: "Query tab text is too large to restore — save it to a file."

## 2. Current state (verified)

- Editor setup: `src/pages/Workspace.tsx` l.778-850 — `basicSetup`, `sql({dialect, schema, upperCaseKeywords:false})` in `schemaComp`, keymap, update listener that **reconfigures the whole SQL language every 200 ms pause** with `mergeSqlContextCompletions` (l.811-831) and again in the effect at l.875-890. No `@codemirror/lint` usage anywhere; `@codemirror/lint@6.9.7` and `@codemirror/autocomplete@6.20.3` are installed transitively via `codemirror` (not in `package.json`).
- Column cache: `prefetchColumns` (l.743-765) calls `describe_table` for the **first 30 tables only**, serially. More columns arrive only when a table is opened (l.1117, l.1381).
- `src/lib/sqlSchemaCompletions.ts`: regex alias extraction (`FROM/JOIN t a`), single simple CTE (`WITH x AS (SELECT a,b FROM`), no multi-CTE, no `SELECT *` inheritance, no subquery aliases, no FKs, no functions.
- Snippets: `src/lib/snippets.ts` — panel insert only; `${table}` placeholder.
- Errors: `execute()` l.1893-1959 sets `setError(String(e))` (banner) — no position. Rust maps every engine error with `e.to_string()`: PostgreSQL drops `DbError::position()` (`postgres.rs` l.338/348); SQLite cannot report offsets because rusqlite is built without `modern_sqlite` (`Cargo.toml` l.21: `features = ["bundled"]`); MySQL messages carry `near '…' at line N`; tiberius messages carry `on line N`.
- Statement selection: `sqlToExecute` (`src/lib/sqlStatement.ts` l.75) returns text only, no document offsets.
- Split: editor height `editorH` + `ResizeHandle axis="y"` (l.576, l.4620-4650); results always below. `ResultPinBar` (`src/components/ResultPinBar.tsx`) pins one result and shows a column/row-count compare dialog.
- **Tab persistence — real behaviour**: `src/lib/queryTabsStore.ts` + Workspace l.485-499, 626-649, 947-963. Tabs (id, title, SQL) *are* restored per connection (max 20 tabs, 200 000 chars each). **Bug**: the save effect depends on `[tabs, active, connection.id, queries]`; typing only mutates `sqlRef` (l.812), so text typed after the last tab switch / run / tab change is **not saved**. Also lost: `filePath`, selected schema. All connections share one localStorage key, rewritten in full each save. `docs/USER_GUIDE.md` contradicts itself: l.54 "SQL query tab text is restored per connection after restart" (true, modulo bug) vs l.415 "Query-tab SQL is not persisted across app restarts" (stale). MongoDB console tabs also use this store (`MongoWorkspace.tsx` l.18).

## 3. Design

### 3.1 Statement ranges (`src/lib/sqlStatement.ts`)

```ts
export type StatementRange = { from: number; to: number; text: string }; // doc offsets of trimmed text, trailing ';' excluded
export function statementRanges(full: string): StatementRange[];        // reuses splitStatements' quote/comment scanner
export function statementAt(full: string, selFrom: number, selTo: number, cursor: number): StatementRange;
```
`sqlToExecute` becomes `statementAt(...).text` (behaviour unchanged; existing tests must pass).

### 3.2 Error → diagnostic (`src/lib/sqlErrorPosition.ts`, pure)

```ts
export type SqlErrorLoc = { from: number; to: number; message: string }; // offsets within the statement text
export function locateSqlError(engine: string, message: string, stmt: string): SqlErrorLoc | null;
```
- PostgreSQL: `(at character N)` (1-based **character** index, added by Rust §3.3) → token starting at N-1 (word or single char).
- SQLite: `(at offset N)` (0-based **byte** offset, added by Rust) → convert bytes→UTF-16 index via `TextEncoder` prefix scan, then token.
- MySQL/MariaDB: `near '<snippet>' at line L` → search `snippet` (up to first 20 chars, unescaped `''`) starting at line L of `stmt`; fallback whole line L. `near ''` (end of input) → last token.
- SQL Server: `on line L` (tiberius text) / `Line L` → whole line L.
- Anything else → `null` (banner only, as today).
Workspace maps to doc offsets with the `StatementRange.from` captured at run time and pushes `Diagnostic{from,to,severity:"error",message,source:engine}` via `setDiagnostics` from `@codemirror/lint`.

### 3.3 Rust changes

- `postgres.rs`: helper `fn pg_err(e: tokio_postgres::Error) -> String` — `e.to_string()` plus ` (at character N)` when `e.as_db_error().and_then(|d| d.position())` is `ErrorPosition::Original(N)`. Use in `run_sql`, `run_query`, and the new `check_sql`.
- `Cargo.toml`: `rusqlite = { version = "0.32", features = ["bundled", "modern_sqlite"] }` (bundled SQLite 3.46 supports `sqlite3_error_offset`). `sqlite.rs`: map `rusqlite::Error::SqlInputError{msg, offset, ..}` → `"{msg} (at offset {offset})"` (never echo the SQL). Lockfile does not change (feature flag only) — verify with `cargo metadata`.
- New command `check_sql(sql: String, connection_id: Option<String>) -> Result<Option<SqlCheck>, String>`; `SqlCheck { message: String }` (message carries the same position suffix). `Ok(None)` = parses fine **or** check skipped (session busy, engine unsupported, empty, > 20 000 chars, more than one statement). Never executes:
  - SQLite: `conn.prepare(sql)` then drop (prepare compiles only).
  - PostgreSQL: `client.prepare(sql)` (Parse/Describe; tokio-postgres closes the statement on drop). Takes only `AccessShareLock` while preparing.
  - MySQL/MariaDB: `conn.prep(sql)` then `conn.close(stmt)` (COM_STMT_PREPARE; rejects multi-statements).
  - SQL Server: returns `Ok(None)` — `SET PARSEONLY` would require batching user text with our own statements (injection of `SET PARSEONLY OFF; …` would execute). Error-after-run only.
  - Requires `allow_select` (Read); does not consult other permissions (nothing runs).
  - Session lock: new `SessionState::try_with_target` using `Mutex::try_lock`; if a query is running → `Ok(None)` (never queue behind a long query). Not registered as cancellable.
  - Commands that some servers refuse to prepare (MySQL: `SHOW`, `USE`, DDL on older versions return ER_UNSUPPORTED_PS 1295) → treat code 1295 as `Ok(None)`.
- Register `check_sql` in `lib.rs`; typed wrapper `checkSql` in `src/lib/dbApi.ts`.

### 3.4 Live check (`src/lib/sqlLint.ts`)

`export function liveCheckExtension(opts: { engine: string; enabled: () => boolean; check: (sql: string) => Promise<string | null> }): Extension` built on `linter(source, { delay: 800 })` + `lintGutter()`. Source: `statementAt` at cursor → skip if > 20 000 chars, if it starts with a keyword outside `select|with|insert|update|delete|values|replace|merge` (DDL/`SET`/`BEGIN` are not prepared), or if identical text was checked last (cache by text → result, LRU 50). Run-error diagnostics are merged: a separate `StateField` holds run diagnostics, cleared when the doc changes inside their range (map through changes; drop if touched). Preference `editorLiveCheck: boolean` (default `true`) in `src/lib/preferences.ts` + Preferences dialog switch; also off automatically for `mssql`.

### 3.5 Catalog + autocomplete

`src/lib/sqlCatalog.ts`:
```ts
export type CatalogColumn = { schema: string; table: string; name: string; dataType: string };
export type CatalogFk = { schema: string; table: string; columns: string[]; refSchema: string; refTable: string; refColumns: string[] };
export type SchemaCatalog = { columns: Record<string /* tableRef */, CatalogColumn[]>; fks: CatalogFk[]; loadedAt: number };
export function columnsCatalogSql(engine: string, schema: string): string;  // one query per schema
export function fkCatalogSql(engine: string, schema: string): string;
export function createCatalog(run: (sql: string) => Promise<QueryResult>, engine: string): {
  get(schema: string): SchemaCatalog | undefined;
  load(schema: string): Promise<SchemaCatalog>;   // dedupes in-flight loads
  invalidate(schema?: string): void;
};
```
Uses existing `run_sql` (Read permission; no new Rust). Queries: PG `information_schema.columns` / `table_constraints`+`key_column_usage`+`constraint_column_usage` filtered by `table_schema = '<s>'` (literal via `sqlLiteral`); MySQL `information_schema.COLUMNS` / `KEY_COLUMN_USAGE WHERE REFERENCED_TABLE_NAME IS NOT NULL`; MSSQL `INFORMATION_SCHEMA.COLUMNS` + `sys.foreign_key_columns`; SQLite `SELECT m.name, p.name, p.type FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type IN ('table','view')` and `pragma_foreign_key_list`. Cap 50 000 columns per schema (append `LIMIT`/`TOP`). Load the selected schema after `list_schema`; other schemas on first reference (`schema.` typed, or a qualified table in the statement). Invalidate on schema refresh (`loadSchema`) and after DDL (already detected in `execute`). Replaces `prefetchColumns`.

`src/lib/sqlScope.ts` (tokenizer, not regex): `analyzeScope(stmt: string, cursorInStmt: number): Scope` where `Scope = { tables: { ref: string; alias: string | null }[]; ctes: Record<string, string[] | "*">; subqueries: Record<string /*alias*/, string[]>; clause: "select"|"from"|"join"|"on"|"where"|"other" }`. Handles multiple CTEs, `WITH t(a,b) AS`, nested parens, quoted identifiers (`"…"`, `` `…` ``, `[…]`), comments, `SELECT *` (resolved through the catalog at completion time), `(SELECT …) s` aliases.

`src/lib/sqlCompletions.ts` — completion sources added via `dialect.language.data.of({ autocomplete })` so `sql()` is configured **once** (schema option removed; no more per-keystroke reconfigure):
- `scopeColumnSource(ctx)` — `x.` → columns of alias/table/CTE/subquery `x`; bare identifier in select/where/on → columns of all in-scope tables (boost 1) then tables; table position → tables of loaded schemas (`buildSqlSchemaMap` logic retained for tables/views/routines).
- `joinSource(ctx)` — clause `on` right after `JOIN t [a] ON`: one option per FK linking `t` with any earlier scope table (either direction), label `o.user_id = u.id` (multi-column FKs joined with `AND`), boost 2. Clause `join`: FK-related tables first (boost 1) with detail `FK → users`.
- `functionSource(engine)` — from `src/lib/sqlFunctions.ts`: `Record<"common"|"postgres"|"mysql"|"sqlite"|"mssql", {name: string; sig: string}[]>` (~60–120 each; aggregates, string, date, JSON). Applied as `name(` with info = signature.
- `snippetSource(connectionId)` — builtins (`sel`, `selw`, `ins`, `upd`, `del`, `cte`, `join`, `cnt`) + user snippets from `listSnippets`; `snippetCompletion(body, {label, type:"text", detail:"snippet"})`. `${table}` stays valid CM snippet syntax.
Dialect keywords/types come from `@codemirror/lang-sql` as today (casing preserved).

### 3.6 Split panes

- Preference-free local state: `localStorage["re-dbviewer.resultsPane"] = "bottom" | "right"`, sizes `re-dbviewer.editorH` (exists) and `re-dbviewer.editorW` (new, clamp 240..(container-240)).
- Toolbar IconTip toggle (`PanelBottom` / `PanelRight` icons) in the query toolbar; `View` menu item *Results on the right* (`src/components/AppMenuBar.tsx` + `WorkspaceActions.toggleResultsPane`).
- Layout: wrap editor + result area in a flex container whose direction depends on orientation; `ResizeHandle axis="x"` when right.
- `ResultPinBar` gains `onSideBySide?: () => void`; Workspace renders `<ResultGrid result={pinned.result} />` in a 50 % column beside the current grid with a header "Pinned · <sql one-line>" and a close button. Read-only (no edit props).
- Non-goals: more than two panes, per-tab layouts, detachable windows.

### 3.7 Tab persistence

`src/lib/queryTabsStore.ts` v2:
```ts
export type StoredSqlTab = { id: string; title?: string; sql: string; filePath?: string | null };
export type StoredTabsPayload = { connectionId: string; activeId: string | null; tabs: StoredSqlTab[]; schema?: string; savedAt: number };
```
- Key per connection: `re-dbviewer.query-tabs.v2.<connectionId>`; on load fall back to v1 entry and migrate (delete the v1 entry for that id after the first v2 write).
- Limits unchanged (20 tabs, 200 000 chars/tab) plus 2 000 000 chars total per connection (drop oldest-inactive tab bodies first, keep titles). `saveStoredSqlTabs` returns `"ok" | "quota"`; Workspace shows the warning once per session.
- `deleteStoredSqlTabs(connectionId)` called from Home's delete-connection flow.
- Workspace: new hook `useQueryTabsPersistence({ connectionId, tabsRef, activeRef, sqlRef, schemaRef })` (`src/lib/useQueryTabsPersistence.ts`) returning `schedule()`; `schedule()` is called from the editor update listener on `docChanged`, from tab create/close/rename/file-open, and from `selectSchema`. Debounce 500 ms; immediate flush on `visibilitychange` (hidden), `pagehide`, `beforeunload`, and Workspace unmount. localStorage writes are synchronous, so a crash loses at most the last 500 ms.
- Restore `filePath` (tab label stays the file name; *Save* writes back) and selected schema (only if it still exists in `list_schema`; MySQL issues `USE` as `selectSchema` does today).
- Mongo console tabs keep working (same API, `filePath` unused).
- Not in scope: auto-reopening connections at launch (see §8 question).

## 4. Work breakdown

Wave A (parallel, no Workspace edits):
1. **Statement ranges + error locator** — S. Owns `src/lib/sqlStatement.ts`, `src/lib/sqlErrorPosition.ts`, `src/lib/__tests__/sqlStatement.test.ts`, `src/lib/__tests__/sqlErrorPosition.test.ts`.
2. **Rust check + positions** — S. Owns `src-tauri/src/db/engines/postgres.rs`, `src-tauri/src/db/engines/sqlite.rs`, `src-tauri/src/db/engines/mysql.rs` (prep/close helper only), `src-tauri/src/db/session.rs` (`try_with_target`, `check_sql_on`), `src-tauri/Cargo.toml`, `src-tauri/src/lib.rs` (command + handler line), `src/lib/dbApi.ts` (`checkSql`).
3. **Lint extension** — S. Owns `src/lib/sqlLint.ts`, `src/lib/__tests__/sqlLint.test.ts`, `src/lib/preferences.ts` (`editorLiveCheck`), `src/components/PreferencesDialog.tsx` (switch next to `editorSoftWrap`), `package.json` + `package-lock.json` (add `@codemirror/lint@^6.9.7` and `@codemirror/autocomplete@^6.20.3` as direct deps; no new download). Depends on 1.
4. **Catalog + scope + completions** — M. Owns `src/lib/sqlCatalog.ts`, `src/lib/sqlScope.ts`, `src/lib/sqlCompletions.ts`, `src/lib/sqlFunctions.ts`, `src/lib/sqlSchemaCompletions.ts` (keep `buildSqlSchemaMap`; delete regex helpers once unused), `src/lib/snippets.ts` (builtin trigger words), tests `src/lib/__tests__/sqlScope.test.ts`, `sqlCompletions.test.ts`, `sqlCatalog.test.ts`.
5. **Tab store v2 + hook** — S. Owns `src/lib/queryTabsStore.ts`, `src/lib/useQueryTabsPersistence.ts`, `src/lib/__tests__/queryTabsStore.test.ts`, `src/pages/Home.tsx` (one call on delete).
6. **Pin side-by-side UI** — S. Owns `src/components/ResultPinBar.tsx`, `src/components/__tests__/ResultPinBar.test.tsx`, `src/components/AppMenuBar.tsx` + `src/lib/workspaceActions.tsx` (`toggleResultsPane`), `src/lib/appCommands.ts` (palette entry).

Wave B (single agent, owns `src/pages/Workspace.tsx`):
7. **Workspace wiring** — M. Editor effect (l.778-850): add `liveCheckExtension`, run-diagnostic field, completion sources; delete the per-keystroke reconfigure (l.811-831) and the schema effect's reconfigure (l.875-890 → just refresh catalog refs). Replace `prefetchColumns` with `createCatalog`. `execute()` catch: capture the `StatementRange` used for the run, call `locateSqlError` → `setDiagnostics`. Wire `useQueryTabsPersistence`, restore `filePath`/schema. Results orientation + side-by-side layout around l.4620-4800. Add the noop `toggleResultsPane` to `RedisWorkspace.tsx`/`MongoWorkspace.tsx` action objects (one line each). Depends on 1–6.
8. **E2E + docs** — S. Owns `e2e/editor.spec.ts` (new), `e2e/fixtures/tauriMock.ts` (`check_sql` case; `run_sql` failure flag with message text), `docs/USER_GUIDE.md`. Depends on 7.

## 5. Testing

**Vitest**
- `statementRanges`/`statementAt`: offsets with comments, quotes containing `;`, CRLF, leading whitespace; `sqlToExecute` old cases unchanged.
- `locateSqlError`: PG `syntax error at or near "FORM" (at character 10)` on `SELECT * FORM t` → covers `FORM`; SQLite `near "FORM": syntax error (at offset 9)` with a multibyte char before it; MySQL `… near 'FORM t' at line 2` on a 2-line statement; MSSQL `… on line 3` → line 3 range; unknown → null.
- `sqlScope`: `WITH a AS (SELECT id FROM x), b(c1,c2) AS (SELECT 1,2) SELECT … FROM a JOIN b ON` → ctes a,b; nested parens; `(SELECT name FROM users) s` → `s.name`; quoted aliases; cursor clause detection.
- `sqlCompletions` (use `CompletionContext` on an `EditorState` with the sql language): `u.` → users columns; `JOIN orders o ON ` → `o.user_id = u.id`; function `coalesce` for postgres; snippet `sel` expands with fields.
- `sqlCatalog`: SQL text per engine (snapshot), result → map, in-flight dedupe, invalidate.
- `queryTabsStore`: v1→v2 migration, per-connection keys, total cap, quota → `"quota"`; hook: `schedule()` debounces, `pagehide` flushes (fake timers).
- `sqlLint`: skip DDL, cache hit avoids second `check` call, diagnostics mapped to doc offsets.

**Rust**: unit test for `pg_err` formatting is not possible without a server → integration-style tests in `session.rs` tests for SQLite: `check_sql_on` on `SELECT * FORM t` returns message containing `(at offset 9)`; valid `SELECT 1` → `None`; `DELETE FROM t` on a real temp table → `None` and the row still exists (proves no execution); busy session (hold the lock in another thread) → `None` immediately. Live PG/MySQL checks guarded by env (`REDBV_PG_URL`, `REDBV_MYSQL_URL`, new, skip when unset) in `src-tauri/tests/sql_check_it.rs`: `check_sql("UPDATE events SET type='x'")` → `None` and `SELECT count(*) FROM events WHERE type='x'` = 0.

**E2E (`e2e/editor.spec.ts`)** — mock (template literal rules: double backslashes, no backticks, no `${`): `check_sql` returns `{message:"syntax error at or near \\"FORM\\" (at character 10)"}` when `/\\bFORM\\b/` matches, else null; `run_sql` throws the same text under the same condition.
1. Type `SELECT * FORM users` → within 2 s a `.cm-lintRange-error` exists and `.cm-lint-marker-error` in the gutter; hover shows message.
2. Fix the text → marker disappears.
3. Autocomplete: `SELECT u. FROM users u` with cursor after `u.` + `Ctrl+Space` → option `name`.
4. Persistence: type text, wait 700 ms, `page.reload()`, reopen connection → editor contains the text (proves the typing bug fix).
5. Results right: toggle → result grid bounding box is to the right of the editor; reload keeps orientation.
6. Pin + Side by side → two `result-grid` elements visible.

**Real DB** (`cd ~/Projects/re-dbviewer-seeds && bin/start.sh && bin/seed.sh --size small`; connect `postgresql://postgres:redev@127.0.0.1:5432/app_demo`, `mysql://root:redev@127.0.0.1:3306/app_demo`):
- Type `SELECT * FROM orders o JOIN users u ON ` → suggestion `o.user_id = u.id` (PG `public`/`sales` schemas, MySQL).
- Live check `SELECT nme FROM users` → PG squiggle on `nme` (semantic error from prepare); MySQL marks `nme` (1054 is reported at prepare too).
- No-execution proof: with live check on, type `DELETE FROM events WHERE id = 1`, wait 2 s, then `docker exec redbv-postgres psql -U postgres -d app_demo -c "SELECT count(*) FROM events WHERE id=1"` → still 1; same with `docker exec redbv-mysql mysql -uroot -predev app_demo -e "SELECT count(*) FROM events WHERE id=1"`.
- Busy session: run `SELECT pg_sleep(10)`; edit text meanwhile → no UI freeze, no queued check (watch `pg_stat_activity` shows only the sleep).
- Catalog load time on PG `app_demo` (all schemas) < 300 ms; `wide_samples` (60 columns) completes.
- Kill the app process (`pkill -9 re-dbviewer`) 1 s after typing → text restored on relaunch.

## 6. Docs

`docs/USER_GUIDE.md`: §SQL editor — replace l.172/174 with the new autocomplete description (all tables of the active schema, FK joins, functions, snippets); add *Inline errors & Live check* (engines, what is checked, never executes, SQL Server = after run only, preference); *Results on the right* and *Side by side* pinned compare; §Menu bar l.54 keep the restore sentence and expand (file links + schema restored); §Limits l.415 **delete** the stale "not persisted" line and add "Query-tab restore keeps up to 20 tabs / 200 000 characters each per connection". Preferences list (l.205): *Live syntax check*.

## 7. Acceptance criteria

- [ ] Failed Run on PG/MySQL/MariaDB/SQLite underlines the offending token; MSSQL underlines the line; unknown formats fall back to the banner.
- [ ] Live check never executes SQL (proven by the DELETE test on PG and MySQL), skips DDL, never blocks behind a running query, respects the preference, is off for MSSQL.
- [ ] Column completion works for every table in the active schema without opening it; aliases, multiple CTEs, `SELECT *` CTEs, subquery aliases resolve.
- [ ] `JOIN … ON` offers FK conditions; functions and snippets complete per engine.
- [ ] The editor no longer reconfigures the SQL language on every typing pause.
- [ ] Results can be placed right or bottom, persisted; pinned result shows side by side.
- [ ] Typed text survives reload / kill within 500 ms; file path and schema restored; guide no longer contradicts itself.
- [ ] `npm test`, `npm run test:rust`, `npm run build`, `npm run test:e2e` green.

## 8. Risks, non-goals, deferrals

- **Shared `Workspace.tsx`** with plan 06: this plan edits the editor effect (l.778-890), `execute()` catch block, the persistence effect (l.947-963), and the editor/result layout (l.4620-4800). Plan 06 edits `execute()`'s *try* block, `loadTable`, the data-tab footer and grid props. Rule: task 7 here and plan 06's Workspace task are run **sequentially by one agent at a time** (05 first — smaller diff), never in parallel. `lib.rs` and `tauriMock.ts`: append-only, union on merge.
- PG `prepare` inside an open user transaction: a semantic error aborts the transaction (`current transaction is aborted`). Mitigation: Workspace knows `txActive`; live check is **disabled while a transaction is active** on PG. MySQL/SQLite prepare errors do not abort transactions.
- MySQL `prep` adds to server prepared-statement count; we close immediately; `max_prepared_stmt_count` not at risk.
- Catalog queries on huge schemas (10k+ tables): capped; lazy per schema.
- CodeMirror `linter` runs on every doc change → our source short-circuits by cache and statement-at-cursor.
- Non-goals: semantic type checking, rename-refactor in editor, Monaco, LSP, formatting changes, AI. Deferred: MSSQL live check via a dedicated side connection with `SET PARSEONLY` + statement validation; reopen-last-session.

## 9. Effort & order

Overall **M** (~7–9 dev days). Order: Wave A tasks 1, 2, 4, 5, 6 in parallel (3 after 1) → task 7 (M) → task 8 (S). If time-boxed, ship in this priority: 5 (persistence bug fix, S) → 1+2+3 (lint) → 4 (autocomplete) → 6 + split (P2).

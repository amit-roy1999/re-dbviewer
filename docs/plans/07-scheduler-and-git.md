# Plan 07 — In-app scheduler, Git for saved scripts, CLI entry (assessment)

Status: Planned
Priority: P1 (scheduler), P2 (Git), CLI deferred
Depends on: nothing outside this plan. Shares `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml`, `src/pages/Workspace.tsx`, `src/components/AppMenuBar.tsx`, `src/lib/appCommands.ts`, `e2e/fixtures/tauriMock.ts`, `docs/USER_GUIDE.md` with other plans. Only task T7 (integration) edits those files.

---

## 1. Goal & user-visible behaviour

**(a) Scheduled tasks** (Tools → **Scheduled tasks…**, also in the command palette):

```
┌ Scheduled tasks ───────────────────────────────────────────── [+ New task] ┐
│ ● Nightly dump      app_demo (MySQL)   Daily 02:00    next 02:00  last ✓ 3m │
│ ○ Orders CSV        Prod PG            Mon,Thu 07:30  paused      last ✗    │
│ ● Health query      Local SQLite       Every 15 min   next 10:45  last ✓    │
├──────────────────────────────────────────────────────────────────────────────┤
│ Edit: [Name] [Connection ▾] Kind (Dump | Query | Export)                     │
│  When: (Every N minutes | Daily at HH:MM | Weekly days+HH:MM)                │
│  If missed while the app was closed: (Skip | Run once at start-up)           │
│  Output folder [Browse]  Keep last [10] files                                 │
│  Query/Export: SQL editor (CodeMirror), format CSV | JSON Lines | SQL INSERT  │
│  [ ] Allows writes — "I confirm this runs unattended" (needed for non-SELECT) │
│ [Run now] [Save] [Delete]                       Run history (last 50) ▸      │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Tasks run **only while the app is open**; a banner in the dialog says so.
- Each run opens its **own** short-lived connection (it never uses or blocks the user's open tab), then closes it.
- Finished runs show a toast (`Scheduled "Nightly dump" finished — 12 tables, 3.4 MB`) and are kept in **Run history** (status, start, duration, rows/bytes, output file, sanitized error).
- Permissions and Safe mode apply: a write task on a read-only connection fails with the normal permission error; on a Safe-mode connection writes need the explicit unattended confirmation.
- If the password is in the locked app vault, the run is recorded as **Skipped — vault locked** and a toast asks the user to unlock.
- The old "Backup reminder (hours)" preference and status-bar reminder are removed.

**(b) Git for scripts** (View → **Scripts (Git)**, side panel):

```
Scripts  ~/work/sql  ⎇ main ↑1 ↓0          [Folder…] [Refresh] [Pull] [Push]
  M  reports/daily.sql        [Stage] [Diff]
  ?? new_fix.sql              [Stage] [Diff]
 Staged:  A  migrations/004.sql  [Unstage]
 [Commit message....................] [Commit]
 ── diff viewer (unified, +/- coloured, monospace) ──
```
- Click a file → opens it in a query tab (existing Open SQL flow, so **Save** writes back).
- Uses the user's installed `git`; identity, credentials, signing and hooks all come from the user's own git config. The app never asks for or stores git credentials.
- Not a repo → **Initialize repository** button (`git init`).

**(c) CLI** — `re-dbviewer --run-task <id>` is **out of scope for this version** (see §8). The runner is written so it can be added later.

## 2. Current state (verified)

- `src/lib/backupSchedule.ts:1-37` is a localStorage reminder (`re-dbviewer.backup-schedule.v1`) with `loadSchedules/saveSchedules/dueSchedules/markRan`. Its test is in `src/lib/__tests__/backupSchedule.test.ts`.
- `src/pages/Workspace.tsx:131-135` imports it. `Workspace.tsx:988-1013` is the effect that writes a schedule from `prefs.backupIntervalHours` and puts `"Backup reminder: File → Dump…"` in the status bar.
- `src/lib/preferences.ts:15,31` defines `backupIntervalHours`. `src/components/PreferencesDialog.tsx:173-190` is the "Backup reminder (hours, 0=off)" input.
- Dumps are driven from the frontend: `src/components/DumpTablesDialog.tsx` calls `exportTableSql` (`src/lib/dbApi.ts`), which maps to Rust `export_table_sql` (`lib.rs:471`) → `SessionState::export_table_sql_on` (`db/session.rs:311`).
- The Export data formatting lives in TS (`src/lib/exportData.ts`, 10 formats incl. xlsx). Rust already has `rows_to_csv`, `rows_to_inserts` and `EXPORT_ROW_CAP = 500_000` (`db/transfer.rs:5-56`), but `transfer` is a private module (`db/mod.rs:9`).
- `SessionState` (`db/session.rs:64-78`) is a plain struct with `new()`. It holds many sessions keyed by connection id. `open()` (`:81`) handles the SSH tunnel. `run_sql_on` (`:238`) runs `assert_sql_allowed` and registers a cancel token. `cancel_query_on` (`:251`) works from another thread.
- Engine calls use `tauri::async_runtime::block_on` (`session.rs` ~`:1081`). That **panics if it is called from inside a tokio worker**, so the scheduler must run jobs on plain `std::thread`s, not tokio tasks.
- `hydrate()` (`lib.rs:23`) fills the password from the keyring or vault. It is private to the crate root, but child modules can call it once it is `pub(crate)`. `AppState.store` (`lib.rs:17-20`) is a `Mutex<AppStore>`.
- `permissions::classify_sql` / `SqlKind` (`db/permissions.rs:37-78`) are `pub`, but `mod permissions` is private (`db/mod.rs:5`). Only `assert_op_allowed, OpKind, Permissions` are re-exported (`db/mod.rs:17`).
- Git today: one palette command, `file.git-add-sql` (`src/lib/appCommands.ts:413-418`), which copies `git add "<path>"` (`Workspace.tsx:3527-3534`). `docs/FEATURE_GAP_ROADMAP.md` marks P2.6 Backup scheduler and P2.8 Git as `done`. They are stubs and get re-opened.
- Capabilities: `src-tauri/capabilities/default.json` has only core/opener/dialog. No notification plugin.
- `tauri.conf.json:5` sets the identifier `com.amit.re-dbviewer` (app data dir).

## 3. Design

### 3.1 Scheduler: Rust module layout

```
src-tauri/src/scheduler/
  mod.rs       // Scheduler struct, ticker thread, #[tauri::command]s
  schedule.rs  // pure: Schedule enum, next_run(), missed-run decision (unit-tested)
  store.rs     // rusqlite on <app_data>/scheduler.sqlite (own file: no lock contention with app.sqlite)
  runner.rs    // run_job(job, conn: SavedConnection, cancel: &RunCancel) -> RunRecord (no AppHandle)
```

New dependency: `chrono = { version = "0.4", default-features = false, features = ["clock", "std", "serde"] }`. It is already in `Cargo.lock` (0.4.45) through tiberius, so it costs no new crate, and it gives local-time Daily/Weekly. **No cron crate**: three schedule shapes cover the requested UX.

```rust
// schedule.rs
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Schedule {
    Interval { minutes: u32 },                    // 1..=10080
    Daily { at: String },                         // "HH:MM" local
    Weekly { days: Vec<u8>, at: String },         // 0=Mon..6=Sun, non-empty
}
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum MissedPolicy { Skip, RunOnce }
pub fn validate(s: &Schedule) -> Result<(), String>;
/// Next fire strictly after `after` (local tz). Interval anchors on `after`.
pub fn next_run(s: &Schedule, after: DateTime<Local>) -> DateTime<Local>;
/// On start-up / wake: given stored next_run_at < now, decide.
pub fn on_missed(policy: MissedPolicy) -> MissedAction; // RunNow | SkipTo(next)
```
DST edge: if `HH:MM` does not exist that day, use `Local.from_local_datetime(..).earliest()`, falling back to +1h. Unit tests cover the spring-forward and fall-back days.

```rust
// mod.rs — job model (serde camelCase, mirrored in TS)
pub struct Job {
    pub id: String, pub name: String, pub connection_id: String,
    pub enabled: bool, pub schedule: Schedule, pub missed: MissedPolicy,
    pub kind: JobKind,
    pub output_dir: Option<String>,   // required for Dump/Export, absolute, must exist
    pub keep_last: u32,               // 0 = keep all; default 10
    pub next_run_at: Option<i64>,     // unix ms, computed server-side
    pub last_status: Option<RunStatus>,
}
#[serde(tag = "type", rename_all = "camelCase")]
pub enum JobKind {
    Dump { tables: Option<Vec<String>>, with_data: bool },          // None = all tables
    Query { sql: String, allow_writes: bool, confirmed_hash: Option<String> },
    Export { sql: String, format: ExportFormat },                   // read-only
}
pub enum ExportFormat { Csv, Jsonl, SqlInserts }
pub enum RunStatus { Ok, Error, Skipped, Cancelled }
pub struct RunRecord { pub id: i64, pub job_id: String, pub started_at: i64, pub finished_at: i64,
    pub status: RunStatus, pub message: String, pub output_path: Option<String>,
    pub rows: Option<u64>, pub bytes: Option<u64>, pub trigger: String /* "schedule"|"manual"|"missed" */ }
```

`store.rs` tables: `jobs(id TEXT PK, json TEXT NOT NULL)`, `runs(id INTEGER PK, job_id, started_at, finished_at, status, message, output_path, rows, bytes, trigger)`. Prune to the last 200 runs per job on insert. Deleting a job cascades its runs. Output files are **not** deleted when a job is deleted.

**Ticker.** `Scheduler::start(app: AppHandle)` is called from `setup` in `lib.rs`. It spawns one `std::thread` that loops `sleep(min(30s, until next due))` and is woken early by a `Condvar` when jobs change. On first tick it applies `MissedPolicy` to every enabled job with `next_run_at < now`. A due job is handed to `std::thread::spawn(run_one)`. **Per-job lock**: a `HashSet<job_id>` of running jobs, so a job never overlaps itself; a due tick while it runs is recorded as `Skipped: previous run still in progress`. A global cap of 2 concurrent runs keeps it low-resource; extra due jobs wait for the next tick.

**runner.rs: `run_job`**
1. Load the `SavedConnection` from `AppState.store` and `hydrate()` it. If `password_in_vault && password empty` → `Skipped`, message `"vault locked — unlock to run scheduled tasks"`.
2. `let sess = SessionState::new(); sess.open(conn)?`. This reuses tunnel, TLS and engine code with **zero changes to session.rs**. Register `sess` in `Scheduler.running: HashMap<job_id, Arc<SessionState>>` for cancel. Drop it at the end: the connection and tunnel close.
3. Kind handling:
   - **Dump**: SQL engines only (`sqlite/postgres/mysql/mariadb/mssql`; others → `Error "dump is SQL-only"`). Tables: `list_schema_on(Some(id))` flattened (`kind == "table"`), filtered to `tables` if given. Each table runs `export_table_sql_on(Some(id), t, true, with_data, &[], None)` and the output is streamed to `<output_dir>/<slug(name)>-<YYYYMMDD-HHMMSS>.sql.part`. On success the file is renamed to `.sql`; a failure deletes the `.part` file. A header comment is written: `-- re-dbviewer scheduled dump: <job name>, <ISO time>, engine` (no host or user).
   - **Query**: `classify_sql(sql)`. If not `Select` and `!allow_writes` → Error. If writes are allowed: `confirmed_hash` must equal `sha256_hex(sql)`, else Error `"SQL changed since writes were confirmed"`. Hash with the `sha2` crate already in the lock (0.10) as a direct dep; size ~0. If the connection is `safe_mode`, writes additionally require `allow_writes && confirmed`. That is the unattended equivalent of the Safe-mode confirm. Execution: one statement → `run_sql_on` (permission check is inside). Multiple statements are only allowed when `allow_writes`, via `run_sql_script_on`. A read result is summarised as `N rows` and **not** written to disk (use Export for files).
   - **Export**: `classify_sql == Select` is required, then `run_sql_on`. If `rows > EXPORT_ROW_CAP` → Error `"result exceeds 500000 rows; add LIMIT"`. Formats: Csv → `transfer::rows_to_csv`, SqlInserts → `rows_to_inserts("export", …, mysql_style)`, Jsonl → one `serde_json` object per row. Same `.part` → rename logic. The richer TS-only formats (xlsx, html, xml, markdown) are **not** offered for scheduled exports; the UI says so.
4. **Retention** (`keep_last > 0`): from `runs` with `job_id` and a non-null `output_path`, ordered newest first, delete files beyond `keep_last`, but only paths that are inside `output_dir` and start with the job's slug. Never glob or delete files the job did not create.
5. Messages are sanitized: `diagnostics::sanitize` (`diagnostics.rs`, already strips `password=`/`host=`/`user=`/IPv4) is applied to every error before it is stored, emitted or logged. Make `sanitize` `pub(crate)` if it is not already.
6. Emit the Tauri event `scheduler://run` with the `RunRecord` payload (`app.emit`). The frontend shows a toast through the existing `notify.ts` helpers.

**Tauri commands** (all sync, `Result<_, String>`):

| Command | Args (camelCase from TS) | Returns |
|---|---|---|
| `scheduler_list_jobs` | — | `Job[]` |
| `scheduler_save_job` | `job: Job` (id "" = new) | `Job` (with id, nextRunAt) |
| `scheduler_delete_job` | `id: String` | `()` |
| `scheduler_set_enabled` | `id, enabled: bool` | `Job` |
| `scheduler_run_now` | `id` | `()` (async; result via event) |
| `scheduler_cancel` | `id` | `String` (cancel_query_on message) |
| `scheduler_list_runs` | `jobId: Option<String>, limit: Option<u32>` (≤500) | `RunRecord[]` |
| `scheduler_confirm_writes` | `id` | `Job` (sets `confirmed_hash = sha256(sql)`) |

Validation in `scheduler_save_job`:
- name 1–80 chars.
- `connection_id` exists.
- `validate(schedule)`.
- `output_dir`: absolute path, an existing directory, not a symlink to `/`. Required for Dump/Export.
- `keep_last ≤ 1000`.
- SQL ≤ 1 MB.
- `allow_writes` toggled on from the UI never auto-confirms. Any SQL edit clears `confirmed_hash`.

### 3.2 Scheduler: frontend

- `src/lib/schedulerApi.ts`: TS types mirroring §3.1 (`ScheduledJob`, `JobKind`, `Schedule`, `RunRecord`, `RunStatus`), typed `invoke` wrappers (pattern of `mongoApi.ts`), and `onSchedulerRun(cb): Promise<UnlistenFn>` using `listen` from `@tauri-apps/api/event`.
- `src/lib/scheduleText.ts`: pure `describeSchedule(s): string` ("Every 15 min", "Daily 02:00", "Mon, Thu 07:30") and `formatRelative(ms, now)`.
- `src/components/SchedulerDialog.tsx`: props `{ open: boolean; onClose(): void; connections: SavedConnection[]; defaultConnectionId?: string }`.
  - Two-pane layout from `src/components/ui` (Dialog, Button, Input, Label, NativeSelect, Badge, Progress for the indeterminate bar while running).
  - The SQL field reuses the existing CodeMirror editor component used by Query Notebook. The dialog itself owns no global state.
  - Test ids: `scheduler-dialog`, `sched-job-row-<id>`, `sched-new`, `sched-save`, `sched-run-now`, `sched-kind`, `sched-allow-writes`, `sched-confirm-writes`, `sched-history`.
- App-level toast listener: mounted once in `src/App.tsx`, not per workspace, so toasts appear on Home too. That is one `useEffect` that subscribes with `onSchedulerRun` and calls `notify`.

### 3.3 Git for scripts

Rust `src-tauri/src/git.rs`:

```rust
fn git(folder: &Path, args: &[&str], stdin: Option<&str>, timeout: Duration) -> Result<String, String>
```
- `Command::new("git")` with `.arg("-C").arg(folder)`, `-c core.quotepath=off`, `-c color.ui=never`, then `args`.
- **No shell, ever.**
- env `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, `GIT_PAGER=cat`, `LC_ALL=C`. `stdin` is null unless given.
- Timeout via `wait-timeout`-style polling: `try_wait` loop, kill on expiry; 15 s local, 60 s pull/push.
- Output is capped at 2 MB.
- Errors return git's stderr (trimmed to 2 KB, passed through `sanitize`). `git` missing → `"git not found on PATH"`.

Path safety:
- `folder` is canonicalized and must be an existing directory.
- Each `path` arg must be relative, must not start with `-`, must not contain `..` after normalisation, and must have a `.sql` extension (stage/unstage/diff).
- Paths always go after a literal `--`.
- The commit message is passed with `-F -` on stdin (no length or quoting issues). Max 10 KB; must be non-empty after trim.

Commands:

| Command | Args | Returns |
|---|---|---|
| `git_status` | `folder` | `GitStatus { isRepo, branch: Option<String>, upstream: Option<String>, ahead: u32, behind: u32, files: GitFile[] }` |
| `git_list_sql` | `folder` | `String[]` relative paths (repo: `ls-files -co --exclude-standard -- *.sql`; else `read_dir` recursion depth ≤ 4, cap 2000) |
| `git_diff` | `folder, path, staged: bool` | `String` unified diff (`diff --no-ext-diff [--cached] -- path`; untracked → `diff --no-index -- /dev/null path`, exit 1 = ok) |
| `git_stage` / `git_unstage` | `folder, paths: String[]` | `()` (`add --` / `restore --staged --`) |
| `git_commit` | `folder, message` | `String` (short sha via `rev-parse --short HEAD`) |
| `git_init` | `folder` | `()` |
| `git_pull` | `folder` | `String` (`pull --ff-only`) |
| `git_push` | `folder` | `String` (`push`; no `--force`, no remote/branch args) |

`GitFile { path: String, index: char, worktree: char }` parsed from `status --porcelain=v2 --branch -z`. Header lines `# branch.head`, `# branch.upstream`, `# branch.ab +A -B`; entries `1`, `2` (rename: take the new path), `?` untracked. Only `.sql` files are shown; a count of other changed files is shown as "N non-SQL changes".

Frontend:
- `src/lib/gitApi.ts`: wrappers + `parse`-free types.
- `src/components/GitScriptsPanel.tsx`: props `{ folder: string | null; onPickFolder(): void; onOpenFile(absPath: string): void }`.
  - The folder is stored in preferences as `scriptsFolder` (`src/lib/preferences.ts`).
  - Diff lines are coloured with tokens (`text-emerald-…`/`text-destructive` per tailwind-v4-tokens skill).
  - Test ids: `git-panel`, `git-file-<path>`, `git-stage-<path>`, `git-commit-msg`, `git-commit`, `git-diff`, `git-init`.
- The palette command `file.git-add-sql` is replaced by `view.git-scripts` ("Git: Scripts panel"). `copyGitAddForSql` is removed.

## 4. Work breakdown (parallel agents own disjoint files)

| # | Task | Owns (exclusive) | Depends | Size |
|---|---|---|---|---|
| T1 | Schedule maths + store | `src-tauri/src/scheduler/schedule.rs`, `src-tauri/src/scheduler/store.rs` | — | S |
| T2 | Runner + scheduler thread + commands | `src-tauri/src/scheduler/mod.rs`, `src-tauri/src/scheduler/runner.rs` | T1 (types) | M |
| T3 | Git backend | `src-tauri/src/git.rs` | — | S |
| T4 | Scheduler UI | `src/lib/schedulerApi.ts`, `src/lib/scheduleText.ts`, `src/components/SchedulerDialog.tsx`, `src/lib/__tests__/scheduleText.test.ts`, `src/components/__tests__/SchedulerDialog.test.tsx` | contract §3.1 only | M |
| T5 | Git UI | `src/lib/gitApi.ts`, `src/components/GitScriptsPanel.tsx`, `src/components/__tests__/GitScriptsPanel.test.tsx` | contract §3.3 only | S |
| T6 | Mock + e2e | `e2e/fixtures/tauriMock.ts` (add `scheduler_*`, `git_*` cases + in-memory `store.jobs/runs/git`), `e2e/scheduler.spec.ts`, `e2e/git-scripts.spec.ts` | T4, T5 test ids | S |
| T7 | Integration (serial, lead or one agent) | `src-tauri/src/lib.rs` (`mod scheduler; mod git;`, `pub(crate) fn hydrate`, `Scheduler::start` in setup, `app.manage(Scheduler)`, 16 handlers), `src-tauri/Cargo.toml` (chrono, sha2), `src-tauri/src/db/mod.rs` (re-export `classify_sql, SqlKind` and `transfer::{rows_to_csv, rows_to_inserts, EXPORT_ROW_CAP}`), `src-tauri/src/diagnostics.rs` (`pub(crate) sanitize`), `src/App.tsx` (run toast listener), `src/components/AppMenuBar.tsx`, `src/lib/appCommands.ts`, `src/pages/Workspace.tsx` (remove lines 131-135 import + 988-1013 effect + `copyGitAddForSql`; mount dialog/panel), `src/lib/preferences.ts` (drop `backupIntervalHours`, add `scriptsFolder`), `src/components/PreferencesDialog.tsx` (drop reminder input), delete `src/lib/backupSchedule.ts` + `src/lib/__tests__/backupSchedule.test.ts`, docs | T1–T6 | S |

T1, T3, T4 and T5 start immediately. T2 starts after T1's types compile. Agents T2/T3 must not touch `lib.rs`; they export `pub fn commands list` in a doc comment for T7 to paste.

## 5. Testing

**Rust unit** (`#[cfg(test)]` in each file):
- `schedule.rs`:
  - interval next-run.
  - daily before/after today's time.
  - weekly wrap to next week.
  - empty `days` rejected.
  - `"25:00"` rejected.
  - DST spring-forward and fall-back (use `chrono::FixedOffset` helpers, or test the pure function with a naive date + tz offset fn injected).
  - missed policy.
- `store.rs`: round-trip a job; pruning keeps 200; delete cascades runs. Use `tempfile`-free `std::env::temp_dir()/uuid`.
- `runner.rs`, against **SQLite** temp DBs (no network):
  - dump writes a file with `CREATE TABLE` and the `.part` is gone.
  - export CSV/JSONL/INSERT content.
  - query with `UPDATE` and `allow_writes=false` → Error.
  - with `allow_writes` but stale hash → Error.
  - read-only permissions + `allow_writes` + valid hash → permission error from `assert_sql_allowed`.
  - retention deletes only own files (create a foreign file in the dir and assert it survives).
  - vault-locked path → Skipped. Build a `SavedConnection` with `password_in_vault: true` and an empty password; `run_job` takes the hydrated connection as a parameter so this is testable without AppHandle.
- `git.rs`, with a temp dir and real `git` (skip with `eprintln!` if `git --version` fails):
  - init → status not-repo/repo.
  - create `a.sql` → `??`.
  - stage → index `A`.
  - commit via stdin message containing quotes/newlines/`$(rm -rf ~)` → stored verbatim (`git log -1 --format=%B`).
  - reject paths `../x.sql`, `-rf.sql`, `/abs.sql`, `x.txt`.
  - diff of untracked file.
  - Set `GIT_AUTHOR_NAME/EMAIL` and `GIT_COMMITTER_*` env in the test process only.

**TS unit / component (vitest)**:
- `scheduleText.test.ts`.
- `SchedulerDialog.test.tsx`: mock `invoke`; create a Daily task → `scheduler_save_job` payload shape. Allow-writes checkbox shows the confirm button. Format list excludes xlsx.
- `GitScriptsPanel.test.tsx`: renders status from a mocked `git_status`; Commit is disabled with an empty message.

**e2e** (`tauriMock.ts`):
- Add `store.jobs = []`, `store.runs = []`, `store.git = { isRepo: true, branch: "main", files: [{ path: "q.sql", index: ".", worktree: "M" }] }`.
- `scheduler_run_now` pushes an ok run and returns null. The event emit is not mockable simply, so the spec checks the history list after reopening, via `scheduler_list_runs`.
- **Template-literal rules**: double every backslash (`\\n`), no backticks, no `${` in mock code or comments.
- `scheduler.spec.ts`: open Tools → Scheduled tasks; create a Dump task (Daily 02:00); row shows "Daily 02:00"; Run now → history shows ✓; delete.
- `git-scripts.spec.ts`: open the panel; stage `q.sql` → `lastInvokes` contains `git_stage` with `paths:["q.sql"]`; type a message → Commit invokes `git_commit`.

**Real DB verification** (seed DBs up: `cd ~/Projects/re-dbviewer-seeds && bin/start.sh && bin/seed.sh`):
- Add an ignored Rust test `scheduler::runner::tests::mysql_dump_live` gated on `REDBV_MYSQL_URL`, the way `mysql_export_import_smoke` is gated in `session.rs`. Run it:
  `REDBV_MYSQL_URL=mysql://root:redev@127.0.0.1:3306/app_demo cargo test --manifest-path src-tauri/Cargo.toml mysql_dump_live -- --ignored`
  Then check the dump restores:
  `docker exec -i redbv-mysql mysql -uroot -predev -e 'CREATE DATABASE IF NOT EXISTS restore_chk' && docker exec -i redbv-mysql mysql -uroot -predev restore_chk < /tmp/redbv-sched/*.sql`
- Postgres export: same pattern with `REDBV_PG_URL=postgresql://postgres:redev@127.0.0.1:5432/app_demo` and `SELECT * FROM public.users LIMIT 100` → CSV line count 101.
- Manual (owner): in `npm run tauri dev`, create an "Every 1 min" export task, wait for 2 runs and the toast; close the app for 3 minutes and reopen with policy RunOnce → exactly one `missed` run; lock the vault → Skipped.

**Cannot verify locally:** Windows/macOS `git` PATH differences. The owner should run the Git panel once on each OS from the release artefacts.

## 6. Docs to update

- `docs/USER_GUIDE.md`:
  - new `## Scheduled tasks` section: kinds, schedule shapes, missed policy, retention, "only while the app is open", vault/permissions/Safe-mode behaviour, formats limit.
  - new `## Git for scripts` section: needs `git` on PATH, uses your git config/credentials, what is supported.
  - remove "backup reminder hours" (lines ~58, 375) and the "Git: copy add" mention.
  - Limits list: no headless/CLI runs.
- `docs/FEATURE_GAP_ROADMAP.md`: P2.6 and P2.8 notes → "real scheduler / git panel (v0.2.0)".
- `docs/RELEASE_NOTES_v0.2.0.md`: entry, plus "backup reminder preference removed".

## 7. Acceptance criteria

- [ ] Interval, Daily and Weekly tasks fire within 30 s of the due time while the app is open; no overlap of the same job.
- [ ] Missed runs follow Skip / RunOnce exactly once after start-up.
- [ ] Dump, Query and Export run on their own connection; the user's open tab is never blocked.
- [ ] Write SQL is refused unless writes are allowed **and** confirmed for the exact SQL; connection permissions still apply.
- [ ] Vault locked → Skipped run + toast; no plaintext password is persisted anywhere new.
- [ ] Retention deletes only files the job wrote.
- [ ] History shows the last runs with sanitized messages (no host/user/password).
- [ ] Backup-reminder preference, effect and `backupSchedule.ts` are gone; `npm run build` passes.
- [ ] Git panel: status/branch/ahead-behind, diff, stage/unstage, commit, init, pull --ff-only, push; no shell; paths are validated.
- [ ] New commands are registered in `generate_handler!` with typed wrappers in `src/lib/schedulerApi.ts` / `gitApi.ts`.
- [ ] vitest, cargo test and playwright are green; USER_GUIDE is updated.

## 8. Risks, non-goals, deferrals

- **App must be open.** No OS service or cron. This is stated in the UI and the guide.
- **CLI `--run-task` (deferred).** It is feasible: `main.rs` can check `std::env::args()` before `run()`, open `AppStore` at the `com.amit.re-dbviewer` data dir, and call `runner::run_job`, which is already AppHandle-free. The blockers for doing it now:
  1. `windows_subsystem = "windows"` gives no console output without `AttachConsole`.
  2. Under cron/systemd the Linux keyring (Secret Service over D-Bus) is usually unreachable and the vault needs an interactive master password, so most password connections would fail.
  3. Two processes writing `scheduler.sqlite` need locking.

  Revisit with an env-var or file-based secret story.
- Scheduled **exports are CSV/JSONL/INSERT only**. Matching the TS Export data pipeline (xlsx/html/xml) would need porting it to Rust or a hidden webview. Deferred.
- Exports load the whole result in memory up to 500k rows. Streaming is deferred.
- MongoDB/Redis scheduled jobs are deferred (dump is SQL-only). A Mongo export job could reuse `mongo_export` later.
- **OS notifications** (`tauri-plugin-notification`) are not added. In-app toast only (see decisions).
- Git: no merge-conflict UI, branch switching, stash, blame or credential prompts. `GIT_TERMINAL_PROMPT=0` means push/pull fail fast if credentials are not cached; the guide tells users to configure a credential helper or SSH key.
- Laptop sleep: the ticker re-evaluates against the wall clock each tick, so a wake handles missed runs like start-up.

## 9. Effort & order

Scheduler **M** (~6–8 days), Git **S** (~2 days), CLI **0** (deferred). Order: T1 ∥ T3 ∥ T4 ∥ T5 → T2 → T6 → T7 → real-DB + manual checks → docs.

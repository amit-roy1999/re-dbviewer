# Implementation progress log

Legend: Planned · In progress · Done · Blocked · Deferred. Verification = tsc, vitest, cargo test, playwright, real-DB checks (see each plan §5). Update this file in the same commit as the work.

| Plan | Status | Started | Finished | Commits | Verification |
|------|--------|---------|----------|---------|--------------|
| 01 Query parameters | **Done** | 2026-11-27 | 2026-11-27 | caadb50, e84fbe2 | tsc clean · vitest 363 · build · e2e 100/100 (5 new) |
| 02 Grid power features | **Done** | 2026-11-27 | 2026-11-27 | 61cf34f, 7b362f5, e354cd3 | tsc clean · vitest 425 · build · e2e 106/106 (6 new) · cargo 78 + live postgres_it (numeric/date/uuid/bytea verified on seeded PG) |
| 03 Import wizard | **Done** | 2026-11-27 | 2026-11-27 | 62044db, 44597ed, 3826e1e | tsc clean · vitest 503 · build · cargo 81 (no warnings) · e2e 112/112 (6 new) · real MySQL+PG: insert / skip / upsert SQL with quotes, `;`, newline, backslash, CJK, NULL verified in temp tables |
| 05 Editor intelligence | **Done** | 2026-11-27 | 2026-11-28 | 4a983ff, 687c45a, d54abb0 | tsc clean · vitest 582 · build · cargo 84 + live PG/MySQL `check_sql` tests · e2e 118/118 (6 new) |
| 06 Grid virtualization & streaming | Planned | | | | |
| 04 Redis depth | Planned | | | | |
| 09 SQL Server & Postgres depth | Planned | | | | |
| 08 Connectivity & security | Planned | | | | |
| 07 Scheduler & Git | Planned | | | | |
| 10 AI assistant | Planned | | | | |
| 12 Mongo extras | Planned | | | | |
| 11 New engines | Planned | | | | |
| 13 Plugin API | Deferred (decision doc) | | | | |

## Log
- 2026-11-27 — 13 plans written by Opus agents into `docs/plans/` (01–13); index + this log added. Next: implement plan 01 with Sonnet agents.
- 2026-11-27 — Plan 01 implemented by Sonnet agents in 3 steps (lib+mssql literal / dialog+preference / Workspace wiring+e2e+docs). Lead fixed two defects found by tests via the verification pass: postgres dollar-quote branch swallowed `${name}` (one-line scanner fix) and four wrong test expectations (`a:x` is correctly not a parameter). Not covered by e2e (skipped by the agent, covered by unit tests): remembered-value prefill, script, Explain and Export call sites — follow-up if regressions appear.
- 2026-11-27 — Plan 02 implemented by Sonnet agents (lib / hex detection / PG+MSSQL fidelity → panels / blob hex + live PG integration test → ResultGrid integration → e2e+docs). Verification findings fixed by Sonnet agents: `.at()` TS target error in a test, and a spec asserting text on input values. Skipped / follow-ups: numeric-aggregate e2e (needs a mock `SELECT 12.5 …` branch), Record edit→UPDATE e2e, Value-panel edit e2e, read-only query-result e2e; SQL Server value fidelity compiled but not exercised (no SQL Server dev DB); `datetimeoffset` is normalised to UTC.
- 2026-11-27 — Plan 03 implemented by Sonnet agents (read_bytes_file + permission-classifier fixes / importParse / importPlan → wizard dialog → Workspace wiring + backend removal + e2e + docs). Defects found by verification and fixed by Sonnet agents: `\b` after `tinyint(1)` regex (boolean columns not recognised), `.at()` TS target errors in tests, test expecting one element for a message shown twice, spec regex for the schema-qualified table name, unused Rust imports. Security/behaviour fixes shipped: `;` inside string literals no longer rejected as multiple statements (quote-aware classifier), upsert needs UPDATE, MERGE needs INSERT+UPDATE. Not done / follow-ups: SheetJS 0.18.5 → 0.20.x upgrade (owner default: yes, separate step); command-palette/File-menu entry for "Import data…"; Excel date cells arrive as SheetJS-formatted text; e2e cannot assert ROLLBACK on failure (mock fails BEGIN too).
- 2026-11-28 — Plan 05 implemented by Sonnet agents in two waves (lib + Rust check_sql + catalog/completions + tab store; lint extension + pin controls + live-DB test) then Workspace wiring, then e2e + docs. Usage limit interrupted one agent; it was resumed and finished. **Live-DB verification caught a real bug** the unit tests missed: PostgreSQL server errors surfaced as just `db error (at character N)` (the server message was dropped) — fixed in `pg_err` (now `syntax error at or near "FORM" (at character 10)`), which also improves every PG run error. Dev DB containers had stopped after a restart (`bin/start.sh` in re-dbviewer-seeds restarts them; data persists). Follow-ups: live check for SQL Server is intentionally off (error-after-run only); the e2e autocomplete test proves the popup, not the catalog; the `enabled` closure captures `allowSelect` at editor mount; `sqlSchemaCompletions.ts` helpers now unused except `columnsFromDetails` (remove later).

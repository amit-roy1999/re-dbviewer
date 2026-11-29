# Implementation plans (competitive gap closure)

Written 2026-11-27 from a competitive review (DBeaver, DataGrip, TablePlus, Beekeeper Studio, Navicat, DbGate, pgAdmin, Compass, RedisInsight). Each plan is implementable by parallel Sonnet agents on disjoint file sets and is verified by a lead (tsc, vitest, cargo test, playwright, real seeded databases). Progress is tracked in [PROGRESS.md](PROGRESS.md).

| # | Plan | Priority | Effort |
|---|------|----------|--------|
| 01 | [Query parameters](01-query-parameters.md) | P1 | S |
| 02 | [Grid power features](02-grid-power-features.md) (record view, range selection + aggregates, value panel) | P1 | M |
| 03 | [Import wizard](03-import-wizard.md) (CSV/TSV/JSON/Excel, mapping, upsert, progress) | P1 | M |
| 04 | [Redis depth](04-redis-depth.md) (type editors, key tree, slowlog, profiler, memory) | P1 | M |
| 05 | [Editor intelligence](05-editor-intelligence.md) (lint, autocomplete, split panes, tab persistence fix) | P1/P2 | M |
| 06 | [Grid virtualization & streaming](06-grid-virtualization-streaming.md) | P1 | M |
| 07 | [Scheduler & Git](07-scheduler-and-git.md) | P1/P2 | M |
| 08 | [Connectivity & security](08-connectivity-and-security.md) (SSH, mTLS, cloud IAM; 2 security fixes) | P1/P2 | M |
| 09 | [SQL Server & PostgreSQL depth](09-sqlserver-and-postgres-depth.md) (incl. permission-classifier fix) | P1 | M |
| 10 | [AI assistant](10-ai-assistant.md) (opt-in, BYO key / Ollama) — **Dropped (replaced by 14)** | — | — |
| 11 | [New engines: DuckDB, ClickHouse](11-new-engines-duckdb-clickhouse.md) | P2 | L |
| 12 | [Mongo extras](12-mongo-extras.md) (GridFS, change streams) | P2 | M |
| 13 | [Plugin API](13-plugin-api.md) (decision doc) — **Dropped (replaced by 14)** | — | — |
| 14 | [MCP server](14-mcp-server.md) (read-only AI access for Claude / Cursor; per-connection opt-in, 300-row hard cap, no write tools) | P1 | M–L |
| 15 | [Visual Query Builder v2](15-visual-query-builder-v2.md) (FK + custom/polymorphic relations, has / doesn't have / count with EXISTS·JOIN·IN·derived strategies, saved queries per connection) — **Planned** | P1 | L |

## Implementation order (one plan at a time, Sonnet agents, lead verifies and logs)
`01 → 02 → 03 → 05 → 06 → 04 → 09 → 08 → 07 → 12 → 11 → 14 → 15`; plans 10 and 13 dropped (replaced by 14).
Rules driving the order: plans that edit `Workspace.tsx`/`ResultGrid.tsx` never run in parallel (02 before 06; 05 task 7 before 06 task 5; 01 before 03); 08 lands before 11 (`db/session.rs`); security fixes in 08/09 are small and may be pulled forward.

## Defaults adopted for the open decisions (owner may override)
- 01: syntaxes `:name` and `${name}` only; history stores the SQL that actually ran.
- 02: clicking a data cell selects the cell, the `#` column selects rows.
- 03: remove the old `import_table_csv` flow after the wizard ships; upgrade SheetJS to 0.20.x before shipping xlsx import.
- 04: Redis adds count as Update permission; Profiler needs DDL permission.
- 05: live syntax check on (off for SQL Server and for Postgres inside an open transaction); do not auto-reopen last session's connections.
- 06: default query row limit 100,000; streamed results off until benchmarks pass.
- 07: in-app toasts only (no OS notifications); scheduled exports CSV / JSON Lines / SQL INSERT; headless CLI deferred.
- 08: cloud auth via the `aws` / `az` / `gcloud` CLIs; MySQL client certs `.p12` only; connection export omits passwords.
- 09: SQL Server admin read-only this round; side-effect functions in SELECT need DDL permission.
- 10: dropped (replaced by 14).
- 11: DuckDB on by default unless the measured installer growth exceeds ~40 MB.
- 12: no sharding/CSFLE; replica-set Mongo + SQL Server service added to `re-dbviewer-seeds` as separate work.
- 13: dropped (replaced by 14).
- 14: new connections share "schema and rows, max 100" once enabled; fixed port 47821 (editable); default masked-column patterns on; free read queries off per connection.

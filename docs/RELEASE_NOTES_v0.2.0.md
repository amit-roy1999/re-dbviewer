# re-dbviewer v0.2.0

Second release: new engines, a much deeper grid and editor, import and scheduling, security and connectivity work, and a read-only MCP server for AI clients. Details for every item are in the [user guide](USER_GUIDE.md); per-plan verification is logged in [plans/PROGRESS.md](plans/PROGRESS.md).

## New engines
- **DuckDB** (bundled; files, Parquet, CSV) and **ClickHouse** (HTTP). PostgreSQL flavour detection (Redshift, Cockroach, Yugabyte are unverified). Table functions and PRAGMA writes are permission-gated.

## AI access
- **MCP server (read-only)** — Tools → MCP server…. Opt-in globally and per connection (consent dialog), 9 read-only tools for SQL, MongoDB and Redis, hard cap of 300 rows per call, masked columns, table allow/deny lists, bearer token, activity log with no data stored. Setup snippets for Claude Code, Cursor and Claude Desktop (`--mcp-stdio` relay). See [MCP server](USER_GUIDE.md#mcp-server-read-only-ai-access).

## Grid and editor
- **Query parameters** (`:name`, `${name}`) with remembered values.
- **Grid power features**: record view, range selection with aggregates, value panel; better numeric/date/UUID/bytea fidelity.
- **Grid virtualization and streaming** (streaming result mode, off by default; default row limit 100,000).
- **Editor intelligence**: live syntax check, deeper autocomplete, split panes, tab persistence fix; PostgreSQL server error messages are no longer dropped.

## Data in and out
- **Import wizard** for CSV/TSV/JSON/Excel with column mapping, insert/skip/upsert and progress.
- **Scheduler** for dump / query / export tasks (missed-run policy, write confirmation) and a **Git: Scripts** panel; replaces the backup reminder. The app must be open for tasks to run.

## Connectivity and security
- SSH password / keyboard-interactive / jump hosts / host-key trust and `~/.ssh/config` import; TLS parity for PG, MSSQL, Redis; MySQL `.p12` client certificates.
- AWS IAM, Azure Entra and GCP IAM sign-in through the `aws` / `az` / `gcloud` CLIs (tokens never stored or logged).
- Connection export (no secrets) and import, including DBeaver `data-sources.json`.
- Fixes: SSH values are validated against option injection; PostgreSQL connections are built with typed setters, so passwords with spaces, quotes or backslashes work and cannot inject options.

## Engine depth
- **Redis**: type editors, key tree, slowlog, profiler, memory.
- **MongoDB**: GridFS browser, change-stream watcher, capped / time-series collection create, index advice and usage.
- **SQL Server and PostgreSQL**: showplan and admin views for SQL Server (not verified on a live server), maintenance with progress, locks, InnoDB status, row-level security, top queries, extensions, tablespaces, grant wizard (PG, MySQL/MariaDB).

## Visual Query Builder v2
- Visual table graph (boxes + relation edges, click-to-include) over the join model.
- Custom (virtual) relations of eight kinds incl. polymorphic, has / doesn't have / count conditions with four strategies, aggregates, grouping, SQL preview and read-only run preview, and saved queries per connection with JSON export/import. See [Visual Query Builder](USER_GUIDE.md#visual-query-builder).

## Behaviour changes
- **Permission classifier (affects safe mode and connection permissions).** Two gaps are closed:
  - A data-modifying CTE (`WITH d AS (DELETE ... RETURNING *) SELECT ...`) is now classified as the write it performs, no longer as a SELECT. A SELECT-only connection can no longer delete rows this way.
  - `SELECT ... INTO <new table>` (PostgreSQL, SQL Server) is now classified as DDL, no longer as a SELECT.
  Queries that relied on either form on a read-only or safe-mode connection will now be refused.
- `;` inside string literals no longer counts as a second statement; upsert needs UPDATE permission; MERGE needs INSERT and UPDATE; side-effect functions in SELECT need DDL permission.
- Connection export omits passwords.
- JSON cells: fixed-width JSON columns with an Open JSON modal (pretty, fold, expand/collapse, copy); the JSON view parses JSON cells into nested JSON and collapses large blocks by default.

## Known limits
- SQL Server features and MCP on SQL Server are not verified against a live server; SQL Server has no read-only transaction for MCP.
- MCP stdio relay is unverified on Windows; DuckDB files held open for writing can conflict with MCP.
- Scheduler tasks and fake data are not enabled for DuckDB / ClickHouse. Installer size growth from DuckDB is not yet measured.
- Cloud sign-in and SSH jump hosts could not be verified locally.

## Visualize Data v2
- Group and aggregate in SQL (count / sum / avg / min / max / distinct, day-to-year buckets, histograms, sort, Top N + "Other"), chart options (titles, stacked / grouped / 100%, log scale, second series), SQL and saved-visual-query sources, "Visualize Result", PNG / SVG / copy / CSV export, refresh and auto-refresh, recipe v2. See [Tools](USER_GUIDE.md#tools).

## Linux installer
- One-line installer (`install.sh`) that detects the distro and installs a native package (pacman, apt, dnf, zypper) or a portable AppImage, verifies checksums, and uninstalls cleanly. The release now also ships an `.rpm`. See the [README](../README.md#download).
- `build-from-source.sh` for Arch / Omarchy: compiles locally and installs a pacman package, no release needed.

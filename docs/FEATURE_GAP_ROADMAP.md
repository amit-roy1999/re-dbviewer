# Feature gap roadmap

Status: `todo` | `doing` | `done` | `skip`

Tracks competitive gaps vs DBeaver / DataGrip / TablePlus / Beekeeper / Workbench / peers. Execute in ID order; do not start the next ID until the current one is `done` with tests green.

## Skip

| Item | Reason |
|------|--------|
| LDAP/Kerberos | OOS |
| Remote OS service control / options file on server FS | Impossible over SQL alone |
| Enterprise audit/backup/firewall, HeatWave | OOS |
| Plugins/scripting API (v1), mobile companion | OOS |
| Oracle and other engines | Separate engine epic (Oracle deferred; ClickHouse and DuckDB are built, see the user guide) |
| Team cloud sync of connections | Needs backend product |

## P0

| ID | Feature | Status |
|----|---------|--------|
| P0.1 | True query cancel (server-side) | done |
| P0.2 | Deeper SQL autocomplete | done |
| P0.3 | Visual query builder (MVP; v2 in v0.2.0) | done |
| P0.4 | Safe / production mode | done |
| P0.5 | SSH/SSL polish | done |
| P0.6 | Richer cells + Excel | done |
| P0.7 | Row-level data compare | done |
| P0.8 | Interactive EER edit | done |
| P0.9 | Installers / Releases | done |

## P1

| ID | Feature | Status |
|----|---------|--------|
| P1.1 | Dump/restore wizard + progress | done |
| P1.2 | Schema+data sync lite | done |
| P1.3 | PG extensions / sequences / matviews | done |
| P1.4 | Check constraints + generated columns | done |
| P1.5 | Profiler / wait-event view | done |
| P1.6 | REVOKE / role tree | done |
| P1.7 | Persistent query tabs | done |
| P1.8 | Multi-window sessions (or document + reconnect) | done |
| P1.9 | Connection health heartbeat | done |
| P1.10 | More import/export formats | done |

## P2

| ID | Feature | Status |
|----|---------|--------|
| P2.1 | Spatial / GIS cell preview | done |
| P2.2 | Pivot / crosstab results | done |
| P2.3 | Pending-DDL code review diff | done |
| P2.4 | Query notebooks | done |
| P2.5 | AI SQL assistant (opt-in) | done |
| P2.11 | Read-only MCP server for AI clients (plan 14) | done |
| P2.6 | Backup scheduler | done |
| P2.7 | Replication/topology view | done |
| P2.8 | Git integration for SQL | done |
| P2.9 | Refactor rename with dependents | done |
| P2.10 | Print/PDF report | done |

## NoSQL

MongoDB and Redis get native equivalents of the SQL features (see [USER_GUIDE.md § MongoDB](USER_GUIDE.md#mongodb)).

| ID | Feature | Status |
|----|---------|--------|
| N1.1 | Shared NoSQL foundation (engine families, menu gating, op-level permissions, NoSQL connection fields) | done |
| N1.2 | MongoDB connection (URL / SRV / TLS / SSH / auth source / replica set) | done |
| N1.3 | MongoDB browse + CRUD (filter / project / sort, Table + JSON, document editor) | done |
| N1.4 | MongoDB mongosh-subset console | done |
| N1.5 | MongoDB aggregation builder with stage previews | done |
| N1.6 | MongoDB schema sampling, indexes, validation, stats | done |
| N1.7 | MongoDB explain summary | done |
| N1.8 | MongoDB import / export (JSON, NDJSON, CSV) | done |
| N1.9 | MongoDB server admin (status, ops + kill, users, replica set, db stats) | done |
| N1.10 | MongoDB search data + command palette entries | done |
| N1.11a | MongoDB GridFS files (list / upload / download / rename / delete, progress + cancel) | done |
| N1.11b | MongoDB change streams viewer, index advice + usage, capped / time-series create | done |
| N1.11c | MongoDB sharding admin, CSFLE, change stream resume tokens | todo |
| N2 | Redis support (connect, SCAN, string edit, console) | done |

## Plan 09 (SQL Server explain + admin depth)

| ID | Feature | Status |
|----|---------|--------|
| 09.1 | SQL Server estimated/actual plan (showplan XML), missing-index note, Compare plans | done (not verified on live server) |
| 09.2 | SQL Server Administration (status, connections, locks, query monitor, databases/files, Agent jobs, indexes) | done (not verified on live server) |
| 09.3 | PG/MySQL Maintenance with progress, Locks, InnoDB status | done |
| 09.4 | PG Row-Level Security, Top Queries, available extensions, tablespaces | done |
| 09.5 | Grant wizard (PG, MySQL/MariaDB) | done |
| 09.6 | MSSQL logins/roles create/drop, job control, Query Store, `.sqlplan` save, MSSQL grant wizard | todo |

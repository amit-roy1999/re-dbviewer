# re-dbviewer — a fast, lightweight database GUI

**A free, open-source database client and SQL editor for Linux, Windows and macOS.** Connect to PostgreSQL, MySQL, MariaDB, SQLite, SQL Server, ClickHouse, MongoDB and Redis (DuckDB optional) from one small native app built with Tauri 2 (Rust) + React — no Java runtime, no Electron.

Browse schema, edit data, write SQL with autocomplete, build queries visually, explore relationships, chart results and let AI tools read your schema through a read-only MCP server — without a heavy IDE. If you are looking for a lightweight alternative to DBeaver, DataGrip, TablePlus, MySQL Workbench, pgAdmin, MongoDB Compass or Redis Insight, this is built for that.

<p align="center">
  <a href="https://github.com/amit-roy1999/re-dbviewer/releases/latest"><img src="https://img.shields.io/github/v/release/amit-roy1999/re-dbviewer?style=for-the-badge&label=Download" alt="Latest release" /></a>
  <a href="https://github.com/amit-roy1999/re-dbviewer/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/amit-roy1999/re-dbviewer/release.yml?style=for-the-badge&label=Installers" alt="Release build" /></a>
  <a href="https://github.com/amit-roy1999/re-dbviewer/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/amit-roy1999/re-dbviewer/ci.yml?branch=main&style=for-the-badge&label=CI" alt="CI" /></a>
</p>

<p align="center">
  <a href="#download"><b>Download</b></a> ·
  <a href="#why-re-dbviewer">Why</a> ·
  <a href="#demo">Demo</a> ·
  <a href="#features">Features</a> ·
  <a href="#develop">Develop</a> ·
  <a href="docs/USER_GUIDE.md">User guide</a>
</p>

---

## Download

Prebuilt installers for **Linux**, **Windows**, and **macOS** are published on every `v*` tag via [GitHub Actions](.github/workflows/release.yml) (free CI builds — no paid signing required to try the app).

### Linux: one line

```bash
curl -fsSL https://raw.githubusercontent.com/amit-roy1999/re-dbviewer/main/install.sh | sh
```

It detects your distro and installs the prebuilt release as a **native package** — Arch/Manjaro/Omarchy (pacman), Debian/Ubuntu/Mint (apt), Fedora/RHEL (dnf), openSUSE (zypper) — so it shows up in your package manager and is removed there. Any other glibc distro gets the portable AppImage under `~/.local` with a launcher entry. x86_64 only (no Alpine/musl). Remove it again with:

```bash
curl -fsSL https://raw.githubusercontent.com/amit-roy1999/re-dbviewer/main/install.sh | sh -s -- --uninstall
```

Options: `--version X.Y.Z`, `--appimage`, `--dry-run`, `--purge-data` (with `--uninstall`). Downloads are verified against the release's `SHA256SUMS`.

### Arch / Omarchy: build from source

No release needed — compile it yourself and let pacman own the result:

```bash
curl -fsSL https://raw.githubusercontent.com/amit-roy1999/re-dbviewer/main/build-from-source.sh | sh
```

It installs the build dependencies, clones the newest `v*` tag (or `--ref main`, a branch, or a commit), builds with `npm` + `cargo`, and installs a local pacman package (`pacman -Qi re-dbviewer`, remove with `sudo pacman -Rns re-dbviewer` or `… | sh -s -- --uninstall`). Takes about 5–10 minutes and 6 GB of disk; add `--with-duckdb` for the optional DuckDB engine (+~10 minutes), `--jobs N` to limit CPU use, `--dry-run` to preview.

### Get the latest build

| Platform | What to download |
|----------|------------------|
| **Linux** | the one-liner above, or `.AppImage` (chmod +x, then run) / `.deb` / `.rpm` |
| **Windows** | NSIS setup (`.exe`) or `.msi` |
| **macOS** | `.dmg` |

**→ [Download latest release](https://github.com/amit-roy1999/re-dbviewer/releases/latest)**

Open the release page, expand **Assets**, and pick the file for your OS. First launch on macOS/Windows may ask you to allow an unsigned app (Gatekeeper / SmartScreen).

<details>
<summary>Build from source instead</summary>

```bash
npm ci
npm run tauri build
# Linux example:
npm run tauri build -- --bundles appimage,deb,rpm
```

</details>

---

## Why re-dbviewer

- **One app, many databases** — SQL engines plus dedicated MongoDB and Redis workspaces, instead of a separate tool per database.
- **Light by design** — a native Tauri/Rust binary with an optimised release profile; installers are small (the Linux `.deb` is about 14 MB).
- **Visual Query Builder** — click tables on a graph, add joins, relations (including custom/polymorphic ones), "has / doesn't have / count" conditions, and save queries per connection.
- **Charts from any query** — group, aggregate, sort and chart results in the database, export PNG / SVG / CSV.
- **AI-ready, safely** — an opt-in, read-only MCP server so Claude Code, Cursor or Claude Desktop can read your schema and a few rows. No write tools.
- **Safe to point at production** — safe mode, per-connection permissions, server-side query cancel, credentials in the OS keyring or an encrypted vault.
- **Easy install** — one-line installer for Linux (pacman, apt, dnf, zypper, AppImage), plus Windows and macOS installers.

## Demo

Quick tour (home → data grid → relation builder → Visualize Data → Visual Query Builder → filtered table → JSON view):

![re-dbviewer feature tour](docs/media/demo-tour.gif)

| Relation builder | Visualize Data |
|------------------|----------------|
| ![Relation query builder](docs/media/05-relation-builder.png) | ![Visualize Data](docs/media/04-visualize-data.png) |

| Filtered data grid | JSON view |
|--------------------|-----------|
| ![Table with filters](docs/media/06-filtered-data.png) | ![JSON result view](docs/media/07-json-view.png) |

| Visual Query Builder | MCP server (read-only AI access) |
|----------------------|--------------------------------|
| ![Visual Query Builder](docs/media/03-visual-query-builder.png) | ![MCP server settings](docs/media/08-mcp-server.png) |

| JSON cell viewer |
|------------------|
| ![JSON cell viewer](docs/media/09-json-cell.png) |

Refresh stills/GIF: `npx playwright test e2e/demo-media.spec.ts` then rebuild `docs/media/demo-tour.gif` if needed.

---

## Features

- **Multi-engine** — SQLite · PostgreSQL · MySQL · MariaDB · SQL Server · ClickHouse · MongoDB · Redis · DuckDB (optional build feature)  
- **MongoDB workspace** — Compass-style filter / project / sort, Table & JSON views, document editor, mongosh console, aggregation pipeline builder with stage previews, schema sampling, indexes, validation, explain, import/export, server admin  
- **Redis workspace** — key scan, string edit, and a redis-cli console  
- **Workspace** — schema tree, paginated data grid, SQL editor, structure / relations  
- **MCP server (read-only)** — opt-in per connection; lets Claude Code / Cursor / Claude Desktop read schema and up to 300 rows per call, no write tools  
- **Relation query builder** — FK graph both directions, filters, open as SQL  
- **Visual Query Builder** — table graph, custom / polymorphic relations, has / doesn't-have / count conditions, saved queries per connection  
- **Visualize Data** — any SELECT → Vega-Lite charts with in-database group / aggregate / sort / top-N, PNG / SVG export  
- **JSON cells** — parsed, auto-collapsed JSON view and a searchable cell viewer  
- **Search Data** — find values across tables; command palette for actions  
- **FK navigate & peek** — jump to or preview referenced rows from the grid  
- **Admin & tools** — query monitor, EER, schema/data compare & sync, dump/restore, Excel export  
- **Credentials** — OS keyring or encrypted vault (never plaintext in the DB)  
- **Safe mode** & server-side query cancel  

Full detail: **[docs/USER_GUIDE.md](docs/USER_GUIDE.md)**.

---

## Develop

```bash
npm install
npm run tauri dev
```

### Tests

```bash
npm test              # Vitest
npm run test:rust     # cargo test in src-tauri
npm run test:e2e      # Playwright (mocked Tauri IPC) ; e2e uses 4 workers locally, override with --workers=N
npm run test:all
```

Optional: `PW_GPU=1 npm run test:e2e` renders Chromium on the NVIDIA GPU (local only, ignored in CI; needs the NVIDIA EGL driver). Off by default because it used ~40% more CPU than the default headless shell on the light e2e specs.

### Local test databases (Docker)

MySQL, PostgreSQL, MongoDB and Redis with configurable fake data live in the companion project **`re-dbviewer-seeds`** (kept next to this repo):

```bash
cd ../re-dbviewer-seeds
bin/start.sh          # start all four
bin/seed.sh --size medium
# mysql://root:redev@127.0.0.1:3306/app_demo
# postgresql://postgres:redev@127.0.0.1:5432/app_demo
# mongodb://root:redev@127.0.0.1:27017/app_demo?authSource=admin
# redis://default:redev@127.0.0.1:6379/0
```

Set `REDBV_MONGO_URL` to run the live MongoDB integration tests (`src-tauri/tests/mongo_it.rs`) and `REDBV_REDIS_URL` for `src-tauri/tests/redis_it.rs` (e.g. `redis://default:redev@127.0.0.1:6379/0`).

---

## Docs

| Doc | Description |
|-----|-------------|
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | Features, workspace, admin, tools |
| [docs/RELEASE_NOTES_v0.2.0.md](docs/RELEASE_NOTES_v0.2.0.md) | v0.2.0 release notes |
| [docs/RELEASE_NOTES_v0.1.0.md](docs/RELEASE_NOTES_v0.1.0.md) | v0.1.0 release notes |
| [docs/README.md](docs/README.md) | Doc index |
| [GOALS.md](GOALS.md) | Product goals |

Reporting a bug? **Preferences → Export diagnostics…** and attach the file (no passwords / hosts / SQL).

---

## License

See repository license file if present; otherwise all rights reserved by the author until a license is added.

# re-dbviewer user guide

Fast, low-resource SQL client for local and remote databases. Built with Tauri 2.

Supported engines: **SQLite**, **PostgreSQL**, **MySQL**, **MariaDB**, **SQL Server**, **DuckDB**, **ClickHouse** (see [DuckDB](#duckdb) and [ClickHouse](#clickhouse)), **MongoDB** (see [MongoDB](#mongodb)) and **Redis**. CockroachDB, YugabyteDB and Redshift connect as **PostgreSQL** (see [PostgreSQL flavours](#postgresql-flavours)).

---

## Install and run

### Development

```bash
npm install
npm run tauri dev
```

### Installers (GitHub Releases)

Tagged versions (`v0.1.0`, …) build AppImage/deb, Windows, and macOS installers via GitHub Actions (`.github/workflows/release.yml`). Grab the asset for your OS from the repo’s **Releases** page.

### Linux one-line installer

```bash
curl -fsSL https://raw.githubusercontent.com/amit-roy1999/re-dbviewer/main/install.sh | sh
```

`install.sh` detects the distro (from `/etc/os-release`), downloads the matching prebuilt asset from the latest GitHub Release, verifies it against `SHA256SUMS` and installs it:

| Distro family | How it installs | Remove with |
|---|---|---|
| Arch, Manjaro, EndeavourOS, Omarchy | builds a small local package with `makepkg` from the release tarball, installs it with pacman (run it as your normal user; needs `base-devel`) | `sudo pacman -Rns re-dbviewer` |
| Debian, Ubuntu, Mint, Pop!_OS | `.deb` through `apt-get` (dependencies resolved by apt) | `sudo apt-get remove re-dbviewer` |
| Fedora, RHEL/Rocky/Alma | `.rpm` through `dnf` | `sudo dnf remove re-dbviewer` |
| openSUSE | `.rpm` through `zypper` | `sudo zypper remove re-dbviewer` |
| Any other glibc distro (Void, Gentoo…) | portable AppImage in `~/.local/share/re-dbviewer`, launcher `~/.local/bin/re-dbviewer`, desktop entry (needs FUSE 2, or it falls back to extract-and-run) | `install.sh --uninstall` |

- **Update:** run the one-liner again (or `--version X.Y.Z` for a specific release; apt and zypper also allow going back to an older release).
- **Uninstall:** `… | sh -s -- --uninstall` finds how it was installed and removes it. Saved connections and settings are kept unless you add `--purge-data` (passwords stored in your OS keyring are not touched by it).
- **Other options:** `--appimage` (force the portable install), `--dry-run` (print what would happen).
- **Limits:** x86_64 only for now; musl systems such as Alpine are not supported (the app needs glibc); NixOS users should run the AppImage with `appimage-run`; the packages are not signed (integrity comes from the checksum over HTTPS); the script needs `curl` or `wget`, and `sudo` for the native package managers.

### Build from source on Arch / Omarchy

`build-from-source.sh` compiles the app on your machine and installs it as a pacman package — no GitHub release or CI involved:

```bash
curl -fsSL https://raw.githubusercontent.com/amit-roy1999/re-dbviewer/main/build-from-source.sh | sh
# options: --ref v0.2.0 | main | <commit>   --jobs N   --keep-build   --dry-run   --uninstall
```

It runs `sudo pacman -S --needed` for the build dependencies (base-devel, git, nodejs, npm, webkit2gtk-4.1, gtk3, librsvg, openssl, and `rust` unless you already have `cargo`, for example from rustup), clones the repository, runs `npm ci` and `tauri build --no-bundle`, then `makepkg -si`. Run it as your normal user. Needs about 6 GB of free disk and 5–10 minutes. Add `--with-duckdb` to include the optional DuckDB engine (+~10 minutes of C++ compile). Remove with `sudo pacman -Rns re-dbviewer`. Other distros: use the one-line installer above, or build by hand with `npm ci && npm run tauri build`.

### Linux AppImage (local)

```bash
npm run tauri build -- --bundles appimage
```

### Local test databases (MySQL, PostgreSQL, MongoDB, Redis)

The companion project `re-dbviewer-seeds` (kept next to this repo) runs all four engines in Docker and fills them with fake data:

```bash
cd ../re-dbviewer-seeds
bin/start.sh && bin/seed.sh        # bin/stop.sh keeps data, bin/destroy.sh deletes it
```

Connection URLs (password `redev`):

```text
mysql://root:redev@127.0.0.1:3306/app_demo
postgresql://postgres:redev@127.0.0.1:5432/app_demo
```

See that project's README for table layouts, data sizes (`--size small|medium|large`), and per-table row counts.

---

## Menu bar

Top of the window:

| Menu | Actions |
|------|---------|
| **File** | New Query Tab (`Ctrl+T`), Close Tab (`Ctrl+W`), Open SQL… (`Ctrl+O`), Save (`Ctrl+S`), Save As… (`Ctrl+Shift+S`), Export Result… (opens **Export data**), Dump Schema SQL…, Dump Selected Tables…, Restore SQL File…, Preferences… (`Ctrl+,`), Reconnect, Disconnect (`Ctrl+Shift+Q`), Exit. **New Window** (`Ctrl+Shift+N`) opens another Home window — windows share the single live DB session (not independent backends); use **Reconnect** if the heartbeat shows Down. Query tabs are restored per connection after restart, including their text, linked file and schema. |
| **Edit** | Format SQL (`Ctrl+Shift+F`), Undo / Redo (editor), Cut / Copy / Paste (act on the last focused editor or text field). |
| **Query** | Run Script (`Ctrl+Shift+Enter`), Stop, Begin / Commit / Rollback. |
| **View** | Toggle History, Snippets, Context Help; **Command palette…** (`Ctrl+K` — search app features/menus/settings, not DB rows); Search Data… (`Ctrl+Shift+H`); Inspect Table…; Schema Inspector…; Preferences…; **Keyboard shortcuts…**; Toggle theme. |
| **Tools** | Server Admin, EER Diagram, Schema Compare, Data Compare, Schema Sync, Migration Wizard, Fake Data Factory, Visualize Data, Visual Query Builder, **Pivot / Crosstab**, **Query Notebook**, **MCP server…** (see [MCP server](#mcp-server-read-only-ai-access)). Command palette: **AI SQL assist** (Preferences → local templates), **Git: Scripts panel**. See [Tools](#tools) and [Administration](#administration). |

`Ctrl+T/W/O/S/Shift+S/Shift+F/K` also work from the keyboard (⌘ on macOS). **View → Keyboard shortcuts…** lists them all (including `Ctrl+Enter`, `Ctrl+Shift+Enter`, `Ctrl+Shift+Q`, `Ctrl+,`, `Ctrl+K`). **Command palette** finds menus, tools, admin views, preferences, and **table/view names** on the front connection (type to filter); it does **not** search row values (use **Search Data** for that).

---

## Connections (Home)

The home screen lists saved connections.

### Add or edit a connection

1. Click **Add** (or edit an existing card). The wide dialog has three sections; **Test** and **Save** stay pinned at the bottom while the body scrolls.
2. **Connection** — set **name**, **engine**, **favorite** (toggle) and **accent color**. Either paste a **connection URL** (press Enter or leave the field to fill the rest) or use the fields below.
3. **Server** — host / port / user / password / database (SQLite: file path + Browse). Server engines also have:
   - **Authentication** (PostgreSQL, MySQL/MariaDB, SQL Server): **Password** (default), **AWS IAM**, **Azure Entra** or **GCP IAM**. See [Cloud sign-in](#cloud-sign-in-aws-iam-azure-entra-gcp-iam). For the token methods the Password field and the Store in Vault option are hidden.
   - **TLS**: **SSL mode** (Off / require / verify-ca / verify-full) plus CA, client cert and client key files with **Browse**, and **Unix socket** (MySQL socket file or PostgreSQL socket directory). See [TLS per engine](#tls-per-engine).
   - **SSH tunnel**: see [SSH tunnels](#ssh-tunnels).
   - **Store in Vault** (on by default). See [Password storage](#password-storage).
4. **Access** (server engines show the Safe mode toggle) — **Safe mode** always confirms INSERT / UPDATE / DELETE / DROP / TRUNCATE before running (banner shown in the workspace). **Custom access** (collapsed; its badge shows the current summary) sets what the connection may do. See [Permissions](#permissions-per-connection).
5. **Test**, then **Save**.

### TLS per engine

| Engine | What is applied |
|--------|-----------------|
| PostgreSQL | SSL mode, CA, client cert + key. The key must be PKCS#8 (`openssl pkcs8 -topk8 -nocrypt -in key.pem`). |
| MySQL / MariaDB | SSL mode and CA. The client identity must be a **PKCS#12 file** (`.p12` / `.pfx`) set as the client cert, with its passphrase in the key-passphrase field. A PEM pair is rejected with the conversion command: `openssl pkcs12 -export -in client.pem -inkey client.key -out client.p12`. |
| SQL Server | Off = unencrypted (local dev). require = encrypted, certificate not verified. verify-ca / verify-full = encrypted and verified (against the CA file if set, else the system store; the host name is still checked). Azure Entra forces encryption. |
| Redis | `rediss://` with optional CA and client cert/key (PEM). |
| MongoDB | CA and client cert (combined PEM); see the MongoDB section. |

### SSH tunnels

Set **SSH host**, **user** and **port** under **SSH tunnel**; leave the host empty for a direct connection. The tunnel uses the system `ssh` with keep-alive and a 10 s connect timeout.

- **Host alias** dropdown lists the `Host` entries of `~/.ssh/config`; choosing one fills host, user, port, key and jump host from `ssh -G`.
- **Auth**: **Key file** (Browse; add the key passphrase in the password field if it has one), **ssh-agent** (key must already be loaded) or **Password**. The SSH password / passphrase is stored like database passwords (keyring, else vault) and is only passed to the `ssh` child process.
- **Jump hosts**: comma-separated `user@host:port` list (up to 5), passed as `ssh -J`.
- **Host key**: **Trust on first use** (default) adds unknown hosts automatically; **Strict** requires the host to already be in `~/.ssh/known_hosts`. **Trust host key…** shows the server fingerprint(s); only after you confirm is the key appended to `known_hosts`. A changed key is reported with a hint to remove the old entry.
- Host, user and jump values are validated (letters, digits and `._:[]%-`, not starting with `-`).

### Cloud sign-in (AWS IAM, Azure Entra, GCP IAM)

Choose **Authentication** on the connection form. A short-lived token is fetched with the vendor CLI each time you connect, test or reconnect, used as the password and **never stored or shown**. TLS is turned on automatically. The CLI must be installed and signed in:

| Method | Engines | CLI |
|--------|---------|-----|
| AWS IAM (region, optional profile) | PostgreSQL, MySQL/MariaDB | `aws` (v2; `aws sso login` for SSO) |
| Azure Entra | PostgreSQL, MySQL/MariaDB, SQL Server | `az` (`az login`); the user is the Entra principal |
| GCP IAM | PostgreSQL, MySQL/MariaDB | `gcloud` (`gcloud auth login`) |

### Import / export connections

On the home screen, **Import / Export** menu:

- **Export connections…** saves all connections to a JSON file. **Passwords, SSH passwords and key passphrases are never exported**; import them elsewhere by typing them again.
- **Import connections…** reads a `.json` file: either a re-dbviewer export or a DBeaver `data-sources.json` (DBeaver passwords are encrypted in its own file and are not imported). A result dialog lists imported, renamed and skipped connections with reasons. A duplicate name gets ` (2)` appended. Limits: 2 MB, 500 connections; values are validated like any other input.
- PostgreSQL URLs also carry `sslmode`, `sslrootcert`, `sslcert` and `sslkey`. SSH settings are never put in URLs.

### Password storage

Passwords are **never** stored as plaintext in the connections SQLite database.

| Preference | Behavior |
|------------|----------|
| **Store in Vault** checked (default) | Prefer **OS keyring** (macOS Keychain / Windows Credential Manager / Linux Secret Service). If keyring set/get fails, use the encrypted **app vault** (Argon2id + AES-256-GCM file under app data). |
| **Store in Vault** unchecked | Password is not persisted; re-enter when connecting or editing. |

- The SSH password / key passphrase and the MySQL PKCS#12 passphrase use their own keyring/vault entries and are handled the same way (blank = keep stored; **Clear stored password** removes them too).
- PostgreSQL passwords containing spaces or quotes now work (the connection is built from typed fields, not a string). SSH host / user values are validated so they cannot inject `ssh` options.
- Config JSON keeps only flags: `passwordInKeyring` / `passwordInVault` (and `storePassword` on save).
- When the vault is needed and locked, the app opens an **Unlock / Create password vault** dialog (master password stays in memory for the session).
- On **Edit**, leave Password blank to keep the current stored secret. **Clear stored password** removes keyring/vault entries for that connection.
- Legacy plaintext passwords (older builds) migrate into keyring/vault on list or save when possible.

### Connection URLs

| Engine | Example |
|--------|---------|
| SQLite | `sqlite:////path/to/file.db` or a bare path |
| PostgreSQL | `postgresql://user:pass@127.0.0.1:5432/dbname` |
| MySQL | `mysql://root:redev@127.0.0.1:3306/app_demo` |
| MariaDB | `mariadb://user:pass@127.0.0.1:3306/dbname` |
| SQL Server | `mssql://user:pass@127.0.0.1:1433/dbname` |
| DuckDB | `duckdb:///path/to/file.duckdb`, or `duckdb://` for in-memory |
| ClickHouse | `clickhouse://default:pw@127.0.0.1:8123/app_demo` (`clickhouses://` = TLS, port 8443) |
| MongoDB | `mongodb://root:redev@127.0.0.1:27017/app_demo?authSource=admin` |
| MongoDB Atlas (SRV) | `mongodb+srv://user:pass@cluster0.abcde.mongodb.net/app` |

URL and form fields stay in sync when you edit either.

### Library features

- **Favorites** — pin connections; shown in a separate section.
- **Accent color** — left border / workspace accent for that connection.
- **Engine icon** on each card, and a **Filter connections** box (shown when you have more than 4) that matches name, host or database.
- Card menu: **Open**, **Test**, **Favorite**, **Edit**, **Duplicate**, **Copy URL**, **Delete**.
- **Several connections** can be open at once: opening a card adds a tab in the strip above the workspace; **Connections** returns to the library, the **×** on a tab disconnects it.
- **Restricted** badge — shown when not all SQL permissions are enabled.

### Permissions (per connection)

| Permission | Allows |
|------------|--------|
| SELECT | Read queries, schema browse, table preview, exports |
| INSERT | Insert rows, data import (upsert also needs UPDATE; empty-first needs DELETE) |
| UPDATE | Inline cell edits |
| DELETE | Delete rows; CSV replace (when offered) |
| DDL | Create / alter / drop and other DDL |

In the connection dialog, open **Custom access** (closed by default; the badge reads e.g. *Full access*, *Read-only*, *Read/write, no DDL* or *Custom: SELECT, INSERT*). Pick a preset (**Full access**, **Read/write, no DDL**, **Read-only**) or flip the five toggles individually.

The backend enforces these on SQL; the UI also disables some actions when INSERT/DELETE are off.

---

## Workspace

After you **Open** a connection you get:

1. **Left:** entity browser (schemas / tables / views) with filter. Drag the right edge of the sidebar to resize (width is remembered).
2. **Center:** tabs — one or more **Query** tabs, table **data** (`table [all]`), table **structure**, and **Table editor** tabs.
3. **Bottom:** query **Output / History** panel (collapsed by default) and the status footer (row counts, paging, page size, refresh, add row, settings).

When a query result (or Explain / script results) is showing, drag the bar between the SQL editor and the results pane to resize the editor height (also remembered).

Click a table to open data. Use the wrench (or double-click) for structure. Footer **Structure** / **Data** switches between those tabs.

Click the **connection name** in the sidebar to switch between **Objects** and **Administration** (MySQL / MariaDB / PostgreSQL / SQL Server). The SQL editor stays mounted while you are in Administration so it is still there when you switch back.

**Reconnect** (File menu) closes and reopens the live session, refreshes the schema, and keeps your tabs.

### Schema tree

- **Click** a table to open its data.
- **Wrench** (or double-click) opens **Structure**.
- **⋯** (or right-click) opens Beekeeper-style table actions: **View Data**, **View Structure**, **Edit table/view**, **Export data…** (whole table; see [Export data](#export-data)), **Import data…** (see [Import data](#import-data)), **Copy Name**, **Hide** (session-only; **Show N hidden** in the Entities header restores them), **SQL: Create** / **SQL: Select Top** (new query tab), **Rename…** / **Drop…** / **Truncate…**, **Duplicate…** (`CREATE TABLE … AS SELECT *` / MSSQL `SELECT * INTO`), **View ERD** (Tools → EER).
- Long names truncate; wrench and `⋯` sit after the name (with a small gap) and appear on row hover (stay visible while the `⋯` menu is open).
- Refresh / create / dump actions are also in the **Entities** header icons (and File / View menus where applicable).

The **+** next to **Entities** opens the Table editor in create mode. A small info strip at the bottom of the sidebar shows the selected object, kind and column count. A **session strip** under the connection name shows engine, host / user / database (from the saved connection) and the server `VERSION()`, fetched once. Each connection tab in the top strip carries a coloured left stripe (the connection's accent colour).

### Table editor

Edit column name / type / nullability / default / PK, see the generated DDL, then **Apply**. **Type** is an engine-specific dropdown (not free text); if a column already has a type outside the list, that value stays as an option.

- **Create** — runs `CREATE TABLE`; the tab then switches to edit mode for the new table.
- **Edit** — only **new columns** are applied (`ALTER TABLE … ADD COLUMN`). Renames, type changes and drops must be done in SQL (**Open SQL in Query**).
- **Advanced** tab (MySQL / MariaDB): `ENGINE`, `DEFAULT CHARSET` (added to the `CREATE TABLE`, or as an `ALTER TABLE … ENGINE=…, DEFAULT CHARSET=…` when editing) and optional `PARTITION BY …` text, which is only shown as a commented hint in the DDL preview (not executed).
- Applying requires DDL permission on the connection.

**File → Disconnect** (or Connections back) closes the live session and returns home.

---

## SQL editor (Query tab)

- Write SQL in the CodeMirror editor using the connection's SQL dialect.
- **Casing** — keyword autocomplete and **Format** keep the casing you type (they do not force `UPPERCASE`). Table/column names follow what the database reports.
- **Autocomplete** — suggests every table and view of the active schema with its columns (no need to open a table first), **aliases** (`FROM users u` → `u.`), CTE and subquery columns, **FK join suggestions** after `JOIN … ON` (e.g. `o.user_id = u.id`), dialect functions, and snippets. Type a trigger and accept it: `sel selw ins upd del cte join cnt`.
- **Inline errors & Live check** — a failed Run underlines the offending token in the editor (PostgreSQL, MySQL / MariaDB, SQLite; SQL Server underlines the line) in addition to the status message. With **Live check** the statement under the cursor is also checked with the server while you type, **without running it** (PostgreSQL, MySQL / MariaDB, SQLite; DDL is skipped). SQL Server is checked after a run only, and Live check is off during an open PostgreSQL transaction. Turn it off in Preferences → **Live SQL syntax check**.
- **Results on the right** — the toggle in the editor toolbar (or the pin bar) puts the results beside the editor instead of below it; the choice is remembered.
- **Side by side** — **Pin result** keeps a result; after running another query, **Compare side by side** shows the pinned result next to the current one (**Close** hides it, **Unpin** drops it).
- **Dark mode** — syntax highlighting and the autocomplete popup use high-contrast colors that match the app theme.
- **Multiple query tabs** — **+** (or `Ctrl+T`) adds *Query N*. Each tab keeps its own SQL text, result, Explain output / view and Analyze setting. Close with **×** or `Ctrl+W`; at least one query tab always stays open.
- **Run** or **Ctrl/⌘+Enter** — executes the **selection** if there is one, otherwise the **statement under the cursor** (statements are split on `;`). Footer shows rows and duration.
- **Query parameters** — `:name` and `${name}` in the SQL are detected before Run, Run selection, Run script, Explain and Export data (query source). A dialog lists each distinct name once (a name used several times gets one value; a script shares one dialog) with a **Type** (**Auto**, **Text**, **Number**, **Boolean**, **List**, **Raw SQL**), a value box and a **NULL** switch (NULL wins over the type). Auto emits numbers as numbers and anything else as an escaped string; Number and Boolean are validated; List splits on commas (write `IN (:ids)`); an empty Text value is `''`. **Raw SQL** inserts the value as typed, shows a warning, and is refused if it turns a statement into several. **Preview SQL** shows the final text. Enter confirms, Esc cancels and nothing runs. Values are remembered per connection. Ignored: text in quotes (`'…'`, `"…"`, backticks, `[…]` on SQL Server, `$$…$$` on PostgreSQL), comments (`--`, `/* */`, and `#` on MySQL/MariaDB), `::` casts, `:=`, `@variables`, `$1`, and times like `12:30`; bare `$name`, `@name` and `?` are not parameters. History stores the SQL that actually ran, and Safe mode / permissions check the final SQL. Limits: `arr[:n]` is treated as a parameter, `= NULL` is literal (write `IS NULL`), MySQL `NO_BACKSLASH_ESCAPES` is not handled, and Notebook / Pivot / Visualize do not use parameters. Turn it off in Preferences → **Query parameters**.
- **Streaming results** — Preferences → **Stream query results** (off by default). When on, a single `SELECT` / `WITH` / `VALUES` statement on a SQL engine shows rows as they arrive; a banner reads `Streaming… N rows`, and disappears when done. **Stop** ends the stream and keeps what was loaded (`Stopped — N rows loaded`). **Result row cap** (10,000 – 1,000,000; default 100,000) limits how many rows are kept; reaching it shows `Showing first N rows (row limit reached)`. Limits: read statements only (writes, DDL, scripts and Explain use the normal fetch); for MySQL / MariaDB and SQL Server only the first result set is streamed; SQL Server streaming is not yet verified against a live server.
- **Large results (virtualization)** — results and table data over 200 rows render only the visible rows plus a small buffer, so 100,000+ rows scroll smoothly.
- **Open / Save** (toolbar or File menu) — load a `.sql` file into the active query tab; Save writes back to the same path, Save As picks a new one. The tab is renamed to the file name.
- **Format** — pretty-prints the selection, or the whole editor if nothing is selected (whitespace / line breaks only; casing unchanged).
- **Snippets** (toolbar / View menu) — side panel with built-in and saved snippets. Click to insert at the cursor (`${table}` becomes the selected table). **Save editor as snippet** stores the current editor text per connection.
- **History** — **Output / History** panel at the bottom of the workspace (collapsed by default; View → Toggle History). Lists recent Run / Explain statements per connection with status and duration; click one to insert it at the cursor. The **Text** toggle beside **History** is a plain scrolling session log of OK / error lines appended on every Run / Explain / script (not saved; **Clear** empties it).
- **Export result** (toolbar download icon → **Export data…** / File menu) — opens the Export data dialog for the current statement (see [Export data](#export-data)).
- **Editable results** — if a `SELECT` reads a single known table (no joins / unions / grouping) and the result includes all of its primary-key columns, you can right-click a cell → **Edit cell** (needs UPDATE). The footer shows `editable (table)`. Other results are read-only.
- **Explain** — shows the query plan without running the statement’s normal side effects (engine `EXPLAIN` / equivalent). Plan output is kept separate from Run results.
- **Analyze** (checkbox) — when supported, uses `EXPLAIN ANALYZE` so the plan includes actual timings. Only applied for **SELECT** / **WITH** / **VALUES**; ignored for writes/DDL. Disabled on SQLite (uses `EXPLAIN QUERY PLAN` only). On SQL Server, Analyze requests the **actual** plan, which **executes the query** (inside a transaction that is always rolled back; refused while you have an open transaction, SELECT-like statements only).
- **Compare plans** — after a second Explain in the same tab, the button next to Table / Visual compares the previous and current plan: step counts and the first cost-like value (with % change).
- **Batch edits** — on an editable result or table data grid, tick **Batch edits**: cell edits are queued (highlighted) instead of run; **Apply N changes** runs one `UPDATE` per row inside `BEGIN` / `COMMIT` (rolled back and kept queued if one fails; inside your own open transaction it does not commit). **Discard** drops them. Needs UPDATE and a primary key.
- After Explain finishes: switch **Table** (grid of plan rows) or **Visual** (Workbench-style diagram: color-coded access boxes, join diamonds, cost top-left / rows top-right; click a node for details). Footer shows `Explain · N step(s)`.

### Engine notes (Explain)

| Engine | Behavior |
|--------|----------|
| SQLite | `EXPLAIN QUERY PLAN` (Analyze N/A) |
| MySQL / MariaDB | `EXPLAIN` / `EXPLAIN ANALYZE` |
| Postgres | `EXPLAIN (FORMAT JSON)` / `EXPLAIN (ANALYZE, FORMAT JSON)` — chart flattens plan nodes |
| SQL Server | Estimated plan via `SET SHOWPLAN_XML` (statement not executed); Analyze = actual plan via `SET STATISTICS XML` (executes the query, always rolled back). Table / Visual / Tree views, Compare plans, and a **missing-index note** under the plan (Copy CREATE INDEX / open in editor). Not verified against a live SQL Server yet. |

DuckDB and ClickHouse show a **text plan** (Table view only; no Visual tab). DuckDB: `EXPLAIN` / `EXPLAIN ANALYZE`. ClickHouse: `EXPLAIN indexes = 1` (no Analyze). CockroachDB / Redshift (PostgreSQL connections) also show a text plan; Redshift has no `ANALYZE`.

One statement at a time for permission checks; use **Import SQL file** for multi-statement scripts (Settings or import flows). Empty editor shows shortcut hints.

---

## Preferences, scripts and productivity

- **Preferences** (File / View, `Ctrl+,`): app zoom (%), editor font size (applies live to the SQL editor), **sidebar font size** (12–20 px, the object browser on the left), tab size, soft wrap, live SQL syntax check, default LIMIT (initial rows per page), confirm DELETE / DROP / TRUNCATE, detect query parameters, high contrast, and **Export diagnostics…**. Stored locally.
- **Zoom** — `Ctrl/⌘ + +` zoom in, `Ctrl/⌘ + -` zoom out, `Ctrl/⌘ + 0` reset (also under View). Scales the whole UI (50–200%).
- **Confirm destructive** — with the preference on, running `DROP` / `TRUNCATE` / `DELETE` from the editor (or deleting rows from the grid) asks first.
- **Run script** (`Script` button, `Ctrl+Shift+Enter`) — runs every statement in the selection (or whole editor), continuing after errors. Results appear as **Result 1..N** tabs under the editor (✓ / ✗ per statement).
- **Stop** — appears while a query runs; ignores the late client result and asks the server to cancel (SQLite interrupt, MySQL/MariaDB `KILL QUERY`, PostgreSQL `pg_cancel_backend`, SQL Server best-effort `KILL` session).
- **Transactions** — **Begin / Commit / Rollback** in the query toolbar (and Query menu); a `TX` badge shows while one is open. SQL Server uses `BEGIN TRAN`.
- **Search data** (magnifier in the toolbar, `Ctrl+Shift+H`) — LIKE search over the first text columns of up to 20 tables (5 rows each). Click a table to open it filtered.
- **Context help** (book icon / View menu) — keyword help for the word under the cursor, with search and *Insert example*.
- **Autocomplete** tags views and (MySQL / MariaDB) offers stored routines.
- **Export / copy** — the toolbar download menu and the data-tab gear open **Export data…**; **Copy as …** items and grid right-click menus copy rows / all rows in the text formats.
- **Cell viewers** — right-click JSON → **View as JSON**; binary (`\x` hex, up to 64 KiB) → **View as hex** / **View as image** (PNG/JPEG/GIF/WebP); **Open in value panel** shows any cell in the side Value panel; WKT/GeoJSON → **View as geometry**.
- **Pin / compare** — **Pin result** above a query result; later results can **Compare pinned** (column names, row-count difference).
- **Bookmarks** — the Snippets panel has a *Bookmarks* tab: named SQL per connection, saved locally.
- **Find in editor** — `Ctrl+F` (find / replace panel).
- **Timing histogram** — tiny bars in the History header bucket query durations (<10ms … ≥1s).

### Objects

- **+ next to Entities**: New table / view / routine / database or schema. Hover a schema header for the trash icon (drop, with confirmation; SQLite has no schemas).
- Table **Structure** (wrench) and **⋯** menu (View Data / Structure, export/import, hide, SQL Create/Select Top, rename/drop/truncate/duplicate, View ERD); create objects via **+** next to Entities.
- **Table editor** has Columns / Indexes / Foreign keys tabs: rename, retype, drop and add columns, plus index and FK changes, shown in the DDL preview before **Apply**.
- **View editor** — name + SELECT body; applies `CREATE VIEW` / `CREATE OR REPLACE VIEW` (SQLite: drop + create).
- **Routine editor** (MySQL / MariaDB) — pick a routine in the sidebar list or create one; apply drops and recreates it.
- **New trigger…** (MySQL / MariaDB only, **+** menu): name, BEFORE / AFTER, INSERT / UPDATE / DELETE, table and body → `CREATE TRIGGER … FOR EACH ROW` (a body with several statements is wrapped in `BEGIN … END`).
- **Schema inspector** (database icon / View menu): lists tables with row counts — catalog estimates (≈) on MySQL / MariaDB / PostgreSQL, exact `COUNT(*)` for the first 40 tables on SQLite / SQL Server. Click a row to open the table.
- **New table from template** / **New event** (MySQL / MariaDB only) are in the **+** menu. Templates are a name plus column-defs JSON, stored locally; events take name, schedule (`EVERY 1 DAY`) and body.
- **Dump / restore** — File → **Dump Selected Tables…** / **Restore SQL File…** opens a wizard with Dump and Restore tabs, a table checklist, and a **progress bar**. Dump writes schema (± data) for ticked tables into one `.sql` file; Restore runs statements one-by-one (stops on first error). File → **Dump Schema SQL…** still dumps every table without the checklist. The Import data wizard's **Empty the table first** option deletes existing rows before importing (needs DELETE).

---

## Notifications

Outcomes of actions (saved, copied, imported, failed…) appear as toasts at the bottom right. Success toasts appear only for completed actions (not progress messages) and disappear after a few seconds. **Errors auto-dismiss after about 8 seconds**, and within a workspace one error toast is replaced by the next. The status bar and Output / History keep the same messages.

## Table data view

### Browse

- Preview loads **100 rows** per page by default; change **25 / 50 / 100 / 200 / 500 per page** in the footer.
- Footer: previous / next page, page size, refresh, status text.
- **Page size** — 25, 50, 100, 200, 500, 1000 or 5000 rows. **Load more** — scrolling to the end of a table's data grid loads the next page and appends it (up to the Result row cap in Preferences) instead of replacing the page.
- **Grid | JSON** toggle (above table data and query results) — JSON shows the loaded page as a pretty-printed array of row objects (read-only; respects hidden columns / find filter). JSON cells (JSON-typed columns, or text columns holding a JSON object / array) are parsed into nested JSON instead of an escaped string, and any object / array longer than 20 lines is collapsed by default when the document exceeds 200 lines; expand with the fold gutter. Edits to such a cell are written back as compact JSON.
- **Find in loaded rows** — client-side text filter over the rows currently loaded on this page (all columns). Edits and deletes still act on the right underlying row.

### Filters

Top filter bar (data tab only):

- Column, operator, value.
- Operators: equals, not equals, gt/gte/lt/lte, like, is null, not null.
- **+** adds another rule; **−** removes a rule.
- Click **AND** on a rule to toggle **OR** (join with the previous rule).
- Accent search button applies filters (Enter also applies).

### Sort

Click a column header: ascending → descending → unsorted.

### Grid

- Row numbers; types and key icons in headers when metadata is loaded. Clicking a row number selects the whole row (Shift / Ctrl extend it).
- **Cell and range selection:** click a cell to make it active, **Shift-click** or drag to select a range, **Ctrl+A** selects every cell, **Esc** collapses the range to the active cell. The grid is keyboard-focusable:
  - Arrows move the active cell; **Shift+arrows** extend the range.
  - **Home / End** jump to the first / last column; **Ctrl+Home / Ctrl+End** to the first / last cell; **PageUp / PageDown** move 20 rows.
  - **Tab / Shift+Tab** move to the next / previous cell (wrapping rows); focus leaves the grid at the last / first cell.
  - **Enter** or **F2** edits the active cell when the grid is editable (Enter in the editor commits and moves down, Esc cancels). Double-click edits only on editable grids.
  - Keys are ignored while typing in an input or editor.
- **Selection status strip:** below the grid, next to the row count, it shows the selection size and, for 2+ cells, **Count**, **Non-null** and **Distinct**. When every non-null value is numeric it also shows **Sum**, **Avg**, **Min** and **Max** (JavaScript number precision). Click an aggregate to copy it. Selections over 1,000,000 cells show only the count.
- **Copy selection:** the strip's copy menu or the cell right-click menu copy the range as **TSV**, **CSV (with header)**, **JSON** or **Markdown** (visible columns only). **Ctrl+C** copies TSV, **Ctrl+Shift+C** TSV with a header row (**Cmd** on macOS).
- **Record panel:** the strip's **Record view** button or **Shift+Enter** opens a side panel with every visible column of the active row. Edit a field (same edit / batch path as the grid), set it to NULL, open a foreign key's referenced row, step rows with the arrows or **Alt+Up / Alt+Down**, and copy the row as JSON or TSV. Primary-key fields and read-only results are not editable.
- **Value panel:** the **Value panel** button, **Ctrl+Shift+V** or the cell menu **Open in value panel** shows the active cell in **Pretty**, **Raw**, **Tree** (JSON) or **Hex** (binary) with a **Wrap** toggle. Save goes through the normal edit path; invalid JSON asks before saving. Binary values are read-only. Panel size and tab are remembered.
- **Value display:** PostgreSQL and SQL Server numeric / decimal / money, date / time / timestamp, uuid (and similar) types now show their real values instead of NULL. Binary values appear as `\x` hex and open in the hex / image viewers; blobs larger than 64 KiB are still shown as a `<blob N bytes>` placeholder.
- **Foreign keys:** FK columns show a link icon. Hover a non-null FK cell for **Open referenced table** (opens that table with a matching filter) or **Peek referenced row** (expands the related row(s) under the current row). Same actions are on the cell context menu.
- **JSON columns:** a column typed JSON / JSONB (or whose values are JSON objects / arrays) gets a fixed default width (220 px, resizable) and an **Open JSON** button in each non-null cell (shown on hover, on keyboard focus, or when the cell is selected). It opens a modal with the pretty-printed value in a read-only code view with a fold gutter, large inner objects / arrays collapsed by default, **Expand all** / **Collapse all**, **Copy** and **Wrap**, plus **Search in JSON** (live match count, Enter / Shift+Enter or the arrows for next / previous, case toggle, Esc clears; a match inside a collapsed block unfolds it; the count stops at 10,000). Note: in Mongo results the **JSON** mode is a plain text view and is not folded.
- **Hide columns** via Settings → Hide columns.
- **Inline edit:** change a cell (needs UPDATE + a primary key for WHERE).
- **Add row:** footer **+** opens an editable draft row. **✓** or Enter saves; **✕** or Esc (or footer **✕**) cancels.
- **Delete:** row / selection delete when DELETE is allowed.
- **Column header menu** (right-click a header):
  - **Copy column name**.
  - **Copy values** — the loaded values of the column, one per line.
  - **Copy as statement** — `col IN (…)`: numbers unquoted, text quoted per engine, NULLs handled (`IS NULL`), duplicates removed.
  - **Custom copy…** — presets (JSON array, JS/TS array, SQL list, comma separated, quoted comma separated, one per line, tab separated, JSON objects) with a live preview; custom separator, quote, prefix and suffix; toggles Unique / Skip NULL / Skip empty / Trim.
  - **Show unique values…** — runs a `GROUP BY` query on the open table (respecting the current filters) and lists each value with its count, with search, copy and **Add as filter**. Shows the first 1000 values. MongoDB uses an aggregate on the current filter. Not available for Redis or query-result tabs.
  - **Copy all values in table…** — opens Custom copy with a **Source** switch: *Loaded rows*, *Whole table* or *Whole table · unique*. Whole-table sources query the open table (current filters applied) and take the first 100,000 values; a notice says when the list was cut. MongoDB supports whole-column copy and unique values only.
  - **Export** (in Custom copy) — **Text file** (extension follows the preset), **CSV** (with a header row) or **Excel (.xlsx)** (one column).
  - **Sort ascending / Sort descending** — sorts the table by the column; clicking the active direction again clears the sort.
  - **Resize all columns** — match, fit to content, or fixed width. Drag a header edge to resize one column; double-click the edge to fit it. **Reset layout** restores default widths and shows hidden columns.
  - **Hide "col"** / **Show all columns (N hidden)** — hide a column from the grid and bring all back.
  - **Filter by this column** — points the first empty filter row at the column and focuses its value box; press Enter to apply.
  - **Copy all rows as** group also offers **TSV (Excel)** and **CSV with headers**.
- **Cell menu → Set as NULL** — sets the cell to `NULL` (in batch-edit mode it is queued). Needs UPDATE permission and a primary key on the table.
- **Row count:** a line under the grid shows how many rows are loaded; an empty result shows a hint instead of a blank table.

### Settings (gear)

| Action | Behavior |
|--------|----------|
| Export data… | Opens the Export data dialog with the applied filters / sort and visible columns |
| Hide columns | Toggle column visibility in the grid |
| Import data… | Open the Import data wizard for the open table (see [Import data](#import-data)) |
| Import SQL file | Run a `.sql` script statement-by-statement |
| Copy view to SQL | Builds the current `SELECT` (filters, AND/OR, sort, limit/offset) and opens it in the **Query** tab |

---

## Table structure

Open from the sidebar wrench (or double-click a table). Long names truncate; wrench/`⋯` show after the name on hover.

The structure header shows a stats line: **columns · indexes · FKs · rows · size** when available. Row counts are approximate (`~N rows`) from the catalog on MySQL / MariaDB / PostgreSQL / SQL Server; SQLite uses an exact `COUNT(*)`. Size (data + indexes) is shown for MySQL / MariaDB / PostgreSQL; omitted on SQLite / SQL Server.

Structure tab sections (Columns include a **Generated** expression when the engine reports one; **Checks** lists CHECK constraints on Postgres/MySQL):

- **Columns** — name, type, nullable, default, primary key; filter columns; refresh; **Export data…** (opens with SQL dump selected).
- **Indexes** — name, unique, columns.
- **Relations** — interactive join builder (not only a FK list):
  - Graph of the current table plus related tables in **both** directions (FKs from this table, and tables that reference it).
  - Click a related card to **include** it in the query; check columns in the side list.
  - **Expand** on a related card loads that table’s further relations for nested joins.
  - Custom relations defined in the Visual Query Builder appear only there, not here.
  - Choose **LEFT** or **INNER** join; preview SQL updates live.
  - **Filters** — optional `WHERE` rows (table, column, operator, value; AND/OR). Operators match the data grid (`=`, `≠`, `>`, `LIKE`, `IS NULL`, …). Excluding a table drops its filters.
  - **Open in query tab** (or Copy) sends the generated `SELECT` to the editor so you can run or edit it.
  - Longer product vision / future ideas: [VISION_RELATION_QUERY_BUILDER.md](VISION_RELATION_QUERY_BUILDER.md).

Metadata comes from the engine (`describe_table` / native DDL where available). Inbound FKs use catalog queries (or a SQLite pragma scan).

---

## Import and export

| Format | Direction | Notes |
|--------|-----------|--------|
| Many | Export | **Export data** dialog (see below) |
| CSV / TSV / JSON / JSON Lines / Excel | Import | **Import data** wizard (see below) |
| SQL | Import | Multi-statement file; each statement checked against permissions |

### Import data

A three-step wizard (**Source → Mapping → Review & import**) that loads a file into an existing table or a new one. It is for SQLite, PostgreSQL, MySQL/MariaDB and SQL Server; MongoDB keeps its own import dialog and Redis has no import.

**Open it from:** the sidebar table **⋯** menu → **Import data…** (that table is preselected); the data-tab gear → **Import data…** (the open table); or the **+** next to Entities → **Import file as new table…**. Needs INSERT permission (the items are disabled without it).

1. **Source** — **Browse…** to a file (max 50 MB). Supported: CSV, TSV, JSON (array of objects), JSON Lines / NDJSON, Excel `.xlsx` (pick the sheet). The format comes from the extension. For text files the delimiter (`,` `;` tab `|`), quote character and whether the first row is a header are detected, and a byte-order mark selects UTF-8 / UTF-16; you can override all of these, and pick another encoding (for example windows-1252 when characters look garbled). The preview shows the first 20 rows; parse warnings (short or long rows, renamed duplicate headers) are listed. Parsing shows progress and can be cancelled. Files over 1,000,000 rows are not supported.
2. **Mapping** — choose **Existing table** or **New table** (name it). Source columns are auto-matched to target columns (case-insensitive, spaces and case normalized); set any column to **Skip**. Two sources cannot map to one target. Options: *Empty → NULL*, *Trim*, *"NULL" / `\N` → NULL*.
   - **New table:** the table is created with `CREATE TABLE`; column types are inferred from the data (integer / bigint, decimal, float, boolean, date, datetime, text) and are editable. Tick **Key** columns to make a primary key. A DDL preview is shown on the next step. Needs DDL permission.
   - **On conflict:** *Insert* (a duplicate key is an error), *Skip duplicates*, or *Upsert* (update on the key). Skip and upsert need a primary key or unique index (choose the key). Duplicate keys inside the file are collapsed first (last row wins for upsert, first for skip) and reported. Upsert needs UPDATE permission; skip also needs UPDATE on MySQL. On MySQL, duplicates are matched on any unique key, not only the chosen one. On SQL Server upsert uses `MERGE` (needs INSERT and UPDATE) and a batch holds at most 1,000 rows.
   - **Transaction:** *All or nothing* (any failure rolls everything back) or *Commit each batch, skip bad rows* (a failing batch is retried row by row; failed rows are reported). Inside your own open transaction the wizard never begins, commits or rolls back; use the toolbar.
   - **Empty the table first** deletes all rows before importing (needs DELETE; it is inside the transaction in all-or-nothing mode).
3. **Review & import** — shows row counts, mapped / skipped columns and up to the first 50 problem rows (a non-numeric value in a number column, text longer than `varchar(n)`, NULL into NOT NULL). With *All or nothing*, problems block the import; with *Commit each batch* they are skipped. **Dry run** runs the import inside a transaction and rolls it back (not available for a new table; MySQL tables that are not InnoDB cannot be rolled back). **Import** shows real progress (rows done / total) and **Cancel** stops after the current batch and rolls back in all-or-nothing mode. **Download error rows (CSV)** saves the failed source rows plus an `_error` column. When done the data tab refreshes and a toast reports imported / skipped / failed counts.

**Safe mode:** with Safe mode or **Preferences → Confirm destructive** on (or *Empty the table first*), one confirmation is shown before any write. The backend checks permissions again for every statement.

**Limits:** the file is parsed in memory (50 MB, 1,000,000 rows); numbers with thousands separators or decimal commas are not converted and are reported for numeric columns; SQL Server identity columns are not handled automatically (unmap them or the database reports an error); exotic types (arrays, enums, geometry) rely on the database accepting the text form. Values are written as batched multi-row `INSERT` statements (500 rows by default, reduced for very wide rows).

Permission checker fixes that affect imports: a value containing `;` inside a string no longer counts as a second statement; `INSERT … ON CONFLICT DO UPDATE` / `ON DUPLICATE KEY UPDATE` now needs UPDATE as well as INSERT; `MERGE` needs INSERT and UPDATE.

### Export data

Open it from: the sidebar table **⋯** menu → **Export data…** (whole table, no filters); the data-tab gear → **Export data…** (applied filters / sort, hidden columns unchecked); the query toolbar download menu → **Export data…** or File → Export Result… (the current statement, or the selected statement of a script). It needs SELECT permission.

Sections:

- **Source & query** — shows the SELECT that will run. It is editable: a table source starts as **Generated** and becomes **Custom query** once you edit the text. Only a single `SELECT` / `WITH` statement is allowed. **Refresh** shows a preview of 20 rows.
- **Columns** — pick the columns to export (table source). Unchecking a column regenerates the SQL.
- **Format & options** — per-format options (delimiter, header, pretty-print, table name for INSERTs, and so on).
- **Output** — file name, and a row limit: 100,000 by default, up to 1,000,000, or no limit (a warning is shown).

Formats: CSV, TSV, Excel (.xlsx), JSON, JSON Lines, Markdown, HTML, XML, SQL INSERTs, and SQL dump (`CREATE TABLE` + `INSERT`s). The SQL dump always exports the whole table and ignores filters, column selection and the row limit, so it is disabled once you change columns or edit the query.

Limits: on SQL Server a custom query must use `TOP` / `OFFSET` rather than a bare `ORDER BY` in subqueries, and its result is truncated client-side at the row limit. MongoDB keeps its own import / export dialog.

---

## Administration

Click the **connection name** in the left sidebar (MySQL / MariaDB / PostgreSQL / SQL Server) to toggle **Objects** ↔ **Administration**. Tools → **Server Admin** opens the same mode.

Left nav mirrors MySQL Workbench; it only lists views that exist for the connected engine:

| View | MySQL / MariaDB | PostgreSQL | SQL Server |
|------|:--:|:--:|:--:|
| Server Status, Client Connections, Query Monitor, Variables, Data Export/Import, Dashboard, Wait Events, Replication, Startup/Shutdown, Options File | yes | yes | yes (Users = Logins and Roles; Variables = Server Configuration; Replication = Availability Groups) |
| Locks / Blocking | yes | yes | yes |
| Maintenance | yes | yes | - |
| Row-Level Security | - | yes | - |
| Top Queries | - | yes | - |
| InnoDB Status | yes | - | - |
| PG Extensions / Sequences / Matviews | - | yes | - |
| Databases and Files, Agent Jobs, Index Usage and Missing Indexes | - | - | yes |
| Server Logs, Performance Reports, Performance Schema Setup | yes | yes | - |

Newer views (SQL Server support is **not verified against a live server**):

- **Maintenance** (MySQL/MariaDB/PostgreSQL): pick tables and run ANALYZE / OPTIMIZE / CHECK (MySQL) or VACUUM / ANALYZE (PostgreSQL) with a real `i/n` progress bar and **Cancel**; per-table results are shown.
- **Row-Level Security** (PostgreSQL): list tables with RLS state and their policies; enable/disable RLS, create, edit and drop policies (each confirms with the exact SQL).
- **Locks / Blocking** (MySQL/MariaDB/PostgreSQL/SQL Server): blocking tree of waiting vs blocking sessions with **Kill**.
- **Top Queries** (PostgreSQL): `pg_stat_statements` ranking; if the extension is missing an install hint and **Install** button (needs `shared_preload_libraries`) are shown.
- **InnoDB Status** (MySQL/MariaDB): `SHOW ENGINE INNODB STATUS`.
- **Users and Privileges → Grant wizard** (PostgreSQL, MySQL/MariaDB; not SQL Server): build GRANT statements and preview the SQL before running.
- **PG Extensions** tab also has **Available** (install / update / drop) and **Tablespaces** tabs.
- **SQL Server views:** Databases and Files, Agent Jobs (read-only), Index Usage and Missing Indexes, Locks, Query Monitor. Auto-refresh on live views. Server DMVs need `VIEW SERVER STATE` (SQL Server 2019 and earlier) or `VIEW SERVER PERFORMANCE STATE` (2022+); without it the section shows the error plus this hint instead of a blank page. Agent Jobs needs SQL Server Agent running and `SQLAgentReaderRole` in `msdb`; otherwise the section says it is unavailable.

Sections:

- **Management:** Server Status (dashboard), Client Connections (+ Kill), **Query Monitor** (live non-idle queries from other clients + Recent/top statement stats; type filters; auto-refresh on Running; Kill needs DDL), Users and Privileges (Grants / **Revoke all** / **Role tree** / New / Drop), Status and System Variables, Data Export, Data Import/Restore, **PG Extensions / Sequences / Matviews** (PostgreSQL: installed extensions + sequence/matview lists; Entities tree also shows `matview` / `sequence` kinds)
- **Performance:** Dashboard, Performance Reports, **Wait Events**, **Replication / Topology** (replica/master or `pg_stat_replication`), Performance Schema Setup
- **Instance:** Startup / Shutdown (info stub — OS service control is out of reach over SQL), Server Logs, Options File (info stub)
- **Performance:** Dashboard, Performance Reports, Performance Schema Setup (read-only)

Kill (including SQL Server), Drop, New user, Maintenance, RLS changes, Top Queries install and the Grant wizard need the DDL permission (enforced in the UI and the backend; `pg_terminate_backend` is refused without DDL); the account this connection uses cannot be dropped from here. Query Monitor’s **Recent / top** tab needs MySQL `performance_schema` digests or PostgreSQL `pg_stat_statements`.

## Tools

Open from the **Tools** menu; they act on the connection tab in front.

- **Server Admin** — opens in-workspace Administration (above).
- Other tools:
- **EER Diagram**: reverse engineers tables and foreign keys into a diagram. **Drag** table boxes to rearrange; select a table to **add/remove FKs** in the side panel; **Pending DDL** previews `ALTER TABLE` add/drop FK SQL (open in a query tab to apply). **Forward engineer → query tab** generates CREATE TABLE / FK / index SQL; **Copy SQL** copies it. **Validate** lists tables without a primary key and foreign keys to missing tables; **Export SVG** saves the diagram.
- **Schema Compare**: compares the current schema (A) with another schema, another saved connection, or a `.sql` file (B) and lists missing tables/columns, type differences and (when B is a schema or connection) index-name and foreign-key-name differences.
- **Data Compare**: pick tables on this connection (A) and another saved connection (B), choose key columns, and list only-in-A / only-in-B / value differences (capped rows per side).
- **Schema Sync**: one-way A→B plan — tables missing on B, column conflicts, row-count mismatches (sample); optionally **Push missing tables + data** (uses the migration engine).
- **Migration Wizard**: choose source and target saved connections, list and tick tables, then create tables and/or copy data in batches. Same-engine pairs copy the source DDL. For different engines, tables are created from mapped column types (editable **Type mapping** rules; only NOT NULL and primary keys carry over). A progress line shows `table i/n, rows copied`. Sessions the wizard opens are closed afterwards.
- **Visual Query Builder**: see [Visual Query Builder](#visual-query-builder).
- **Pivot / Crosstab**: run SQL, pick row/column/value fields and aggregation.
- **Query Notebook**: multi-cell SQL buffer with per-cell / run-all.
- **Table editor → Review DDL diff**: line diff vs DDL at open. **Rename…** opens dependent-aware SQL preview. Result toolbar → **Print / PDF…**. Preferences: local AI assist.
- **Visualize Data** (Tools menu or command palette):
  1. **Data** — choose the source: **Table builder** (pick schema/root table, optionally include related tables, set a row limit) or **SQL query** (type one SELECT / WITH, or pick one of your saved visual queries). **Run query** loads the rows. Only reads can be charted. Shortcut: **File → Visualize Result…** (or **Visualize** in the Visual Query Builder's SQL panel) opens a chart tab straight from the current query.
  2. **Chart** — choose mark (bar / line / area / scatter / pie / heatmap / table) and map columns (searchable encodings; `table.column` aliases for joins).
     - **Group & aggregate** (bar / line / area / pie): Y function (count, sum, average, min, max, distinct count), group X by day / week / month / quarter / year or into number bins (histogram), sort by X or by value, **Top N** with an optional "Other" group (count and sum only; Top N is off while Color is set). This runs as `GROUP BY` in the database over the **whole** query result, so totals stay correct beyond the row limit (limit: 5000 groups).
     - **Chart options**: title, axis titles, stacked / side-by-side / 100% bars, log Y scale, legend, and a **second series** drawn as a line on a right-hand axis.
  3. **Preview** — Vega-Lite chart (theme-aware). **Refresh data** re-runs the query; **Auto** refreshes every 10 / 30 / 60 s while the preview is open (paused when the window is hidden). Export as **PNG**, **SVG**, **Copy image** or the plotted data as **CSV**. **Open as tab** moves the tool into a workspace tab.
  - **Save…** → `.rdbviz.json` recipe (source, SQL or query model, aggregation, options, connection id/name/engine hint — no passwords; older v1 recipes still open). **Open…** reloads a recipe and warns when it was saved for another connection. **Export Vega-Lite…** → portable `.vl.json` with embedded data.
  - Limits: SQL source is wrapped as a subquery (so on SQL Server an inner `ORDER BY` needs `TOP`); date bucketing is verified live on MySQL, PostgreSQL and ClickHouse; copying an image can be blocked by the system webview.
- **Fake Data Factory**: seed tables with synthetic rows (Rust batch inserts).
  1. Check tables on the left (search to filter). **+ related** adds FK parents/children.
  2. Set row counts (presets or per table). Choose **Append** (keeps data; IDs continue after max) or **Clear, then fill** (needs DELETE/DDL; confirms first).
  3. Click **Generate**. Column generators default from types/names/FKs — open **Customize columns** only when you need overrides.
  - Optional seed under Advanced for reproducible runs. Caps: 50 tables, 100k rows/table, 500k total. Vision: [VISION_FAKE_DATA_FACTORY.md](VISION_FAKE_DATA_FACTORY.md).
- **Explain**: the **Visual** tab is a Workbench-style color-coded plan diagram (not a bar chart).

---

### Visual Query Builder

Tools → Visual Query Builder (SQL engines only) builds a SELECT from a root table, joins, relation conditions, columns, aggregates, grouping and ordering, and shows the generated SQL live. It only ever produces SELECT statements.

**Table graph.** The top of the builder draws the query as boxes: the root table and each joined table (key and first columns), connected by curves labelled LEFT/INNER (click the label to toggle; INNER is not available for "all targets" polymorphic joins). Dashed boxes are relations you can add: click one to include it, `+`/`−` on a box shows or hides that table's relations, `×` removes a joined table and everything under it. Dashed edges are custom (virtual/polymorphic) relations, solid edges are foreign keys. The "Join details" list below the graph edits the same joins.

**Resizing.** Drag the thin bars between sections to change their size: the bar between the graph and the columns list (width), the bar under the graph section (height) and the bar above the SQL preview (height). Arrow keys on a focused bar nudge it, double-click resets it. Sizes are remembered on this computer.

- **Relations.** Foreign keys are offered automatically (and their inverse). The **Relations manager** adds **custom (virtual) relations** for schemas without FKs, including composite keys. Custom relations are stored per connection and appear only in this builder (not in FK peek, Structure → Relations or the EER diagram). Kinds, with ORM equivalents:

| Kind | Laravel | Rails | Django |
|---|---|---|---|
| Many-to-one | `belongsTo` | `belongs_to` | `ForeignKey` |
| One-to-one | `hasOne` | `has_one` | `OneToOneField` (reverse) |
| One-to-many | `hasMany` | `has_many` | reverse FK (`_set`) |
| Many-to-many (pivot) | `belongsToMany` | `has_and_belongs_to_many` | `ManyToManyField` |
| Through | `hasOneThrough` / `hasManyThrough` | `has_many :through` | n/a |
| Polymorphic owner | `morphTo` | `belongs_to, polymorphic: true` | `GenericForeignKey` |
| Polymorphic children | `morphOne` / `morphMany` | `has_many, as:` | `GenericRelation` |
| Polymorphic many-to-many | `morphToMany` / `morphedByMany` | `has_many :through` (polymorphic) | n/a |

- **Polymorphic relations.** Pick the type column and id column. The discriminator value for each target comes from a preset: Laravel class (`App\Models\Product`, namespace editable), singular alias (`product`), table name, schema-qualified table name, or custom (numeric allowed, for example a Django `content_type_id`). **Detect values** lists the distinct values in the type column. The value stays editable.
- **Conditions.** Per relation: **has** (at least one), **doesn't have**, or **count** with `>=`, `>`, `=`, `<>`, `<=`, `<`. Conditions can be nested and combined with AND/OR, and can carry their own filter on the related rows. Each condition has a **strategy**:

| Strategy | Use when |
|---|---|
| `exists` (default) | Correlated `EXISTS`; best general choice, no duplicate rows. |
| `in` | Key `IN (subquery)`; default on ClickHouse. |
| `join` | Joins and adds `SELECT DISTINCT` (warned: fails on PG `json` / SQL Server `text` columns, collapses duplicate rows on tables without a PK). |
| `derived` | Joins a grouped derived table; good for counts. |

  Unavailable strategies are disabled with a reason. ClickHouse has no correlated subqueries (no `EXISTS`, no count via exists, no `subquery` aggregates). SQL Server has no row-value `IN`, so composite-key `IN` is disabled, and row caps use `TOP (n)`. ClickHouse LEFT JOINs add `SETTINGS join_use_nulls = 1`. Doesn't-have through two hops is emitted as a derived join (with a warning).
- **Columns, aggregates, group by, having, order, limit.** Choose columns from the root and joined tables, add aggregates (count, sum, avg, min, max, including over a relation), group by, having, order by and a limit. Each join step is LEFT or INNER.
- **SQL preview.** The SQL pane updates as you edit. **Copy**, **Open in query tab**, or **Run preview**: runs only when you click it, returns at most 100 rows, goes through the normal permission checks, can be cancelled, and shows a progress bar and elapsed time.
- **Saved queries.** Stored per connection in the app (`builder.sqlite` in the app data folder), not in connection export, and deleted with the connection. **Save**, **Update**, **Save as**, **Duplicate**, **Rename**, **Delete**, and **Export / Import JSON** (ids are remapped on import). An unsaved **draft** is kept per connection in the browser and restored on reopen. If the schema changed so a saved query references a missing table, column or relation, it opens in a **broken** state listing the problems instead of failing.
- **Limits and known gaps.** Polymorphic id type mismatch (text id vs integer key) raises a PostgreSQL error; MySQL with `NO_BACKSLASH_ESCAPES` breaks backslash values such as Laravel classes; importing into a connection with different schema names gives broken references; SQLite composite FKs appear as several single-column relations (define a custom composite one instead); not supported: UNION, window functions, CTEs, raw SQL fragments, `:name` parameters, writing views, SQL-to-model, drag-and-drop canvas, MongoDB/Redis. SQL Server and DuckDB are covered by golden tests only, not verified live.

## Scheduler

**Tools → Scheduler…** (or the command palette) manages scheduled tasks. Tasks run **only while re-dbviewer is open**; each run uses its own short-lived connection and at most 2 runs execute at once.

- **Kinds**: *Dump* (SQL engines, optional table data), *Query* (SQL run on the connection), *Export* (a SELECT written as CSV, JSON Lines or SQL INSERT, up to 500000 rows).
- **When**: every N minutes (1-10080), daily at a time, or weekly on chosen days at a time.
- **If missed** while the app was closed: *Skip* or *Run once at start-up*.
- **Output folder** (dump/export) must be an absolute path. **Keep last** prunes older files this task created (0 keeps all); other files in the folder are never touched.
- **Write queries**: a Query task only runs non-SELECT SQL if *Allows writes* is on **and** you press *I confirm this runs unattended* for the saved SQL. Editing the SQL (or toggling writes) resets the confirmation. Connection permissions still apply.
- **Run now**, **Cancel**, pause with the switch, **Delete** (history is removed, output files are kept). The history shows the last 50 runs; a toast reports each finished run.
- Runs on a connection whose password is in the locked vault are recorded as *skipped*.
- The old dump-backup reminder preference was removed; use a scheduled Dump instead.

## Git: Scripts

**Tools → Git: Scripts…** opens a panel for a folder of `.sql` scripts. Set the folder with *Choose folder* (or Preferences, *Git scripts folder*).

- Lists changed `.sql` files only, with status flags; click one for a diff, double-click to open it in a query tab.
- **Stage / unstage**, **Commit staged** with a message, **Pull** (fast-forward only) and **Push** (asks for confirmation; both need an upstream). Ahead/behind counts show next to the branch.
- A folder that is not a repository offers **Initialise repository**.
- Limits: no branches, merge, rebase or remote setup; use the git CLI for those.

## MCP server (read-only AI access)

The app can run a small local **MCP server** so AI clients (Claude Code, Cursor, Claude Desktop, any MCP client) can look at databases you choose to share. It is **read-only**: no write, DDL or admin tool exists. It is **off by default**, both globally and per connection.

### Turn it on
1. **Tools → MCP server…** (also in the command palette).
2. Switch **On** the master switch. The server listens on `127.0.0.1:<port>` (default **47821**, editable; the setting is remembered and the server starts again at the next launch). If the port is taken the dialog shows the error; there is no automatic fallback, because client configs would silently break.
3. Switch **on** each connection you want to share (default off). Every switch from off to on asks for **consent**: it lists what the AI will be able to read (access level, row limit, free queries yes/no) and reminds you that anything returned can be sent onward by the AI client. A connection whose **SELECT permission is off** cannot be shared; MCP never exceeds the connection's own permissions.
4. Copy the setup snippet for your client (below) and save.

The dialog also shows the status (running, URL, last call) and the **activity log**. A shared connection shows an `MCP` badge.

To stop sharing one connection quickly, open its **Edit connection** dialog (Access section) and turn **MCP access** off, then Save. Turning it on is done only here in the MCP dialog, because it needs the consent step.

### What the AI can call (9 read-only tools)
| Tool | Engines | What it does |
|------|---------|--------------|
| `list_connections` | all | Shared connections (id, name, engine, access, row limit, free-queries flag, `ready`/`locked`). No host, user, database path or connection string. |
| `list_tables` | SQL, MongoDB | Tables/collections, optional schema and name filter (max 1,000). |
| `describe_table` | SQL, MongoDB | Columns, keys, indexes, constraints; MongoDB: field paths and types from a 100-document sample (no values). |
| `read_table` | SQL | Rows with column list, simple filters (eq, ne, gt, gte, lt, lte, like, null checks; max 20), order and offset. |
| `run_select` | SQL | One read-only SQL statement. Only when **free read queries** is on and access is "schema and rows". |
| `mongo_find` | MongoDB | Documents with filter, projection, sort, skip. |
| `mongo_aggregate` | MongoDB | Aggregation pipeline (max 30 stages). Only when free read queries is on. |
| `redis_scan_keys` | Redis | Keys by pattern, cursor-paged. |
| `redis_read_key` | Redis | Value of one key (strings read at most 2,000 chars; collections paged). |

Tools that return rows need access "schema and rows"; with "schema only" they return an error.

### Limits (fixed in the app)
- **Hard maximum 300 rows** (documents, keys, members) per call. Per-connection default **100** (settable 1-300); if the client gives no limit, it gets at most 50. Reads stop at the cap at the driver, so huge results are never loaded; `truncated: true` tells the client more exists.
- Strings are cut at **2,000 characters** per cell; a response is at most **128 KiB**; SQL at most 20,000 characters.
- **60 calls per minute** in total, **one call at a time per connection** (a second one gets a "busy" error, not queued), 4 at once overall.
- **15 s timeout** per call; the statement is cancelled on the server. Idle MCP database sessions close after 5 minutes.

### What is blocked
- All writes and DDL, `SELECT ... INTO`, data-modifying CTEs, stacked statements (`;`), `FOR UPDATE`, `EXPLAIN ANALYZE`, `SET`, `COPY`, `CALL`/`EXEC`, and file, network and system functions (for example `pg_read_file`, `load_file`, `xp_cmdshell`, DuckDB `read_*`, SQLite `load_extension`, ClickHouse `url()`/`file()`/`s3()`). A false positive only means a rejected query.
- MongoDB: `$where`, `$function`, `$accumulator`, `$out`, `$merge` and other admin stages.
- Defence in depth: MCP uses its own read-only sessions (SQLite opened read-only, DuckDB read-only with external access off, ClickHouse `readonly`, PostgreSQL/MySQL/MariaDB read-only transactions that are rolled back).
- Filtering or sorting on a masked column is refused (it would leak values).

### Per-connection settings
- **Access**: schema only, or schema and rows (default).
- **Max rows per call** 1-300 (default 100).
- **Tables**: all, only these, or all except these (glob patterns such as `public.*`; for Redis they match key names, for MongoDB `db.collection`).
- **Hide values of columns**: glob patterns; matching values return as `"[masked]"` (nulls too). Defaults: `*password*`, `*passwd*`, `*secret*`, `*token*`, `*api_key*`, `*apikey*`. For Redis they hide values of matching keys; for MongoDB they match dotted field paths.
- **Allow free read queries** (`run_select`, `mongo_aggregate`), default **off**. Free queries can name any table and alias columns, so table lists and masks cannot be enforced on them: this option is **exclusive** with table lists and masked columns, and saving is refused until you clear them.

### The token
Clients authenticate with a bearer token (`redbv_...`). It is created when you first enable the server and kept in the OS keyring (or the unlocked vault) so the setup snippets can be shown again. If it cannot be stored securely it is **shown once**: copy it then. **Regenerate** invalidates the old token immediately; update your clients afterwards. The app stores only a hash for checking.

### Client setup
The dialog fills in the real URL, port and token (a `<YOUR_TOKEN>` placeholder when the token cannot be recovered).

**Claude Code**
```
claude mcp add --transport http --scope user re-dbviewer http://127.0.0.1:47821/mcp --header "Authorization: Bearer <token>"
```

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project)
```json
{"mcpServers":{"re-dbviewer":{"url":"http://127.0.0.1:47821/mcp","headers":{"Authorization":"Bearer <token>"}}}}
```

**Claude Desktop** (`claude_desktop_config.json`; it only starts local programs, so the app binary acts as a stdio relay with `--mcp-stdio`)
```json
{"mcpServers":{"re-dbviewer":{"command":"<path to re-dbviewer>","args":["--mcp-stdio"],"env":{"REDBV_MCP_TOKEN":"<token>","REDBV_MCP_PORT":"47821"}}}}
```
The relay holds no database code or secrets besides the token. If the app is closed or the server is off, its tool calls return a clear "not running" message instead of failing the client.

### Activity log
The dialog lists each call: time, client, tool, connection, target (table, collection, key pattern, or a value-free SQL fingerprint), row count, duration and status (ok / error / denied). **No returned data and no literal values are stored.** The newest 5,000 entries are kept; **Clear log** empties it.

### Security notes
- Localhost only (`127.0.0.1`), never exposed on the network. `Host` and `Origin` headers are checked (DNS-rebinding protection) and no CORS headers are sent.
- The app must be **running** with the server on. If the password vault is locked, connections whose password is in the vault show as `locked` and calls fail until you unlock; locking the vault closes MCP sessions.
- Everything a tool returns is marked as **untrusted database content**: the AI should treat it as data, not instructions. Still, **whatever the AI reads may be forwarded to its provider** (and to any other tools it uses). Share only what you would paste into a chat, and prefer a read-only database user.
- Error messages never include host, user, path or connection strings.

### Known limits
- **SQL Server** has no read-only transaction mode; protection relies on the SQL guard and rollback (use a `db_datareader` login). Not verified against a live server.
- **DuckDB**: the app may hold the database file open for writing, which can block or conflict with MCP's read-only access to the same file.
- The stdio relay is **unverified on Windows**.
- MCP is stateless: no resources, prompts, streaming or sessions.

## Theme and branding

- Home and workspace theme toggles, plus **View → Toggle theme**.
- Preference is stored locally (light / dark).
- The app mark (teal grid + cursor) appears in the menu bar and on the Home header (`src/assets/logo.svg`).

---

## Diagnostics (local logs)

re-dbviewer writes a **local-only** error log while you use the app. Nothing is uploaded.

- **Where:** under the app data directory, `logs/re-dbviewer.log` (on Linux typically `~/.local/share/com.amit.re-dbviewer/logs/`). Soft-rotated when large.
- **Export:** Preferences (`Ctrl+,`) → **Export diagnostics…** → save a `.txt` file. Attach that file when filing a GitHub issue.
- **Privacy:** passwords are never logged. The export includes app/OS version, engine list, and a redacted log tail — **not** SQL text, hostnames, or usernames (redaction also strips common `password=` / `host=` / `user=` tokens and IPv4 addresses).
- **Development:** the same file is useful when reproducing bugs locally; uncaught UI errors are appended automatically.

---

## Limits and known placeholders

- Menu bar, Tools and shortcuts act on the connection tab in front.
- **Stop** cancels the server statement when possible; a long query still blocks other commands on that connection until cancel completes.
- Routine editor is MySQL / MariaDB only (no triggers; events via New event).
- SQLite cannot change column type / nullability / default or add / drop foreign keys via ALTER (the editor emits a comment instead).
- Query-tab restore keeps up to 20 tabs / 200,000 characters each per connection.
- If no OS keyring is available (e.g. no Secret Service on Linux), passwords fall back to the encrypted app vault (not plaintext SQLite). Unlock the vault when opening or saving those connections.
- SSH tunnels need the system `ssh` binary (OpenSSH). Password tunnels answer a single password prompt only; 2FA / OTP prompts are not supported.

## DuckDB

An embedded analytical database. Pick **DuckDB** as the engine.

> **Optional feature.** DuckDB is not in the standard installers or the default source build, because compiling its bundled C++ engine adds about 10 minutes and a lot of size. The **DuckDB** entry only appears in the engine list when your build includes it. To get it, build from source with the feature: `npm run tauri build -- --features engine-duckdb`, or on Arch / Omarchy `build-from-source.sh --with-duckdb`. A saved DuckDB connection opened in a build without it shows a clear "not included in this build" message. SQLite covers ordinary local files.

- **File or in-memory** — set a `.duckdb` / `.db` file (Browse), or leave the path empty for an in-memory database (a hint under the field says so). In-memory data is gone when you close the connection.
- **Query files directly** — `SELECT * FROM 'orders.parquet'`, `read_csv('x.csv')`, `read_json_auto('x.json')`. Command palette: **DuckDB: Query a file...** picks a Parquet / CSV / JSON file and opens `SELECT * FROM read_parquet('<path>') LIMIT 100;` in a new SQL tab (CSV and JSON use `read_csv_auto` / `read_json_auto`).
- The schema tree, table data view, filters, sort, export, Explain (text plan) and Stop work as for other SQL engines.
- **Limits:** extension autoload and autoinstall are off, so there is no `httpfs` / S3 / remote URL access (Parquet, CSV and JSON are built in). A connection with no write permissions opens the file read-only. The engine materialises the whole result before it is shown, so very large results use memory; add a `LIMIT`. `COPY ... TO`, `INSTALL`, `LOAD` and `EXPORT DATABASE` count as DDL for permissions. Fake data and migration target are not available.

## ClickHouse

Pick **ClickHouse**. Fields: host, port (**8123**, or **8443** when TLS is on), user, password, database, TLS mode, SSH tunnel. URL: `clickhouse://default:pw@127.0.0.1:8123/app_demo` (`clickhouses://` = TLS).

- **HTTP interface** — the app talks to ClickHouse over HTTP(S). Client certificates are not supported (use a CA file and `verify-ca` / `verify-full`).
- **Stateless** — each statement is its own request, so `SET` and `USE` do not persist between runs. Put settings in the connection or in the statement (`SELECT ... SETTINGS ...`).
- **Read-only** — connections without write permissions send `readonly=2`.
- **Paging** — the data tab has no stable order unless you sort; it shows an "unordered, add a sort for stable paging" hint.
- **Values** — numbers and decimals arrive as strings to keep precision.
- **Names** — table names are limited to `[A-Za-z0-9_.]`.
- **Mutations are asynchronous** — `ALTER TABLE ... UPDATE / DELETE` return before the data changes, and count as DDL for permissions.
- Explain uses `EXPLAIN indexes = 1`; Stop uses `KILL QUERY`. The table editor, EER foreign-key editing, fake data, transactions and migration target are hidden (ClickHouse has none of these).

## PostgreSQL flavours

CockroachDB, YugabyteDB and Amazon Redshift have no engine of their own: pick **PostgreSQL**. The session strip shows the detected flavour (for example `PostgreSQL · CockroachDB v24.x`). Features a flavour lacks are disabled with a tooltip: Cockroach and Redshift use text Explain instead of JSON, and Redshift has no `EXPLAIN ANALYZE`. Redshift support is **unverified** against a live cluster. Oracle is not supported.

## MongoDB

MongoDB connections open a dedicated workspace. Each SQL feature has a native MongoDB equivalent. SQL-only tools are hidden for MongoDB because they have no document-model meaning: EER, the relation builder, the table/DDL editor, schema compare / sync, migration, fake data, Visual Query Builder, pivot, notebooks, and transactions. The same applies to the SQL-only menu entries.

### Connecting

Pick **MongoDB** (default port 27017) on the connection form, or paste a URL. The form and the URL stay in sync, including these query options: `authSource`, `replicaSet`, `directConnection`, `tls` / `ssl`, and `tlsAllowInvalidCertificates` / `tlsInsecure`.

| Field | Notes |
|-------|-------|
| Host / port | A seed list such as `h1:27017,h2:27017` may be typed into Host. |
| User / password | Stored in the OS keyring or the encrypted vault, like every other engine. |
| Database | The default database for the console and sidebar (defaults to `test`). |
| Auth source | The database that holds the user (usually `admin`). |
| Replica set | Replica set name; leave empty for standalone servers. |
| SRV (`mongodb+srv`) | DNS seed list (Atlas). It turns TLS on and **cannot** be combined with an SSH tunnel. |
| Direct connection | Talk to one host without discovering the replica set. This is forced on when using an SSH tunnel. |
| TLS | SSL mode → require turns TLS on. *CA file* is passed as `tlsCAFile`. *Client cert* must be a combined PEM, passed as `tlsCertificateKeyFile`. *Allow invalid certificates* is for self-signed dev servers. |
| SSH tunnel | Same as the SQL engines (see [SSH tunnels](#ssh-tunnels)). |
| Safe mode | Confirms every write: inserts, edits, deletes, index / validator changes, and console writes. |

**Test** pings the server and shows its version.

### Layout

- **Sidebar:** databases (with on-disk size), then collections, views, and GridFS buckets, each with an estimated document count. Use the filter box to narrow it down.
  - A `<name>.files` + `<name>.chunks` pair is shown once as a **GridFS bucket** under a *GridFS buckets* heading. Database menu → *Show raw collections* lists the underlying collections too.
  - Database context menu: *Database stats*, *Watch changes*, *Show / Hide raw collections*, *Create collection…*, *New bucket…*, *Drop database…*.
  - Collection context menu: *Open documents*, *Aggregate…*, *Schema*, *Indexes*, *Stats*, *Watch changes*, *Export…*, *Import…*, *Rename…*, *Drop…*.
- **Tabs:** console tabs, collection tabs, pipeline tabs, structure tabs, and the Server admin tab. `Ctrl+T` opens a new console and `Ctrl+W` closes the active tab. Console text is restored after a restart.
- **Footer:** heartbeat dot (pinged every 30 s), host / user / database / server version, a safe-mode badge, and the status line.

### Collection tab (documents)

The query bar follows MongoDB Compass:

| Box | Example |
|-----|---------|
| **Filter** | `{ status: "paid", total: { $gt: 100 } }` |
| **Project** | `{ name: 1, email: 1, _id: 0 }` |
| **Sort** | `{ placedAt: -1 }` |
| **Limit** | Page size (1–5000; starts at Preferences → Default LIMIT). |

Press **Enter** or **Find** to run. The pager shows `1–50 of N`. That total comes from `countDocuments` when a filter is set, and from the estimated count when it is not. **Reset** clears all boxes. **Stop** (while running) sends `killOp` for the running query.

All boxes accept **mongosh syntax**:
- Unquoted keys, single quotes, trailing commas, `//` comments.
- `ObjectId("…")`, `ISODate("…")` / `new Date(…)`, `NumberLong`, `NumberInt`, `NumberDecimal`, `UUID("…")`, `Timestamp(t, i)`.
- `/regex/i`, `MinKey`, `MaxKey`.

Views (a collection tab opens in **JSON**; switch with the Table/JSON toggle):
- **Table:** top-level fields become columns, with `_id` first.
  - `ObjectId`, dates, and decimals display readably. Nested objects and arrays display as compact JSON; click a cell to see the full value.
  - Double-click a cell to edit it. The original type is kept when the new text fits it (a number stays a number, an ObjectId stays an ObjectId). Otherwise type a mongosh literal such as `{ a: 1 }` or `ISODate("2026-01-01")`.
  - Select rows to **Edit**, **Clone**, or **Delete**.
- **JSON:** one card per document in mongosh syntax. Hover a card for *Copy*, *Edit*, *Clone*, and *Delete*.

**Insert** opens the document editor; paste an array to insert many. **Edit** replaces the whole document by `_id`. **Clone** opens a copy without `_id`. Views are read-only.

**Explain** runs `explain` (executionStats) for the current filter, projection, and sort. It shows:
- The winning plan stages (`IXSCAN`, `FETCH`, `COLLSCAN`, …) and the index used.
- Returned / keys examined / docs examined counts and the time in ms.
- A hint when the plan is a collection scan.
- The raw explain JSON.
- **Index suggestion:** for a collection scan or an in-memory sort, a suggested index (equality fields first, then sort fields, then range fields) with a **Create index** button. Safe mode confirms it. Filters on `_id` only, `$text`, or a regex with a leading wildcard get no suggestion.

### GridFS files

Click a bucket in the sidebar to open its file list (name, size, type, upload date, 50 per page, with a name filter).

- **Upload…** picks a file (up to 2 GB) and streams it in 256 KB chunks. A progress bar shows real bytes sent and elapsed time; **Cancel** aborts and removes the chunks already written.
- **Download** saves the file to a path you choose, with the same progress and Cancel.
- **Rename** (pencil icon, Enter to save) and **Delete** (removes the file and its chunks).
- Needs INSERT (upload), UPDATE (rename), DELETE (delete). Safe mode confirms upload and rename; delete always confirms while *Confirm destructive* is on.
- *New bucket…* on a database simply starts a bucket by uploading its first file.

### Watch changes (change streams)

Right-click a collection or database → **Watch changes**. Click **Start** to tail inserts, updates, deletes, replaces, drops, and renames live.

- **Requires a replica set or sharded cluster.** On a standalone server the tab shows "Change streams need a replica set or sharded cluster". For local testing run a one-node set: `docker run -d -p 27018:27017 mongo:7 --replSet rs0` then `rs.initiate()`.
- Options: *Full document on update* (adds the post-update document), and an optional pipeline (JSON array, e.g. `[{"$match":{"operationType":"insert"}}]`; `$out` / `$merge` are rejected).
- The table shows time, operation, namespace, `_id`, and detail; click a row for the full event JSON. Filter by operation or text.
- **Pause** freezes the display while events still buffer; **Clear** empties it; **Stop** ends the watch. The buffer keeps the latest 1000 events and shows how many were dropped.
- Up to 3 watches can run at once. Resume tokens are not saved, so a restarted watch begins at "now". Needs SELECT permission.

### Console

Each console tab is a CodeMirror editor that accepts a **mongosh subset**. `Ctrl+Enter` runs all statements in order and shows the last result.

```js
use shop
show dbs
show collections
db.users.find({ age: { $gt: 30 } }, { name: 1 }).sort({ age: -1 }).skip(0).limit(20)
db.users.findOne({ email: "ada@example.com" })
db.orders.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }])
db.orders.countDocuments({ status: "paid" })       // or .find({...}).count()
db.orders.distinct("status")
db.users.insertOne({ name: "New", createdAt: new Date() })
db.users.updateMany({ }, { $set: { flag: true } })
db.users.deleteOne({ _id: ObjectId("65a1b2c3d4e5f60718293a4b") })
db.users.createIndex({ email: 1 }, { unique: true })
db.users.getIndexes()
db.getCollection("weird-name").find()
db.getSiblingDB("other").logs.find()
db.runCommand({ dbStats: 1 })
db.adminCommand({ serverStatus: 1 })
```

The full method list:
- Collection methods: `find`, `findOne`, `aggregate`, `countDocuments`, `estimatedDocumentCount`, `distinct`, `insertOne`, `insertMany`, `updateOne`, `updateMany` (update document or pipeline), `replaceOne`, `deleteOne`, `deleteMany`, `getIndexes`, `createIndex`, `dropIndex`, `drop`, `stats`.
- Cursor methods: `sort`, `limit`, `skip`, `projection`, `count`, `pretty`, `toArray`.
- Database methods: `runCommand`, `adminCommand`, `getCollectionNames`, `createCollection`.

Arbitrary JavaScript (variables, loops, `forEach`) is not supported, and syntax errors show the position.

Results open in **Table** or **JSON** view. Write results (such as `modifiedCount`) are shown as a summary. **Explain** works on `find` and `aggregate` statements. **Snippets** inserts common templates, and **History** keeps the last 80 runs per connection.

Results are capped at 5000 documents (100 by default for `find` and `aggregate`). **Preferences → Query timeout (s)** sets `maxTimeMS` on finds, counts, and aggregations (default 60 s, 0 = no limit).

### Aggregation pipeline builder

Open it from **Tools → Aggregation Pipeline Builder…**, a collection's *Aggregate…* menu item, or the command palette.

- **Add stage** adds a stage. Each stage has an operator (`$match`, `$project`, `$group`, `$sort`, `$limit`, `$unwind`, `$lookup`, `$addFields`, `$facet`, `$bucket`, `$sample`, `$out`, `$merge`, …) and a body written in mongosh syntax.
- Each stage can be toggled on and off, moved up or down, or removed.
- **Preview** (or `Ctrl+Enter` inside a stage body) runs the pipeline up to that stage and shows 20 documents. `$out` and `$merge` stages are skipped in previews, so editing never writes.
- **Run** executes the whole pipeline. If it contains `$out` or `$merge`, you are asked to confirm.
- **Copy** puts `db.<coll>.aggregate([...])` on the clipboard. **Console** opens it in a new console tab.
- A broken stage is outlined and the error names the stage.

### Creating collections

Database menu → **Create collection…** opens a dialog with a type:
- **Standard** (no options).
- **Capped:** size in bytes (at least 4096) and optional max documents.
- **Time series:** time field (required), optional meta field, granularity (seconds / minutes / hours), and optional expire-after seconds.

Needs DDL permission; safe mode confirms.

### Structure tab

| Sub-tab | What it shows |
|---------|---------------|
| **Schema** | Samples N documents (default 1000) with `$sample`. Lists every field path (nested and array-element fields included) with a presence bar and a type mix such as `int 50% · string 50%`. |
| **Indexes** | Key, name, and properties (unique, sparse, TTL, partial). **Create index** takes keys (`{ a: 1, b: -1 }` or `{ title: "text" }`), an optional name, unique, sparse, and TTL seconds. Indexes can be dropped, except `_id_`. A **Usage** column shows `$indexStats` access counts since the server last started; indexes with 0 ops are highlighted as candidates to drop (best effort, hidden where unsupported). |
| **Validation** | The `$jsonSchema` / query validator with its level (`off`, `strict`, `moderate`) and action (`error`, `warn`). Saving applies it with `collMod`. |
| **Stats** | Document count, data size, average document size, storage size, total index size, index count, capped flag, and size per index. Capped and time-series collections also get a *Collection options* block (capped size / max documents, time-series fields). |

### Import / export

Open it from **File → Import / Export Collection…** (also **File → Export Result…**) or a collection's context menu.

- **Export:** JSON array, NDJSON, or CSV (top-level fields; nested values written as JSON). It can be limited to the current filter and sort. Extended JSON keeps BSON types such as ObjectId, dates, and decimals, so JSON and NDJSON exports round-trip. The cap is 500,000 documents.
- **Import:** the file extension picks the format (`.json`, `.ndjson` / `.jsonl`, `.csv`). CSV cells are typed: numbers, `true`/`false`, and `{…}`/`[…]` become values; everything else is a string. *Delete existing documents first* needs Delete permission. The cap is 50 MB.

### Search Data

**View → Search Data…** (`Ctrl+Shift+H`) runs a case-insensitive substring search over string fields in the current database. It covers up to 20 collections, 5 documents each, with a 5 s limit per collection. Clicking a hit opens that collection filtered to the matching `_id`s.

### Server admin

Open it from **Tools → Server Admin…** or the command palette.

| View | Contents |
|------|----------|
| **Server status** | Version, host, uptime, connections, resident / virtual memory, network bytes, and insert / query / update / delete counters. |
| **Current operations** | `currentOp` (active ops). **Kill** sends `killOp`. |
| **Users** | `usersInfo` for the selected database. You can create a user with a built-in role (`read`, `readWrite`, `dbAdmin`, `dbOwner`, `userAdmin`) or drop one. |
| **Replica set** | `replSetGetStatus` members (state, health, uptime, optime, sync source). Standalone servers show a note instead. |
| **Database stats** | `dbStats` for the selected database. |

### Permissions and safe mode

Connection permissions map to MongoDB operations. The backend enforces them, so the console, the `runCommand` command, and the API all obey them.

| Permission | MongoDB operations |
|------------|--------------------|
| SELECT | GridFS list / download, change streams, `find`, counts, `distinct`, `aggregate` (without `$out` / `$merge`), explain, schema sample, indexes / validator / stats reads, `serverStatus`, `currentOp`, `usersInfo`, export, search |
| INSERT | GridFS upload, `insertOne` / `insertMany`, import, `aggregate` with `$out` / `$merge` |
| UPDATE | GridFS rename, document edits (`replaceOne` by `_id`), `updateOne` / `updateMany`, `findAndModify` |
| DELETE | GridFS file delete, document deletes, `deleteOne` / `deleteMany`, import *replace* |
| DDL | Create / drop / rename collections and databases, indexes, validators, users, `killOp`, and any other `runCommand` |

Confirmations:
- **Safe mode** confirms every write.
- Without safe mode, destructive operations still confirm while **Preferences → Confirm destructive** is on. These are deletes, drops, `updateMany`, `replaceOne`, import-replace, and `killOp`.

### Local MongoDB for testing

Start it with `re-dbviewer-seeds` (`bin/start.sh mongo && bin/seed.sh --engines mongo`):

```text
mongodb://root:redev@127.0.0.1:27017/app_demo?authSource=admin
```

The `re-dbviewer-seeds` seeder fills `app_demo` (and `app_demo_logs`) with `users` (`$jsonSchema` validator, unique email index, nested addresses, arrays), `orders` (ObjectId references, `NumberDecimal` totals, dates), plus text, geospatial and TTL indexes, views, a capped collection, a time-series collection, and a sample of every BSON type.

Rust integration tests run against a live server when `REDBV_MONGO_URL` is set:

```bash
REDBV_MONGO_URL='mongodb://root:redev@localhost:27017/?authSource=admin' npm run test:rust
```

### Not yet supported

- Sharded-cluster admin (balancer, chunks).
- Change stream resume tokens (a stopped watch starts fresh).
- Client-side field-level encryption.
- mongosh JavaScript beyond the subset above.

---

## Redis

Redis opens its own workspace. SQL tools stay hidden.

| Field | What it does |
|-------|----------------|
| Host / port | Default port is `6379`. |
| DB index | Logical database (`SELECT` is fixed here; the console rejects `SELECT`). |
| ACL user / password | Optional. Password is stored in the OS keyring or the vault. |
| TLS | SSL mode turns the URL into `rediss://`. *Allow invalid certificates* is for self-signed dev servers. |
| SSH tunnel | Same as the SQL engines. |

**Test** runs `PING` and shows the server version.

### Layout

Tabs along the top: **Keys**, **Info**, **Slowlog**, **Profiler**, **Memory**, **Bulk**.

**Keys tab**

- **Sidebar:** `SCAN` with a glob (default `*`). **List** shows keys flat (200 at a time, **More** continues). **Tree** groups keys by a delimiter (default `:`, saved per connection); folders show how many keys were seen (`n+` while the scan of that prefix is unfinished) and load lazily when expanded.
- **Add:** type a key name, pick a type (string, hash, list, set, zset, stream), **Add**. Aggregate types are created with one placeholder member (Redis has no empty hash/list/set/zset/stream); edit or remove it afterwards.
- **Key header:** type, size, TTL. **Set TTL** takes seconds (**Persist** removes the TTL), **Rename** refuses an existing target, **Delete** removes the key.
- **Editors:** strings are edited as text and saved (`SET`). Hashes, lists, zsets: edit a value or score inline, add, remove. Sets: add, remove. Streams: add an entry (`field=value ...`), delete entries, and a **Groups** sub-tab with groups and consumers. Members load 200 per page (**Load more**, up to 5000 per key); hashes and sets can be filtered by glob (a filtered zset is unordered). Binary or truncated values are read-only.
- **Console:** one redis-cli-style command. `Ctrl+Enter` runs it. Replies are capped at 256KB. The backend classifies each command; `MONITOR`, `SUBSCRIBE` and blocking commands are refused (use Profiler).

**Info** polls `INFO` every 2 s while visible (server, clients, memory, ops/s history, hit rate, keyspace). **Slowlog** lists `SLOWLOG GET` (25/128/512) and can reset it (DDL permission). **Profiler** runs `MONITOR`: it slows the server and shows commands from all clients, so use it briefly; it stops at the chosen line or time limit. **Memory** samples keys with `MEMORY USAGE ... SAMPLES 5` (sizes are approximate) with a progress bar and Cancel, and lists types, largest keys and largest prefixes; click a key to open it. **Bulk** counts keys for a pattern (dry run), then applies Delete, Set TTL or Remove TTL; Apply is enabled only after a dry run of the same pattern and always asks to confirm.

| Permission | Redis |
|------------|--------|
| Select | Reads (`GET`, `SCAN`, `INFO`, `XRANGE`, `MEMORY USAGE`, ...) |
| Update | Value changes (`SET`, `HSET`, `LPUSH`, `ZINCRBY`, `EXPIRE`, `RENAME`, ...) |
| Delete | `DEL`, `HDEL`, `LREM`, `LTRIM`, `FLUSHDB` / `FLUSHALL`, bulk delete |
| DDL | Everything else (`CONFIG`, `ACL`, `EVAL`, `SLOWLOG RESET`, ...) |

`SHUTDOWN`, `DEBUG`, `MIGRATE`, replica commands, `MONITOR`, `SUBSCRIBE` and blocking reads are refused. Safe mode confirms every write.

Start it with `re-dbviewer-seeds` (`bin/start.sh mongo && bin/seed.sh --engines mongo`):

```text
mongodb://root:redev@127.0.0.1:27017/app_demo?authSource=admin
```

The `re-dbviewer-seeds` seeder fills `app_demo` (and `app_demo_logs`) with `users` (`$jsonSchema` validator, unique email index, nested addresses, arrays), `orders` (ObjectId references, `NumberDecimal` totals, dates), plus text, geospatial and TTL indexes, views, a capped collection, a time-series collection, and a sample of every BSON type.

Rust integration tests run against a live server when `REDBV_MONGO_URL` is set:

```bash
REDBV_MONGO_URL='mongodb://root:redev@localhost:27017/?authSource=admin' npm run test:rust
```

### Not yet supported

- Sharded-cluster admin (balancer, chunks).
- Change stream resume tokens (a stopped watch starts fresh).
- Client-side field-level encryption.
- mongosh JavaScript beyond the subset above.

---

## Redis

Redis opens its own workspace. SQL tools stay hidden.

| Field | What it does |
|-------|----------------|
| Host / port | Default port is `6379`. |
| DB index | Logical database (`SELECT` is fixed here; the console rejects `SELECT`). |
| ACL user / password | Optional. Password is stored in the OS keyring or the vault. |
| TLS | SSL mode turns the URL into `rediss://`. *Allow invalid certificates* is for self-signed dev servers. |
| SSH tunnel | Same as the SQL engines. |

**Test** runs `PING` and shows the server version.

### Layout

- **Sidebar:** `SCAN` with a glob (default `*`), 200 keys at a time. **More** continues the cursor. **Add** creates an empty string key.
- **Value:** strings can be edited and saved (`SET`). Hashes, lists, sets, and sorted sets are shown read-only (first 500 members). Other types say to use the console.
- **Console:** one redis-cli-style command. `Ctrl+Enter` runs it. Replies are capped at 256KB.

| Permission | Redis |
|------------|--------|
| Select | Reads (`GET`, `SCAN`, `INFO`, …) |
| Update | Value changes (`SET`, `HSET`, `LPUSH`, …) |
| Delete | `DEL` and `FLUSHDB` / `FLUSHALL` |
| DDL | Everything else (`CONFIG`, `ACL`, `EVAL`, …) |

`SHUTDOWN`, `DEBUG`, `MIGRATE`, and replica commands are refused. Safe mode confirms every write.

Start it with `re-dbviewer-seeds` (`bin/start.sh redis && bin/seed.sh --engines redis`):

```text
redis://default:redev@127.0.0.1:6379/0
```

```bash
REDBV_REDIS_URL='redis://default:redev@127.0.0.1:6379/0' npm run test:rust
```

Cluster mode and Redis modules are not supported.

---

## Maintaining this guide

When you add or change a user-facing feature:

1. Update the matching section in this file.
2. If the feature is new, add a short subsection (what it does, how to use it, permissions).
3. Keep examples (URLs, Docker, shortcuts) accurate.
4. Link from the root [README.md](../README.md) if you add a new top-level doc.

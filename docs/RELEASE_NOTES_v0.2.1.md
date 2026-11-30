# re-dbviewer v0.2.1

Bug-fix release.

## Fixed
- **MySQL / Aurora: crash when opening a table with a functional index.** MySQL 8.0.13+ (and Aurora MySQL 3) report `NULL` as the column name for functional key parts such as `INDEX ((LOWER(name)))`; the table-details query decoded it as a plain string, which panicked and — because release builds aborted on panic — closed the whole app. Such indexes now show as `(expression)`. A live regression test (`tests/mysql_describe_it.rs`) covers functional indexes, generated columns, check constraints, JSON, BIT, ENUM/SET, binary defaults.
- **A panic inside a database command no longer aborts the app.** Release builds now unwind instead of aborting, so an unexpected error in one command fails that command rather than closing the window.

## UI
- The status bar no longer lets a long connection host run over the pagination buttons: the host / version text truncates (full text in the tooltip) and the pagination controls stay visible.
- **Preferences → Sidebar font size** (12–20 px) for the left object browser; the editor font size still only affects the SQL editor.
- The app icon is now the re-dbviewer logo everywhere (window and taskbar icon, AppImage / deb / rpm desktop entry, Windows and macOS installers, browser favicon). The leftover Tauri / Vite template icons are gone.

## Also in this release
- GitHub Actions now use `checkout@v5` / `setup-node@v5` (Node 24 runtime).

Full v0.2.0 notes: [RELEASE_NOTES_v0.2.0.md](RELEASE_NOTES_v0.2.0.md).

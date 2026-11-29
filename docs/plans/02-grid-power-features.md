# Plan 02 — Result grid power features

Status: Planned
Priority: P1 (record view, range aggregates and the value panel are table stakes in DBeaver / DataGrip / TablePlus / Navicat)
Depends on: nothing hard. Plan 06 (virtualization) must build on the index-based selection model defined here (§3.7). Task 7 (backend type fidelity) is independent.

## 1. Goal and user-visible behaviour

The grid gets these behaviours:

- **Cell-range selection:** click a cell, shift-click or drag to make a rectangle, with keyboard navigation.
- **Status strip:** count, non-null, distinct, sum, avg, min and max for the selection.
- **Range copy:** TSV, CSV, JSON or Markdown.
- **Docked side panel with two tabs:**
  - **Record:** the active row as a form. Prev/next row, edit in place, FK links, copy.
  - **Value:** the active cell in full. Pretty / Raw / Tree, wrap, edit + save, hex for binary.

Today's whole-row selection (the `#` column, used by Delete selected rows) keeps working.

### UX sketch

```
┌ # │ id │ name      │ total  │ meta (json) ┐ ┌ [Record] [Value]        × ┐
│ 1 │ 1  │ Ada       │ 12.50  │ {"a":1}     │ │ Row 3 of 100     [‹] [›]  │
│ 2 │ 2 ▐█Grace█████▐█ 40.00 █▌{"b":2}     │ │ id     INT   [ 3        ] │
│ 3 │ 3 ▐█Linus█████▐█  7.25 █▌null        │ │ name   VARCHAR [Linus   ] │
└───────────────────────────────────────────┘ │ owner  🔗 → users  [Open] │
 100 rows · Sel 2×2 · Count 4 · Non-null 4 ·  │ [Copy JSON] [Copy TSV]    │
 Distinct 4 · Sum 47.25 · Avg 23.63 · Min 7.25│                           │
 · Max 40         [⧉ Copy ▾] [▤ Record] [◨ Value]└──────────────────────────┘
```

**Status strip** — this replaces today's `result-summary` line, keeping the same testid and the same "N rows" text first.

- The aggregates appear only when the selection covers 2 or more cells.
- Sum, Avg, Min and Max appear only when every non-null selected value is numeric.
- The right side has three IconTip buttons: **Copy selection** (a menu: TSV / CSV with header / JSON / Markdown), **Record view** and **Value panel**.

**Side panel**

- It is resizable (reuse `ResizeHandle`); the width is remembered in localStorage as `re-dbviewer:grid-panel-width`.
- It is closed by default; the open/closed state and tab are remembered as `re-dbviewer:grid-panel`.
- It follows the **active cell**.
- Empty state: "Select a cell".
- DML results (`rowsAffected`) show no panel and no strip extras.

**Mouse**

- Click a data cell: it becomes the active cell and a 1×1 range.
- Shift-click: extends the range from the anchor.
- Drag with the primary button: extends the range, with auto-scroll at the container edges.
- Click the `#` cell: selects the whole row (today's `handleRowSelect`, keeping Shift and Ctrl).
- Click a header: sorts, unchanged.
- Double-click a cell: inline edit, **only when `onCellEdit` is set** (bug fix, §2).

**Keyboard** — the grid container is `tabIndex=0`, `role="grid"`, with `aria-rowcount` / `aria-colcount`, and the active cell carries `aria-selected`.

| Key | Action |
|-----|--------|
| ← → ↑ ↓ | Move the active cell |
| Shift + arrows | Extend the range |
| Home / End | First / last column |
| Ctrl+Home / Ctrl+End | First / last cell |
| PageUp / PageDown | ±20 rows |
| Tab / Shift+Tab | Next / previous cell, wrapping rows. Focus leaves the grid at the last or first cell. |
| Enter or F2 | Inline edit when editable. Enter in the editor commits and moves down. Esc cancels. |
| Shift+Enter | Toggle the Record panel |
| Ctrl+Shift+V | Toggle the Value panel (`Mod` on macOS) |
| Ctrl+C | Copy the range as TSV, with no header (`Mod` on macOS) |
| Ctrl+Shift+C | Copy the range as TSV with a header row (`Mod` on macOS) |
| Ctrl+A | Select all cells (`Mod` on macOS) |
| Esc | Collapse the range to the active cell, then close the context menu |

Keys are ignored while focus is inside an input, textarea or CodeMirror editor.

## 2. Current state (verified, `src/components/ResultGrid.tsx`)

**Props** (L60–97) — enough for every feature here, with no Workspace change:

- `onCellEdit(rowIndex, column, string)`, `cellOverride`, `onSetNull`
- `foreignKeys`, `onOpenReferenced`, `onLoadReferenced`
- `columnsMeta` (types, `isPk`, `nullable`), `hiddenColumns`
- `selectedRowIndexes` / `onSelectionChange` (controlled by the parent; Delete uses them)

**State and selection**

- `handleRowSelect` (L334) is row-only. The whole `<TableRow onClick>` selects the row; there is no cell selection.
- No keyboard handling exists apart from Esc for the menu (L367).
- The JSON / hex / image / geometry viewers are modal Dialogs (L1331–1384), and the JSON view is read-only.
- `prettyJson` is at L156. `bytesToHexDump`, `classifyCellPreview` and `bytesToImageDataUrl` live in `src/lib/cellPreview.ts`.

**Copy helpers**

- `copyRowsAs` (L385) uses `resultToJson`, `resultToMarkdown` and `resultToTsv` from `src/lib/resultExport.ts`, and `csvFromResult`. Reuse these for range copy.

**Summary line** — `result-summary` at L871.

**Bugs to fix**

- **G1** `rowToTsv` (L169) iterates the full row but labels it with the *visible* column list, so with hidden columns the labels are wrong and hidden values leak into Copy row / Copy selected rows.
- **G2** `onDoubleClick` (L651) opens the inline editor even when `onCellEdit` is undefined (read-only results). The commit then silently does nothing.
- **G3** Cell menu **Edit cell** (L973) seeds the editor from `contextMenu.value` (the raw cell text) and ignores the queued batch value (`cellOverride`). Double-click uses `queued ?? cell`.
- **G4** (backend, verify first) `src-tauri/src/db/engines/postgres.rs` `pg_value` tries bool, i64, f64, String, json and bytes only. tokio-postgres is built without the chrono / uuid features, so `numeric`, `date`, `timestamp(tz)`, `time`, `uuid`, `inet` and `interval` fall through to `Value::Null`. The grid shows **NULL** for real data, which also breaks aggregates and editing. `mssql.rs` `mssql_row_to_json` has the same problem for `decimal`, `datetime2`, `uniqueidentifier` and `money`.
  - Verify in the app with `SELECT 1.5::numeric, now(), gen_random_uuid()` on postgres and `SELECT CAST(1.5 AS decimal(5,2)), SYSDATETIME(), NEWID()` on mssql. Each value should be non-NULL.
- **G5** Binary values arrive as the string `"<blob N bytes>"` from every SQL engine (`sqlite.rs value_to_json`, `postgres.rs`, `mysql.rs`), so **View as hex / image never works on real databases**. Today only base64 or data-URL text matches.
- **Virtualization:** none yet. Every row renders `<TableRow>`. Plan 06 will add it.

## 3. Design

### 3.1 `src/lib/gridSelection.ts` (new, pure)

```ts
export type CellPos = { row: number; col: number };          // row = result row index, col = index into VISIBLE cols
export type GridRange = { anchor: CellPos; focus: CellPos };
export type RangeBounds = { r0: number; r1: number; c0: number; c1: number };

export function bounds(r: GridRange): RangeBounds;
export function inRange(b: RangeBounds, row: number, col: number): boolean;
export function clampPos(p: CellPos, rows: number, cols: number): CellPos;
export type NavKey = "ArrowUp"|"ArrowDown"|"ArrowLeft"|"ArrowRight"|"Home"|"End"|"PageUp"|"PageDown"|"Tab";
/** Next active cell; `null` = Tab left the grid. */
export function moveActive(p: CellPos, key: NavKey, mods: { ctrl: boolean; shift: boolean }, rows: number, cols: number): CellPos | null;
/** Rows×cols subset as a QueryResult (visible columns only) for reuse with resultExport helpers. */
export function rangeToResult(result: QueryResult, visibleCols: { name: string; index: number }[], b: RangeBounds): QueryResult;
export function rangeToTsv(sub: QueryResult, header: boolean): string; // wraps resultToTsv; no-header variant
export type RangeStats = {
  cells: number; nonNull: number; distinct: number;
  numeric: boolean; sum?: number; avg?: number; min?: number | string; max?: number | string;
};
export function rangeStats(sub: QueryResult): RangeStats;
```

**`rangeStats` rules**

- A value is **null** when it is `null` or `undefined`.
- A value is **numeric** when it is a finite `number`, or a string matching `^-?\d+(\.\d+)?([eE][+-]?\d+)?$`. That covers MySQL DECIMAL, which arrives as a string.
- `distinct` uses the `formatCellDisplay` text key, with null counted as its own value.
- `numeric = nonNull > 0` and every non-null value is numeric. Only then are `sum`, `avg`, `min` and `max` set.
- `sum` uses JS `number`. Precision above 2^53 or beyond 15 significant digits is not guaranteed; that is documented.
- **Cap:** when the range covers more than 1,000,000 cells, stats return only `cells`, and the strip shows "Count only (selection too large)".

### 3.2 ResultGrid changes (owner: task 3)

**New internal state**

- `range: GridRange | null`
- `panel: { open: boolean; tab: "record" | "value" }`
- `dragging` ref

**Selection sync**

- Whenever the range changes through a cell interaction, call `onSelectionChange(rows r0..r1)`, so Delete selected rows and Copy selected rows keep working.
- Selecting rows from `#` sets the range to `{c0: 0, c1: cols-1}` over the anchor → clicked row (Shift) or a single row. Ctrl-toggling rows keeps today's behaviour and clears the range.

**Rendering**

- Each cell gets `data-row={i}` and `data-col={ci}`; the mouse handlers read these.
- In-range cells get `bg-primary/15`. The active cell gets `ring-1 ring-inset ring-primary`.
- The full-row highlight stays only for row-mode selection (the range spans every column).
- Cell `onMouseDown`: if the button is 0, not on an FK action button, and not editing, set anchor = focus = pos (or focus only with Shift) and start the drag.
  - `onMouseEnter` while dragging sets the focus.
  - A document `mouseup` ends the drag.
  - Auto-scroll: during the drag, a `pointermove` within 24px of the container edge calls `container.scrollBy`.
- The cell `onClick` stops propagating to the row. Row selection moves to the `#` cell only, plus the row context menu. **Behaviour change:** clicking a data cell no longer full-row-selects. It selects that cell's row through the selection sync above, so Delete still targets it.

**Keyboard and editing**

- `onKeyDown` on the container uses `moveActive`. `scrollIntoView({block: "nearest", inline: "nearest"})` on the `[data-row][data-col]` element goes behind a single `scrollToCell(pos)` function, which plan 06 replaces (§3.7).
- Editing goes through `promptCellEdit` (fixed for G2 and G3). Commit uses `onCellEdit`. After commit, focus goes back to the container and Enter-commit moves the active cell down one row.

**Copy menu** — the cell context menu gets **Copy selection as ▸ TSV / CSV / JSON / Markdown** when the range has more than one cell, reusing `copyRowsAs`-style helpers over `rangeToResult`.

**Bug fixes**

- **G1:** `rowToTsv(row, cols)` maps over `cols` (`cols.map(c => \`${c.name}\t${cellToText(row[c.index])}\`)`).
- **G2:** `onDoubleClick` only fires when `onCellEdit` is set.
- **G3:** the context menu stores `rawValue: queued ?? cell`, and Edit cell uses it.

**Viewer dialogs** — the existing JSON / hex dialogs stay for the context menu, and also get "Open in value panel".

### 3.3 `src/components/grid/GridStatusStrip.tsx` (new)

```ts
type Props = {
  rowCount: number; offset: number; stats: RangeStats | null; selLabel: string | null; // "2×3"
  onCopy: (fmt: "tsv" | "csv" | "json" | "markdown") => void;
  panel: { open: boolean; tab: "record" | "value" };
  onTogglePanel: (tab: "record" | "value") => void;
};
```

- Testids: `result-summary` (root), `grid-agg-<key>`, `btn-grid-copy`, `btn-grid-record`, `btn-grid-value`.
- Text is `text-xs` with `tabular-nums`. Numbers use `toLocaleString(undefined, {maximumFractionDigits: 6})`.
- Clicking an aggregate copies its value (IconTip "Copy").

### 3.4 `src/components/grid/RecordPanel.tsx` (new)

```ts
type Props = {
  result: QueryResult; visibleCols: { name: string; index: number }[]; rowIndex: number; offset: number;
  columnsMeta?: ColumnInfo[] | null; foreignKeys: ForeignKeyInfo[];
  cellOverride?: (rowIndex: number, column: string) => string | undefined;
  onCellEdit?: (rowIndex: number, column: string, value: string) => void;
  onSetNull?: (rowIndex: number, column: string) => void;
  onOpenReferenced?: (table: string, filters: TableFilter[]) => void;
  onNavigate: (rowIndex: number) => void;     // prev/next → moves grid active cell row
  onFocusColumn: (col: number) => void;       // clicking a field label sets active col
};
```

**Layout** — header "Row N of M", plus ‹ › buttons (also Alt+↑ / Alt+↓ while the panel has focus). Below that, one line per visible column:

- name (mono) and type (muted) on the left
- the value on the right, through `renderCellValue`-style text
- `KeyRound` for PK and `Link2` for FK

**Editing**

- Editable when `onCellEdit` is set and the column is not PK.
- The field is an `Input`, or a `textarea` for values longer than 80 chars or containing a newline.
- Commit on Enter (textarea: Ctrl+Enter) or blur, and only when the value changed. Commit calls `onCellEdit(rowIndex, name, text)`, so batch mode queues it and shows it through `cellOverride`.
- A NULL button calls `onSetNull` under the same rules as the context menu: not PK, `nullable !== false`, value not null.

**FK** — FK columns use `fkForColumn` / `fkTargetFromRow` and show an **Open** link that calls `onOpenReferenced`.

**Footer** — Copy row as JSON / TSV, reusing `resultToJson` / `resultToTsv` on a one-row `QueryResult`.

**Testids** — `record-panel`, `record-field-<col>`, `record-prev`, `record-next`.

### 3.5 `src/components/grid/ValuePanel.tsx` (new)

```ts
type Props = {
  value: unknown; column: string; dataType?: string; rowIndex: number;
  editable: boolean; onSave?: (text: string) => void; onSetNull?: () => void;
};
```

**Modes** (a segmented control of Buttons):

| Mode | Shown when | What it shows |
|------|-----------|---------------|
| **Pretty** | JSON detected through `prettyJson` | Pretty-printed JSON |
| **Raw** | Always | Text in a `<textarea className="font-mono text-xs">` |
| **Tree** | JSON | A tiny recursive `<details>`/`<summary>` renderer of at most 40 lines. It caps at 2,000 nodes, then shows "… N more". |
| **Hex** | `classifyCellPreview(value)` is "hex" or "image" | `bytesToHexDump` output, plus an image preview when it is an image |

**Controls**

- A **Wrap** Switch, default on, remembered in localStorage `re-dbviewer:value-panel-wrap`.
- Footer shows the char count (and the byte count for hex).

**Editing** (when `editable`)

- Raw and Pretty textareas are editable, with **Save** (Ctrl+Enter) and **Revert**.
- Save in Pretty mode validates the JSON with `JSON.parse`. An invalid parse shows an inline error, and the user can **Save anyway** as text.
- Save calls `onSave(text)`, which ResultGrid maps to `onCellEdit(rowIndex, column, text)`. That is the existing path, so batch mode, permissions and safe mode all apply.
- **Minify** button: `JSON.stringify(JSON.parse(text))`.
- Binary values and `"<blob N bytes>"` placeholders are read-only, with the note "Binary — editing not supported".
- Large values: textareas render the whole value, with no truncation. CodeMirror is not used, to keep the panel light. JSON lint is done by `JSON.parse` only.

**Testids** — `value-panel`, `value-mode-<m>`, `value-text`, `value-save`.

### 3.6 Backend fidelity fixes

**G4 — postgres**, in `src-tauri/Cargo.toml` / `postgres.rs`:

- Add `with-chrono-0_4` and `with-uuid-1` to the `tokio-postgres` features. `chrono` is already in the tree through tiberius; add `uuid` to the existing `uuid` crate features if needed.
- In `pg_value`, try in this order, before the bytes case:
  - `NaiveDate`, `NaiveDateTime`, `DateTime<Utc>` (RFC 3339 output), `NaiveTime`, `Uuid` — each emitted as a string.
  - `numeric`: a hand-written `FromSql` wrapper `PgNumeric(String)` that accepts `Type::NUMERIC` and decodes the binary format (ndigits, weight, sign, dscale, base-10000 digits) to a decimal string, about 40 lines.
  - Last resort for any other type: `PgText(String)` — a `FromSql` that `accepts` any type and returns `String::from_utf8_lossy(raw)` for types whose binary form is text-like. Otherwise `"<TYPE value>"`, so a value never silently becomes NULL.

**G4 — mssql**: in `mssql_row_to_json`, add `rust_decimal`-free paths:

- `row.try_get::<tiberius::numeric::Numeric, _>(i)` → `to_string()`
- `chrono::NaiveDateTime` / `NaiveDate` / `DateTime<FixedOffset>` → string (tiberius `chrono` is already enabled)
- `uuid::Uuid` → string

Switch to `try_get` so that a type mismatch falls through instead of panicking.

**G5 — binary** (sqlite / postgres / mysql): emit `"\\x" + lowercase hex` for blobs ≤ 64 KiB. Larger blobs keep `"<blob N bytes>"`.

- `src/lib/cellPreview.ts` `asBytes` learns `^\\x[0-9a-f]*$`, which is also PostgreSQL's own bytea text format.
- Export, copy and SQL INSERT then carry the hex text. For PostgreSQL, `'\x…'` inserts round-trip as bytea; for MySQL, documented as text.
- **Ownership:** sqlite.rs, postgres.rs and mysql.rs are shared with any plan touching engines. Coordinate.

### 3.7 Interaction with plan 06 (virtualization)

- Selection, active cell and stats are **index-based** (`CellPos` uses result row indexes), never DOM-based. That is valid when rows are not mounted.
- **Range copy and stats** read from `result.rows`, not the DOM.
- **Scrolling:** every "make visible" call goes through `scrollToCell(pos)`. Plan 06 replaces its body with the virtualizer's `scrollToIndex(pos.row)` plus horizontal scroll from column offsets.
- **Drag-select** uses the `data-row`/`data-col` attributes of the cell under the pointer (`document.elementFromPoint`) during auto-scroll, so it works with recycled rows.
- **Active cell during scrolling:** `aria-activedescendant` is not used, because the active element may be unmounted. Instead the container keeps focus, and a visually hidden live region announces "Row r, column c: value" when the active cell changes.
- **FK peek row:** today an extra `<TableRow>` is rendered after row i. Plan 06 must handle variable row heights or move the peek into the Record panel; the latter is recommended.

### 3.8 Engine notes

- The grid is engine-agnostic. Mongo uses `ResultGrid` in Table mode, and its `onCellEdit` path (if present) is reused unchanged.
- Redis does not use ResultGrid.
- Edits from the Record and Value panels follow whatever `onCellEdit` the parent wired: data tab, editable query result, or Mongo.

## 4. Work breakdown

| # | Task | Owns files | Depends | Size |
|---|------|-----------|---------|------|
| 1 | Pure selection / nav / stats / range-copy lib + tests | `src/lib/gridSelection.ts`, `src/lib/__tests__/gridSelection.test.ts` | — | S |
| 2 | `GridStatusStrip`, `RecordPanel`, `ValuePanel` + component tests | `src/components/grid/*.tsx`, `src/components/grid/__tests__/*.test.tsx` | 1 (types) | M |
| 3 | ResultGrid integration: range, mouse / drag, keyboard, side panel dock, copy menu, G1–G3 | `src/components/ResultGrid.tsx`, `src/components/__tests__/ResultGrid.test.tsx` | 1, 2 | M |
| 4 | Hex detection for `\x…` | `src/lib/cellPreview.ts`, `src/lib/__tests__/cellPreview.test.ts` | — | S |
| 5 | e2e spec (+ mock data for a wider result) | `e2e/grid-power.spec.ts`, `e2e/fixtures/tauriMock.ts` | 3 | S |
| 6 | Docs | `docs/USER_GUIDE.md` | 3 | S |
| 7 | Backend G4: postgres / mssql type fidelity + Rust tests | `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/src/db/engines/postgres.rs`, `src-tauri/src/db/engines/mssql.rs` | — | M |
| 8 | Backend G5: blob → `\x` hex (≤ 64 KiB) | `src-tauri/src/db/engines/sqlite.rs`, `mysql.rs` (+ postgres.rs **after** 7) | 4; serialize with 7 | S |

- Tasks 1, 4 and 7 run in parallel. Task 2 can run in parallel once task 1's types are fixed in this doc.
- Task 3 is the only writer of `ResultGrid.tsx`. **Plan 06 must not edit ResultGrid until task 3 lands.**
- `Workspace.tsx` is untouched by this plan.

## 5. Testing

### Unit — `gridSelection.test.ts`

- `bounds` normalizes reversed anchor / focus.
- `moveActive`:
  - clamps at the edges
  - Tab wraps to the next row and returns `null` at the last cell
  - Shift+Tab mirrors that
  - Ctrl+Home / Ctrl+End
  - PageDown ±20, clamped
- `rangeToResult` uses visible columns only (hidden columns are excluded).
- `rangeToTsv` with and without a header; tabs and newlines inside values are escaped per `resultToTsv`.
- `rangeStats`:
  - mixed null: `nonNull`
  - distinct with duplicates
  - numeric strings `"12.50"` + `7` → sum 19.5
  - any non-numeric text → `numeric: false` with no sum
  - an all-null column → `numeric: false`
  - min / max for negatives
  - the 1,000,000-cell cap

### Unit — `cellPreview.test.ts`

`"\\x89504e47…"` is classified as image, and `"\\xzz"` as null.

### Component tests

- **ResultGrid.test.tsx** (extend):
  - click + shift-click selects a 2×2 range and the strip shows `Count 4`
  - Ctrl+C invokes `copyText` with TSV
  - arrow keys move `aria-selected`
  - double-click on a read-only grid does not render an input (G2)
  - Copy row with a hidden column excludes it (G1)
  - batch: Edit cell from the menu is seeded with the queued value (G3)
  - Enter on an editable grid opens the editor, and Enter commits through `onCellEdit` and moves down
- **RecordPanel.test.tsx:**
  - renders every visible column
  - next / prev call `onNavigate`
  - editing a field calls `onCellEdit` once with the new text
  - a PK field is read-only
  - the FK Open link calls `onOpenReferenced` with the filters
- **ValuePanel.test.tsx:**
  - JSON → the Pretty tab is the default
  - the Tree shows keys
  - Save with invalid JSON shows an error, and Save anyway calls `onSave`
  - Minify
  - binary → the hex tab is shown and it is read-only
  - Wrap toggle

### e2e — `e2e/grid-power.spec.ts`

Use the data tab of `users` (mock `PREVIEW`). For aggregates, add a mock branch in `run_sql` for the exact SQL `SELECT 12.5 AS a, 7 AS b`, returning `{columns:["a","b"], rows:[[12.5,7],["40.00",null]]}`. In mock code, double every backslash, and use no backticks and no `${`.

1. Click cell (1, name), shift-click (2, name). `grid-agg-count` = 2 and `grid-agg-distinct` = 2.
2. Run the numeric query and select all with Ctrl+A. Sum = 59.5, Avg ≈ 19.83, Non-null 3.
3. Ctrl+C: the last `write_clipboard` text contains `12.5\t7`.
4. `btn-grid-record`: `record-panel` shows `id` = 1. `record-next` shows 2. Edit `name` and blur: `lastInvokes` contains the UPDATE `run_sql` (the data tab editing path).
5. `btn-grid-value` on the name cell: `value-text` shows `Ada`. Edit and save: the update is invoked.
6. Keyboard: focus the grid, press ArrowDown and ArrowRight, and check the active cell moved (`aria-selected` on `[data-row="1"][data-col="1"]`).
7. Read-only query result: double-click opens no input, and the Record fields are disabled.

### Real database

Use the seeded containers, password `redev`, database `app_demo`.

**PostgreSQL** (`docker exec redbv-postgres psql -U postgres -d app_demo`):

- Create the test table:
  ```sql
  CREATE TABLE IF NOT EXISTS grid_probe (
    id serial PRIMARY KEY,
    amount numeric(10,2),
    at timestamptz DEFAULT now(),
    u uuid DEFAULT gen_random_uuid(),
    doc jsonb,
    b bytea
  );
  INSERT INTO grid_probe (amount, doc, b)
  VALUES (12.50, '{"a":[1,2]}', '\x89504e47'), (7.25, NULL, NULL);
  ```
- In the app, open `grid_probe`:
  - `amount`, `at` and `u` are not NULL (G4)
  - selecting `amount` gives Sum 19.75
  - the Value panel on `doc` shows Pretty / Tree
  - `b` shows the Hex mode (G5)
  - edit `doc` in the Value panel and save, then check with `SELECT doc FROM grid_probe WHERE id=1;`
- Clean up afterwards: `DROP TABLE grid_probe;`

**MySQL** (`docker exec redbv-mysql mysql -uroot -predev app_demo`):

- Open a table with a DECIMAL column (for example `SELECT CAST(12.5 AS DECIMAL(6,2)) a UNION ALL SELECT 7`). Selecting the column gives Sum 19.5, which shows numeric-string handling.
- Run batch edits from the Record panel. **Apply** issues one UPDATE per row; verify with `SELECT`.

**Keyboard-only pass:** Tab into the grid, then use arrows, Shift+arrows, Ctrl+C, Enter edit and Esc, and check focus never gets lost.

## 6. Docs (`docs/USER_GUIDE.md`)

- **Table data view → Grid:** add
  - Selecting cells (click, shift-click, drag, Ctrl+A)
  - Keyboard navigation (the table of keys)
  - The status strip aggregates (rules: numeric only when every value is numeric, the cap, JS precision)
  - Copy selection formats
  - **Record view** and **Value panel** (modes, editing goes through the same edit / batch path, binary is read-only)
  - Fix the description of row selection (the `#` column selects whole rows)
- **SQL editor → Cell viewers:** mention the Value panel, and hex for `\x…` binary values ≤ 64 KiB.
- **Shortcuts dialog list** (`ShortcutsDialog.tsx`, owned by task 3 if edited): add the grid keys.
- **Limits:** a blob over 64 KiB is still a placeholder.

## 7. Acceptance criteria

- [ ] Click / shift-click / drag rectangles work. The `#` column still selects rows, and Delete selected rows targets the range's rows.
- [ ] The status strip shows count, non-null and distinct for any selection of 2 or more cells. Sum, avg, min and max appear only for all-numeric selections, including numeric strings.
- [ ] Ctrl+C copies the range as TSV. The menu also offers CSV with a header, JSON and Markdown. Hidden columns are never included.
- [ ] Record panel: prev / next, editable fields through `onCellEdit` (batch-aware), NULL button, FK Open, copy row.
- [ ] Value panel: Pretty / Raw / Tree / Hex, wrap, Save through `onCellEdit`, JSON validation with an override, binary read-only.
- [ ] Keyboard: arrows, Shift-extend, Home / End, PageUp / PageDown, Tab, Enter / F2 edit, Esc, Ctrl+A, Ctrl+C. Inputs are never hijacked.
- [ ] G1–G3 are fixed, with tests. G4: PG numeric / timestamptz / uuid and MSSQL decimal / datetime2 / uniqueidentifier display real values. G5: small blobs show hex.
- [ ] No Workspace.tsx change. `npm test`, `npm run test:rust`, `npm run build` and `npm run test:e2e` are green. The docs are updated.

## 8. Risks, non-goals, deferrals

**Risks**

- ResultGrid is already 1,389 lines. That's why the panels and the strip go in `src/components/grid/`; only the wiring goes in ResultGrid.
- The data-cell click semantics change (cell instead of row). Covered by docs and e2e.
- Performance: rendering the range highlight is O(visible cells) per change. Fine with today's page sizes (≤ 500 rows); plan 06 virtualizes.
- G5 changes exported text for blobs (from a placeholder to hex). That's strictly more information; note it in the release notes.

**Non-goals**

- Multi-rectangle (Ctrl+drag) selections
- Fill-down / paste a range into cells (multi-cell write)
- Editing binary
- CodeMirror-based JSON editing in the panel
- Column-wise stats over the whole table (server-side)
- Transposed "record mode" replacing the grid (the side panel covers it)
- Fetching full blobs larger than 64 KiB on demand (`fetch_cell` command): deferred until asked

## 9. Effort and order

**M** (about 1.5–2 weeks with the backend tasks). Order:

1. Tasks 1, 4 and 7 in parallel
2. Task 2
3. Task 3
4. Task 8 (after 7)
5. Tasks 5 and 6

Plan 06 starts on ResultGrid only after task 3 merges.

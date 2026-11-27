# Plan 03 — Import data wizard (CSV / TSV / JSON / Excel → SQL table)

Status: Planned
Priority: P1. Today's import is a raw append with no preview, no mapping, no progress and no error report.
Depends on: plan 01 task 2 (`sqlLiteral` emits `N'…'` on mssql; without it, non-ASCII text into mssql is mangled). Its `src/pages/Workspace.tsx` task must be serialized with plan 01 task 5.

**Scope:** SQLite, PostgreSQL, MySQL/MariaDB and SQL Server. MongoDB keeps `MongoImportExportDialog`. Redis is out of scope.

## 1. Goal and user-visible behaviour

The wizard has one dialog with three steps. It imports a file into an existing table or a **new** table, with:

- format, encoding and delimiter detection
- a preview
- column mapping and type inference
- conflict handling
- batched writes with real progress and cancel
- a validation / dry-run summary
- a downloadable error report

### Entry points

These replace today's items:

| Where | Item | Replaces |
|-------|------|----------|
| Sidebar table **⋯** | **Import data…** (target = that table) | "Import from File…" (`Workspace.tsx:4029`) |
| Data-tab gear | **Import data…** (target = open table) | "Import CSV (append)", "Import CSV (replace all rows)…", "Import JSON (array of objects)" (L5760–5771) |
| **+** next to Entities | **Import file as new table…** | — |

### UX sketch

```
┌ Import data · users ──────────────────────────────────────── × ┐
│ (1 Source) ─ (2 Mapping) ─ (3 Review & import)                  │
│ File  [/home/…/users.csv      ] [Browse]   1.2 MB · 10,240 rows │
│ Format [CSV ▾] Encoding [UTF-8 ▾] Delimiter [, ▾] Quote [" ▾]   │
│ (●) First row is header   Sheet [Sheet1 ▾] (xlsx only)          │
│ ┌ preview: first 20 rows (table, mono, text-xs) ─────────────┐  │
│ └────────────────────────────────────────────────────────────┘  │
│                                         [Cancel]  [Next →]      │
└─────────────────────────────────────────────────────────────────┘
Step 2: Target (●) Existing [users ▾]  ( ) New table [name____]
        Source column │ → Target column [▾ / Skip] │ Type (new table only) │ Sample
        Options: Empty → NULL (on) · Trim (on) · "NULL"/\N → NULL (off)
        On conflict [Insert (error on duplicate) ▾ | Skip duplicates | Upsert]  Key [id ▾]
        Transaction [All or nothing ▾ | Commit each batch, skip bad rows]
        ( ) Empty the table first (needs DELETE)
Step 3: Summary: 10,240 rows · 3 mapped / 1 skipped · 12 warnings (show) · DDL preview (new table)
        ( ) Dry run — run inside a transaction and roll back
        [Download error rows]  ████████░░ 7,500 / 10,240 · 73%  [Cancel]   [Import]
```

### States

| State | What the user sees |
|-------|--------------------|
| **No file yet** | Next is disabled, with the hint "Choose a CSV, TSV, JSON, NDJSON or Excel file". |
| **Parsing** | `Progress` with the percentage of bytes parsed, plus Cancel. |
| **Parse error** | An `Alert` naming the line number. |
| **Mapping invalid** | Inline message, Next disabled. Cases: no mapped columns; two sources mapped to one target; a NOT NULL target with no default left unmapped (that one is a warning). |
| **Validation** | Rows with problems are listed (the first 50), with the total count. Problems: number into a numeric column fails to parse; value longer than `varchar(n)`; NULL into NOT NULL; duplicate key inside the file (upsert / skip). |
| **Running** | `Progress` determinate on rows done / total, plus `useElapsedSeconds`. Cancel stops after the in-flight batch, calls `cancel_query`, and rolls back in all-or-nothing mode. |
| **Done** | `notify.success("Imported N rows into T")` with skipped / failed counts. The dialog stays on step 3 with a summary and **Download error rows** (CSV of the failed source rows plus an `_error` column, through `saveTextFile`). The data tab refreshes. |
| **Failed (all or nothing)** | Rolled back. `notify.error` with the first error and the row number. Error rows can be downloaded. |

## 2. Current state (verified)

**Rust**

- `src-tauri/src/lib.rs:504` `import_table_csv(table, csv, mode)` calls `session.rs:348`. That function:
  - uses `parse_csv` (`transfer.rs:82`), which supports only the comma delimiter and requires the header names to equal the table columns
  - runs one `INSERT` per row, with no batching and no transaction, on the active connection only
  - escapes values with `'` doubling only, so on MySQL a value with `\` breaks the literal (bug)
- `lib.rs:525` `read_text_file` uses `read_to_string` and has a 50 MB cap, so non-UTF-8 files fail. There is no byte reader, so `.xlsx` can't be read at all.
- `permissions.rs:46` `classify_sql`:
  - the multiple-statement check counts `;` **including inside string literals**, so a batch INSERT whose value contains `;` is rejected as "multiple statements" (bug; it also hits plan 01 parameter values)
  - `MERGE` is classified `Other`, which needs DDL
  - `INSERT … ON CONFLICT DO UPDATE` / `ON DUPLICATE KEY UPDATE` needs only INSERT permission (gap)
- `transfer.rs:153` `split_sql_statements` is quote-aware. Reuse it.

**TypeScript**

- `src/lib/importJson.ts` `jsonToInserts` does chunked multi-row INSERTs through `sqlLiteral`, matching keys to columns case-insensitively.
- `src/lib/excelExport.ts:28` `queryResultFromXlsx(buf)` reads the first sheet only and is unwired.
- `src/lib/dbApi.ts` has `quoteIdent`, `sqlLiteral` and `describeTable`.
- `src/lib/tableDdl.ts:137` `buildCreateTableSql(engine, table, EditableColumn[])` plus `columnTypeOptions(engine)` (`columnTypes.ts`).
- `ExportDataDialog.tsx` is the pattern to copy: phases, `Progress`, a `runId` stale guard, cancel, `notify`, `saveTextFile`.
- `Workspace.tsx`:
  - `importCsv` L2413, `importJson` L2455, `importCsvIntoTable` L2770
  - `confirmDestructive` / `askNative` L1849 / L1860
  - `txActive` state, used by the Begin / Commit / Rollback toolbar
- `e2e/fixtures/tauriMock.ts`: `read_text_file` returns `"id,name\n1,Ada\n"` and `import_table_csv` returns 2.

**Dependencies**

- `xlsx@0.18.5` (npm) has public advisories: CVE-2023-30533 (prototype pollution when *reading* files, fixed in 0.19.3) and CVE-2024-22363 (ReDoS, fixed in 0.20.2). Parsing user-chosen files puts the read path in scope. See question Q2.

## 3. Design

### 3.1 Rust (small)

1. **`read_bytes_file(path: String) -> Result<tauri::ipc::Response, String>`** in `lib.rs`:
   - `std::fs::metadata` cap of 50 MB (`IMPORT_BYTES_CAP`), then `std::fs::read`, then `tauri::ipc::Response::new(bytes)`. JS receives an `ArrayBuffer` with no JSON number array.
   - Register it in `generate_handler!`.
   - TS wrapper: `src/lib/fileApi.ts`, `export const readBytesFile = (path: string) => invoke<ArrayBuffer>("read_bytes_file", { path });`
   - The error message never echoes file contents.
2. **`permissions.rs`:**
   - Replace the `;` counting with `split_sql_statements(trimmed).len() > 1`, keeping the compound-CREATE exemption.
   - Add `"merge"` to the `first_keyword` match, mapped to a new check that requires `allow_insert && allow_update`.
   - For `SqlKind::Insert`, when the lowercased SQL with string literals stripped (a helper that blanks out `'…'`) contains `on duplicate key update` or `do update`, also require `allow_update`.
   - Unit tests in the existing `mod tests`.
3. **`import_table_csv` and `parse_csv`:** the UI stops calling `import_table_csv`. **Decision Q1:** delete the command, `Session::import_table_csv`, its unit-test block and the mock case, and keep `parse_csv` only if something else uses it. Recommended: yes, delete. "Extend" is satisfied by moving parsing to TS, where the preview needs it anyway.

No new import command. Batches go through the existing `run_sql`, which already enforces permissions and the cancel token per statement, and transactions use the existing `BEGIN` / `COMMIT` / `ROLLBACK` through `run_sql`, the same as the Tx toolbar.

### 3.2 `src/lib/importParse.ts` (new, pure)

```ts
export type ImportFormat = "csv" | "tsv" | "json" | "ndjson" | "xlsx";
export type ParseOptions = {
  format: ImportFormat; encoding: string;            // TextDecoder label: utf-8 | utf-16le | windows-1252 | iso-8859-1 | shift_jis …
  delimiter: string; quote: '"' | "'" | ""; header: boolean; sheet?: string;
};
export type ParsedTable = { columns: string[]; rows: (string | null)[][]; warnings: string[] };

export function guessFormat(path: string): ImportFormat;           // by extension; .txt → csv
export function decodeBytes(buf: ArrayBuffer, encoding: string): { text: string; bomEncoding?: string; lossy: boolean };
export function sniffDelimited(sample: string): { delimiter: string; quote: '"' | "'" | ""; header: boolean };
export async function parseFile(buf: ArrayBuffer, o: ParseOptions, onProgress?: (frac: number) => void, signal?: AbortSignal): Promise<ParsedTable>;
export function listSheets(buf: ArrayBuffer): string[];
```

**Decoding**

- A BOM (UTF-8 / UTF-16LE / UTF-16BE) overrides the chosen encoding, and the UI shows it as the selected encoding.
- Decoding uses `TextDecoder(enc, { fatal: true })`. On failure it retries non-fatally, sets `lossy`, and the UI suggests windows-1252.

**Delimited text**

- **Sniffing:** over the first 64 KB, the candidates are `,`, `;`, `\t` and `|`. Pick the one whose per-line count (outside quotes) is the same and greater than 0 across the most of the first 20 lines.
  - **Header guess:** true when the first row is all non-numeric and unique, and some later row has a numeric field where the first row has text.
- **Parser:** a state machine handling quote doubling, embedded newlines, CRLF and a trailing newline.
  - It yields every 5,000 rows (`await new Promise(r => setTimeout(r))`), calling `onProgress(pos / len)` and checking `signal.aborted`.
  - Empty cells stay `""`. Normalization happens later.
  - Rows shorter or longer than the header are padded with `""`, or truncated with a warning that gives the line number.
  - With no header, the columns are named `column_1…n`.
  - Duplicate or empty header names become `name_2` or `column_k`, with a warning.

**JSON and NDJSON**

- JSON: an array of objects. NDJSON: one object per line.
- The columns are the union of keys in first-seen order.
- Nested objects and arrays become `JSON.stringify`, numbers and booleans become `String(v)`, and `null` stays `null`.

**Excel** — calls `queryResultFromXlsx(buf, sheet)`, with `excelExport.ts` extended to an optional `sheet` parameter and `listSheets`. Cells come back as strings (`raw: false`), and null stays null.

### 3.3 `src/lib/importPlan.ts` (new, pure)

```ts
export type ConflictMode = "insert" | "skip" | "upsert";
export type TxMode = "all" | "batch";               // all-or-nothing | commit each batch, skip bad rows
export type ColumnMap = { source: string; target: string | null; newType?: string };  // target null = skip
export type ImportOptions = {
  emptyAsNull: boolean; trim: boolean; nullTokens: boolean;  // "NULL" and \N → null
  conflict: ConflictMode; keyColumns: string[]; tx: TxMode; truncateFirst: boolean; batchSize: number; // default 500
};
export type InferredType = "integer" | "bigint" | "decimal" | "float" | "boolean" | "date" | "datetime" | "text";
export function inferColumnType(values: (string | null)[]): { kind: InferredType; maxLen: number; precision?: number; scale?: number };
export function sqlTypeFor(engine: string, t: ReturnType<typeof inferColumnType>): string;
export function autoMap(sourceCols: string[], targetCols: ColumnInfo[]): ColumnMap[];    // case-insensitive, then snake/space-normalized
export function normalizeValue(v: string | null, o: ImportOptions): string | null;
export type RowIssue = { row: number; column?: string; message: string };       // row = 1-based source data row
export function validateRows(rows: (string|null)[][], maps: ColumnMap[], sourceCols: string[], target: ColumnInfo[] | null, o: ImportOptions): RowIssue[];
export function buildBatchSql(engine: string, table: string, cols: string[], rows: (string | null)[][], target: ColumnInfo[] | null, o: ImportOptions): string;
export function createTableSql(engine: string, table: string, maps: ColumnMap[], pk: string[]): string;  // via buildCreateTableSql
export function errorRowsCsv(sourceCols: string[], rows: (string|null)[][], issues: RowIssue[]): string;
```

**Type inference**

- It samples up to 10,000 non-null values per column, ignoring empty strings.
- `integer` means every value matches `^-?\d+$` and fits in int32. Anything wider is `bigint`. More than 18 digits is `text`, and so is a value with a leading zero such as `007`.
- `decimal`: `^-?\d+\.\d+$`, keeping precision and scale (precision ≤ 38).
- `float`: exponent form.
- `boolean`: every value is in `true/false/yes/no/t/f`, case-insensitively.
- `date`: `YYYY-MM-DD`.
- `datetime`: ISO `YYYY-MM-DD[ T]HH:MM(:SS(.f)?)?(Z|±hh:mm)?`.
- Anything else is `text`.

| kind | sqlite | postgres | mysql/mariadb | mssql |
|------|--------|----------|---------------|-------|
| integer / bigint | INTEGER | INTEGER / BIGINT | INT / BIGINT | INT / BIGINT |
| decimal(p,s) | NUMERIC | NUMERIC(p,s) | DECIMAL(p,s) | DECIMAL(p,s) |
| float | REAL | DOUBLE PRECISION | DOUBLE | FLOAT |
| boolean | INTEGER | BOOLEAN | TINYINT(1) | BIT |
| date | TEXT | DATE | DATE | DATE |
| datetime | TEXT | TIMESTAMP | DATETIME | DATETIME2 |
| text (maxLen ≤ 255) | TEXT | VARCHAR(255) | VARCHAR(255) | NVARCHAR(255) |
| text (> 255) | TEXT | TEXT | LONGTEXT | NVARCHAR(MAX) |

The type stays editable per column; the dropdown uses `typeSelectOptions(engine, current)`. New tables get no PK unless the user ticks key columns, which become the `PRIMARY KEY`.

**Literal rules** in `buildBatchSql`:

- `null` → `NULL`.
- When the target type is numeric (from `ColumnInfo.dataType` or the new type) and the value matches the numeric regex, emit it unquoted.
- When the target is boolean-ish on mysql or mssql (`tinyint(1)` / `bit`), true/yes/t become `1` and false/no/f become `0`. On PostgreSQL the value is passed as text, because `'yes'` is valid for boolean.
- Everything else uses `sqlLiteral(value, engine)`. That gives quote doubling, MySQL backslashes and the mssql `N'…'` prefix (plan 01). Quoted text literals coerce on all four engines for int, date, json and similar columns.

**SQL per engine and conflict mode** — `K` is the key columns, `C` the mapped columns, `U = C \ K`.

| Engine | insert | skip duplicates | upsert |
|--------|--------|-----------------|--------|
| sqlite, postgres | `INSERT INTO t (C) VALUES (…),(…)` | `… ON CONFLICT (K) DO NOTHING` | `… ON CONFLICT (K) DO UPDATE SET u = EXCLUDED.u, …` (`DO NOTHING` when U is empty) |
| mysql, mariadb | same | `… ON DUPLICATE KEY UPDATE k1 = k1` (needs UPDATE perm; see §3.1) | `… ON DUPLICATE KEY UPDATE u = VALUES(u), …` |
| mssql | same (≤ 1000 rows per VALUES) | `INSERT INTO t (C) SELECT C FROM (VALUES …) AS s (C) WHERE NOT EXISTS (SELECT 1 FROM t WHERE t.k = s.k AND …)` | `MERGE INTO t AS tgt USING (VALUES …) AS src (C) ON tgt.k = src.k … WHEN MATCHED THEN UPDATE SET tgt.u = src.u WHEN NOT MATCHED THEN INSERT (C) VALUES (src.c…);` (a trailing `;` is required) |

Conflict-mode rules:

- `K` must be the table's PK, or a unique index from `describeTable().indexes` (`unique: true`). Otherwise skip and upsert are disabled, with the tooltip "Needs a primary key or unique index". For a new table, K comes from the ticked PK columns.
- **Duplicate keys inside the file**, in skip or upsert mode, are collapsed before batching: the last row wins for upsert and the first row wins for skip. Each removed row is reported as a warning. PostgreSQL fails "ON CONFLICT DO UPDATE command cannot affect row a second time" otherwise.
- **MySQL caveat:** `ON DUPLICATE KEY` matches *any* unique key, not only K. That is documented.

### 3.4 Run algorithm (in the dialog)

```
validate → (new table) run CREATE TABLE (own statement, before any transaction; MySQL DDL auto-commits)
→ if truncateFirst: confirm + DELETE FROM t (needs DELETE)  [inside tx when tx=all]
→ if tx=all and !txActive: BEGIN (mssql: BEGIN TRAN)
→ for each batch of batchSize rows (mssql ≤ 1000):
     sql = buildBatchSql(...); await runSql(sql)
     ok → done += n; setProgress({done, total})
     error: tx=all → ROLLBACK (unless txActive), record issue for the batch's first row, stop
            tx=batch → retry each row of the batch alone; failing rows → issues; continue
     cancelled (runId changed) → stop; tx=all → ROLLBACK
→ tx=all and !txActive: dryRun ? ROLLBACK : COMMIT
→ summary { processed, failed, skippedInFile, durationMs }; onImported() refreshes data tab + schema (new table)
```

- **Cancel:** bump `runId`, then call `invoke("cancel_query", {})` for the in-flight batch.
- **Dry run:** forced to `tx=all`, then ROLLBACK at the end. It is disabled for a new table (MySQL DDL can't be rolled back) and warns on MySQL when the table engine is not InnoDB; `information_schema.tables.ENGINE` is skipped and the warning is generic.
- **`txActive`** (a user-opened transaction): the wizard never BEGINs, COMMITs or ROLLBACKs. It shows the note "Runs inside your open transaction — Commit or Rollback from the toolbar".
- **Safe mode:** when `connection.config.safeMode` or the confirm-destructive preference is on, one `askNative` confirmation runs before writing: "Import 10,240 rows into users (upsert on id)? Empty table first: yes". Permission gating in the UI:
  - INSERT is required
  - upsert, and skip on MySQL, also need UPDATE
  - empty first needs DELETE
  - a new table needs DDL
  
  The backend `run_sql` enforces the same rules again.

### 3.5 `src/components/ImportDataDialog.tsx` (new)

```ts
export type ImportDataDialogProps = {
  open: boolean; onClose: () => void;
  engine: string; connectionId: string;
  /** Preselected target; null = "new table" mode. */
  table: string | null;
  tables: string[];                                   // existing tables (refs) for the target picker
  permissions: Permissions; safeMode: boolean; confirmDestructive: boolean; txActive: boolean;
  runSql: (sql: string) => Promise<QueryResult>;      // Workspace passes (sql) => invoke("run_sql", { sql })
  describe: (table: string) => Promise<TableDetails>;
  confirm: (message: string, title: string) => Promise<boolean>; // askNative
  onImported: (info: { table: string; rows: number; created: boolean }) => void;
};
```

- **Components:** `ui/dialog`, `ui/table`, `NativeSelect`, `Switch`, `Input`, `Collapsible` (for warnings and the DDL preview), `Progress`, `Alert`, `Badge`, `IconTip` for the icon buttons. Text is at least `text-xs`, and the preview and SQL use the mono font. Theme tokens only.
- **File pick:** `open()` from `@tauri-apps/plugin-dialog`, with filters `csv, tsv, txt, json, ndjson, jsonl, xlsx, xls`.
- **Re-parsing:** changing the format, encoding, delimiter, quote, header or sheet re-parses. A `runId` guard drops stale parses, the same as ExportDataDialog.
- **Test ids:**
  - `import-dialog`, `import-file`, `import-format`, `import-encoding`, `import-delimiter`, `import-header`
  - `import-preview`, `import-next`
  - `import-target-new`, `import-target-table`, `import-new-name`
  - `import-map-<source>`, `import-type-<source>`
  - `import-conflict`, `import-key`, `import-tx`, `import-truncate`, `import-dry-run`
  - `import-validation`, `import-run`, `import-progress`, `import-cancel`, `import-errors-download`

### 3.6 Edge cases

- **Table names with a schema** (`public.users`, `dbo.x`): use `quoteIdent(engine, ref)`, which splits on `.`. A new table name is validated against `^[A-Za-z_][\w$]*(\.[A-Za-z_][\w$]*)?$`, and the user is warned if it already exists in `tables`.
- **Generated, identity or serial columns:** they are mapped like any other column. If the user maps into an mssql IDENTITY column, the DB error is shown with the hint "unmap the identity column". `SET IDENTITY_INSERT` is not automated.
- **Number formats:** `1,234.50` and decimal commas are not converted. They are reported by validation for numeric targets.
- **Very wide rows:** the batch size is reduced automatically so each statement stays at most 4 MB of SQL text: `batch = min(batchSize, floor(4e6 / avgRowLen))`.
- **SQLite:** keep the default batch of 500. It has a statement length limit of 1 GB and no host-parameter issue, because literals are used.

## 4. Work breakdown

| # | Task | Owns files | Depends | Size |
|---|------|-----------|---------|------|
| 1 | `read_bytes_file` command + wrapper + register | `src-tauri/src/lib.rs`, `src/lib/fileApi.ts` | — | S |
| 2 | Permissions: quote-aware multi-statement, MERGE, upsert needs UPDATE (+ tests) | `src-tauri/src/db/permissions.rs` | — | S |
| 3 | Parsing lib + xlsx sheet support + tests | `src/lib/importParse.ts`, `src/lib/excelExport.ts`, `src/lib/__tests__/importParse.test.ts`, `src/lib/__tests__/excelExport.test.ts` | — | M |
| 4 | Plan lib (inference, mapping, validation, SQL builders, error CSV) + tests | `src/lib/importPlan.ts`, `src/lib/__tests__/importPlan.test.ts` | plan 01 task 2 (for mssql N'' expectation only) | M |
| 5 | Wizard dialog + component test | `src/components/ImportDataDialog.tsx`, `src/components/__tests__/ImportDataDialog.test.tsx` | 1, 3, 4 | M |
| 6 | Workspace wiring: 3 entry points, remove `importCsv` / `importJson` / `importCsvIntoTable` and the `jsonToInserts` import, render dialog, refresh on import | `src/pages/Workspace.tsx` | 5; **serialize with plan 01 task 5** | S |
| 7 | Remove the old `import_table_csv` (if Q1 = yes): command, session fn, Rust test block; drop `importJson.ts` + test if unused | `src-tauri/src/db/session.rs`, `src-tauri/src/db/transfer.rs` (only if `parse_csv` becomes unused), `src/lib/importJson.ts`, `src/lib/__tests__/importJson.test.ts` | 6 | S |
| 8 | e2e + mock | `e2e/import-wizard.spec.ts`, `e2e/fixtures/tauriMock.ts` | 6 | S |
| 9 | Docs | `docs/USER_GUIDE.md` | 6 | S |

- Tasks 1–4 run in parallel.
- `lib.rs` is also touched by any plan that adds commands. Task 1 only appends one fn and one `generate_handler!` entry, so merge conflicts are trivial.
- Task 7 shares `lib.rs` with task 1 (it removes `import_table_csv` from the handler), so run task 7 after task 1.

## 5. Testing

### Unit — `importParse.test.ts`

Sniffing and decoding:

- `,`, `;`, tab and `|` are sniffed correctly
- the header guess is true for `id,name\n1,Ada` and false for `1,Ada\n2,Bob`
- quoted fields with an embedded delimiter, newline and doubled quote
- CRLF, a trailing newline, and short or long rows (padding plus a warning with the line number)
- duplicate or empty header names are renamed
- a UTF-8 BOM is stripped
- UTF-16LE bytes with a BOM decode
- invalid UTF-8 → `lossy: true` with windows-1252 suggested

Formats and parsing:

- JSON array → union of keys, with nested values stringified
- NDJSON with a blank line
- a non-array JSON → error
- xlsx: a workbook built with `resultToXlsxBuffer` round-trips, and `listSheets` returns its names
- aborting the signal stops `parseFile`
- the progress callback reaches 1

### Unit — `importPlan.test.ts`

Inference:

- `inferColumnType`: int vs bigint boundary; `007` → text; decimal precision and scale; boolean set; date; datetime with `Z`; mixed → text
- `sqlTypeFor`: the table above, for each engine

Mapping and values:

- `autoMap`: case-insensitive match, `First Name` → `first_name`, unknown → skip
- `normalizeValue`: trim, empty → null, `\N` → null

Validation:

- `validateRows`: a non-numeric value into INT; a NULL into NOT NULL; a length over `varchar(5)`; a duplicate key in the file

`buildBatchSql`, one golden string per engine × mode (12 cases), plus:

- numbers unquoted for numeric targets
- mysql backslash escaping
- mssql `N'é'`
- mssql MERGE ends with `;`
- in-file key dedupe (last wins for upsert, first wins for skip)

`createTableSql` and `errorRowsCsv`:

- `createTableSql` with a PK
- `errorRowsCsv` gets the `_error` column and quoting

### Rust — `permissions.rs`

- `INSERT INTO t VALUES ('a;b')` is allowed
- `SELECT 1; SELECT 2` is still rejected
- `MERGE …` needs insert + update
- `INSERT … ON CONFLICT (id) DO UPDATE …` with update disabled → Err
- `INSERT … VALUES ('do update')` with update disabled → Ok, because literals are stripped
- `ON DUPLICATE KEY UPDATE` gated

### Component — `ImportDataDialog.test.tsx`

`invoke` is mocked: `read_bytes_file` returns CSV bytes, and the `runSql` prop is a spy.

1. Pick a file: the preview shows 2 rows. Next shows a mapping that is auto-matched to `describe` columns.
2. Import calls `runSql` with `BEGIN`, then one INSERT batch, then `COMMIT`. Progress reaches 100%, and `onImported` is called with `rows: 2`.
3. tx=all with the batch failing → `ROLLBACK` and an error shown. With a download, `saveTextFile` receives an `_error` CSV.
4. tx=batch with one bad row → the row-by-row retry; the summary shows 1 imported and 1 failed.
5. Cancel mid-run (a deferred promise) → `cancel_query` is invoked, then `ROLLBACK`.
6. Without the UPDATE permission, the upsert option is disabled. In safe mode, `confirm` is called before any write.
7. New table: the DDL preview contains `CREATE TABLE`, and `runSql` receives the CREATE first.
8. Dry run → ends with `ROLLBACK`, and the toast says "Dry run".

### e2e — `e2e/import-wizard.spec.ts`

Mock changes in `tauriMock.ts` (a template literal: double every backslash, and use no backticks or `${` in mock code or comments):

- add `case "read_bytes_file": return new TextEncoder().encode("id,name\\n3,Linus\\n4,Ken\\n").buffer;`
- remove the `import_table_csv` case if task 7 lands

`e2e.dialogOpenResult` is set to `"/tmp/users.csv"`.

1. Sidebar `users` ⋯ → **Import data…** → the preview shows `Linus` → Next → Next → Import. `lastInvokes` contains `run_sql` calls with `BEGIN`, an `INSERT INTO \`users\`` containing `'Linus'`, and `COMMIT`. The success toast is visible.
2. Gear → Import data… → set On conflict to Upsert with key `id` → the SQL contains `ON DUPLICATE KEY UPDATE`.
3. The restricted connection: the Import data menu items are disabled (no INSERT).
4. `failRunSql` flag → error shown, then `ROLLBACK` is invoked.
5. Entities **+** → Import file as new table → name `people` → the CREATE TABLE is invoked before the INSERT.

### Real database

Use the seeded containers, password `redev`, database `app_demo`.

**Fixtures** — create these files in a scratch folder:

- `ok.csv`: 10,000 rows of `id,email,amount,created_at,active`, generated with `seq` and `awk`
- `semi.csv`: a `;` delimiter, windows-1252 `é`
- `bad.csv`: a row with `amount = abc` and a duplicate id
- `data.xlsx`: exported from the app with Export data → Excel
- `nested.json`: an array of objects with a nested object

**MySQL** (`docker exec -it redbv-mysql mysql -uroot -predev app_demo`):

- Import `ok.csv` as new table `imp_probe`, with `id` as the key. Check `SELECT COUNT(*), SUM(amount) FROM imp_probe;` against `awk -F, 'NR>1{s+=$3} END{print NR-1, s}' ok.csv`.
- Re-import with Upsert after changing the amounts. The count is unchanged and the sum is updated.
- Import `bad.csv` with all-or-nothing: the count is unchanged (rolled back). With commit-each-batch: the bad row is in the error CSV and the others are inserted.
- Import a value containing `a;b` and `back\slash`, then check with `SELECT email FROM imp_probe WHERE email LIKE '%;%' OR email LIKE '%\\\\%';`.
- Cancel at about 30% on a 200k-row file with all-or-nothing → the count is unchanged.

**PostgreSQL** (`docker exec -it redbv-postgres psql -U postgres -d app_demo`):

- The same as MySQL, plus check the inferred types with `\d imp_probe`: `numeric(…)`, `timestamp`, `boolean`.
- Skip duplicates on `id`.
- Dry run → `SELECT count(*)` is unchanged.

**SQLite:** import into a fresh file DB.

**Safe mode:** confirmation appears once. **Read-only connection:** the entry points are disabled, and forcing the import errors from the backend.

**Cleanup:** `DROP TABLE imp_probe;` on both.

## 6. Docs (`docs/USER_GUIDE.md`)

- **Import and export:** rewrite the Import rows of the table, and add an **Import data** subsection covering:
  - the entry points
  - formats and encodings
  - detection, header and sheet
  - mapping and new-table type inference (the table)
  - conflict modes, with the per-engine notes (MySQL any-unique-key, the MSSQL MERGE limit and identity columns)
  - transaction modes, dry run and cancel
  - error rows download
  - permissions and safe mode
  - limits: 50 MB file, in-memory parse, no number-locale conversion
- **Table data view → Settings (gear):** replace the three import rows with "Import data…".
- **Schema tree:** replace "Import from File… (CSV append)".
- **Objects:** the "Gear → Import CSV (replace all rows)" sentence becomes the "Empty table first" option.
- MongoDB / Redis: state that the wizard is SQL-only.

## 7. Acceptance criteria

- [ ] CSV, TSV, JSON, NDJSON and XLSX (sheet pick) import into an existing table or a new table on SQLite, PostgreSQL, MySQL/MariaDB and SQL Server.
- [ ] The delimiter, quote, header and BOM are auto-detected and can be overridden. Non-UTF-8 encodings are selectable. The preview shows 20 rows.
- [ ] The mapping auto-matches, allows skipping, and blocks duplicate targets. A new table has editable inferred types and a DDL preview.
- [ ] Insert, skip and upsert produce the per-engine SQL in §3.3. Keys are validated against the PK or a unique index. In-file duplicates are handled.
- [ ] Real progress (rows done / total), cancel with rollback, all-or-nothing vs commit-each-batch, dry run, and an error-rows CSV.
- [ ] Permissions are checked in the UI and the backend (upsert needs UPDATE, MERGE gated, `;` inside literals no longer rejected). Safe mode confirms once.
- [ ] Old CSV / JSON import menu items are gone. Docs are updated. `npm test`, `npm run test:rust`, `npm run build` and `npm run test:e2e` are green.

## 8. Risks, non-goals, deferrals

**Risks**

- **Memory:** a 50 MB CSV is parsed whole in the webview, at about 3× its size in memory. Acceptable for v1. Streaming parse and batch insert in Rust (`import_file(path, opts)` plus `Channel<Progress>`) is deferred until users hit the cap.
- **xlsx CVEs:** see Q2.
- **MySQL non-transactional engines:** rollback can't undo writes there. Warned, not detected.
- **Quoted literals vs native types:** relies on server coercion. Exotic types (PostgreSQL arrays, enums, geometry) need their own text input forms, and that is documented.

**Non-goals**

- Multi-file or multi-table import
- Fixed-width text
- XML
- Transform expressions per column
- A date-format picker
- Locale number parsing
- Scheduled imports
- Import into views
- MongoDB (it has its own dialog) and Redis

## 9. Effort and order

**M**, upper end (about 1.5–2 weeks). Order:

1. Tasks 1, 2, 3 and 4 in parallel
2. Task 5
3. Task 6 (after plan 01 task 5)
4. Task 7
5. Tasks 8 and 9

**Open questions** (defaults in bold):

- Q1: delete `import_table_csv`? → **Yes.**
- Q2: upgrade SheetJS to 0.20.3 from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` (not on npm) before shipping xlsx import? → **Yes.** It is a one-line `package.json` change, and export keeps working.

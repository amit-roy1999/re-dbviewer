# Plan 01 — SQL query parameters / variables

Status: Planned
Priority: P1 (DataGrip / DBeaver / TablePlus all prompt for `:name` variables)
Depends on: nothing. Touches `src/pages/Workspace.tsx`, which plan 03 also edits, so the Workspace tasks of 01 and 03 must not run at the same time (see §4).

## 1. Goal and user-visible behaviour

When you run SQL from a Query tab that contains named parameters, the app asks for their values first, puts them into the SQL as safe literals, and runs the final SQL. This works the same way for Run, Run selection, Run script, Explain, Export data (query source) and History.

Supported syntaxes (the same on every SQL engine):

| Syntax | Example | Notes |
|--------|---------|-------|
| `:name` | `WHERE id = :id` | Identifier `[A-Za-z_][A-Za-z0-9_]*`. Skipped when it follows `:` (`::text` cast), an identifier character or a digit (`a[1:n]`), and when the next character is `=` (MySQL `:=`). |
| `${name}` | `LIMIT ${n}` | Same identifier rules. |

Not supported: bare `$name` (clashes with PostgreSQL `$1` and `$tag$` dollar quoting) and `@name` (SQL Server / MySQL session variables are real server-side variables and must reach the server unchanged). `?` placeholders are also not supported.

Nothing is detected inside `'…'`, `E'…'`, `"…"`, `` `…` ``, `[…]` (mssql), `$$…$$` / `$tag$…$tag$` (postgres), `-- …`, `# …` (mysql/mariadb) or `/* … */`.

### UX sketch

```
┌ Query parameters ──────────────────────────────── × ┐
│ 2 parameters in this statement                       │
│ Name        Type      Value                    NULL  │
│ :user_id    [Auto ▾]  [ 42                  ]  ( )   │
│ :status     [Text ▾]  [ active              ]  ( )   │
│ ▸ Preview SQL  (Collapsible, read-only mono, 2k chars)│
│ ⚠ Raw values are inserted as typed SQL (only if Raw) │
│                         [Cancel]  [Run ⏎]            │
└──────────────────────────────────────────────────────┘
```

- **Entry points:** none of its own. The dialog appears whenever a Query-tab action finds at least one parameter. The confirm button is labelled for the action: **Run**, **Run script**, **Explain** or **Export…**.
- **States:**
  - **Prefill:** values remembered for this connection are filled in, and focus goes to the first value box. Enter confirms; Esc cancels and nothing runs (status bar: "Cancelled").
  - **Validation error:** shown inline under the field (for example "Not a number"), and the confirm button stays disabled.
  - **Empty value:** valid. With type Text it becomes `''`. NULL is only used when the switch is on.
- **Type options (NativeSelect):** `Auto` (default), `Text`, `Number`, `Boolean`, `List`, `Raw SQL`.
- **Duplicates:** a parameter used more than once is listed once, and the same value is used everywhere it appears.
- **Script:** all parameters across all statements of the script share one dialog.
- **Preference:** Preferences → **Query parameters** (Switch, default on). When it is off, nothing is detected and SQL runs unchanged.
- **Unchanged:** SQL with no parameters runs exactly as it does today, with no dialog and no extra delay.

## 2. Current state (verified)

- `src/pages/Workspace.tsx`
  - `execute(id, stmt)` at L1893 runs `run_sql`, then `pushHistory`, `setQ({lastSql})` and `detectEditMeta`.
  - `runSql()` at L1973: `editorStatement()` (L1962, selection or statement under the cursor via `sqlToExecute`), then `confirmDestructive([stmt])` (L1849), then `execute`.
  - `runScript()` at L1986: `splitStatements`, `confirmDestructive(stmts)`, then a loop of `run_sql` plus `pushHistory`.
  - `explainSql()` at L2101: `buildExplainSql(engine, stmt, analyze)`.
  - `openExportForActive()` at L2370 builds `ExportSource{kind:"query", sql}`, which feeds `<ExportDataDialog>` (L5831).
  - The keymap is at L794 (`Mod-Enter`). The Run button testid is `btn-run-query` (L4535).
- `src/lib/sqlStatement.ts`: `splitStatements` understands `'`, `"`, `--` and `/* */` only. It has no backticks, no dollar quotes and no `#`. It is not reused for scanning because it doesn't track offsets.
- `src/lib/dbApi.ts:54`: `sqlLiteral(v, engine)` handles NULL, number, boolean (PG `TRUE`/`FALSE`, otherwise `1`/`0`) and string (`''` escaping, plus `\\` for MySQL). **Gap:** there is no `N'…'` prefix for SQL Server, so non-ASCII text is mangled in a varchar literal.
- `src/lib/queryHistory.ts` stores `{sql, ok, durationMs, message}` per connection.
- `src/lib/preferences.ts` holds local prefs and is used by `PreferencesDialog.tsx`.
- **Backend:** `session.rs:238` `run_sql_on` calls `assert_sql_allowed(perms, sql)` on the exact text received. Engines run raw text:
  - postgres: `client.query(sql, &[])`
  - mysql: `query_iter`
  - mssql: `simple_query`
  - sqlite: `prepare` / `execute`
- **Missing:** detection, dialog, substitution and the preference.

### Why literal substitution, not driver binding

Literal substitution is the decision for v1, for these reasons:

1. tokio-postgres binds typed `ToSql`. A `&str` bound to an `int4` parameter fails with "error serializing parameter", so we would need a type for every parameter.
2. tiberius `simple_query` has no binding. Switching to `query(sql, params)` changes the result-set path.
3. Explain, Export, History and Safe-mode confirmation all need the final SQL **text** anyway.
4. `assert_sql_allowed` already classifies the final text.

All values go through `sqlLiteral`, which escapes them. Nothing is concatenated unescaped except the explicit **Raw SQL** type, which is guarded (§3.4). Driver binding is deferred (§8).

## 3. Design

### 3.1 `src/lib/sqlParams.ts` (new, pure)

```ts
export type ParamType = "auto" | "text" | "number" | "boolean" | "list" | "raw";
export type ParamValue = { type: ParamType; value: string; isNull: boolean };
export type ParamRef = { name: string; start: number; end: number; syntax: "colon" | "brace" };

/** Occurrences in source order; ignores strings, quoted identifiers, comments, casts. */
export function findParams(sql: string, engine: string): ParamRef[];
/** Distinct names across statements, first-seen order. */
export function paramNames(stmts: string[], engine: string): string[];
/** Validation message or null. */
export function validateParam(v: ParamValue): string | null;
/** One literal for the engine. Throws on invalid input. */
export function paramLiteral(v: ParamValue, engine: string): string;
/** Replace right-to-left using findParams offsets. Missing name → throws. */
export function substituteParams(sql: string, values: Record<string, ParamValue>, engine: string): string;
export function loadParamValues(connectionId: string): Record<string, ParamValue>;
export function saveParamValues(connectionId: string, v: Record<string, ParamValue>): void;
```

**Scanner** — one forward pass with states `code | single | double | backtick | bracket | dollar(tag) | line | block`:

| Quoting / comment | Rule |
|-------------------|------|
| `'…'` | `''` is an escaped quote. On mysql/mariadb, `\'` is also escaped. |
| Backticks | mysql/mariadb only. |
| `[…]` | mssql only. |
| Dollar quotes | postgres only. Open on `$tag$` where tag is `[A-Za-z_]\w*` or empty, and only when the previous character is not an identifier character. |
| `#` line comment | mysql/mariadb only. |

In `code` state:

- `:` matches when `sql[i+1]` is an identifier start, `sql[i-1]` is not in `[:\w]`, and `sql[i+1] !== "="`.
- `${` matches when it is followed by an identifier and then `}`.

**`paramLiteral`** — NULL wins over every type: `isNull` → `NULL`.

| Type | Output |
|------|--------|
| `number` | Must match `^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$`, otherwise error. Emitted as typed (string kept, so no float rounding). |
| `auto` | The number form when the value matches the same regex (a leading zero such as `007` is Text), otherwise `sqlLiteral(value, engine)`. |
| `text` | `sqlLiteral(value, engine)`. |
| `boolean` | Accepts `true/false/1/0/yes/no` case-insensitively, otherwise error. Then `sqlLiteral(bool, engine)`. |
| `list` | Split on `,`, trim each item, apply `auto` per item, join with `", "`. An empty list is an error ("List needs at least one value"). The user writes `IN (:ids)`. |
| `raw` | Value as typed (see §3.4). |

**Storage** — `localStorage` key `re-dbviewer:query-params:<connectionId>`, holding `Record<name, ParamValue>`.

- Keep at most 200 names; the most recently used win.
- Values longer than 10,000 chars are not saved.
- Every access is wrapped in try/catch, like `queryHistory.ts`.

### 3.2 `src/lib/dbApi.ts` — fix `sqlLiteral` for SQL Server

For mssql, when the string contains any character above `\u007f`, return `N'…'`. This also benefits importJson, columnCopy and plan 03.

### 3.3 `src/components/QueryParamsDialog.tsx` (new)

```ts
export type QueryParamsRequest = {
  names: string[];
  initial: Record<string, ParamValue>;
  engine: string;
  /** Statements, for the preview. */
  stmts: string[];
  confirmLabel: string; // "Run" | "Run script" | "Explain" | "Export…"
};
export function QueryParamsDialog(props: {
  request: QueryParamsRequest | null;
  onSubmit: (values: Record<string, ParamValue>) => void;
  onCancel: () => void;
}): JSX.Element;
```

- **Primitives:** compose from `ui/dialog`, `ui/table`, `ui/input`, `ui/native-select`, `ui/switch`, `ui/collapsible`, `ui/alert` and `ui/button`. Text is at least `text-xs`; names and values use the mono font.
- **Test ids:**
  - `query-params-dialog`
  - `param-value-<name>`, `param-type-<name>`, `param-null-<name>`
  - `param-preview`, `param-submit`
- **Behaviour:**
  - The preview is `substituteParams` over the statements joined with `;\n`. When it throws, the preview shows the error.
  - Toggling NULL disables the value box.
  - When any type is Raw SQL, an `Alert` (warning) is shown.

### 3.4 Workspace integration (single helper)

```ts
/** null = user cancelled. Returns statements unchanged when there are no params or the pref is off. */
async function resolveParams(stmts: string[], confirmLabel: string): Promise<string[] | null>
```

It is promise-based: it stores `{request, resolve}` in state and `<QueryParamsDialog>` resolves it. Steps:

1. Call `paramNames`. If the list is empty, return `stmts`.
2. Open the dialog with `loadParamValues(connection.id)` merged over defaults `{type:"auto", value:"", isNull:false}`.
3. On submit, call `saveParamValues` and then `stmts.map(s => substituteParams(s, values, engine))`.
4. **Raw guard:** if any Raw value was used, run `splitStatements` on each substituted statement. If one statement became more than one, refuse with the error "Raw parameter value produced several statements". Show it with `setError` and `notify.error`, and return null.

Call sites:

| Action | Change |
|--------|--------|
| `runSql` | `stmt = (await resolveParams([stmt], "Run"))?.[0]`. Return on null. Then `confirmDestructive` and `execute` on the **substituted** text. |
| `runScript` | `stmts = await resolveParams(stmts, "Run script")` before `confirmDestructive`. `lastSql` stays the editor text (unchanged behaviour). |
| `explainSql` | Substitute `stmt` before `buildExplainSql`. |
| `openExportForActive` | Substitute `sql` before `setExportDlg`. The Export dialog then shows the final SQL. A table source has no parameters and is unchanged. |
| **History** | Automatic: `execute`, `runScript` and `explainSql` already push the text they ran, which is now the substituted SQL. That is deliberate: replaying a history row reproduces exactly what ran. There is no schema change to `HistoryEntry`. |
| **Safe mode / permissions** | `confirmDestructive` sees the substituted text, and the backend `assert_sql_allowed` checks the same text. There is no backend change. |

**Out of scope:** Query Notebook, Pivot, Visualize, the Relation builder and snippets. Snippets keep their insert-time `${table}` replacement. Note that `${table}` is substituted when the snippet is inserted, so it never reaches the runner as a parameter.

### 3.5 Preference

`src/lib/preferences.ts`: add `queryParams: boolean` (default `true`). `PreferencesDialog.tsx` gets one Switch, "Detect :name and ${name} query parameters".

### 3.6 Edge cases

- A parameter inside a CTE, a subquery or after `::` (`:id::int` substitutes `:id` and keeps the `::int` cast) works.
- A JSON path in a string (`'$.a'`) and PostgreSQL `jsonb ? 'k'` are untouched.
- A time literal outside a string such as `12:30` is not matched, because the previous character is a digit.
- PostgreSQL `ARRAY[1:2]` slices are not matched. `arr[:n]` **is** treated as a parameter. That is accepted and documented; the workaround is to turn the preference off.
- MySQL with `NO_BACKSLASH_ESCAPES` turns `\\` into two backslashes. That is a known limit of `sqlLiteral`, documented.
- PostgreSQL with `standard_conforming_strings = off` is not supported; it is the default `on` since 9.1.
- mssql: Unicode strings get the `N` prefix (§3.2).

## 4. Work breakdown

| # | Task | Owns files | Depends | Size |
|---|------|-----------|---------|------|
| 1 | Scanner, literal, substitute, storage + unit tests | `src/lib/sqlParams.ts`, `src/lib/__tests__/sqlParams.test.ts` | — | M |
| 2 | mssql `N'…'` in `sqlLiteral` + test | `src/lib/dbApi.ts`, `src/lib/__tests__/dbApi.test.ts` | — | S |
| 3 | Dialog component + component test | `src/components/QueryParamsDialog.tsx`, `src/components/__tests__/QueryParamsDialog.test.tsx` | 1 (types only; can stub) | S |
| 4 | Preference flag + switch | `src/lib/preferences.ts`, `src/components/PreferencesDialog.tsx`, `src/lib/__tests__/preferences.test.ts` | — | S |
| 5 | Workspace wiring (`resolveParams`, 4 call sites, dialog render) | `src/pages/Workspace.tsx` | 1, 3, 4 | S |
| 6 | e2e spec + mock tweak | `e2e/query-params.spec.ts`, `e2e/fixtures/tauriMock.ts` (only if needed; see §5) | 5 | S |
| 7 | Docs | `docs/USER_GUIDE.md` | 5 | S |

Tasks 1–4 can run in parallel. Task 5 is the only one that writes `Workspace.tsx`; **serialize it with plan 03 task 6**, which also edits `Workspace.tsx`.

## 5. Testing

### Unit — `sqlParams.test.ts`

`findParams`:

- finds `:id` and `${n}`
- ignores `'a :x'`, `"col:x"`, a backtick `:x` (mysql), `[a:x]` (mssql), `-- :x`, `/* :x */`, `# :x` (mysql only), and `$$ :x $$` / `$f$ :x $f$` (postgres)
- ignores `a::text`, `@x := 1`, `12:30`, `$1`
- `:id::int` → one ref, `id`
- reports correct offsets

The remaining functions:

- `paramNames` dedupes across statements in first-seen order.
- `paramLiteral`:
  - auto: `42` → `42`, `007` → `'007'`, `a'b` → `'a''b'`
  - number: rejects `1e`
  - boolean: `yes` → `TRUE` on postgres, `1` on mysql
  - list: `1, a` → `1, 'a'`
  - null wins over every type
  - mysql backslash: `a\b` → `'a\\b'`
  - raw is passed through
- `substituteParams` replaces every occurrence, leaves non-params intact, and throws on a missing name.
- Storage: round-trip; corrupt JSON gives `{}`; 200-name cap.

### Unit — `dbApi.test.ts`

`sqlLiteral("café","mssql")` → `N'café'`. ASCII stays `'x'`.

### Component — `QueryParamsDialog.test.tsx`

- Renders one row per name with prefilled values.
- Number validation disables submit.
- NULL disables the input.
- The preview updates.
- Enter submits the values.
- Esc calls `onCancel`.
- The Raw type shows the warning.

### e2e — `e2e/query-params.spec.ts`

The mock `run_sql` already returns `QUERY` for unknown SQL, and the asserts read `lastInvokes`, so no mock change is expected. If one is needed, remember that `tauriMock.ts` is a template literal: double every backslash, and use no backticks or `${` in mock code or comments.

1. Type `SELECT * FROM users WHERE id = :id AND name = :n`, click `btn-run-query`. The dialog appears. Fill `param-value-id`=`2` and `param-value-n`=`O'Brien`, then submit. The last `run_sql` args are `sql === "SELECT * FROM users WHERE id = 2 AND name = 'O''Brien'"`.
2. Run again. The dialog is prefilled with `2`.
3. Cancel: no `run_sql` invoke.
4. `SELECT ':x', a::text FROM t` runs with no dialog.
5. Script with 2 statements sharing `:id`: one dialog, two `run_sql` calls, both substituted.
6. Explain with a parameter: the `run_sql` SQL starts with `EXPLAIN` and contains the literal.
7. Export with a parameter: the export dialog's SQL textarea shows the substituted SQL.
8. NULL switch → `= NULL` in the SQL. This is the user's choice; the docs warn to write `IS NULL`.

### Real database (seeded docker, password `redev`, database `app_demo`)

Run `npm run tauri dev` and connect to each engine.

**MySQL** (`mysql://root:redev@127.0.0.1:3306/app_demo`):

- Run `SELECT * FROM users WHERE id = :id LIMIT ${n}` with `id=1`, `n=5`. Expect 1 row.
- Run `SELECT @v := 1, ':x', '#:y'` with no dialog.
- Run `SELECT :s` with `s = a\b`. The result is `a\b`.

**PostgreSQL** (`postgresql://postgres:redev@127.0.0.1:5432/app_demo`):

- Run `SELECT :id::int + 1, $$ :no $$, now()::text` with `id=41`. Expect `42` and the dialog showing only `id`.
- Explain `SELECT * FROM users WHERE id = :id`. Expect a plan.

**Safe mode:** turn on safe mode for the MySQL connection and run `DELETE FROM users WHERE id = :id` with `id=-1`. The confirmation shows `DELETE FROM users WHERE id = -1`.

**Restricted:** with a read-only connection, running `UPDATE … :x` fails with the permission error after the dialog.

**Command line:** check the same SQL text with `docker exec redbv-mysql mysql -uroot -predev app_demo -e "SELECT * FROM users WHERE id = 1 LIMIT 5"` and `docker exec redbv-postgres psql -U postgres -d app_demo -c "SELECT 41::int + 1"`.

## 6. Docs

In `docs/USER_GUIDE.md`, under **SQL editor (Query tab)**, add a **Query parameters** bullet block covering:

- the syntaxes and what is ignored
- the dialog, the types and NULL
- that values are remembered per connection
- that history stores the substituted SQL
- that Safe mode checks the final SQL
- the preference toggle
- the limits: `arr[:n]`, `= NULL`, NO_BACKSLASH_ESCAPES, and no notebook / pivot support

Add a mention to the Preferences bullet.

## 7. Acceptance criteria

- [ ] `:name` / `${name}` are detected on all five SQL engines. Strings, quoted identifiers, comments, dollar quotes, `::` casts, `:=` and `@vars` are ignored.
- [ ] One dialog per action. Values are prefilled from the last use on this connection. Enter runs and Esc cancels with nothing run.
- [ ] Final SQL uses escaped literals. Number and Boolean are validated. List expands. NULL works. Raw shows a warning and refuses to produce multiple statements.
- [ ] Run, Run selection, Run script, Explain and Export (query source) all substitute. History shows the executed SQL.
- [ ] Safe mode confirmation and backend permissions see the final SQL.
- [ ] SQL without parameters behaves exactly as before. With the preference off, nothing is detected.
- [ ] mssql non-ASCII literals use `N'…'`.
- [ ] `npm test`, `npm run build` and `npm run test:e2e` are green. `docs/USER_GUIDE.md` is updated.

## 8. Risks, non-goals, deferrals

- **Risk:** false positives in exotic syntax (PostgreSQL slices `[:n]`, Oracle-style code pasted in). Mitigation: the preference toggle, and only what was detected is listed.
- **Risk (backend bug, fixed by plan 03 task 2):** `permissions.rs` `classify_sql` counts `;` inside string literals, so a parameter value containing `;` (`'a;b'`) is rejected as "multiple statements". This is a known limit until plan 03 task 2 lands; after that, add an e2e / real-DB check.
- **Risk:** the user picks Text for a numeric column on SQL Server, giving an implicit conversion. That's acceptable; Auto handles numbers.
- **Non-goals:**
  - Native driver binding (prepared statements). Deferred; a possible later backend `run_sql_params(sql, params: Vec<Option<String>>)` for SQLite / MySQL only, where text binding coerces.
  - `$name`, `@name`, `?`.
  - Parameters in notebook / pivot / visualize.
  - Editor highlighting of parameters (a CodeMirror decoration; add when asked).
  - Per-tab value sets.
  - Storing the template together with the values in history.

## 9. Effort and order

**M** overall (about 4–5 days). Order: 1 and 2 in parallel (with 4) → 3 → 5 → 6 → 7.

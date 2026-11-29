# Plan 15: Visual Query Builder v2 (relations, has/doesn't-have, polymorphic, saved queries)

Status: Planned
Priority: P1
Effort: L
Depends on: nothing outside this plan. Shared files touched **only by T9 (integration)**: `src-tauri/src/lib.rs`, `docs/USER_GUIDE.md`, `docs/RELEASE_NOTES_v0.2.0.md`, `docs/VISION_RELATION_QUERY_BUILDER.md`. Only T8 edits `e2e/fixtures/tauriMock.ts`. `Workspace.tsx`, `ToolsHost.tsx`, `AppMenuBar.tsx`, `appCommands.ts` and `RelationQueryBuilder.tsx` are **not touched**.

---

## 1. Goal and user-visible behaviour

Tools → **Visual Query Builder…** becomes a real query builder for SQL engines (SQLite, PostgreSQL, MySQL/MariaDB, SQL Server, DuckDB, ClickHouse). Mongo and Redis are out of scope. The menu already hides the tool for them (`AppMenuBar.tsx:463`, `appCommands.ts:397` `when: "sql"`).

1. **Join tree.** Start from a root table, then add relation steps. Each step can have more steps under it (nested joins). Each step has its own LEFT/INNER join.
2. **Relations come from two sources:**
   - **FK relations**, found automatically: outbound FK = *many-to-one*, inbound FK = *one-to-many* (or *one-to-one* when the FK columns are unique).
   - **Custom (virtual) relations**, defined by the user per connection, no FK needed:
     - one-to-one, one-to-many, many-to-one, many-to-many via a pivot, through an intermediate table
     - **polymorphic owner**: a type column and an id column, plus a map from discriminator value to target table
     - **polymorphic children**
     - **polymorphic many-to-many**

     Composite keys and extra constant conditions are supported (`deleted_at IS NULL`, `kind = 'x'`).
3. **Conditions.** A WHERE tree with AND/OR/NOT groups holds two kinds of condition:
   - column comparisons
   - **relation conditions**: *has*, *doesn't have*, *count op N* (`≥ > = ≠ ≤ <`), each with optional nested conditions on the related table

   Each relation condition has a **SQL strategy**: `EXISTS` (default), `JOIN` (condition in `ON`), `IN (subquery)`, and `derived` (`LEFT JOIN (SELECT key, COUNT(*) … GROUP BY key)`). Strategies that are not valid in a given place or on a given engine are disabled, with the reason as a tooltip.
4. **Columns.**
   - Columns from any step, with aliases and aggregates (count, count distinct, sum, avg, min, max).
   - **Relation aggregates** (per-parent count/sum/avg/min/max, like `withCount`/`withSum`), built with a derived table (default) or a correlated subquery.
   - A **coalesced label** column across the targets of a polymorphic owner.
   - GROUP BY (automatic by default), HAVING, ORDER BY, LIMIT, DISTINCT.
5. **Live SQL preview**, re-generated on every change. Actions:
   - **Copy**
   - **Open in query tab**: the existing `openSqlInTab`
   - **Run preview**: read-only, always capped at 100 rows, uses the normal permission checks, can be cancelled, and shows BusyBar plus elapsed time
6. **Saved queries**, stored per connection in app data. The sidebar has: search, open, rename, duplicate, delete, last-modified, **Save** (update) vs **Save as…**, and export/import as JSON. An unsaved draft is kept per connection, so closing the dialog never loses work.
7. **Relations manager**: list, edit, duplicate and delete the custom relations of the connection. Each row shows how many saved queries use the relation. Custom relations are used **only by this builder**: FK peek, Structure → Relations and the EER diagram are unchanged.

Naming is generic. The UI shows ORM equivalents as hints (§3.2). Polymorphic discriminators are configured visually, with presets for Laravel class names, table names, morph-map aliases, or custom/numeric values (Django content types).

## 2. Current state (verified 2026-11-29)

- `src/components/tools/VisualQueryBuilder.tsx` (122 lines) has a root-table `NativeSelect` (`data-testid="vqb-root-table"`). It calls `describeTable` and then wraps `RelationQueryBuilder` with `primaryActionLabel="Open in query tab"` → `useWorkspaceActions().openSqlInTab(sql)`.
- `src/components/RelationQueryBuilder.tsx` (793 lines) has:
  - an SVG card graph built from `relationGraph.ts` (FK out + inbound via `relationInbound.ts:loadInboundFks`)
  - one global LEFT/INNER toggle
  - a flat AND/OR filter list (`RelationFilter`) and a column list
  - a `<pre>` preview (`relation-sql-preview`)

  It is also used by **Structure → Relations** (`Workspace.tsx:5640`) and **Visualize Data** (`VisualizeData.tsx:608`). `relationQuerySql.ts` is used by `VisualizeData.tsx:24` and `visualizeFile.ts:6`. → **v2 does not modify these files.** The Tools builder stops using them.
- `src/lib/relationQuerySql.ts` (169 lines):
  - aliases are `t0..tn` in BFS order
  - `quoteIdent(engine, root.ref)`
  - filters through `sqlLiteral(value, engine)`
  - it has no EXISTS/IN/aggregates/GROUP BY/LIMIT
- Helpers in `src/lib/dbApi.ts`:
  - `quoteIdent` (`:52`) uses `` ` `` for mysql/mariadb and `"` for all others, and **splits on `.`**. So a column named `a.b` would be mis-quoted, and v2 needs a single-part quoter.
  - `sqlLiteral` (`:60`) doubles `'`. It also doubles `\` for mysql/mariadb/clickhouse and adds an `N` prefix for non-ASCII on mssql.
  - `tableRef` (`:74`) drops schema `main`/`dbo` and SQLite schemas.
  - `flattenTables` (`:86`) skips views.
  - `runSql(sql, connectionId)` (`:10`).
- Row cap: `sqlWithLimit` (`visualizeFile.ts:80`) appends `LIMIT` (or wraps with `TOP` on mssql). It would break SQL that already has a LIMIT, so v2 builds the cap into the generator instead.
- Types (`src/types.ts:115-148`): `ColumnInfo {name,dataType,nullable,isPk}`, `ForeignKeyInfo {name,columns,refTable,refColumns}`, `TableDetails {columns,foreignKeys,indexes}`.
  - SQLite FK names are synthetic (`fk_<id>`, `engines/sqlite.rs:92`), and composite SQLite FKs come back as one entry per column (pre-existing).
  - → v2 identifies an FK by `(owner, columns, ref, refColumns)`, not by its name.
- Safety: `run_sql` → `SessionState::run_sql_on` → `permissions::assert_sql_allowed` → `classify_sql` (`db/permissions.rs:47-83`). This is the authoritative check. A generated `SELECT …`/`WITH …` classifies as `Select`. Cancel: `invoke("cancel_query", { connectionId })` (precedent `admin/MaintenanceView.tsx:182`).
- Persistence precedents:
  - **localStorage, per connection**: `snippets.ts` (`re-dbviewer:snippets:<id>`), `queryHistory.ts`, `queryTabsStore.ts` (v2 keys; `deleteStoredSqlTabs` is called from `Home.tsx:508` after `delete_connection`), `bookmarks.ts`, `sqlParams.ts`.
  - **Rust SQLite files in app data**: `scheduler.sqlite` (`scheduler/store.rs:105`, `jobs(id, json)`) and `mcp.sqlite`. They are opened in `lib.rs:686-705`.
  - `delete_connection` (`lib.rs:333`) already cleans up secrets, sessions and MCP (`mcp.forget_deleted`).
  - Connection export (`connections_io.rs:127 build_export`) serialises connections only.
- File I/O helpers: `saveTextFile` (`src/lib/saveFile.ts`), `readTextFile` (`src/lib/fileApi.ts`), `open` from `@tauri-apps/plugin-dialog`. All of these are mocked in `tauriMock.ts:478-592`.
- ClickHouse 24.8 (seed container) **rejects correlated subqueries**. Verified: `Resolve identifier 'n.number' from parent scope only supported for constants and CTE`. With the default `join_use_nulls = 0`, it also fills unmatched LEFT JOIN columns with type defaults, not NULL.
- e2e mock (`tauriMock.ts:176`):
  - `DEMO_SCHEMA` is MySQL schema `demo` with `users`, `orders`, `prefs`, `v_active`.
  - `describe_table` (`:603`) returns `id`/`name` and **no FKs**.
  - Flags are set through `e2e/helpers.ts` (`__E2E__.flags`).
  - The existing `tools.spec.ts:66-72` asserts `visual-query-builder` and `vqb-root-table`. v2 keeps both test ids.
- Seeded data (verified live, PG and MySQL `app_demo`):
  - `comments(commentable_type, commentable_id)`: values `product` 648 / `order` 657 / `user` 695. This is the morph-map alias convention.
  - `images(imageable_type, imageable_id)`: `product` 255 / `user` 245.
  - `audit_log(table_name, row_id)`: `users` 666 / `orders` 666 / `products` 668. This is the table-name convention. In PG the table is `audit.audit_log`.
  - Pivots: `product_tags`, `user_roles`.
  - In PG, `orders` is in schema `sales`.
  - ClickHouse `app_demo` has `users`, `orders`, `products`, `order_items` and others, but no comments.

## 3. Design

### 3.1 Data model (`src/lib/vqb/model.ts`)

This model is the normative schema. All JSON is camelCase, and `version` is required on both top-level documents.

```ts
export type SqlEngine = "sqlite" | "postgres" | "mysql" | "mariadb" | "mssql" | "duckdb" | "clickhouse";

/** schema null ⇔ dbApi.tableRef() would omit it (sqlite, "main", "dbo"). */
export type TableRef = { schema: string | null; name: string };
export type KeyPair = { from: string; to: string };            // column on the "from" side → column on the "to" side

// ---------- custom relations ----------
export type RelationKind =
  | "many-to-one" | "one-to-one" | "one-to-many"
  | "many-to-many"              // via pivot
  | "through"                   // two hops via an intermediate table
  | "polymorphic-owner"         // child → one of N owner tables (type col + id col)
  | "polymorphic-children"      // owner → children rows whose type col = value
  | "polymorphic-many-to-many"; // owner ↔ target via pivot with a type col

export type Constant = {
  on: "from" | "via" | "to";
  column: string;
  op: "eq" | "ne" | "is_null" | "is_not_null" | "in";
  value?: string;                 // eq / ne
  values?: string[];              // in (1..1000)
  valueType?: "string" | "number"; // default string
};

export type MorphTarget = { value: string; table: TableRef; keyColumns: string[] }; // keyColumns ↔ morph.idColumns (same length)

export type VirtualRelation = {
  version: 1;
  id: string;                     // uuid, assigned by the store
  name: string;                   // e.g. "comments", "commentable", "author" (1..120)
  description?: string;
  kind: RelationKind;
  from: TableRef;
  to?: TableRef;                  // every kind except polymorphic-owner
  keys?: KeyPair[];               // 1-hop kinds and polymorphic-children: from.col → to.col
  via?: {                         // many-to-many, through, polymorphic-many-to-many
    table: TableRef;
    fromKeys: KeyPair[];          // from.col → via.col
    toKeys: KeyPair[];            // via.col  → to.col
  };
  morph?: {
    typeColumn: string;           // owner: on `from`; children: on `to`; m2m: on `via`
    valueType: "string" | "number";
    idColumns?: string[];         // owner only (on `from`)
    targets?: MorphTarget[];      // owner only (1..100)
    value?: string;               // children / m2m: discriminator of `from`
    preset?: DiscriminatorPreset; // UI memory only; SQL never depends on it
    namespace?: string;           // laravel-class preset, default "App\\Models\\"
  };
  constraints?: Constant[];       // AND-ed into ON / subquery WHERE
  inverseName?: string;           // label when listed from the other side (auto-inverse)
};

export type DiscriminatorPreset = "laravel-class" | "table-name" | "qualified-table-name" | "singular" | "custom";

// ---------- query ----------
export type RelationRef =
  | { source: "fk"; owner: TableRef; columns: string[]; ref: TableRef; refColumns: string[];
      direction: "out" | "in"; name?: string }          // out: walk owner→ref; in: walk ref→owner
  | { source: "virtual"; id: string; inverse?: boolean; inverseTarget?: string };
      // inverse of polymorphic-owner is walked from one target: inverseTarget = discriminator value

export type ColRef = { step: "root" | string; target?: string; column: string }; // target: morph-owner step, all-targets mode
export type SelectRef = { select: string };            // HAVING / ORDER BY on a select item

export type RelationStep = {
  id: string;                     // "j1","j2"… unique in the query
  parent: "root" | string;
  relation: RelationRef;
  morphTarget?: string | "*";     // required for polymorphic-owner: one value or all targets ("*", LEFT only)
  join: "left" | "inner";
  label?: string;                 // default: relation name; used in default column aliases
};

export type Agg = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";

export type SelectItem =
  | { id: string; kind: "star"; step: "root" | string }
  | { id: string; kind: "column"; ref: ColRef; agg?: Agg; alias?: string }
  | { id: string; kind: "relationAggregate"; parent: "root" | string; relation: RelationRef;
      morphTarget?: string; fn: "count" | "sum" | "avg" | "min" | "max"; column?: string;
      where?: ConditionGroup; strategy: "derived" | "subquery"; alias: string }   // withCount/withSum
  | { id: string; kind: "morphLabel"; step: string; perTarget: Record<string, string>; alias: string };

export type CountOp = ">=" | ">" | "=" | "!=" | "<=" | "<";
export type HasStrategy = "exists" | "join" | "in" | "derived";

export type ConditionGroup = { id: string; kind: "group"; op: "and" | "or"; not?: boolean; items: Condition[] };
export type CompareCondition = {
  id: string; kind: "compare";
  left: ColRef | SelectRef;       // SelectRef only inside `having`
  op: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "like" | "not_like" | "in" | "not_in" | "is_null" | "is_not_null";
  value?: string; values?: string[];
  valueType?: "string" | "number"; // UI sets "number" for numeric column types
};
export type HasCondition = {
  id: string; kind: "has";
  parent: "root" | string;         // root or a join step: correlation side
  relation: RelationRef;
  morphTarget?: string;            // required for polymorphic-owner (one value)
  count: { op: CountOp; n: number }; // has = {">=",1}; doesn't have = {"=",0}
  where?: ConditionGroup;          // on the related (final-hop) table; may contain nested has
  strategy: HasStrategy;
};
export type Condition = ConditionGroup | CompareCondition | HasCondition;

export type VisualQuery = {
  version: 1;
  root: TableRef;
  steps: RelationStep[];
  select: SelectItem[];            // empty ⇒ root star
  distinct: boolean;
  where: ConditionGroup;           // root group id "w"
  autoGroupBy: boolean;            // default true
  groupBy: ColRef[];               // used when autoGroupBy is false
  having: ConditionGroup;          // root group id "h"; compare only, left = SelectRef to an agg item
  orderBy: { by: ColRef | SelectRef; dir: "asc" | "desc" }[];
  limit: number | null;            // 1..1_000_000; null = none (preview always caps at 100)
};

export type SavedQuery = {
  id: string; connectionId: string; name: string; description?: string;
  engine: SqlEngine;               // engine at save time (informational)
  model: VisualQuery;
  sqlSnapshot: string;             // generated SQL at save time (shown if the model can no longer resolve)
  createdAt: number; updatedAt: number;
};
```

Exports from `model.ts`:
- `emptyQuery(root: TableRef): VisualQuery`
- `validateQuery(raw: unknown): { ok: true; value: VisualQuery } | { ok: false; errors: string[] }`
- `validateRelation(raw: unknown)` (same shape)
- `migrate(raw)`: v1 is the identity. An unknown higher version gives the error `"saved by a newer version of re-dbviewer"`.
- `newId(prefix)`
- `tableRefOf(entry: TableEntry): TableRef`
- `refKey(t: TableRef): string`

**Validation limits** (TS, and re-checked loosely in Rust):

| Field | Limit |
|---|---|
| names | 1..120 chars, trimmed |
| identifiers | 1..128 chars, no NUL |
| steps | ≤ 50 |
| select items | ≤ 200 |
| condition nodes | ≤ 300 |
| condition depth | ≤ 6 |
| `values` | ≤ 1000 |
| each string value | ≤ 10 000 chars |
| `n` | integer 0..1e9 |
| `limit` | integer 1..1e6 |
| morph targets | ≤ 100 |
| discriminator values | ≤ 255 chars |
| `valueType:"number"` | value must match `^-?\d+(\.\d+)?([eE][-+]?\d+)?$` |

Example saved model (PG seed: products that have ≥ 5 comments, with the number of images):

```json
{
  "version": 1,
  "root": { "schema": "public", "name": "products" },
  "steps": [],
  "select": [
    { "id": "c1", "kind": "column", "ref": { "step": "root", "column": "id" } },
    { "id": "c2", "kind": "column", "ref": { "step": "root", "column": "name" } },
    { "id": "c3", "kind": "relationAggregate", "parent": "root",
      "relation": { "source": "virtual", "id": "rel-images" }, "fn": "count",
      "strategy": "derived", "alias": "images_count" }
  ],
  "distinct": false,
  "where": { "id": "w", "kind": "group", "op": "and", "items": [
    { "id": "h1", "kind": "has", "parent": "root",
      "relation": { "source": "virtual", "id": "rel-comments" },
      "count": { "op": ">=", "n": 5 }, "strategy": "exists" } ] },
  "autoGroupBy": true, "groupBy": [],
  "having": { "id": "h", "kind": "group", "op": "and", "items": [] },
  "orderBy": [ { "by": { "select": "c3" }, "dir": "desc" } ],
  "limit": 50
}
```

With `rel-comments` defined as:

```json
{ "version": 1, "id": "rel-comments", "name": "comments", "kind": "polymorphic-children",
  "from": { "schema": "public", "name": "products" }, "to": { "schema": "public", "name": "comments" },
  "keys": [ { "from": "id", "to": "commentable_id" } ],
  "morph": { "typeColumn": "commentable_type", "valueType": "string", "value": "product", "preset": "singular" } }
```

### 3.2 Relation kinds: generic names ↔ ORM conventions (also shown as UI hints)

| Generic kind (UI label) | Laravel Eloquent | Rails | Django | Shape |
|---|---|---|---|---|
| Many-to-one | `belongsTo` | `belongs_to` | `ForeignKey` | `from.fk → to.pk` |
| One-to-one | `hasOne` | `has_one` | `OneToOneField` (reverse) | `from.pk → to.fk` (≤1 row) |
| One-to-many | `hasMany` | `has_many` | reverse FK (`_set`) | `from.pk → to.fk` |
| Many-to-many (pivot) | `belongsToMany` | `has_and_belongs_to_many` | `ManyToManyField` | `from → via → to` |
| Through | `hasOneThrough` / `hasManyThrough` | `has_many :through` | — | `from → via → to` (two FK hops) |
| Polymorphic owner | `morphTo` | `belongs_to …, polymorphic: true` | `GenericForeignKey` | `from.type_col` + `from.id_col` → one of N tables |
| Polymorphic children | `morphOne` / `morphMany` | `has_many …, as:` | `GenericRelation` | `to.id_col = from.pk AND to.type_col = value` |
| Polymorphic many-to-many | `morphToMany` / `morphedByMany` | `has_many :through` + polymorphic join | — | `from → via(type col = value) → to` |

Query features map as follows:

| Builder feature | Laravel |
|---|---|
| Has (≥1) | `whereHas` / `has` |
| Doesn't have | `whereDoesntHave` / `doesntHave` |
| Count op N | `has('rel', '>=', 3)` |
| Has on a polymorphic owner target | `whereHasMorph` |
| Relation aggregate | `withCount` / `withSum` / `withAvg` / `withMin` / `withMax` |
| Join step | `join` (Eloquent `with()` eager loads run as separate queries, so there is no SQL twin) |

**Auto-inverse** (no duplicate definitions):

| Defined relation | Is also offered as |
|---|---|
| many-to-one A→B | one-to-many on B |
| one-to-one / one-to-many A→B | many-to-one on B |
| many-to-many / through / polymorphic-many-to-many | the reverse path on `to` (`morphedByMany` for the polymorphic case) |
| polymorphic owner `comments→{product:products, …}` | "polymorphic children" on **each target** (`products.comments`, …) |

The inverse is labelled with `inverseName`, or with `<from table name>` when there is none.

**Discriminator presets** (`relations.ts: presetValue(preset, table, namespace?)`). The value is always editable afterwards.

| Preset | `public.products` → | `sales.order_items` → |
|---|---|---|
| `laravel-class` (namespace default `App\Models\`) | `App\Models\Product` | `App\Models\OrderItem` |
| `singular` (morph-map alias) | `product` | `order_item` |
| `table-name` | `products` | `order_items` |
| `qualified-table-name` | `public.products` | `sales.order_items` |
| `custom` | (typed) | (typed; numeric allowed with `valueType:"number"`, e.g. Django `content_type_id = 12`) |

`singular()` is naive and documented as such:
- `ies → y`
- `(s|x|z|ch|sh)es →` strip `es`
- `ss` is kept
- a trailing `s` is stripped

`studly()` splits on `_`/`-` and capitalises each part.

### 3.3 Relation resolution (`src/lib/vqb/relations.ts`)

Every relation is normalised into **hops**, and every SQL strategy works on the hops. That keeps the generator small.

```ts
export type Hop = {
  table: TableRef;
  on: { left: "prev" | "this"; leftCol: string; rightCol: string }[]; // prev.leftCol = this.rightCol
  constants: { side: "prev" | "this"; c: Constant }[];               // e.g. this.commentable_type = 'product'
};
export type Resolved =
  | { kind: "chain"; toMany: boolean; hops: Hop[] }                     // 1 or 2 hops
  | { kind: "morph"; targets: { value: string; valueType: "string" | "number"; hop: Hop }[] }; // polymorphic owner
export function resolve(ref: RelationRef, from: TableRef, rels: Record<string, VirtualRelation>): Resolved | { error: string };
export function relationOptionsFor(table: TableRef, details: TableDetails, inbound: InboundFk[],
  rels: VirtualRelation[]): RelationOption[];
export type RelationOption = { key: string; label: string; badge: "FK" | "virtual"; kind: RelationKind;
  hint: string /* "belongsTo" */; ref: RelationRef; target: TableRef | null; morphTargets?: MorphTarget[] };
export function fkRefsFor(table: TableRef, details: TableDetails, inbound: InboundFk[]): RelationRef[];
export function invert(rel: VirtualRelation, target?: string): VirtualRelation;
export function presetValue(p: DiscriminatorPreset, t: TableRef, ns?: string): string;
export function suggestPivots(tables: {ref: TableRef; details: TableDetails}[]): {pivot: TableRef; a: TableRef; b: TableRef}[];
  // tables whose PK = exactly two outbound FKs; shown as one-click many-to-many suggestions
```

Per kind:

| Kind | `toMany` | Hops and constants |
|---|---|---|
| many-to-one | false | 1 hop |
| one-to-one | false | 1 hop |
| one-to-many | true | 1 hop |
| polymorphic-children | true | 1 hop + constant `this.typeColumn = value` |
| many-to-many | true | 2 hops: via, to |
| through | true | 2 hops: via, to |
| polymorphic-many-to-many | true | 2 hops; constant `via.typeColumn = value` on hop 1 |
| polymorphic owner | n/a | `kind:"morph"`: one hop per target; constant `prev.typeColumn = value` on each |

- `constraints` go onto the hop of their `on` table.
- FK names: an outbound FK is named after its column without `_id` (`user_id` → `user`), else after the ref table. An inbound FK is named after the owner table (`orders`). Duplicates get ` (via <cols>)` appended.
- An inbound FK is labelled one-to-one when its columns equal the owner's PK or a unique index.

### 3.4 SQL generator (`src/lib/vqb/sqlgen.ts`)

```ts
export type GenContext = { engine: SqlEngine; relations: Record<string, VirtualRelation>; limitCap?: number };
export type GenIssue = { path: string; message: string };   // path like "where.items[1].strategy"
export type GenResult = { sql: string; errors: GenIssue[]; warnings: GenIssue[] }; // errors ⇒ sql = ""
export function generateSql(q: VisualQuery, ctx: GenContext): GenResult;
export function strategyOptions(q: VisualQuery, condPath: string, ctx: GenContext):
  { strategy: HasStrategy; enabled: boolean; reason?: string }[];
export function defaultStrategy(engine: SqlEngine): HasStrategy;   // clickhouse → "in", else "exists"
export function relationSampleSql(rel: VirtualRelation, engine: SqlEngine, limit?: number): string; // dialog Test
export function distinctValuesSql(t: TableRef, column: string, engine: SqlEngine): string;
  // SELECT DISTINCT <col> FROM <t> ORDER BY 1 LIMIT 50 (TOP (50) on mssql)
```

**Pure.** It does no I/O, and there is no `Date.now()` or random. FK relations carry their own keys in `RelationRef`, so the generator never needs the schema. Column existence is checked by the UI (§3.6).

**Dialect table**:

| | identifier `qi(x)` | literal | numeric | text cast | row cap | correlated subquery | row-value `IN` | LEFT JOIN null |
|---|---|---|---|---|---|---|---|---|
| sqlite | `"x"` | `sqlLiteral` | bare | `CAST(e AS TEXT)` | `LIMIT n` | yes | yes (3.15+) | NULL |
| postgres | `"x"` | `sqlLiteral` | bare | `CAST(e AS text)` | `LIMIT n` | yes | yes | NULL |
| mysql/mariadb | `` `x` `` | `sqlLiteral` (doubles `\`) | bare | `CAST(e AS CHAR)` | `LIMIT n` | yes | yes | NULL |
| mssql | `"x"` | `sqlLiteral` (`N'…'` if non-ASCII) | bare | `CAST(e AS nvarchar(max))` | `SELECT [DISTINCT] TOP (n)` | yes | **no** → composite-key IN disabled | NULL |
| duckdb | `"x"` | `sqlLiteral` | bare | `CAST(e AS VARCHAR)` | `LIMIT n` | yes | yes | NULL |
| clickhouse | `"x"` | `sqlLiteral` (doubles `\`) | bare | `toString(e)` | `LIMIT n` | **no** → `exists`, count-by-exists and `subquery` aggregates disabled | yes | defaults → append `SETTINGS join_use_nulls = 1` whenever a LEFT JOIN is emitted |

- `qi` doubles the quote character and **does not split on dots** (unlike `quoteIdent`).
- `table(t)` = `qi(schema).qi(name)`, or `qi(name)` when the schema is null.
- Literals always go through the existing `sqlLiteral(value, engine)`.
- Numbers (`valueType:"number"`, `count.n`, `limit`) are validated, then emitted bare.
- **Nothing user-typed is ever concatenated raw.** Identifiers come from schema metadata or imported JSON, and both are quoted.

**Aliases** are deterministic:
- `t0` = root.
- Join steps take `t1…` in `steps[]` order. A 2-hop step uses two aliases (via, then to). A `*` polymorphic-owner step uses one alias per target, in mapping order.
- Join-strategy hops: `h1…`. Subquery tables: `s1…`. Derived tables: outer `a1…`, inner `d1…`.
- The counters are global across the query, assigned in a DFS walk of `select` → `where` → `having`.
- Derived-table columns are `k0..kn` (keys), `n` (`COUNT(*)`) and `v` (fn value).

Default result-column aliases:
- root: `<column>`
- a step: `<label>.<column>`
- a morph target: `<label>[<value>].<column>`
- an aggregate: `<fn>_<column>`
- clashes get `_2`, `_3`, …
- all aliases are quoted with `qi`

Formatting is stable, and golden tests lock it:
- upper-case keywords
- one select item per line with 2-space indent
- each JOIN on one line
- top-level WHERE items joined with `\n  AND ` / `\n  OR `
- groups in parentheses
- subqueries indented 4 spaces, closing paren at 2
- a single trailing newline and no `;`

**Clause order**:

```
SELECT [DISTINCT] [TOP (n)]
FROM
join steps
has-joins
derived LEFT JOINs
WHERE
GROUP BY
HAVING
ORDER BY
LIMIT n
[SETTINGS join_use_nulls = 1]
```

Inside each ON or subquery WHERE, predicates come in this order: key pairs, then relation constants, then user conditions.

**GROUP BY / HAVING / ORDER BY**:
- `autoGroupBy` with any `agg` item groups by every non-aggregate `column` item plus every `relationAggregate`/`morphLabel` expression.
- HAVING emits the aggregate **expression**, never the alias (PostgreSQL rejects aliases there).
- ORDER BY on a `SelectRef` emits the quoted select alias (valid in all six dialects, including with DISTINCT). On a `ColRef` it emits the qualified column.

**Strategy matrix.** `P` is the condition's parent alias, `K` its key columns, and `C` the child-side columns of hop 1.

| Count normalisation | `exists` | `in` | `join` | `derived` |
|---|---|---|---|---|
| has (`>= 1`) | `EXISTS (SELECT 1 …corr…)` | `P.K IN (SELECT s.C … )` | `INNER JOIN` hop chain, conditions in `ON`; adds `SELECT DISTINCT` only when `toMany` | `LEFT JOIN (SELECT C AS k0, COUNT(*) AS n … GROUP BY C) a ON a.k0 = P.K` + `COALESCE(a.n, 0) >= 1` |
| doesn't have (`= 0`) | `NOT EXISTS (…)` | `(P.K IS NULL OR P.K NOT IN (SELECT s.C … AND s.C IS NOT NULL))` | 1 hop: `LEFT JOIN child h ON …` + `h.C0 IS NULL`; 2 hops: emitted in derived form (one-line warning) | `COALESCE(a.n, 0) = 0` |
| count `op N` | `(SELECT COUNT(*) FROM … corr) op N` | If `(op,N)` is **not** satisfied by 0: `P.K IN (… GROUP BY C HAVING COUNT(*) op N)`. If it **is** satisfied by 0: `(P.K IS NULL OR P.K NOT IN (… AND C IS NOT NULL GROUP BY C HAVING COUNT(*) ¬op N))`, with complements `>=↔<`, `>↔<=`, `=↔!=` | — disabled ("use derived") | `COALESCE(a.n, 0) op N` |

Placement and validity rules. These are enforced by `strategyOptions`, and the reason is shown on disabled options.
- **Top-level only.**
  - `join` is allowed only when the condition is a direct child of the top-level AND group (not under OR/NOT, and not nested in a has).
  - `derived` is allowed anywhere in the outer WHERE, but not inside a subquery.
  - `exists`/`in` are allowed everywhere, including a has nested inside a has's `where`.
- **No `join` with aggregates.** `join` is disabled for a `toMany` relation when the query has `agg` items or relation aggregates, because it multiplies rows.
- **To-one relations.**
  - Count operators other than has/doesn't-have are disabled for to-one relations (many-to-one, one-to-one, polymorphic owner).
  - `derived` is hidden for to-one relations.
- **Composite keys.** On mssql, `in` with composite keys is disabled. Elsewhere, composite keys use `(P.a, P.b) IN (SELECT s.x, s.y …)`, and NULL-safe NOT IN tests each key `IS NULL`.
- **ClickHouse.**
  - `exists`, count-by-`exists` and `relationAggregate.strategy = "subquery"` are disabled.
  - Defaults: `in` for conditions, `derived` for relation aggregates.
- **Polymorphic owner.**
  - A has condition on a polymorphic owner needs `morphTarget`. It renders as `(P.type = v AND <strategy on that target's hop>)`. Doesn't-have renders as `(P.type = v AND NOT EXISTS …)`, which matches Laravel's `whereDoesntHaveMorph`.
  - The UI action "has any of [types]" creates an OR group of per-target has conditions.
- **Polymorphic owner step with `*`.** One `LEFT JOIN` per target: `ON P.type = v AND t.key = P.id` (verified: 2000 rows in, 2000 rows out, with no UNION). `morphLabel` = `COALESCE(cast(tA.col), cast(tB.col), …)`. INNER is not allowed.
- **NULL semantics.**
  - `ne`/`not_like`/`not_in` exclude NULLs (standard SQL). The UI hint says "use IS NULL to include empty values".
  - A has condition whose parent is a LEFT-joined step evaluates on NULL parents as "no related rows".
  - All four strategies give identical results for the same `(op, N)` (live-verified below). The exception is `join`-has on a root without a unique key: DISTINCT collapses duplicate rows, and a warning is shown.

**Golden SQL** (PostgreSQL seed, `rel-comments` as in §3.1). The other dialects follow the dialect table. Each block below is a golden test.

```sql
-- A. has, exists (default)
SELECT
  t0.*
FROM "public"."products" t0
WHERE EXISTS (
    SELECT 1
    FROM "public"."comments" s1
    WHERE s1."commentable_id" = t0."id"
      AND s1."commentable_type" = 'product'
  )

-- B1. has, in
WHERE t0."id" IN (
    SELECT s1."commentable_id"
    FROM "public"."comments" s1
    WHERE s1."commentable_type" = 'product'
  )

-- B2. has, join (to-many ⇒ DISTINCT)
SELECT DISTINCT
  t0.*
FROM "public"."products" t0
INNER JOIN "public"."comments" h1 ON h1."commentable_id" = t0."id" AND h1."commentable_type" = 'product'

-- B3. has, derived
LEFT JOIN (
    SELECT d1."commentable_id" AS k0, COUNT(*) AS n
    FROM "public"."comments" d1
    WHERE d1."commentable_type" = 'product'
    GROUP BY d1."commentable_id"
  ) a1 ON a1.k0 = t0."id"
WHERE COALESCE(a1.n, 0) >= 1

-- C. doesn't have: NOT EXISTS (…) | (t0."id" IS NULL OR t0."id" NOT IN (… AND s1."commentable_id" IS NOT NULL))
--    | LEFT JOIN "public"."comments" h1 ON … WHERE h1."commentable_id" IS NULL | COALESCE(a1.n, 0) = 0

-- D. count >= 5, exists
WHERE (
    SELECT COUNT(*)
    FROM "public"."comments" s1
    WHERE s1."commentable_id" = t0."id"
      AND s1."commentable_type" = 'product'
  ) >= 5
-- D. count >= 5, in:  t0."id" IN (SELECT s1."commentable_id" … GROUP BY s1."commentable_id" HAVING COUNT(*) >= 5)
-- E. count < 2, in:   (t0."id" IS NULL OR t0."id" NOT IN (SELECT s1."commentable_id" … AND s1."commentable_id" IS NOT NULL
--                      GROUP BY s1."commentable_id" HAVING COUNT(*) >= 2))

-- G. whereHasMorph on comments.commentable (owner), product price > 100 OR user email like
WHERE (
    (t0."commentable_type" = 'product' AND EXISTS (
        SELECT 1
        FROM "public"."products" s1
        WHERE s1."id" = t0."commentable_id"
          AND s1."price" > 100
      ))
    OR (t0."commentable_type" = 'user' AND EXISTS (
        SELECT 1
        FROM "public"."users" s2
        WHERE s2."id" = t0."commentable_id"
          AND s2."email" LIKE '%@example.com'
      ))
  )

-- H. many-to-many via pivot (products ↔ tags), has with where, exists
WHERE EXISTS (
    SELECT 1
    FROM "public"."product_tags" s1
    INNER JOIN "public"."tags" s2 ON s2."id" = s1."tag_id"
    WHERE s1."product_id" = t0."id"
      AND s2."name" LIKE 'a%'
  )
```

```sql
-- F. MySQL: morph-owner step, all targets, with label
SELECT
  t0.`id`,
  t0.`body`,
  t0.`commentable_type`,
  COALESCE(CAST(t1.`name` AS CHAR), CAST(t2.`id` AS CHAR), CAST(t3.`email` AS CHAR)) AS `commentable_label`
FROM `app_demo`.`comments` t0
LEFT JOIN `app_demo`.`products` t1 ON t0.`commentable_type` = 'product' AND t1.`id` = t0.`commentable_id`
LEFT JOIN `app_demo`.`orders` t2 ON t0.`commentable_type` = 'order' AND t2.`id` = t0.`commentable_id`
LEFT JOIN `app_demo`.`users` t3 ON t0.`commentable_type` = 'user' AND t3.`id` = t0.`commentable_id`
LIMIT 100

-- I. SQL Server: withCount + ORDER BY + TOP
SELECT TOP (100)
  t0."id",
  t0."name",
  COALESCE(a1.n, 0) AS "comments_count"
FROM "products" t0
LEFT JOIN (
    SELECT d1."commentable_id" AS k0, COUNT(*) AS n
    FROM "comments" d1
    WHERE d1."commentable_type" = 'product'
    GROUP BY d1."commentable_id"
  ) a1 ON a1.k0 = t0."id"
ORDER BY "comments_count" DESC

-- J. ClickHouse: users with ≥ 5 orders (default in) and doesn't have via join
SELECT
  t0.*
FROM "app_demo"."users" t0
LEFT JOIN "app_demo"."orders" h1 ON h1."user_id" = t0."id"
WHERE t0."id" IN (
    SELECT s1."user_id"
    FROM "app_demo"."orders" s1
    GROUP BY s1."user_id"
    HAVING COUNT(*) >= 5
  )
  AND h1."user_id" IS NULL
LIMIT 100
SETTINGS join_use_nulls = 1
```

Note on J: the two conditions contradict each other, and the case is there only to fix the formatting. Live verification of each form on ClickHouse 24.8 (users/orders):
- derived ≥ 5: 371
- in ≥ 5: 371
- anti-join with `join_use_nulls = 1`: 18
- NULL-safe NOT IN: 18

Laravel-class values are escaped per dialect. `App\Models\Product` becomes `'App\\Models\\Product'` on MySQL/MariaDB/ClickHouse and `'App\Models\Product'` elsewhere.

**Pre-verified on live seeds (2026-11-29; same numbers on PG and MySQL).** T10 turns these into automated checks.

| Case | Result |
|---|---|
| products has comments: exists / in / join-DISTINCT | 192 / 192 / 192 |
| products doesn't have: not-exists / NULL-safe NOT IN / anti-join | 8 / 8 / 8 |
| count ≥ 5: scalar / derived / IN-HAVING | 49 / 49 / 49 |
| count < 2: derived / complement NOT IN | 28 / 28 |
| products ↔ tags `LIKE 'a%'`: exists / in | 20 / 20 |
| users with `audit_log.table_name = 'users'` (table-name convention) | 499 |

### 3.5 Persistence (decision: Rust store in app data)

**Decision:** a new `<app_data>/builder.sqlite`, opened like `scheduler.sqlite`. It is one table with opaque JSON, behind three typed commands. Reasons:
1. **Precedent.** `scheduler/store.rs` (`jobs(id, json)`) and `mcp.sqlite` show the pattern.
2. **Cleanup on connection delete** is one server-side line in `delete_connection`, next to the existing `mcp.forget_deleted`. The localStorage stores need every caller to remember it, and only `deleteStoredSqlTabs` is called today (`Home.tsx:508`); snippets and history leak.
3. **Durability.** No WebKit localStorage quota, and nothing is lost if the user clears webview storage.
4. **Shared state.** The e2e mock needs an in-memory store anyway.

What it does not do:
- **The connection export does not include it.** `connections_io.rs` is untouched, and an acceptance test asserts this.
- It holds no secrets.

The unsaved **draft** is a per-viewer convenience and stays in localStorage at `re-dbviewer:vqb-draft:<connectionId>`. Every access is wrapped in try/catch. It is cleared on Save and in `Home.tsx` delete (T9).

`src-tauri/src/builder_store.rs`:

```sql
CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY, connection_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('query','relation')),
  name TEXT NOT NULL, json TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS items_conn ON items(connection_id, kind);
```

```rust
pub struct BuilderStore(Mutex<rusqlite::Connection>);
#[derive(Serialize, Deserialize)] #[serde(rename_all = "camelCase")]
pub struct BuilderItem { pub id: String, pub connection_id: String, pub kind: String,
  pub name: String, pub json: String, pub created_at: i64, pub updated_at: i64 }
impl BuilderStore { pub fn open(path: &Path) -> Result<Self, String>; pub fn forget_connection(&self, id: &str); }
```

| Command | Args (camelCase) | Returns |
|---|---|---|
| `builder_list` | `connectionId, kind` | `BuilderItem[]` ordered `updated_at DESC` |
| `builder_save` | `item: BuilderItem` (`id == ""` ⇒ new uuid v4) | `BuilderItem` (timestamps set server-side) |
| `builder_delete` | `id` | `()` |

Validation in `builder_save`:
- `kind` ∈ {query, relation}
- the connection exists in `AppState.store`
- the name is 1..120 chars after trim, and **unique case-insensitively per (connection, kind)**. A clash gives `"a saved query named \"X\" already exists"` / `"a relation named …"`.
- `json` ≤ 512 KiB, parses as a JSON object, and has a numeric `version`
- updating an `id` that belongs to another connection is rejected

Errors never echo the JSON. TS owns semantic validation (`validateQuery`/`validateRelation`).

Behaviour of the operations:
- **Rename** = `builder_save` with a new name.
- **Duplicate** = save with `id:""` and name `"<name> copy"` (then `copy 2`, …).
- **Deleting a relation** that saved queries use asks first ("Used by 3 saved queries; they will show a broken step").

`src/lib/vqbApi.ts`:
- typed wrappers: `listSavedQueries(connId)`, `saveQuery(q)`, `deleteItem(id)`, `listRelations(connId)`, `saveRelation(r)`
- (de)serialisation of `json` through `validateQuery`/`validateRelation`
- invalid stored rows are listed as "unreadable" and are not crashed on

**Export/import** (`src/lib/vqb/exchange.ts`, pure):
- Envelope: `{ "format": "re-dbviewer.visual-queries", "version": 1, "exportedAt": ISO, "engine": SqlEngine, "relations": VirtualRelation[], "queries": Omit<SavedQuery,"connectionId">[] }`.
- Exporting one query includes the virtual relations it references. "Export all" includes every relation and every query.
- The file is written with `saveTextFile({ defaultName: "<conn>-visual-queries.json", extensions: ["json"] })`.
- Import: `open` → `readTextFile` → `parseExchange(text)`. That function rejects any other `format`, `version > 1` and files over 5 MB, and validates every item.
- Relations are saved first. Their old ids are mapped to new ids, and the virtual refs inside the queries are rewritten before the queries are saved.
- Name clashes get ` (imported)`, then ` (imported 2)`, …
- A toast reports `Imported 2 relations, 5 queries (1 renamed)`.

### 3.6 UI (dialog inside the existing ToolsHost: 88vh × min(1200px, 94vw))

```
┌ Visual Query Builder   Demo PG (postgres) ───────────────────────────────────────────────────┐
│ [≡] [Name: Products with ≥5 comments____] ● unsaved   [Save] [Save as…]   [Relations…]        │
├───────────────┬───────────────────────────────────────────────┬──────────────────────────────┤
│ SAVED QUERIES │ FROM [public.products ▾]                       │ COLUMNS        [search……]    │
│ [search…]     │ ▾ products t0                         [+ Join] │ products                     │
│ ● Products ≥5 │   ├ comments  one-to-many · virtual  [LEFT▾] ✕ │  ☑ id        [alias] [agg▾]  │
│   2 min ago   │   │   hint: morphMany  [+ Join]                │  ☑ name                      │
│   Users w/o … │   └ commentable → product  owner ⓥ [LEFT▾] ✕  │ comments                     │
│   yesterday   │                                                │  ☐ body …                    │
│ [Import][Export all]                                           │ [+ Relation aggregate…]      │
├───────────────┴───────────────────────────────────────────────┴──────────────────────────────┤
│ CONDITIONS   WHERE [AND▾]  [+ Condition] [+ Relation condition] [+ Group]                    │
│  products.price  [>▾] [100]                                                       ✕         │
│  [has ▾] comments  [≥▾][5]   where (0) [+]     strategy [EXISTS ▾ ⓘ]                ✕         │
│  [doesn't have ▾] images                       strategy [NOT EXISTS ▾]              ✕         │
│ GROUP BY [auto ☑]   ORDER BY [+]  comments_count DESC ✕   LIMIT [50]   ☐ DISTINCT            │
├──────────────────────────────────────────── [SQL] [Preview] ─────────────────────────────────┤
│ SELECT …  (monospace, read-only, scroll)        [Copy] [Open in query tab] [Run preview (100)]│
│ ⚠ errors / warnings list                                                                     │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Tree, not canvas.** The join area is an indented tree. It is denser and keyboard-navigable, it scales to polymorphic fan-out, and it is screen-reader friendly. The SVG card graph stays in Structure → Relations.
- **Relation picker** (`+ Join` on a step, `+ Relation condition`, `+ Relation aggregate`):
  - It is a `NativeSelect` grouped with `<optgroup>`s for "Foreign keys" and "Custom".
  - Each option reads `<name> → <target> · <kind> (<hint>)`.
  - The last option is "Add relation…", which opens the relation dialog pre-filled with `from`.
  - Picking a polymorphic owner shows a second `NativeSelect` for the target (`product`, `order`, `user`, plus "all targets" for join steps).
- **Relation dialog** (shadcn `Dialog`, for add and edit):
  - Fields: Name, Kind (`NativeSelect`, labels from §3.2 with the ORM hint underneath), From table.
  - Kind-specific fields:
    - **1-hop kinds**: To table, plus key-pair rows (composite keys allowed, "+ key"). Columns are picked from `describeTable`.
    - **Pivot/through**: Via table + two key-pair lists. "Suggested pivots" chips come from `suggestPivots`.
    - **Polymorphic owner**: Type column, ID column(s), value type (text/number), preset, namespace (laravel-class), and a target rows table (value ↔ table ↔ key columns).
      - **Detect values** runs `distinctValuesSql` through `runSql` (read-only, 50 rows).
      - It adds one row per value found and auto-picks the matching table through the preset (`product` → `products` for singular; `App\Models\Product` → `products` for laravel-class).
    - **Polymorphic children / m2m**: the type column on `to`/`via` and the value for `from`, with preset buttons.
    - **Constraints** list (column, op, value).
  - The bottom pane is a live **sample SQL** (`relationSampleSql`, `LIMIT 5`/`TOP (5)`). **Test** runs it through `runSql` and shows up to 5 rows in `AdminTable`, or the error.
  - Save is disabled until `validateRelation` passes. Inline errors sit next to the fields.
- **Relations manager** (`Dialog`):
  - Rows show name, kind badge, `from → to / N targets`, used-by count, and updated time.
  - Row actions are Edit / Duplicate / Delete, as icon buttons with `IconTip`.
  - "New relation" is in the header.
- **Conditions panel**:
  - Groups: AND/OR `NativeSelect`, NOT toggle, nesting up to depth 6.
  - Compare rows: column `NativeSelect` grouped by step, operator, and value `Input`. Lists use comma-separated values with a chip preview. The UI sets `valueType:"number"` when the column's `dataType` matches `/int|dec|num|float|double|real|money|serial/i`.
  - Relation rows:
    - Mode `NativeSelect`: has / doesn't have / count.
    - `CountOp` + `n` when the mode is count.
    - "where (k)" expands a nested group scoped to the related table.
    - The strategy `NativeSelect` comes from `strategyOptions`. Disabled options carry the reason, and an `IconTip` ⓘ explains each strategy in one line.
  - HAVING appears as a second small group, only when aggregates exist.
- **Columns panel**:
  - Per-step checkbox list with search, like today's `relation-column-list`.
  - Each checked item has an alias `Input` and an agg `NativeSelect`.
  - "+ Relation aggregate…" opens an inline form: relation, fn, column (not for count), strategy, alias (default `<rel>_count`/`<rel>_<fn>_<col>`).
  - "+ Label across targets" appears for `*` polymorphic-owner steps.
- **SQL / Preview**:
  - The `Tabs` primitive holds the generated SQL in a `<pre>` (font-mono, text-xs, like the current preview) and the preview result in `AdminTable`.
  - The panel lists errors and warnings.
  - Copy uses `copyText` + `notify.success("SQL copied")`.
  - **Open in query tab** uses `useWorkspaceActions()?.openSqlInTab(sql)`, with no row cap and `q.limit` as set.
  - **Run preview**: `generateSql(q, { …, limitCap: 100 })` → `runSql(sql, connection.id)`.
    - While it runs: `BusyBar` + `useElapsedSeconds` + **Cancel**, which calls `invoke("cancel_query", { connectionId })`.
    - On success: `notify.success("Preview: N rows")`. On failure: `notify.error(err)`, which already carries the permission message from Rust.
    - Results are never re-run automatically. Preview runs only on click.
- **Saved queries sidebar**:
  - Collapsible, 220px wide. List, search, a relative time stamp ("2 min ago").
  - The active item is highlighted, and a dirty dot shows unsaved changes.
  - Row hover actions: Rename (inline `Input`, Enter/Escape), Duplicate, Export, Delete. Delete asks first through `confirm` from `@tauri-apps/plugin-dialog`, falling back to `window.confirm`, the same pattern as `mongoConfirm.ts`.
  - Opening another query while dirty asks "Discard unsaved changes?".
  - **Save** updates the loaded query. With none loaded, it prompts for a name. **Save as…** always creates a new one.
- **Loading a saved query** re-resolves it against the current schema:
  - A missing table, column, FK or relation marks that step or condition **broken** (red badge with the reason).
  - SQL generation stops with errors, and `sqlSnapshot` is shown read-only.
  - Removing the broken item makes it work again.
- **Rules:**
  - Compose from `src/components/ui`; tokens only (`text-muted-foreground`, `bg-muted`, `border-border`, `text-destructive`).
  - Correct in dark and light.
  - Text size ≥ `text-xs`.
  - Every control has a `Label`/`aria-label`.
  - Icon-only buttons use `IconTip`.
  - No bare `outline-none`. Keyboard: Tab order follows the panels; Enter on a tree row focuses its join select; Delete on a focused row removes it (with an aria-live announcement).

**data-testids** (e2e contract):
- Shell: `visual-query-builder` (kept), `vqb-root-table` (kept), `vqb-name`, `vqb-dirty`, `vqb-save`, `vqb-save-as`, `vqb-saved-toggle`, `vqb-relations-open`
- Saved: `vqb-saved-panel`, `vqb-saved-search`, `vqb-saved-item-<id>`, `vqb-saved-rename-<id>`, `vqb-saved-duplicate-<id>`, `vqb-saved-export-<id>`, `vqb-saved-delete-<id>`, `vqb-export-all`, `vqb-import`
- Tree: `vqb-join-tree`, `vqb-step-root`, `vqb-step-<stepId>`, `vqb-step-join-<stepId>`, `vqb-step-remove-<stepId>`, `vqb-add-join-<root|stepId>`, `vqb-relation-picker`, `vqb-morph-target`
- Columns: `vqb-columns`, `vqb-column-search`, `vqb-col-<step>-<column>`, `vqb-col-alias-<selectId>`, `vqb-col-agg-<selectId>`, `vqb-add-rel-agg`, `vqb-relagg-form`, `vqb-add-morph-label`
- Conditions: `vqb-conditions`, `vqb-cond-add`, `vqb-cond-add-has`, `vqb-cond-add-group`, `vqb-cond-<id>`, `vqb-cond-remove-<id>`, `vqb-group-op-<id>`, `vqb-has-mode-<id>`, `vqb-has-op-<id>`, `vqb-has-n-<id>`, `vqb-has-strategy-<id>`, `vqb-having`
- Options: `vqb-distinct`, `vqb-groupby-auto`, `vqb-orderby-add`, `vqb-limit`
- SQL: `vqb-tab-sql`, `vqb-tab-preview`, `vqb-sql`, `vqb-sql-issues`, `vqb-copy-sql`, `vqb-open-tab`, `vqb-run-preview`, `vqb-cancel-preview`, `vqb-preview-result`
- Relation dialog: `vqb-relation-dialog`, `vqb-rel-name`, `vqb-rel-kind`, `vqb-rel-from`, `vqb-rel-to`, `vqb-rel-via`, `vqb-rel-key-from-<i>`, `vqb-rel-key-to-<i>`, `vqb-rel-add-key`, `vqb-rel-type-col`, `vqb-rel-id-col-<i>`, `vqb-rel-value-type`, `vqb-rel-preset`, `vqb-rel-namespace`, `vqb-rel-detect-values`, `vqb-rel-target-value-<i>`, `vqb-rel-target-table-<i>`, `vqb-rel-add-target`, `vqb-rel-constraint-add`, `vqb-rel-sample-sql`, `vqb-rel-test`, `vqb-rel-sample-result`, `vqb-rel-save`
- Manager: `vqb-relations-manager`, `vqb-rel-new`, `vqb-rel-row-<id>`, `vqb-rel-edit-<id>`, `vqb-rel-duplicate-<id>`, `vqb-rel-delete-<id>`

**Component contracts.** These let T4–T7 work in parallel.

```ts
// T4 owns; loads schema once per open, caches describeTable + loadInboundFks per ref (Map<refKey, Promise>)
export function useVqbSchema(connection: SavedConnection): {
  tables: TableEntry[]; details(ref: TableRef): Promise<TableDetails>;
  options(ref: TableRef): Promise<RelationOption[]>; relations: VirtualRelation[]; reloadRelations(): Promise<void> };
export type ScopeStep = { step: "root" | string; label: string; table: TableRef; target?: string; columns: ColumnInfo[] };

// T5
RelationPicker(p: { options: RelationOption[]; value: string | null; onChange(o: RelationOption | "new"): void; testId?: string })
RelationDialog(p: { open: boolean; engine: SqlEngine; connectionId: string; tables: TableEntry[];
  details(ref: TableRef): Promise<TableDetails>; initial: Partial<VirtualRelation> | null;
  onSave(r: VirtualRelation): Promise<void>; onClose(): void })
RelationsManager(p: { open: boolean; relations: VirtualRelation[]; usedBy: Record<string, number>;
  onNew(): void; onEdit(r: VirtualRelation): void; onDuplicate(r: VirtualRelation): void; onDelete(r: VirtualRelation): void; onClose(): void })
// T6
ConditionsPanel(p: { group: ConditionGroup; query: VisualQuery; scope: ScopeStep[]; engine: SqlEngine;
  ctx: GenContext; optionsFor(step: "root" | string): Promise<RelationOption[]>;
  columnsOf(t: TableRef): Promise<ColumnInfo[]>; onChange(g: ConditionGroup): void; onAddRelation(from: TableRef): void })
QueryOptionsBar(p: { query: VisualQuery; scope: ScopeStep[]; onChange(patch: Partial<VisualQuery>): void })
// T7
SavedQueriesPanel(p: { items: SavedQuery[]; activeId: string | null; dirty: boolean; onOpen(id: string): void;
  onRename(id: string, name: string): Promise<void>; onDuplicate(id: string): void; onDelete(id: string): void;
  onExport(id: string | "all"): void; onImport(): void })
```

Pure tree-edit helpers live in `model.ts` (T1) and are used by T4/T6:
- `addStep`, `removeStep` (also removes select/conditions/orderBy that reference the step and its descendants)
- `updateAt(group, id, fn)`, `removeAt(group, id)`, `collectVirtualIds(q)`

## 4. Work breakdown

| # | Task | Owns (exclusive) | Depends | Size |
|---|---|---|---|---|
| T1 | Model, relations, exchange | `src/lib/vqb/model.ts`, `src/lib/vqb/relations.ts`, `src/lib/vqb/exchange.ts`, `src/lib/vqb/__tests__/model.test.ts`, `relations.test.ts`, `exchange.test.ts` | — (commit `model.ts` first: verbatim §3.1 types + helpers) | M |
| T2 | SQL generator + golden tests | `src/lib/vqb/sqlgen.ts`, `src/lib/vqb/__tests__/sqlgen.test.ts` | T1 `model.ts`, `relations.ts:resolve` | L |
| T3 | Rust store + TS API | `src-tauri/src/builder_store.rs` (store, 3 commands, `#[cfg(test)]`), `src/lib/vqbApi.ts`, `src/lib/__tests__/vqbApi.test.ts` | contract §3.5; `vqbApi` uses T1 validators | S |
| T4 | Builder shell | `src/components/tools/VisualQueryBuilder.tsx` (rewrite, same props `{connection}`), `src/components/tools/vqb/useVqbSchema.ts`, `JoinTree.tsx`, `ColumnsPanel.tsx`, `SqlPreviewPanel.tsx`, `src/components/tools/vqb/__tests__/VisualQueryBuilder.test.tsx` | T1, T2 signatures; T5–T7 by contract (stub until merged) | M |
| T5 | Relation picker, dialog, manager | `src/components/tools/vqb/RelationPicker.tsx`, `RelationDialog.tsx`, `RelationsManager.tsx`, `__tests__/RelationDialog.test.tsx` | T1; T2 `relationSampleSql`/`distinctValuesSql` | M |
| T6 | Conditions + options | `src/components/tools/vqb/ConditionsPanel.tsx`, `QueryOptionsBar.tsx`, `__tests__/ConditionsPanel.test.tsx` | T1; T2 `strategyOptions` | M |
| T7 | Saved queries panel | `src/components/tools/vqb/SavedQueriesPanel.tsx`, `__tests__/SavedQueriesPanel.test.tsx` | T1 types | S |
| T8 | Mock + e2e | `e2e/fixtures/tauriMock.ts` (`builder_*` over in-memory `store.builder = []`; flag `vqb` → `list_schema` adds `comments`, `describe_table` returns `orders.user_id → users.id` FK and `comments(id, commentable_type, commentable_id, body)`; the default schema is unchanged), `e2e/visual-query-builder.spec.ts` | T4–T7 test ids | S |
| T9 | Integration (serial) | `src-tauri/src/lib.rs` (`mod builder_store;`, `app.manage(BuilderStore::open(&data_dir.join("builder.sqlite"))?)` next to scheduler at `:702`, 3 handlers in `generate_handler!`, `delete_connection` gains `builder: State<'_, builder_store::BuilderStore>` → `builder.forget_connection(&id)`), `src/pages/Home.tsx` (one line: remove the `re-dbviewer:vqb-draft:<id>` key after delete, beside `deleteStoredSqlTabs`), docs §6 | T1–T8 | S |
| T10 | Live equivalence | `src/lib/vqb/__tests__/liveCases.test.ts`, `src-tauri/tests/fixtures/vqb_cases.json`, `src-tauri/tests/vqb_equivalence_it.rs` | T2 | S |

Waves:
- **W1:** T1, T3, T7, T8 (mock part).
- **W2:** after T1's `model.ts` is committed (in the first hour): T2, T5, T6, and T4 with stubs.
- **W3:** T10 after T2; T8 spec after T4–T7.
- **W4:** T9.

Conflict notes:
- Only T9 touches `lib.rs`. T3 lists its handler names in a doc comment for T9 to paste.
- Only T8 touches `tauriMock.ts`, and the template-literal rules apply: double backslashes, no backticks and no `${` in mock code.
- `Workspace.tsx`, `ToolsHost.tsx`, `appCommands.ts`, `AppMenuBar.tsx`, `RelationQueryBuilder.tsx`, `relationQuerySql.ts` and `relationGraph.ts` are **not edited**. Structure → Relations and Visualize keep the v1 builder.
- Guardrails from AGENTS.md: at most 4 heavy jobs; T2/T4/T5/T6 run `npx vitest run src/lib/vqb src/components/tools/vqb --maxWorkers=4`. Only T3/T9/T10 run cargo, and never two at once on `src-tauri/target`.

## 5. Testing

**Unit / golden (vitest):**
- `sqlgen.test.ts`:
  - Every §3.4 block (A–J) as an exact string.
  - Each of the four strategies × {has, doesn't, count ≥5, count <2, count =0, count !=3} on 1-hop, 2-hop (pivot) and polymorphic-children. Every engine for at least A, B1, C, D.
  - Polymorphic owner single-target and `*`.
  - Composite keys: `(t0."a", t0."b") IN (…)`, and the mssql option is disabled.
  - Nested has inside has (`s1`/`s2` aliasing).
  - HAVING emits an expression, not an alias. ORDER BY uses the alias.
  - autoGroupBy, DISTINCT + TOP on mssql, `limitCap` = min(limit, cap), and `SETTINGS join_use_nulls = 1` only when a LEFT JOIN exists on ClickHouse.
  - **Injection and escaping:**
    - value `O'Brien'); DROP TABLE x;--` → `'O''Brien''); DROP TABLE x;--'`
    - `App\Models\Post` on mysql → `'App\\Models\\Post'`, on PG → `'App\Models\Post'`
    - non-ASCII on mssql → `N'…'`
    - identifier `we"ird` → `"we""ird"`, `` we`ird `` on mysql → `` `we``ird` ``
    - a column named `a.b` stays one identifier
    - `valueType:"number"` with `1 OR 1=1` → error, no SQL
  - `strategyOptions` matrix: the reasons for join-under-OR, join+aggregates, CH exists, mssql composite IN, and count on to-one.
  - Every generated SQL starts with `SELECT` and has no `;`.
- `relations.test.ts`:
  - `resolve` for all 8 kinds, plus constraints
  - `invert` (owner → children per target)
  - `presetValue` table (§3.2)
  - FK naming and de-duplication
  - one-to-one detection from a unique index
  - `suggestPivots` on `product_tags`
- `model.test.ts`:
  - validate accepts the §3.1 example
  - every limit rejects (`n = -1`, depth 7, 1001 values, bad version)
  - `removeStep` cascades into conditions/select/orderBy
- `exchange.test.ts`:
  - round trip
  - id remap of virtual refs
  - name clash → ` (imported)`
  - wrong `format` or `version: 2` rejected
  - a single-query export carries only the relations it references
- `vqbApi.test.ts`: mocked `invoke` payload shapes; an unreadable stored row is listed, not thrown.
- Component tests (RTL, `invoke` mocked):
  - **RelationDialog**: a polymorphic owner with the laravel preset fills `App\Models\User`. Detect values calls `run_sql` with `SELECT DISTINCT`. Save is disabled until valid.
  - **ConditionsPanel**: switching mode to count shows op/n. A disabled strategy shows its reason.
  - **SavedQueriesPanel**: rename with Enter calls `onRename`; Escape cancels.
  - **VisualQueryBuilder**: picking root plus a join updates `vqb-sql`. Run preview calls `run_sql` with `LIMIT 100`. A dirty draft is written to localStorage.

**Rust:** `builder_store.rs` `#[cfg(test)]` against an in-memory DB:
- save/list/update/delete
- case-insensitive name clash
- 512 KiB limit
- non-object JSON rejected
- a cross-connection id update rejected
- `forget_connection` removes only that connection's rows

`connections_io::build_export` output must not contain `"builder"`. That is a test in `builder_store.rs` that builds an export with one connection after saving items.

**Live DB equivalence (T10)** (seeds up: `cd ../re-dbviewer-seeds && bin/start.sh && bin/seed.sh`):
- `liveCases.test.ts` builds `VisualQuery` models against hand-written `TableDetails` that mirror `seeder/schema/*.sql`, and generates SQL for postgres, mysql, sqlite and clickhouse.
  - With `VQB_WRITE_FIXTURES=1` it writes `src-tauri/tests/fixtures/vqb_cases.json`.
  - Without it, it asserts that the file equals the regenerated output, so the fixtures can never drift.
  - Format: `{ version: 1, cases: [{ id, engine, group, sql, minRows? }], scalarTrue: [{ engine, sql }], complements: [{ has, doesnt, total }] }`.
- Groups:
  1. products has comments (morph-map alias `product`): exists / in / join / derived.
  2. Doesn't-have: four forms.
  3. Count ≥ 5 and < 2: exists-scalar / in-having / derived.
  4. products ↔ tags `LIKE 'a%'`: exists / in / join.
  5. users with `audit_log` rows where `table_name = 'users'` (table-name convention; PG schema `audit`).
  6. Polymorphic owner `*` join of comments: row count = `SELECT COUNT(*) FROM comments`.
  7. ClickHouse users/orders: in / derived / join-anti / NULL-safe NOT IN.
  8. SQLite fixture (created by the Rust test in a temp file):
     - `posts`, `videos`, `tags`, and `taggables(tag_id, taggable_id, taggable_type)` with **`App\Models\Post`/`App\Models\Video`** values (polymorphic m2m, laravel-class)
     - `content_types(id, model)` + `notes(content_type_id INT, object_id INT)` (Django numeric discriminator)
- `scalarTrue` proves literal escaping on the real server. For example, MySQL `SELECT 'App\\Models\\Post' = CONCAT('App', CHAR(92), 'Models', CHAR(92), 'Post')` must return 1, and PG uses `chr(92)` the same way.
- `vqb_equivalence_it.rs` uses the `stream_it.rs` session helper with **select-only `Permissions`**, so every case also proves it passes `assert_sql_allowed` as `Select`. For each group it runs every case, normalises rows (stringify, sort), and asserts they are equal and that `rows ≥ minRows`. It also asserts `has + doesnt = total`.
  - It skips an engine when its env var is unset (`REDBV_PG_URL`, `REDBV_MYSQL_URL`, `REDBV_CLICKHOUSE_URL`). SQLite always runs.
  - Command:
    `REDBV_PG_URL=postgresql://postgres:redev@127.0.0.1:5432/app_demo REDBV_MYSQL_URL=mysql://root:redev@127.0.0.1:3306/app_demo REDBV_CLICKHOUSE_URL=<as in existing CH tests> cargo test --manifest-path src-tauri/Cargo.toml --test vqb_equivalence_it`
- Expected group sizes on today's seed are in §3.4. Assert equality between strategies, not fixed numbers, because the seed is random.
- SQL Server and DuckDB are covered by golden tests only. No container exists; this is the same follow-up as plan 09.

**e2e (`visual-query-builder.spec.ts`, mock flag `vqb`):**
1. Open the tool and pick root `demo.users`. Then `+ Join` → `orders (FK)`. `vqb-sql` contains ``LEFT JOIN `demo`.`orders` t1 ON t1.`user_id` = t0.`id` ``.
2. Add a relation condition on orders with count ≥ 2, then strategy `in` → `HAVING COUNT(*) >= 2`. Switch to `derived` → `COALESCE(a1.n, 0) >= 2`. `join` is disabled with a reason once a count aggregate is selected.
3. Relations… → New: polymorphic owner from `comments`, type `commentable_type`, id `commentable_id`, preset laravel-class, target users → value `App\Models\User`. Save → `lastInvokes` has `builder_save` with `kind:"relation"`. The picker on `users` now lists the auto-inverse "comments".
4. Save as "Users with orders" → `builder_save` with `kind:"query"`. Then Rename, Duplicate ("… copy") and Delete (dialogConfirm true). Close and reopen the tool → the list persists (mock store).
5. Run preview → the `run_sql` SQL ends with `LIMIT 100` and the `vqb-preview-result` table shows mock rows. With `failRunSql` → error toast. Open in query tab → the editor contains the SQL.
6. Export all → `write_text_file` contents contain `"format":"re-dbviewer.visual-queries"`. Import a file served through `dialogOpenResult` + `read_text_file` → a new item with ` (imported)`.
7. `tools.spec.ts` VQB test stays green unchanged.

## 6. Docs to update (T9)

- `docs/USER_GUIDE.md`: replace the one-line bullet at `:480` with a `### Visual Query Builder` section under Tools:
  - layout
  - FK vs custom relations
  - the §3.2 kinds table with ORM hints
  - defining polymorphic relations (type/id columns, presets, Detect values, numeric discriminators)
  - has / doesn't have / count, and the 4 strategies with the when-to-use table and engine limits (ClickHouse has no EXISTS; SQL Server has no composite IN)
  - relation aggregates and the polymorphic label column
  - saved queries: per connection, stored in app data `builder.sqlite`, **not** in connection export, deleted with the connection, export/import JSON
  - Preview: read-only, 100 rows, permissions apply, Cancel
  - limits (§8)

  Also add a note under Structure → Relations (`:373`) that custom relations appear only in the Visual Query Builder.
- `docs/VISION_RELATION_QUERY_BUILDER.md`: in the implementation map, add `src/lib/vqb/*` and `src/components/tools/vqb/*`, and mark "save generated SQL" / "builder state per connection" as done in v0.2.0.
- `docs/RELEASE_NOTES_v0.2.0.md`: a Visual Query Builder v2 entry.
- `docs/plans/PROGRESS.md`: the status row.

## 7. Acceptance criteria

- [ ] On every SQL engine, the builder produces runnable SELECT SQL for: join steps (nested, per-step LEFT/INNER), FK and custom relations of all 8 kinds, composite keys, and constants.
- [ ] Has / doesn't have / count ≥ > = ≠ ≤ < generate correct SQL for exists, join, in and derived. Invalid combinations are disabled with a reason. ClickHouse never gets a correlated subquery. SQL Server never gets row-value IN.
- [ ] The live equivalence test passes on seeded PG and MySQL (and ClickHouse when its env var is set) and on the SQLite fixture. All cases run under select-only permissions.
- [ ] Polymorphic relations work with morph-map aliases (`product`), table names (`users`), Laravel classes (`App\Models\Post`, backslashes correct per dialect) and numeric discriminators.
- [ ] User strings are only ever emitted through `sqlLiteral`, and identifiers through `qi`. The injection golden tests pass.
- [ ] The preview always has a row cap of 100, runs only on click, goes through `run_sql` permission checks, can be cancelled, and shows BusyBar + elapsed time. The builder can never produce non-SELECT SQL.
- [ ] Saved queries and custom relations: per connection; list/search/open/save/save-as/rename/duplicate/delete; export/import JSON with id remapping. They are removed with the connection and are absent from connection export.
- [ ] Custom relations do not appear in FK peek, Structure → Relations or EER.
- [ ] The broken-reference state shows instead of crashing when the schema changed.
- [ ] Dark and light themes are both correct, all text is ≥ 12px, IconTip is used on icon buttons, and keyboard operation works.
- [ ] vitest, cargo test, playwright and `npm run build` are green. USER_GUIDE is updated.

## 8. Risks, non-goals, deferrals

- **Type mismatch on polymorphic ids.** If `commentable_id` is text and the target key is an integer, PostgreSQL raises an error. This is documented. A per-target "cast id" option is deferred until someone needs it.
- **MySQL `NO_BACKSLASH_ESCAPES`.** With this mode on, `sqlLiteral`'s doubled backslashes become wrong for Laravel class values. This is pre-existing app-wide behaviour, and it is noted in the guide.
- **`join` has + DISTINCT.** It fails on PG `json`/MSSQL `text` columns and collapses duplicate rows on tables without a PK. A warning is shown, and EXISTS stays the default.
- **ClickHouse** `IN`/`JOIN` semantics are approximated with `join_use_nulls = 1`. Distributed-table `GLOBAL IN` is not handled.
- **Import into a connection with different schema names** (for example MySQL db `demo` → `prod`) gives broken references. "Rewrite schema on import" is deferred.
- **SQLite composite FKs** come back one entry per column (`engines/sqlite.rs:92`), so they appear as several single-column FK relations. Users can define a composite custom relation instead. The engine fix is out of scope.
- **Out of scope for this version:**
  - UNION queries
  - window functions
  - CTE output
  - raw SQL fragments
  - parameters (`:name`)
  - writing views
  - turning SQL back into a model (no reverse parsing)
  - drag-and-drop canvas
  - Mongo/Redis
  - automatic polymorphic detection from `*_type`/`*_id` column pairs (Detect values covers most of it)
- **Not verified live:** SQL Server and DuckDB (golden tests only).

**Defaults adopted (owner may override):**
- The builder stays a dialog under Tools, not a workspace tab.
- The preview cap is fixed at 100.
- The draft lives in localStorage, and saved items live in `builder.sqlite`.
- Relation names are unique per connection.

## 9. Effort and order

L (~8–10 agent-days). Order: T1 ∥ T3 ∥ T7 ∥ T8-mock → T2 ∥ T4 ∥ T5 ∥ T6 → T10 ∥ T8-spec → T9 → live verification (§5) → docs.

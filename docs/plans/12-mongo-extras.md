# Plan 12 — MongoDB extras: GridFS, change streams, index advice, collection helpers, AI hook

Status: Planned
Priority: P2 (closes roadmap N1.11 partially; Compass parity items users notice)
Depends on: nothing for GridFS / change streams / helpers. **AI hook (T8) depends on plan 10 T3** (`aiApi.ts`, `aiPrompts.ts`). Introduces the first Rust → UI `tauri::ipc::Channel` usage together with plan 10 — whichever lands first sets the mock helper (§5).

## 1. Goal & user-visible behaviour

- **GridFS files.** A GridFS bucket (`<bucket>.files` + `<bucket>.chunks`) shows once in the sidebar as a bucket node (files icon) instead of two raw collections; raw collections stay reachable under "Show raw collections". Opening it gives a **Files tab**: table of filename, size, upload date, content type (`metadata.contentType`), `_id`; filter by filename (regex, case-insensitive), paging 100. Actions: **Upload…** (file picker, multi-select; progress bar with real `bytes/total`, Cancel), **Download…** (save dialog; progress, Cancel), **Rename…**, **Delete…** (confirm; Safe mode confirm), **Copy _id**. Create a new bucket = upload into a new bucket name ("New bucket…" on the database menu).
- **Change streams.** Collection/database context menu → **Watch changes**. A **Watch tab** live-tails events (time, operationType, `documentKey._id`, ns, compact `updateDescription` / `fullDocument` JSON). Options: scope (collection | database), filter pipeline (`$match` on the change event, mongosh syntax), "full document on update" (`updateLookup`), buffer size (default 500, max 5000 — oldest dropped, counter "N dropped"). **Pause** (stops rendering, keeps buffering bounded), **Stop**, **Clear**, **Export NDJSON** of the buffer. Standalone server ⇒ clear message "Change streams need a replica set or sharded cluster" and a link to the guide section.
- **Index advice.** In the existing Explain dialog: when the winning plan is a `COLLSCAN` (or an `IXSCAN` + in-memory `SORT`), show "Suggested index `{ status: 1, placedAt: -1, total: 1 }`" (Equality → Sort → Range rule) with **Create index…** that opens the existing Create index form prefilled (needs DDL). Indexes sub-tab gets an **Usage** column from `$indexStats` (ops since, accesses) to spot unused indexes.
- **Collection helpers.** *Create collection…* dialog gains **Type**: Normal | Capped (size bytes, optional max docs) | Time series (timeField required, metaField, granularity seconds/minutes/hours, expireAfterSeconds). Stats sub-tab shows capped size/max and time-series options when present.
- **Mongo AI hook** (when plan 10 AI is enabled): a sparkle button in the collection query bar ("Describe the filter…") fills Filter/Project/Sort; in the pipeline builder "Generate stages…" proposes stages. Nothing runs automatically.

## 2. Current state (verified)

- `src-tauri/src/db/engines/mongo.rs:362` — `CollectionInfo.gridfs` = name ends with `.files`/`.chunks`; sidebar shows a file icon (`src/components/mongo/MongoSidebar.tsx:57`) but buckets are browsed as plain collections. Guide "Not yet supported" (`docs/USER_GUIDE.md:593-599`): sharding admin, change streams UI, GridFS upload/download, CSFLE.
- `src-tauri/src/mongo_cmds.rs:17-33` `with_mongo(state, id, OpKind, f)` — permission check via `assert_op_allowed` + `mongo_begin/end` tag for killOp cancel. Commands are async; wrappers in `src/lib/mongoApi.ts` (`mongoApi(connectionId)`).
- Permission mapping: `mongo.rs:223` `READ_COMMANDS`, `:237` `command_op_kind`, `:266` `shell_op_kind`; `db/permissions.rs` `OpKind`.
- `mongo.rs:1006` `create_collection(client, db, name)` — no options. `mongo_create_collection` in `mongo_cmds.rs` (`OpKind::Ddl`).
- `src/components/mongo/MongoWorkspace.tsx:24-28` tab union: `coll | console | agg | structure | admin`.
- `src/lib/mongoExplain.ts:50` `summarizeExplain` sets `collScan` (`:68`); `MongoExplainDialog.tsx` renders it; `MongoStructure.tsx` has the Indexes + Create index form.
- Mongo safe-mode confirm helper `src/lib/mongoConfirm.ts` (`needsConfirm`, confirm wrapper).
- Dev Mongo (`../re-dbviewer-seeds/docker-compose.yml`, `mongo:7`) is **standalone** — no change streams there; seed already has capped + time-series collections (`USER_GUIDE.md:585`).
- Progress component `src/components/ui/progress.tsx`; rule: real % when total known (`AGENTS.md` UI rules).

## 3. Design

### 3.1 Rust — GridFS (`src-tauri/src/db/engines/mongo_gridfs.rs`, new; commands in `src-tauri/src/mongo_extra_cmds.rs`, new — one commands file for all of this plan)

mongodb 3 `GridFsBucket` (`db.gridfs_bucket(GridFsBucketOptions::builder().bucket_name(b).build())`): `find`, `open_upload_stream`, `open_download_stream`, `delete`, `rename` (check exact builder/await shapes against the 3.x docs). Streams are futures `AsyncRead`/`AsyncWrite` → bridge files with `tokio_util::compat` (already a dep).

```rust
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct GridFsFile { pub id: Value /* ext JSON */, pub filename: String, pub length: u64, pub chunk_size: u32, pub upload_date: String /* RFC3339 */, pub content_type: Option<String>, pub metadata: Option<Value> }
#[derive(Serialize, Clone)] #[serde(rename_all = "camelCase")]
pub struct TransferProgress { pub done: u64, pub total: u64 }

mongo_gridfs_list(connection_id, db, bucket, name_filter: Option<String>, skip: u64, limit: u64) -> { files: Vec<GridFsFile>, total: u64 }      // Read
mongo_gridfs_upload(connection_id, db, bucket, path: String, filename: Option<String>, content_type: Option<String>, transfer_id: String, on_progress: Channel<TransferProgress>) -> Value /* new _id */ // Insert
mongo_gridfs_download(connection_id, db, bucket, id: Value, path: String, transfer_id: String, on_progress: Channel<TransferProgress>) -> u64    // Read
mongo_gridfs_delete(connection_id, db, bucket, id: Value) -> ()            // Delete
mongo_gridfs_rename(connection_id, db, bucket, id: Value, new_name: String) -> () // Update
mongo_transfer_cancel(transfer_id: String) -> bool
```

- Validation: `db`/`bucket` non-empty, no `$`, no NUL, bucket ≤ 64 chars; `limit` clamp 1..500; `name_filter` escaped with `regex::escape`-equivalent (write a 10-line escaper; no new crate) and used as `{ filename: { $regex, $options: "i" } }`; `path` must be absolute, upload path must be a regular file, cap 2 GB with clear error; download refuses to overwrite a directory. Paths come from the native dialog in the UI but are treated as untrusted.
- Upload streams 256 KB chunks from disk; progress sent at most every 100 ms and at end (total = file size → real %). Download total = `length` from the files doc. Cancel: `CancellationToken` map keyed by `transfer_id` (same pattern as plan 10 `ai_cancel`; put the helper in `mongo_gridfs.rs`). Cancelled upload ⇒ `abort()` the upload stream (removes written chunks); cancelled download ⇒ delete the partial file.
- These commands do **not** use `mongo_begin` tags (long transfers, not killOp-able); they call `mongo_handle` + `assert_op_allowed` directly.
- Sidebar grouping: `list_collections` unchanged; grouping is done in TS (pairs `<b>.files` + `<b>.chunks`).

### 3.2 Rust — change streams (`src-tauri/src/db/engines/mongo_watch.rs`, new; commands in `mongo_extra_cmds.rs`)

```rust
#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
pub struct WatchRequest { pub watch_id: String, pub db: String, pub coll: Option<String> /* None = whole db */, pub pipeline: Option<Value>, pub full_document: bool, pub max_batch: Option<u32> /* default 50 */ }
#[derive(Serialize, Clone)] #[serde(tag = "type", rename_all = "camelCase")]
pub enum WatchEvent { Batch { events: Vec<Value> /* ext JSON change docs */, }, Error { message: String }, Ended { reason: String } }

mongo_watch_start(connection_id, req: WatchRequest, on_event: Channel<WatchEvent>) -> ()   // Read; returns when stopped/errored
mongo_watch_stop(watch_id: String) -> bool
```

- `coll.watch().pipeline(p).full_document(UpdateLookup if flag)` or `database.watch()`. Pipeline validated with `json_to_pipeline`; reject `$out`/`$merge` (not allowed anyway) — permission stays `Read`.
- Batching: collect events for ≤ 200 ms or `max_batch`, then one `Channel` send ⇒ bounded IPC rate. Backend keeps nothing; UI keeps the bounded ring buffer.
- Max 3 concurrent watches app-wide (counter); 4th ⇒ error. Stop = cancel token → drop stream → `Ended{reason:"stopped"}`. Connection closed/disconnect ⇒ stream errors ⇒ `Error`. Server error code 40573 / "only supported on replica sets" ⇒ fixed message (§1). Resume tokens: not persisted (deferred).

### 3.3 Rust — collection options

Extend `mongo_create_collection(connection_id, db, name, options: Option<CreateCollectionOptions>)` (backward compatible; `None` = today):
```rust
#[derive(Deserialize)] #[serde(rename_all = "camelCase", tag = "kind")]
pub enum CreateCollectionOptions { Capped { size_bytes: u64, max_docs: Option<u64> }, Timeseries { time_field: String, meta_field: Option<String>, granularity: Option<String> /* seconds|minutes|hours */, expire_after_seconds: Option<u64> } }
```
Validate `size_bytes ≥ 4096`, field names non-empty without `$`, granularity in the set. Maps to `CreateCollectionOptions` of the driver (`capped/size/max`, `timeseries`, `expire_after_seconds`).

### 3.4 Permissions (`db/permissions.rs` unchanged; classification lives at each command)

| Operation | OpKind |
|---|---|
| GridFS list / download | Read |
| GridFS upload | Insert |
| GridFS rename | Update |
| GridFS delete | Delete |
| Watch start/stop | Read |
| `$indexStats` (aggregate stage, no write) | Read (existing aggregate path) |
| Create capped / time-series collection | Ddl (existing) |

Add a Rust test table asserting each command's `OpKind` constant (expose `pub const` per command, e.g. `GRIDFS_UPLOAD_OP: OpKind = OpKind::Insert`) so a regression is caught without a live server. Safe mode: UI confirms upload/rename/delete via `mongoConfirm.ts` (`write` for upload/rename, `destructive` for delete).

### 3.5 TS

`src/lib/mongoApi.ts` (append to the returned object; same `call` helper):
```ts
export type GridFsFile = { id: unknown; filename: string; length: number; chunkSize: number; uploadDate: string; contentType: string | null; metadata: Record<string, unknown> | null };
export type TransferProgress = { done: number; total: number };
export type WatchEvent = { type: "batch"; events: Record<string, unknown>[] } | { type: "error"; message: string } | { type: "ended"; reason: string };
gridfsList(db, bucket, nameFilter, skip, limit): Promise<{ files: GridFsFile[]; total: number }>;
gridfsUpload(db, bucket, path, onProgress, opts?: { filename?: string; contentType?: string }): { transferId: string; done: Promise<unknown>; cancel(): Promise<boolean> };
gridfsDownload(db, bucket, id, path, onProgress): { transferId: string; done: Promise<number>; cancel(): Promise<boolean> };
gridfsDelete(db, bucket, id); gridfsRename(db, bucket, id, newName);
watchStart(req: { db: string; coll?: string; pipeline?: unknown[]; fullDocument: boolean }, onEvent: (e: WatchEvent) => void): { watchId: string; done: Promise<void>; stop(): Promise<boolean> };
createCollection(db, name, options?: { kind: "capped"; sizeBytes: number; maxDocs?: number } | { kind: "timeseries"; timeField: string; metaField?: string; granularity?: "seconds"|"minutes"|"hours"; expireAfterSeconds?: number });
```
Content type guessed in TS from the extension (small map: png/jpg/gif/webp/pdf/json/csv/txt/zip) — no mime crate.

`src/lib/mongoGridfs.ts` (pure): `groupBuckets(colls: MongoCollection[]): { buckets: string[]; rest: MongoCollection[] }`, `fmtBytes(n)` (reuse if a formatter exists in `cellFormat.ts`/`tableStats.ts`; else add here).
`src/lib/mongoWatch.ts` (pure): `class RingBuffer<T>(cap)` with `push(items): number /* dropped */`, `toArray()`, `clear()`; `summarizeChange(ev) -> { time, op, id, ns, detail }`.
`src/lib/mongoExplain.ts`: add `suggestIndex(summary, req: { filter?: unknown; sort?: unknown }): Record<string, 1 | -1> | null` — equality fields (plain values / `$eq` / `$in`) first, then sort keys with direction, then range fields (`$gt/$gte/$lt/$lte/$ne` …); skips `_id`-only filters and `$text`/`$regex` with leading wildcard; null when not COLLSCAN/in-memory SORT.

Components (new unless noted): `src/components/mongo/MongoGridFsTab.tsx`, `MongoWatchTab.tsx`, `MongoCreateCollectionDialog.tsx` (replaces the current prompt for create collection), `MongoAiButton.tsx` (T8). Edits: `MongoWorkspace.tsx` (tab kinds `gridfs { db, bucket }`, `watch { db, coll?: string }`, opening handlers, create-collection dialog), `MongoSidebar.tsx` (bucket nodes + "Show raw collections" toggle, menu items Watch changes / Open files / New bucket…), `MongoExplainDialog.tsx` (suggestion + Create index button → callback), `MongoStructure.tsx` (Usage column via `aggregate([{ $indexStats: {} }])`, prefill support for the create form, capped/time-series stats rows), `MongoCollectionTab.tsx` + `MongoAggregationBuilder.tsx` (mount `MongoAiButton`).

Watch tab rendering: virtualized not needed at ≤ 5000 rows if rows are memo'd and updates are batched per Channel message (one `setState` per batch, `useDeferredValue` for the filter box). Pause sets a ref; events still go to the ring buffer.

### 3.6 Mongo AI integration contract (implemented here, API from plan 10)

```ts
// MongoAiButton props
type MongoAiButtonProps = { connectionId: string; db: string; coll: string; mode: "filter" | "pipeline";
  onFilter?: (v: { filter?: unknown; projection?: unknown; sort?: unknown }) => void; onPipeline?: (stages: unknown[]) => void };
```
Flow: hidden unless `usePreferences().ai.enabled`; prompt popover → `mongoApi.sampleSchema(db, coll, 200)` → context text = `path: type-mix` lines (never values) via plan 10 `schemaContext`-like helper `mongoSchemaContext(fields, budget)` **owned by plan 10's `aiContext.ts`** → `buildPrompt("mongoFilter" | "mongoPipeline", { engine: "mongodb", context, question, collection })` → `aiChat` → `extractJson` → validate shape (object with any of filter/projection/sort, or array of single-key stage objects) → callbacks fill the boxes / replace stages after a confirm. Writes stages `$out`/`$merge` are flagged with the existing pipeline warning. If plan 10 is not merged, T8 is skipped; nothing else depends on it.

## 4. Work breakdown

| # | Task | Owns (exclusive) | Deps | Size |
|---|---|---|---|---|
| T1 | GridFS engine fns + transfer cancel map | `src-tauri/src/db/engines/mongo_gridfs.rs`, `src-tauri/src/db/engines/mod.rs` (one `pub mod`) | — | M |
| T2 | Change stream engine fns | `src-tauri/src/db/engines/mongo_watch.rs` (+ same `mod.rs` line batch — coordinate with T1: T1 adds both `pub mod` lines) | — | S |
| T3 | Commands + registration + OpKind consts/tests; create-collection options | `src-tauri/src/mongo_extra_cmds.rs` (new), `src-tauri/src/lib.rs` (mod + `generate_handler!` lines), `src-tauri/src/mongo_cmds.rs` (`mongo_create_collection` signature only), `src-tauri/src/db/engines/mongo.rs` (`create_collection` options only) | T1, T2 | M |
| T4 | TS API + pure libs + unit tests | `src/lib/mongoApi.ts`, `src/lib/mongoGridfs.ts`, `src/lib/mongoWatch.ts`, `src/lib/mongoExplain.ts`, `src/lib/__tests__/{mongoGridfs,mongoWatch,mongoExplainSuggest}.test.ts` | §3 contracts | M |
| T5 | GridFS + Watch tabs, create-collection dialog | `src/components/mongo/{MongoGridFsTab,MongoWatchTab,MongoCreateCollectionDialog}.tsx`, component tests in `src/components/mongo/__tests__/` | T4 | M |
| T6 | Workspace + sidebar integration | `src/components/mongo/MongoWorkspace.tsx`, `src/components/mongo/MongoSidebar.tsx` | T5 | S |
| T7 | Index advice + usage + stats rows | `src/components/mongo/MongoExplainDialog.tsx`, `src/components/mongo/MongoStructure.tsx` | T4 | S |
| T8 | AI hook (optional, after plan 10) | `src/components/mongo/MongoAiButton.tsx`, `src/components/mongo/MongoCollectionTab.tsx`, `src/components/mongo/MongoAggregationBuilder.tsx` | plan 10 T3, T6 | S |
| T9 | Mock + e2e | `e2e/fixtures/tauriMock.ts` (mongo block: `fs.files`/`fs.chunks` in `MONGO_DOCS`, `mongo_gridfs_*`, `mongo_watch_*`, `mongo_transfer_cancel`), `e2e/mongo-extras.spec.ts` | T6, T7 | M |
| T10 | Docs | `docs/USER_GUIDE.md`, `docs/FEATURE_GAP_ROADMAP.md` | all | S |

Parallel: {T1, T2, T4} → {T3, T5, T7} → T6 → {T8, T9, T10}. Shared with other plans: `lib.rs`, `tauriMock.ts` (append blocks), `mongoApi.ts` (this plan only).

## 5. Testing

**Rust unit:** filename regex escaper; `CreateCollectionOptions` validation; OpKind const table; watch pipeline rejection of `$out`. **Rust live** (gated): `REDBV_MONGO_URL` → GridFS round trip (upload 3 MB temp file, list, download, byte-compare, rename, delete, chunks gone); cancel mid-upload leaves no `fs.chunks` for that id. `REDBV_MONGO_RS_URL` (replica set, below) → watch receives insert/update/delete in order; stop ends within 1 s; standalone URL ⇒ the fixed error message.
**Vitest:** `groupBuckets`; `RingBuffer` drop counting; `summarizeChange` for insert/update/delete/replace/drop; `suggestIndex` ESR order, `$in` as equality, sort direction, `_id`-only ⇒ null, IXSCAN without SORT ⇒ null; GridFS tab progress `% = done/total` (mocked API); Watch tab pause/clear/drop counter; create-collection dialog validation; buttons disabled by permissions (Insert off ⇒ Upload disabled, Delete off ⇒ Delete disabled).
**E2E:** mock emits progress/watch batches through `callbacks.get(N).callback({ index, message })` where `N` is parsed from the `"__CHANNEL__:N"` arg, then `{ index, end: true }` (share one helper `emitChannel(arg, messages)` in the mock with plan 10 — first plan to land adds it). Template-literal rules: double every backslash, no backticks, no `${`. Specs: bucket node opens Files tab listing 2 mock files; Upload shows progress to 100 % and the file appears; Delete with Safe mode confirms; Watch tab shows 3 events, Stop ends; Explain on a COLLSCAN shows the suggested index and Create index opens prefilled; capped create sends `options.kind === "capped"` (assert via `lastInvokes`).
**Real DBs:**
```bash
# GridFS on the seeded standalone
docker exec redbv-mongo mongosh -u root -p redev --authenticationDatabase admin app_demo --eval 'db.fs.files.countDocuments()'
# (mongofiles is in the image if database tools are bundled: docker exec redbv-mongo mongofiles -u root -p redev --authenticationDatabase admin -d app_demo put /etc/hostname)
# Change streams need a replica set: one-node RS on another port
docker run -d --name redbv-mongo-rs -p 27018:27017 mongo:7 --replSet rs0 --bind_ip_all
docker exec redbv-mongo-rs mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})'
# app URL: mongodb://127.0.0.1:27018/app_demo?directConnection=true   (no auth)
docker exec redbv-mongo-rs mongosh app_demo --quiet --eval 'for (let i=0;i<2000;i++) db.t.insertOne({i}); db.t.updateMany({}, {$inc:{i:1}})'
```
Check: buffer caps at 500 with "N dropped", UI stays responsive, memory flat (`ps -o rss` of the app before/after). Not verifiable locally: sharded clusters, Atlas, >2 GB files.

## 6. Docs to update

`docs/USER_GUIDE.md` MongoDB: Layout (bucket nodes), new "GridFS files", "Watch changes" (replica-set requirement + local RS recipe), Explain (index suggestion), Structure → Indexes usage, Create collection types, permissions table rows (GridFS upload = INSERT, rename = UPDATE, delete = DELETE, watch = SELECT), "Not yet supported" list (remove GridFS + change streams; keep sharding, CSFLE, resume tokens). AI hook sentence once T8 ships. Roadmap N1.11 → split rows.

## 7. Acceptance criteria

- [ ] Buckets shown as one node; list/upload/download/rename/delete work with real progress and Cancel; cancelled transfers leave no partial chunks/files.
- [ ] Watch tab tails a replica set with bounded buffer, Pause/Stop/Clear/Export; standalone gives the fixed message; ≤ 3 concurrent watches.
- [ ] Index suggestion appears for COLLSCAN and prefills Create index; `$indexStats` usage column shown.
- [ ] Capped and time-series collections can be created; stats show their options.
- [ ] Every new command enforces its OpKind in Rust; Safe mode confirms writes.
- [ ] (If plan 10 merged) AI fills filter/pipeline without running.
- [ ] `npm test`, `npm run test:rust`, `npm run build`, e2e green; guide updated.

## 8. Risks, non-goals, deferrals

- **Deferred — sharding admin** (balancer, chunk distribution, zones): needs a sharded test topology we cannot run cheaply, the actions are high-blast-radius cluster ops, and few desktop users manage clusters from a GUI (Atlas/Ops Manager cover it). **Replica-set admin** beyond today's read-only status (step down, reconfig) is deferred for the same reason. **CSFLE/Queryable Encryption** needs `mongocryptd`/crypt_shared + KMS config — separate epic. Change stream resume tokens / persistence, GridFS chunk-level browsing, file preview in-app (could reuse cell image viewer later).
- mongodb 3 GridFS API shape (builder + `.await`) may differ from the sketch — implementer checks docs.rs for `mongodb::gridfs` first.
- Watch tab high event rates: batching + ring buffer cap; if a user sets 5000 and rows are large JSON, render cost grows — truncate `detail` to 500 chars per row.

## 9. Effort & order

**M** (~1.5–2 weeks one dev; ~1 week with parallel agents). Order: GridFS (T1, T3, T4, T5, T6) → collection helpers + index advice (T3 options, T7) → change streams (T2, watch UI) → T9, T10 → T8 when plan 10 lands.

# Plan 10 — Real opt-in AI assistant

Status: Planned
Priority: P2 (competitive table-stakes; DataGrip/DBeaver/Beekeeper/Compass all ship one) — opt-in, off by default
Depends on: nothing. Plan 12 (Mongo UI hook) consumes this plan's `aiApi.ts` + `aiPrompts.ts` contract. Shares `lib.rs`, `Cargo.toml`, `tauriMock.ts`, `Workspace.tsx`, `PreferencesDialog.tsx`/`preferences.ts` with other plans (append-only blocks, see §4).

## 1. Goal & user-visible behaviour

Replace the regex stub with a real LLM assistant the user points at **their own** endpoint:

- **Providers:** (1) **OpenAI-compatible** Chat Completions (`POST {baseUrl}/chat/completions`) — covers OpenAI, Ollama (`http://127.0.0.1:11434/v1`), LM Studio (`http://127.0.0.1:1234/v1`), OpenRouter, vLLM, llama.cpp server; (2) **Anthropic Messages API** (`POST https://api.anthropic.com/v1/messages`). Decision: **include Anthropic** — it is not OpenAI-compatible, has a large user base, and costs one ~60-line SSE adapter. No other native providers (Gemini/Azure work through OpenAI-compatible gateways).
- **Preferences → AI assistant** (new section): Enable (off by default), Provider, Base URL (prefilled `http://127.0.0.1:11434/v1` = local Ollama, the recommended default), Model, API key (password field, **Save key** / **Remove key**, status "stored in OS keyring | encrypted vault | none"), Max output tokens (default 4096), Timeout (default 120 s), Context budget (default 6000 tokens), **Test** (lists models / sends a 1-token ping). First time Enable is ticked a **privacy notice** dialog explains exactly what is sent (below) and that a remote provider receives it; user must accept.
- **AI panel** (right side panel like Snippets; View → Toggle AI assistant, toolbar sparkle icon, command palette "AI assistant"). Modes (tabs):
  - **Ask** — natural language → SQL. Table picker (chips; defaults to tables referenced in the editor + the selected table; "All tables (names only)" toggle). Streams the answer; the SQL block gets **Insert at cursor** / **New query tab** / **Copy**. Never runs.
  - **Explain** — explains the selection/current statement.
  - **Fix error** — prefilled with the last failed statement + error text (button also appears in the error alert: "Ask AI to fix").
  - **Optimise** — sends the statement + the current tab's Explain plan (runs nothing; if no plan, button "Run Explain first").
  - **Attach sample rows** (off; per-request checkbox, only in Ask/Fix): adds ≤ 5 rows of the current result, with a warning "row data leaves this machine".
- Generated SQL that is destructive/DML (`isSafeModeConfirmSql`) shows a red **"Writes data"** / **"Destructive"** badge. Running it later goes through the normal Run path: permissions + Safe mode + confirm-destructive apply unchanged.
- **Stop** cancels the stream. Footer shows model, elapsed, token usage when the provider reports it.
- MongoDB: same panel API, prompts produce a filter / projection / sort JSON or an aggregation pipeline (UI hook delivered by plan 12).

```
┌ AI assistant ───────────── [Ask|Explain|Fix|Optimise] ┐
│ Tables: [orders ×] [users ×] [+]   ~1.2k tokens       │
│ > total revenue per user last 30 days                 │
│ ```sql  SELECT u.id, SUM(o.total) … ```  [Insert][Tab]│
│ ollama · qwen2.5-coder:7b · 3.1 s          [Stop]     │
└───────────────────────────────────────────────────────┘
```

## 2. Current state (verified)

- `src/lib/aiSqlAssist.ts:1-27` — `suggestSql()` regex templates; test `src/lib/__tests__/aiSqlAssist.test.ts`.
- `src/lib/preferences.ts:13,30` — `aiAssistLocal: boolean`; prefs persisted to `localStorage` key `re-dbviewer:preferences` (`:20`, `:56`) — fine for non-secret config, **never** for the key.
- `src/components/PreferencesDialog.tsx:163-171` — "Local AI SQL assist" checkbox.
- `src/pages/Workspace.tsx:136` imports `suggestSql`; `:3511-3525` `aiSqlAssist` action opens a `PromptDialog` and creates a tab. `src/lib/workspaceActions.tsx:38` `aiSqlAssist?`; `src/lib/appCommands.ts:394` palette entry.
- Side panel precedent: `snippetsOpen` (`Workspace.tsx:556`, toolbar `:4390`, panel `:4888`).
- Secrets: `src-tauri/src/db/secrets.rs` (keyring service `re-dbviewer`, user = id), vault fallback `db/vault.rs` (`with_vault`, `set/get/delete`), used by `lib.rs:23-90` `hydrate`/`secure_config`.
- HTTP: no direct HTTP client in `Cargo.toml`; `reqwest 0.13.5` is already compiled via `tauri` (lockfile, no TLS features). `native-tls` is a direct dep. No streaming IPC exists yet; `@tauri-apps/api` 2.12.1 `Channel` is available (`core.js:116`).
- `src/lib/destructiveSql.ts` — `isDestructiveSql`, `isSafeModeConfirmSql`.
- Schema sources: `listSchema`, `describeTable` (`src/lib/dbApi.ts:16,19`); Mongo `sampleSchema` (`mongoApi.ts`) returns paths + type mix, no values.
- Capabilities: custom commands need no capability entry (`src-tauri/capabilities/default.json` unchanged).

## 3. Design

### 3.1 Rust (`src-tauri/src/ai.rs`, new)

`Cargo.toml`: `reqwest = { version = "0.13", default-features = false, features = ["native-tls", "json", "stream"] }` — same version tauri already builds, reuses the system TLS already linked by `native-tls` (avoids aws-lc-rs build of the default `rustls` feature). Verify `cargo tree -d` shows one reqwest.

```rust
#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
pub struct AiChatRequest {
    pub request_id: String,               // uuid from UI, ≤ 64 chars [A-Za-z0-9-]
    pub provider: AiProvider,             // "openai" | "anthropic"
    pub base_url: String,                 // validated, see below
    pub model: String,                    // 1..200 chars, no control chars
    pub system: String,                   // ≤ 64 KB
    pub messages: Vec<AiMessage>,         // 1..20; role "user"|"assistant"; total ≤ 256 KB
    pub max_tokens: u32,                  // clamp 1..32000
    pub timeout_sec: u32,                 // clamp 5..600
}
#[derive(Serialize, Clone)] #[serde(tag = "type", rename_all = "camelCase")]
pub enum AiEvent { Delta { text: String }, Done { stop_reason: Option<String>, input_tokens: Option<u64>, output_tokens: Option<u64> }, Error { message: String } }

#[tauri::command] pub async fn ai_chat(req: AiChatRequest, on_event: tauri::ipc::Channel<AiEvent>) -> Result<(), String>
#[tauri::command] pub fn ai_cancel(request_id: String) -> bool
#[tauri::command] pub async fn ai_test(provider: AiProvider, base_url: String, model: String) -> Result<String, String> // "OK · N models" or "OK · reply received"
#[tauri::command] pub fn ai_set_key(provider: AiProvider, key: Option<String>) -> Result<AiKeyStatus, String> // None = delete
#[tauri::command] pub fn ai_key_status(provider: AiProvider) -> AiKeyStatus // { stored: bool, store: "keyring"|"vault"|"none" }
```

- **Key storage:** id `ai-key:<provider>`; keyring first (`secrets::set/get/delete`), vault fallback (must be unlocked — else `Err("Unlock the password vault to save the key")`). The key is read **in Rust** at request time; no command ever returns it. Empty key allowed (local models).
- **URL validation:** `url::Url` (already in tree via reqwest) — scheme `https`, or `http` only when host is `localhost`/`127.0.0.1`/`::1`; no userinfo, no fragment; strip trailing `/`. Reject otherwise with a fixed message. A key is never sent over plain HTTP to a non-loopback host.
- **Client:** one lazily-built `reqwest::Client` (`OnceLock`) with `connect_timeout(10s)`, no redirects (`redirect::Policy::none()` — keys must not follow redirects), `user_agent("re-dbviewer")`. Per request `timeout(timeout_sec)`; idle-chunk timeout 60 s via `tokio::time::timeout` around each `bytes_stream().next()`.
- **OpenAI-compatible:** body `{model, messages:[{role:"system",content:system},…], stream:true, max_tokens}`; header `Authorization: Bearer <key>` only when key non-empty. SSE lines `data: {json}`; text = `choices[0].delta.content`; stop = `choices[0].finish_reason`; usage from a final chunk if present; `data: [DONE]` ends.
- **Anthropic:** `POST {base}/v1/messages` (default base `https://api.anthropic.com`), headers `x-api-key`, `anthropic-version: 2023-06-01` (re-check live docs at implementation time), `content-type: application/json`; body `{model, max_tokens, system, messages, stream:true}`; no `temperature`/`top_p`. Events: `message_start` (usage.input_tokens), `content_block_delta` with `delta.type=="text_delta"` → Delta, `message_delta` (stop_reason, usage.output_tokens), `message_stop`, `error`. `stop_reason == "refusal"` ⇒ Done with that reason, UI shows "The model declined this request." Default model prefill `claude-opus-5-5`; Opus 5.5 always thinks (adaptive) — streamed `thinking` blocks are ignored (only `text_delta` is shown).
- **SSE parser:** small pure fn `fn sse_events(buf: &mut String, chunk: &str) -> Vec<(Option<String> /*event*/, String /*data*/)>` handling `\r\n`, multi-line `data:`, partial chunks. Unit-tested.
- **Cancel:** `static RUNNING: Mutex<HashMap<String, tokio_util::sync::CancellationToken>>` (tokio-util already a dep); `ai_chat` registers, `tokio::select!` on token vs stream, removes on exit. Cancel ⇒ Done{stop_reason:"cancelled"}.
- **Errors:** HTTP status mapped to fixed text: 401/403 "Authentication failed — check the API key", 404 "Model or endpoint not found", 429 "Rate limited by the provider" (+ `retry-after` seconds if present), 5xx "Provider error (status N)", connect error "Could not reach <host>" (host only). Provider error bodies are truncated to 300 chars and passed through a `redact()` that removes the key string and `sk-…`/`Bearer …` tokens. **Never log** prompts, responses or keys (no `log::` calls with bodies).
- **Rate limit:** at most 2 concurrent `ai_chat` (semaphore); a third returns "Another AI request is running".

### 3.2 TS API + prompts

`src/lib/aiApi.ts`:
```ts
export type AiProvider = "openai" | "anthropic";
export type AiMessage = { role: "user" | "assistant"; content: string };
export type AiEvent = { type: "delta"; text: string } | { type: "done"; stopReason: string | null; inputTokens: number | null; outputTokens: number | null } | { type: "error"; message: string };
export type AiSettings = { enabled: boolean; provider: AiProvider; baseUrl: string; model: string; maxTokens: number; timeoutSec: number; contextBudget: number; privacyAccepted: boolean };
export function aiChat(s: AiSettings, system: string, messages: AiMessage[], onEvent: (e: AiEvent) => void): { requestId: string; done: Promise<void>; cancel: () => Promise<void> };
export const aiTest, aiSetKey, aiKeyStatus; // typed invoke wrappers
```
`aiChat` creates `new Channel<AiEvent>(onEvent)` and `invoke("ai_chat", { req, onEvent: channel })`.

`src/lib/aiContext.ts` (pure):
```ts
export type SchemaTable = { ref: string; columns: { name: string; type: string; pk?: boolean; fk?: string }[] };
export function estimateTokens(s: string): number;                          // ceil(chars / 4)
export function schemaContext(engine: string, tables: SchemaTable[], allNames: string[], budget: number): { text: string; tokens: number; truncated: boolean };
export function sampleRowsContext(result: QueryResult, maxRows = 5, maxCell = 200): string; // only when user ticks Attach
export function redactSql(sql: string): string; // replaces string literals longer than 3 chars with '?' in Fix/Optimise context
```
Context = column **names and types**, PK/FK flags only — no defaults, comments, check expressions, row counts, hostnames, user names, connection names. Over budget ⇒ drop columns of the least-referenced tables first, then names list; `truncated` shown in UI. Literal redaction default **on** (toggle in panel) so `WHERE email = 'ada@x.com'` is sent as `'?'`.

`src/lib/aiPrompts.ts` (pure, the shared contract plan 12 uses):
```ts
export type AiTask = "sql" | "explain" | "fix" | "optimise" | "mongoFilter" | "mongoPipeline";
export function buildPrompt(task: AiTask, p: { engine: string; dialectNote?: string; context: string; question?: string; sql?: string; error?: string; plan?: string; collection?: string }): { system: string; messages: AiMessage[] };
export function extractSql(answer: string): string | null;     // first ```sql block, else first ``` block, else null
export function extractJson(answer: string): unknown | null;   // first ```json / ``` block parsed with the Mongo shell literal parser (mongoShell.ts)
```
System prompts state: engine + version dialect, "answer with one statement in a ```sql block, then ≤ 3 lines of explanation", "never invent tables not in the schema; ask if unsure", Mongo: "return a JSON object {filter, projection, sort} or a pipeline array in a ```json block". Prompts are constants (deterministic ⇒ provider-side prompt caching works).

### 3.3 UI

- `src/components/ai/AiPanel.tsx` — props:
```ts
type AiPanelProps = { engine: string; connectionId: string; getEditorSql: () => string; lastError: { sql: string; message: string } | null;
  explainText: string | null; currentResult: QueryResult | null; onInsert: (sql: string) => void; onNewTab: (sql: string) => void; onClose: () => void };
```
  Uses `usePreferences().ai`, `aiChat`, `buildPrompt`, `schemaContext` (loads `describeTable` for picked tables only, cached per panel). Streams text into a `<pre>`-style message list (markdown-lite: code fences only, no HTML rendering ⇒ no XSS). Badges via `isSafeModeConfirmSql`/`isDestructiveSql`. Disabled state when `!ai.enabled` → link "Enable in Preferences". 12px min text, `IconTip` on icon buttons, `notify.error` on errors.
- `src/components/ai/AiPrivacyDialog.tsx` — shown when enabling; lists what is/is-not sent; Accept sets `privacyAccepted`.
- `src/components/ai/AiPreferencesSection.tsx` — rendered inside `PreferencesDialog` (replaces the checkbox).
- `preferences.ts`: replace `aiAssistLocal` with `ai: AiSettings` (default `{enabled:false, provider:"openai", baseUrl:"http://127.0.0.1:11434/v1", model:"", maxTokens:4096, timeoutSec:120, contextBudget:6000, privacyAccepted:false}`); `loadPreferences` drops legacy `aiAssistLocal`.
- Workspace: `aiOpen` state + toolbar button + panel mount next to Snippets; `aiSqlAssist` action → `setAiOpen(true)`; error Alert gets "Ask AI to fix" when `ai.enabled`. Delete `aiSqlAssist.ts` + its test.

### 3.4 Edge cases

Model returns no code block ⇒ show text, Insert disabled. Multiple statements ⇒ Insert inserts all; Run path's single-statement rule still applies. Stream error mid-way ⇒ keep partial text, mark error. Panel closed mid-stream ⇒ cancel. Connection switched ⇒ panel resets context. Vault locked when saving key ⇒ open existing unlock dialog. Provider 400 for `max_tokens` too large ⇒ message tells user to lower it. Ollama without model pulled ⇒ 404 mapped text.

## 4. Work breakdown

| # | Task | Owns (exclusive) | Deps | Size |
|---|---|---|---|---|
| T1 | `ai.rs`: request validation, SSE parser, two adapters, cancel, key commands, error mapping; `mod ai;` + 5 commands in `generate_handler!`; Cargo dep | `src-tauri/src/ai.rs`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/src/lib.rs` (two lines) | — | M |
| T2 | Rust tests with a local stub server | `src-tauri/src/ai.rs` `#[cfg(test)] mod tests` (same agent as T1) | T1 | S |
| T3 | TS API, context, prompts + unit tests | `src/lib/aiApi.ts`, `src/lib/aiContext.ts`, `src/lib/aiPrompts.ts`, `src/lib/__tests__/{aiContext,aiPrompts}.test.ts` | contract §3.1 | M |
| T4 | Preferences: type + section + privacy dialog; remove `aiAssistLocal` | `src/lib/preferences.ts`, `src/components/PreferencesDialog.tsx`, `src/components/ai/{AiPreferencesSection,AiPrivacyDialog}.tsx` | T3 types | S |
| T5 | AI panel component + component tests | `src/components/ai/AiPanel.tsx`, `src/components/ai/__tests__/AiPanel.test.tsx` | T3 | M |
| T6 | Workspace wiring; delete stub; palette title | `src/pages/Workspace.tsx`, `src/lib/workspaceActions.tsx`, `src/lib/appCommands.ts`, delete `src/lib/aiSqlAssist.ts` + `src/lib/__tests__/aiSqlAssist.test.ts` | T4, T5 | S |
| T7 | Mock + e2e | `e2e/fixtures/tauriMock.ts` (block for `ai_*`), `e2e/ai-assistant.spec.ts` | T6 | S |
| T8 | Docs | `docs/USER_GUIDE.md`, `README.md` (privacy line) | all | S |

Parallel: {T1+T2, T3} → {T4, T5} → T6 → {T7, T8}. `Workspace.tsx` is also edited by plan 09 T3 (explain function only) — different regions; run sequentially or let the lead merge.

## 5. Testing

**Rust unit:** `sse_events` (split chunks, CRLF, multi-line data, `[DONE]`, comment lines `:`); URL validation table (https ok, http://localhost ok, http://10.0.0.1 rejected, userinfo rejected); `redact()` removes the key and `Bearer x`; request clamps.
**Rust stub-server tests** (no new crate): `tokio::net::TcpListener::bind("127.0.0.1:0")`, spawn a task that reads the request head, asserts the `Authorization`/`x-api-key` header, writes `HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\n` + canned chunks with small sleeps. Cases: OpenAI stream → deltas joined; Anthropic stream with usage; 401 ⇒ mapped text without the key; slow stream + cancel ⇒ `cancelled`; redirect 302 not followed. Drive via an internal `async fn run_chat(req, key, sink: impl FnMut(AiEvent))` so tests don't need a Tauri `Channel`.
**Vitest:** `aiContext` budget truncation order, no defaults/values present, literal redaction; `aiPrompts` `extractSql` (```sql, bare ```, none), `extractJson` with mongosh literals (`ObjectId("…")`); `AiPanel` with mocked `aiChat` (deltas render, Insert calls `onInsert` with extracted SQL, destructive badge for `DELETE FROM t`, Stop calls cancel, disabled state when not enabled); preferences migration drops `aiAssistLocal`.
**E2E:** mock `ai_chat` reads `args.onEvent` (string `"__CHANNEL__:N"`), takes `N`, calls `callbacks.get(N).callback({ index: i, message: { type: "delta", text: "..." } })` for 2 chunks, then a `done` message, then `{ index: k, end: true }`. Remember: mock is a template literal — double backslashes, no backticks or `${` anywhere (build strings with `+`; the canned answer needs a code fence, so emit the three backticks as `String.fromCharCode(96).repeat(3)`). `ai_key_status` → `{stored:false, store:"none"}`; `ai_set_key` → `{stored:true, store:"keyring"}`. Specs: enable AI in Preferences → privacy dialog → accept; open panel, ask, see streamed SQL, Insert puts it in the editor and nothing runs (assert no `run_sql` in `lastInvokes` after insert); destructive badge; Fix error prefill after a `failRunSql` flag run; panel hidden when AI disabled.
**Manual / real:**
```bash
ollama serve & ollama pull qwen2.5-coder:7b
# Preferences: provider OpenAI-compatible, base http://127.0.0.1:11434/v1, model qwen2.5-coder:7b, no key → Test
# Connect postgresql://postgres:redev@127.0.0.1:5432/app_demo, Ask "top 5 customers by order total"
# Insert → Run; Fix: run "SELECT nme FROM users" → Ask AI to fix; Optimise after Explain
# Mongo (after plan 12): mongodb://root:redev@127.0.0.1:27017/app_demo?authSource=admin "paid orders over 100"
```
Remote check (owner's key, optional): OpenRouter + Anthropic; confirm key absent from `~/.local/share/com.amit.re-dbviewer/logs/re-dbviewer.log`, localStorage (`devtools → Application`), and diagnostics export. Not verifiable locally without keys: OpenAI/Anthropic/OpenRouter live behaviour — covered by stub tests.

## 6. Docs to update

`docs/USER_GUIDE.md`: menu table (`:58` Tools/palette line), Preferences section (`:205`), new "AI assistant" section (providers, setup for Ollama/LM Studio/OpenAI/OpenRouter/Anthropic, what is sent / never sent, sample-row opt-in, key storage, never auto-runs, limits), Tools line `:375` (remove "local AI assist"), Mongo section link (plan 12). `README.md`: one-line privacy statement. `docs/FEATURE_GAP_ROADMAP.md` P2.5 note "replaced stub with real assistant".

## 7. Acceptance criteria

- [ ] Off by default; enabling requires accepting the privacy notice.
- [ ] Ollama (no key) and an Anthropic/OpenAI endpoint (key) both stream into the panel; Stop cancels within 1 s.
- [ ] Key is stored only in keyring/vault; never in localStorage, logs, diagnostics, error text, or any IPC response.
- [ ] Sent context contains only names/types of picked tables (verified by stub-server assertion on the request body: no row values unless Attach ticked).
- [ ] Generated SQL is inserted, never executed; destructive badge shown; Safe mode/permissions apply on Run.
- [ ] Explain / Fix / Optimise modes work; Mongo prompt builders exported for plan 12.
- [ ] HTTP to non-loopback `http://` refused; redirects not followed.
- [ ] Stub `aiSqlAssist.ts` removed; tests/build/e2e green; guide updated.

## 8. Risks, non-goals, deferrals

- Model quality varies (small local models hallucinate columns) — mitigated by schema context + never auto-run.
- `reqwest` 0.13 feature names may shift; fallback: `rustls-no-provider` + ring (already in tree via mongodb) if native-tls conflicts.
- Non-goals: agentic tool use (model running queries itself), embeddings/RAG over data, chat history persistence across restarts, cost tracking, inline ghost-text completion in CodeMirror (deferred: needs debounce + many requests; revisit after usage feedback), provider-specific features (Anthropic fallbacks/caching headers, OpenAI JSON mode).
- Webview never sees the key, but the user's own endpoint sees schema — documented in the privacy notice.

## 9. Effort & order

**M** (~1.5 weeks one dev; ~4 days with parallel agents). Order: T1/T2 (backend + tests) and T3 in parallel → T4, T5 → T6 → T7, T8.

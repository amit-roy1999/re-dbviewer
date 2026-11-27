# Plan 13 — Plugin / extension API: design and decision

Status: Planned (decision document, not a build plan)
Priority: P3
Depends on: nothing. Recommendation: **defer any code-running plugin API**; optionally ship a small **declarative packs** MVP (§6) after plans 09/10/12.

## 1. Question

Should re-dbviewer let third parties extend it, and if so, how — without breaking the three product promises in `GOALS.md`: fast, low-resource, free, and the security stance in `AGENTS.md` (IPC input untrusted, secrets never exposed, minimal capabilities)?

`docs/FEATURE_GAP_ROADMAP.md` currently lists "Plugins/scripting API (v1)" under **Skip**. This document re-checks that against competitors.

## 2. What is at stake

The app process holds: saved connection configs, passwords (keyring/vault, decrypted into memory per session), live authenticated DB sessions with write/DDL rights, SSH tunnels, and file-system access via dialogs. Any extension that can call our IPC commands can read every row the user can, run `DROP`, and exfiltrate via any network path. Per-connection permissions and Safe mode are enforced in Rust (`db/permissions.rs`), which helps, but a plugin acting "as the user" passes them by definition when the user has full access.

## 3. What competitors do

| Tool | Mechanism | Trust model |
|---|---|---|
| DBeaver | Eclipse RCP / OSGi Java plugins (drivers, editors, everything) | Full trust; plugins are JVM code in-process |
| DataGrip | IntelliJ platform plugins (JVM) | Full trust; JetBrains marketplace review |
| DbGate | npm packages (`dbgate-plugin-*`) for drivers and file formats | Full trust (Node/Electron) |
| Beekeeper Studio (5.3+, beta) | Web apps in a sandboxed iframe, `postMessage` request/notify SDK (`@beekeeperstudio/plugin`), manifest-declared views (tabs); admin ini switch to disable plugins | Sandboxed UI; host decides which requests (e.g. `getTables`, run query) are allowed |
| RedisInsight | Workbench "visualization" plugins: iframe renders command results | Sandboxed, render-only |
| TablePlus | Plugins in JavaScript for small actions (format/copy/export) | Limited API, in-app runtime |
| Compass | Plugin system existed historically for internal packages; not a public third-party ecosystem today | n/a |

Takeaway: the large JVM/Node tools grant full trust and pay with size and attack surface; the newer tools (Beekeeper, RedisInsight) converge on **sandboxed iframe + message API + manifest**, mostly for **views and result renderers**.

## 4. Options

### A. WASM plugins (wasmtime/wasmer in Rust)
- Strong sandbox, capability-style host functions (`run_query`, `list_tables`).
- Cost: +5–15 MB binary, a runtime per plugin, an ABI we must version forever (WIT/component model), and authors must write Rust/Go/AssemblyScript. UI contributions still need a separate story.
- Verdict: over-built for our scale; hurts low-resource goal.

### B. JS user scripts in a sandboxed iframe / Worker (Beekeeper model)
- Plugin = static web bundle; host loads it in `<iframe sandbox="allow-scripts">` with a strict CSP (`default-src 'none'`, no network unless granted) served from a custom protocol; talks via `postMessage` RPC to a host broker that maps a small allow-list to existing IPC (`listSchema`, `runSql` read-only, `insertIntoEditor`, `openTab`, `notify`).
- Needs: manifest + per-plugin permission prompts (read schema / run read queries / run writes / network origins), a broker that re-checks every call (Rust still enforces connection permissions), install/update/uninstall UI, signature or at least hash pinning, an "all plugins off" switch, and Tauri capability review (custom protocol, iframe isolation).
- Memory: each iframe is a browsing context (~10–30 MB in WebKitGTK/WebView2) — acceptable only when the view is open.
- Verdict: the right model **if** we ever do code plugins. Effort L (3–5 weeks) plus ongoing API stewardship.

### C. External-process "tools" via stdio JSON-RPC (LSP/MCP-style)
- User configures a command; app spawns it and exchanges JSON-RPC (e.g. "format SQL", "custom export from rows").
- Language-agnostic, crash-isolated, but **no sandbox at all** (the process has the user's full OS rights), needs process management, and conflicts with "Keep `src-tauri/capabilities/` minimal" (shell spawn). Windows/macOS packaging pain.
- Verdict: reject for general plugins. (An MCP **server** exposing re-dbviewer to external agents is a different feature — out of scope here.)

### D. Declarative packs only (no code)
- Data files the app already knows how to interpret: snippet packs, connection-agnostic query bookmarks, table templates, export-format templates, saved visualisations (`.rdbviz.json` exists today), type-mapping rules for the Migration Wizard.
- No execution ⇒ no new trust boundary beyond input validation; zero runtime cost; reuses existing stores.
- Verdict: cheap, safe, covers most "extension" requests we can foresee for a lightweight workbench.

## 5. Security model (if B is ever built)

1. Plugins are **off by default**; a global switch in Preferences and an env/ini override for managed machines.
2. Manifest declares capabilities; user approves at install and on capability change; shown again in a Plugins page.
3. Broker in TS validates shapes; Rust remains the enforcement point (permissions, Safe mode, single-statement rule). Writes require a host-rendered confirm (plugin cannot draw its own "OK").
4. No access to: passwords, connection URLs/hosts/users, vault, file system, clipboard read, other plugins' state. Schema/row data only for the connection the user opened the plugin on.
5. Network: blocked by CSP unless the manifest lists exact origins and the user approves.
6. Distribution: local install from a folder/zip only (no marketplace); SHA-256 pinned; updates are manual re-installs.

## 6. Recommended minimal MVP (declarative packs) — if the product owner wants something in v0.3+

**Pack** = one `.rdbpack.json` file, imported via Preferences → *Extensions* → **Import pack…**, listed with name/version/item counts, removable as a unit.

```ts
type RdbPack = {
  format: "re-dbviewer-pack"; version: 1; id: string /* [a-z0-9-.]{3,64} */; name: string; packVersion: string;
  snippets?: { title: string; sql: string; engines?: string[] }[];           // → existing snippets store, tagged with pack id
  tableTemplates?: { name: string; columns: unknown }[];                      // → tableTemplates.ts store
  exportFormats?: { id: string; label: string; extension: string;            // → Export data dialog format list
    header?: string; row: string; separator?: string; footer?: string;       //   logic-less: {{col}}, {{#each cols}}…; escapes: "json"|"xml"|"csv"|"sql"|"none"
    escape: "json" | "xml" | "csv" | "sql" | "none" }[];
  visualizations?: unknown[];                                                 // .rdbviz.json recipes, validated by visualizeFile.ts
  typeMappings?: { from: string; to: string; target: string }[];             // Migration Wizard rules
};
```

- Validation: size ≤ 2 MB, strict schema check, unknown keys rejected, strings length-capped; templates rendered by a ~80-line logic-less renderer (no `eval`, no `Function`, no HTML injection — output goes to a file/clipboard only).
- Storage: same local stores as today (localStorage / app_store), items carry `packId` for removal.
- **Export pack…** builds a pack from the user's own snippets/templates/visualisations for sharing with a team.
- Effort: **S–M** (≈ 4–6 days): pack schema + validator + import/export UI + template exporter + docs + e2e (import pack → snippet appears → custom export writes expected text).

## 7. Impact on goals

| Option | Binary/RAM | Security surface | Maintenance |
|---|---|---|---|
| A WASM | +5–15 MB, per-plugin runtime | Low (sandbox) but large new ABI | High |
| B iframe | ~0 MB binary; +10–30 MB per open plugin view | Medium (broker + CSP) | High (public API forever) |
| C stdio | ~0 | High (unsandboxed processes) | Medium |
| D packs | ~0 | Very low (data only) | Low |

## 8. Decision

- **DEFER** code plugins (A/B/C). Keep "Plugins/scripting API (v1)" in Skip in `FEATURE_GAP_ROADMAP.md`, with a pointer to this document. Revisit B only when **both** hold: (1) ≥ 3 concrete user requests that packs + built-in features cannot meet (e.g. custom result renderers, proprietary-format exporters), and (2) the core feature set (plans 09–12) is stable so the host API won't churn.
- **Optional:** schedule the declarative packs MVP (§6) after plans 09/10/12; it gives teams shareable snippets/templates/export formats with no new trust boundary.
- If B is revisited, follow Beekeeper's shape (manifest + sandboxed iframe + postMessage request/notify) for author familiarity, with the §5 rules.

## 9. Docs

On decision: add a line to `docs/FEATURE_GAP_ROADMAP.md` Skip table ("see docs/plans/13-plugin-api.md"). If the packs MVP ships: new "Extensions (packs)" section in `docs/USER_GUIDE.md` (import/export, what a pack can contain, that packs never run code).

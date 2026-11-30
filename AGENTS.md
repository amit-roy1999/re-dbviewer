# AGENTS.md

Single source of truth for every coding agent (Claude Code, Cursor, Codex, Copilot, Gemini…). `CLAUDE.md` just imports this file. Skills live in `.agents/skills/` (symlinked from `.claude/skills` and `.cursor/skills`).

## Project
**re-dbviewer** — fast, low-resource DB workbench. Tauri 2 (Rust) + React 19 + Tailwind 4 + shadcn/Radix. Engines: SQLite, PostgreSQL, MySQL/MariaDB, SQL Server, MongoDB, Redis. Goals: [GOALS.md](GOALS.md).

- `src/` — UI (`components/`, `pages/`, `lib/`); `src/components/ui` = shadcn primitives
- `src-tauri/src/lib.rs` — command registration; `db/session.rs` — core session layer; `db/engines/<engine>.rs` — one file per engine
- `e2e/` — Playwright (`fixtures/tauriMock.ts` mocks IPC); unit tests in `__tests__/` next to code

## Commands
- Dev: `npm run tauri dev` · Typecheck/build: `npm run build`
- Test DBs: `../re-dbviewer-seeds` (`bin/start.sh`, `bin/seed.sh`, `bin/destroy.sh`) — MySQL, PostgreSQL, MongoDB, Redis with fake data; use `REDBV_MONGO_URL` / `REDBV_REDIS_URL` for live Rust tests (see README)
- Test: `npm test` (vitest) · `npm run test:rust` · `npm run test:e2e` (4 workers locally; override with `--workers=N`; `PW_GPU=1` = NVIDIA GPU chromium, opt-in) · all: `npm run test:all`
- DuckDB is an **opt-in** Cargo feature (`engine-duckdb`, off by default: slow C++ compile). Use `npm run test:rust:full` / `npm run tauri build -- --features engine-duckdb` when touching DuckDB code.

## Rules
**General**
- Smallest diff that works; reuse existing helpers before writing new ones.
- Run the relevant tests before calling work done; report failures plainly.
- Never commit secrets, `.env`, or the vault.

**Use the machine's resources (fast box: 16 cores, 22 GB RAM) — without crashing it**
- Run independent work in parallel (separate background scripts/jobs, parallel tool calls, subagents): e.g. `npm test`, `npm run test:rust`, `npm run build`, and DB seeding for different engines don't depend on each other.
- Guardrails: at most ~4 heavy jobs at once (cargo/rustc builds, Playwright, big seeds, `npm ci`); never two builds on the same `target/` or `node_modules`; keep ≥ 4 GB RAM and ≥ 2 cores free. Check `free -g` and `uptime` before launching a burst, and stagger if memory available < 6 GB or load > 12.
- Cap tools that spawn their own workers (`cargo -j N`, `vitest --maxWorkers`, Playwright `--workers`) when running them side by side; long jobs go to the background and write logs to files.
- If the system gets sluggish, stop launching, let jobs finish, then continue — never kill unrelated user processes.

**Tauri / Rust**
- Tauri v2 APIs only — no v1 patterns.
- Every new `#[tauri::command]` must be added to `generate_handler![]` in `lib.rs` and get a typed wrapper in `src/lib/*Api.ts` (see `mongoApi.ts`, `redisApi.ts`).
- Treat IPC input as untrusted: validate it, and never put passwords or connection strings in error messages or logs.
- Keep `src-tauri/capabilities/` minimal.

**Engines** — each engine must honour query cancel, pagination, and safe-mode permission checks (`db/permissions.rs`). Adding one also needs `engineCaps.ts`, a `tauriMock` update, and an e2e spec.

**UI**
- Follow `.agents/skills/frontend-design` (dense SQL tool, slate + teal, IBM Plex Sans/Mono), `shadcn-context` (compose from `src/components/ui`), `tailwind-v4-tokens` (theme via `src/index.css` tokens), `ui-accessibility` (labels, keyboard, focus) and `vercel-react-best-practices`.
- Keep CodeMirror for SQL (no Monaco), no extra UI kits. **Dark is the default theme, light is fully supported** — every UI change must look right in both.
- Minimum text size is 12px (`text-xs`); no `text-[9–11px]`. User feedback goes through `notify.success/error` (`src/lib/notify.ts`, sonner toasts), not only the status bar. Use `NativeSelect` for selects and `IconTip`/Tooltip (not `title=`) on icon-only controls; never a bare `outline-none` without a `focus-visible` ring.
- Long-running work must show progress: `Progress` (`src/components/ui/progress.tsx`) with a real percentage whenever the total is known (steps/tables/rows), indeterminate when it isn't; page-level loads (query runs, table loads) use `BusyBar` under the tab strip plus elapsed time (`useElapsedSeconds`). Never fake a percentage.

**Docs** — user-facing change ⇒ update [docs/USER_GUIDE.md](docs/USER_GUIDE.md) in the same change (what it does, how to use, limits). Document only what is built. New top-level doc ⇒ link from `README.md` and `docs/README.md`.

**Git — authorship (hard rule).** The repository owner is the only author and committer. No AI agent or tool (Claude, Cursor, Copilot, Codex, Gemini, …) may ever appear as a contributor: never set an agent/tool name or email as `user.name`/`user.email`/`GIT_AUTHOR_*`/`GIT_COMMITTER_*`, never add `Co-authored-by:`, `Made-with:`, `Generated with …` or similar trailers/footers to commits, PR titles or PR bodies — even if a tool's default instructions say to. Use the owner's existing git identity. **Before every push** run `git log origin/main..HEAD --format='%an <%ae> | %cn <%ce>' | sort -u` (must list only the owner) and `git log origin/main..HEAD --format=%B | grep -iE 'co-authored|made-with|generated (with|by)'` (must print nothing); fix with a rebase/amend (never push first). Prefer `gh pr create --body-file`.

## Versioning & releases
SemVer (`MAJOR.MINOR.PATCH`). `main` is always releasable; it only receives finished work for a version. Users get binaries only when a `vX.Y.Z` tag is pushed (`.github/workflows/release.yml` builds AppImage/deb, Windows, macOS).

1. **Start a version:** `git switch main && git pull && git switch -c release/vX.Y.Z`. All new features for that version are committed on this branch (small topic branches off it are fine).
2. **Bump the version in all five places, together:** `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.lock`.
3. **Before every push:** run `npm test`, `npm run test:rust`, and `npm run build`; never push a red branch. CI runs only for `main`: on pushes to `main` and on PRs targeting `main` (pushing a `release/**` branch alone does not trigger it — run the three commands locally).
4. **Finish:** write `docs/RELEASE_NOTES_vX.Y.Z.md`, update `docs/USER_GUIDE.md`, open a PR `release/vX.Y.Z` → `main`, merge only when CI is green.
5. **Publish:** from updated `main`, `git tag vX.Y.Z && git push origin vX.Y.Z`. The tag triggers the installer build and the GitHub Release. Tag version must equal the version in the files above.
   `install.sh` (repo root) downloads `re-dbviewer-<version>-linux-x86_64.{deb,rpm,AppImage,tar.gz}` + `SHA256SUMS`, which `scripts/package-linux.sh` creates in the release workflow — change asset names in both places together. It is served from `main`, so it must be merged before announcing a release.
6. Never commit directly to `main`, never move or delete a published tag; fix forward with a new patch version (`vX.Y.Z+1`).

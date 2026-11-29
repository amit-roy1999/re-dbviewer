# Plan 08 — Connectivity & security: SSH, TLS parity, cloud IAM, connection import/export

Status: Planned
Priority: P1 (SSH + TLS fixes, incl. two security fixes), P2 (cloud IAM, import/export)
Depends on: none. Shares `src-tauri/src/lib.rs`, `db/session.rs`, `db/config.rs`, `src/types.ts`, `src/pages/Home.tsx`, `e2e/fixtures/tauriMock.ts` with plans 07/11 — those edits are confined to task T8 (integration) and to the narrow hunks named below.

---

## 1. Goal & user-visible behaviour

Connection dialog → **SSL, socket & SSH tunnel** section becomes two collapsibles, **TLS** and **SSH tunnel**, plus a new **Authentication** row under Server:

```
Authentication: (Password | AWS IAM | Azure Entra | GCP IAM)        ← SQL server engines only
   AWS: Region [eu-west-1]  Profile [default]   ("uses the aws CLI")
SSH tunnel
   Host alias ▾ [from ~/.ssh/config]   Host [bastion]  Port [22]  User [ec2-user]
   Auth: (Key file | ssh-agent | Password)   Key [~/.ssh/id_ed25519][Browse]
   Password / key passphrase [••••]   (stored like DB passwords: keyring → vault)
   Jump hosts [user@jump1:22,jump2]
   Host key: (Trust on first use | Strict: must be in known_hosts)  [Trust host key…]
TLS
   Mode (Off | require | verify-ca | verify-full)  CA [..]  Client cert [..]  Key [..]
   MySQL/MariaDB: client identity = .p12/.pfx file + passphrase
```

Home header gets **Import ▾** (re-dbviewer JSON… / DBeaver data-sources.json… / Paste URLs…) and **Export…** (JSON, passwords never included).

Error messages a user can act on:
- "SSH host key changed for bastion — remove the old key from ~/.ssh/known_hosts if this is expected"
- "aws CLI not found — install AWS CLI v2 or set its path in Preferences"
- "MySQL client certificates must be a PKCS#12 (.p12/.pfx) file — convert with: openssl pkcs12 -export -in client.pem -inkey client.key -out client.p12"

## 2. Current state (verified)

**SSH** — `src-tauri/src/db/tunnel.rs`:
- Spawns system `ssh -N -L` with `BatchMode=yes` and `StrictHostKeyChecking=accept-new` (`:47-60`). Key file via `-i` (`:65`), agent via `IdentitiesOnly` (`:61-70`). No password, keepalive, jump host or ConnectTimeout.
- Stderr is piped but never drained after start-up (`:74`). The pipe can fill.
- **Security bug:** `target` is `user@host` or a bare `ssh_host` (`:43-46`) and is passed with no validation and no `--`. An IPC caller (or an imported connection) with `sshHost = "-oProxyCommand=…"` gets local command execution.
- The guide says "password auth is not supported" (`docs/USER_GUIDE.md:417`).

**TLS:**
- **MySQL** (`engines/mysql.rs:10-35`): CA plus accept-invalid / skip-domain only. Client cert/key are ignored. The UI says "saved; not used" (`Home.tsx:684-697`). mysql_async 0.34.2 uses default features, so `native-tls-tls`, and `ClientIdentity::new(pkcs12)` + `.with_password()` exist (`mysql_async-0.34.2/src/opts/native_tls_opts.rs:10-37`). `OptsBuilder::enable_cleartext_plugin` exists (`opts/mod.rs:1384`).
- **Postgres** (`engines/postgres.rs:10-61`): CA, client identity via `Identity::from_pkcs8` (needs a PKCS#8 key), and verify modes. **Bug:** `conn_str` builds `host=… password=… dbname=…` by string formatting (`:10-17`). A password with a space or quote breaks login, and a value like `x sslmode=disable` injects connection parameters.
- **SQL Server** (`engines/mssql.rs:11-25`): always `EncryptionLevel::NotSupported` + `trust_cert()`, and the SSL mode is ignored. Azure SQL (encryption mandatory) cannot connect. tiberius 0.12.3 has `trust_cert_ca` (`config.rs:152`) and `AuthMethod::aad_token` (`auth.rs:103`). The `rustls` feature is enabled in `Cargo.toml`.
- **Redis** (`engines/redis.rs:40-66`): `rediss://` + `#insecure` only. CA and client cert are ignored. `Client::build_with_tls` is available with `tls-native-tls` (`redis-1.8.0/src/client.rs:162`, enabled through `tokio-native-tls-comp`).
- **Mongo** (`engines/mongo.rs:80-91`): CA → `tlsCAFile`, cert → `tlsCertificateKeyFile`, allow-invalid. This is fine; it only lacks a key-file password.

**Secrets:**
- DB password: keyring id = connection id (`db/secrets.rs`), vault fallback (`lib.rs:23-102` `hydrate` / `secure_config`).
- `list_connections` returns hydrated passwords to the webview (`lib.rs:157-166`). This is existing behaviour and is kept; it is flagged in §8.

**Other:**
- No import/export of connections; only "Copy URL" (`Home.tsx:566`).
- No cloud auth anywhere.
- Crates already in `Cargo.lock`: `hmac 0.12`, `sha2 0.10`, `reqwest 0.13` (via tauri), `chrono`.

## 3. Design

### 3.1 Config fields (Rust `db/config.rs` + TS `src/types.ts`, all `#[serde(default)]`, camelCase)

```ts
sshAuth?: "key" | "agent" | "password" | null;   // null/absent → legacy: key if sshKeyPath else agent flag
sshPassword?: string | null;                     // password or key passphrase; stripped before persist
sshPasswordInKeyring?: boolean; sshPasswordInVault?: boolean;
sshJumpHosts?: string | null;                    // "user@h1:22,h2"
sshHostKeyPolicy?: "accept-new" | "strict" | null;
sslKeyPassword?: string | null;                  // PKCS#12 passphrase (MySQL); secret, stripped
sslKeyPasswordInKeyring?: boolean; sslKeyPasswordInVault?: boolean;
authMethod?: "password" | "aws-iam" | "azure-ad" | "gcp-iam" | null;
awsRegion?: string | null; awsProfile?: string | null;
```

`sshUseAgent` stays for back-compat: `sshAuth ?? (sshUseAgent ? "agent" : "key")`.

### 3.2 Secrets generalisation (`lib.rs`)

Turn `hydrate` / `secure_config` into a loop over a fixed table of secret slots:

```rust
struct Slot { suffix: &'static str, get: fn(&mut ConnectionConfig) -> &mut Option<String>,
              in_keyring: fn(&mut ConnectionConfig) -> &mut bool, in_vault: fn(&mut ConnectionConfig) -> &mut bool }
const SLOTS: [Slot; 3] = [ /* "" → password, ":ssh" → ssh_password, ":sslkey" → ssl_key_password */ ];
```

- Keyring and vault key = `format!("{id}{suffix}")`. The existing DB-password key (`id`) is unchanged, so no migration is needed.
- `delete_connection` and `clear_connection_password` delete all three slots.
- `update_connection` keeps the "blank = keep stored" rule per slot.

### 3.3 SSH (`db/tunnel.rs`, `src-tauri/src/main.rs`)

Argument building moves into a pure `fn ssh_args(cfg, local_port, remote) -> Result<Vec<String>, String>` (unit-tested).

**Validation:**
- `ssh_host`, `ssh_user` and every jump hop must match `^[A-Za-z0-9._:\[\]%-]+$` (user: `^[A-Za-z0-9._-]+$`) and must not start with `-`.
- Port is 1–65535. At most 5 jump hops.
- The target goes after a literal `--`.

**Always add:** `-o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=10 -o ExitOnForwardFailure=yes`.

**Jump hosts:** `-J <validated list>`.

**Host key policy:** `StrictHostKeyChecking=accept-new` (default, unchanged) or `=yes` when strict.

**Auth:**
- `key`/`agent`: as today, `BatchMode=yes`.
- `password`, or `key` with a passphrase set: `BatchMode=no`, `NumberOfPasswordPrompts=1`, and for password `PreferredAuthentications=password,keyboard-interactive`. Then:
  - env `SSH_ASKPASS=<std::env::current_exe()>`, `SSH_ASKPASS_REQUIRE=force` (OpenSSH ≥ 8.4), `DISPLAY=:0` if unset (older OpenSSH), `REDBV_ASKPASS=1`, `REDBV_SSH_SECRET=<secret>`.
  - `stdin` null, and `setsid`-free: SSH_ASKPASS_REQUIRE=force makes ssh use askpass even with a tty.
- `main.rs` checks before `run()`: if `env REDBV_ASKPASS == "1"` and argv[1] is present (the ssh prompt), print `REDBV_SSH_SECRET` + `\n` to stdout and exit 0. It refuses (exit 1, prints nothing) when the prompt matches `(?i)verification code|otp|token|yes/no`, so 2FA or host-key prompts fail fast instead of receiving the password.
- The secret only lives in the env of the `ssh` child and its askpass grandchild. It is the same uid boundary as the keyring. It is never logged.

**Stderr:**
- After the forward is up, a thread drains stderr into a 4 KB ring buffer.
- If the tunnel dies, the heartbeat already reports Down, and the last stderr line (sanitized) is offered in the Reconnect error.
- Known messages get friendly mappings: `REMOTE HOST IDENTIFICATION HAS CHANGED`, `Host key verification failed`, `Permission denied`, `Could not resolve hostname`.

**New Tauri commands (`tunnel.rs`):**
- `ssh_config_hosts() -> Vec<String>`: parses `~/.ssh/config` `Host` lines (no wildcards `*?!`, no Include recursion) and returns aliases.
- `ssh_resolve_host(alias) -> SshResolved { hostname, user, port, identityFile: Option<String>, proxyJump: Option<String> }`: validates the alias, then runs `ssh -G -- <alias>` and parses the lowercase keys. An alias also still works directly as Host, because system ssh reads the config.
- `ssh_host_fingerprint(host, port) -> Vec<String>`: `ssh-keyscan -p <port> -T 5 -- <host>` piped into `ssh-keygen -lf -` and returns `SHA256:… (ED25519)` lines.
- `ssh_trust_host(host, port) -> ()`: re-runs keyscan and appends the lines to `~/.ssh/known_hosts` (creates the file with 0600). It is called only after the user confirms the fingerprint in a dialog.

### 3.4 TLS parity (engine files)

| Engine | Change |
|---|---|
| MySQL/MariaDB | If `ssl_cert` ends `.p12`/`.pfx`: `SslOpts::with_client_identity(Some(ClientIdentity::new(path.into()).with_password(ssl_key_password)))`. If it is a PEM pair → error with the openssl conversion hint (above). Add `enable_cleartext_plugin(true)` **only** when `auth_method` is aws-iam/azure-ad/gcp-iam (token auth needs it; TLS is forced on then). |
| Postgres | Replace `conn_str` with `tokio_postgres::Config::new().host(..)/.host_path(socket)/.port/.user/.password/.dbname/.ssl_mode(SslMode::Require when ssl)`. This fixes quoting and injection. On an `Identity::from_pkcs8` failure, append the hint "key must be PKCS#8 (openssl pkcs8 -topk8 -nocrypt -in key.pem)". |
| SQL Server | `sslMode` off/"" → `NotSupported` + `trust_cert` (unchanged for local docker). `require` → `Required` + `trust_cert()`. `verify-ca`/`verify-full` → `Required` + `trust_cert_ca(ca)` if a CA is set, else the system store. Never call both (tiberius panics, `config.rs:131,152`). Azure-ad auth forces `Required`. Note in the UI: verify-ca still checks the hostname on SQL Server (rustls). |
| Redis | When a CA or client cert/key is set and TLS is on: `redis::Client::build_with_tls(url, TlsCertificates { client_tls: cert+key.map(ClientTlsConfig{..}), root_cert })`, reading PEM bytes. Check the exact struct/field names in `redis-1.8.0/src/tls.rs` before coding. |
| Mongo | No change (already complete); document it. |

Error messages may include **file paths** (the user's own) but never passwords or tokens.

### 3.5 Cloud IAM (`src-tauri/src/db/cloud_auth.rs`, new): CLI-based, no SDK crates

Decision: **shell out to the vendor CLIs**. No AWS/Azure/GCP SDK; those add tens of crates and MBs.
- The CLIs already support every credential source: env, profiles, SSO, MFA caching, managed identity, `gcloud auth login`.
- Cost: the user needs the CLI installed. Native SigV4 for AWS static keys (`hmac`+`sha2`, already in the lock, ~120 lines) is a listed follow-up.

```rust
pub fn resolve_auth(engine: &str, cfg: &ConnectionConfig) -> Result<ConnectionConfig, String>
```
For password/none it returns a clone. Otherwise it returns a clone with `password = token`, `ssl_mode` raised to `require` if off, and an internal flag for the engine (cleartext / aad).

| Method | Engines | Command (args array, no shell, 30 s timeout) | Use |
|---|---|---|---|
| aws-iam | postgres, mysql, mariadb | `aws rds generate-db-auth-token --hostname H --port P --username U --region R [--profile X]` | token as password (valid 15 min) |
| azure-ad | postgres, mysql, mariadb | `az account get-access-token --resource-type oss-rdbms --query accessToken -o tsv` | token as password; user = Entra principal |
| azure-ad | mssql | `az account get-access-token --resource https://database.windows.net/ --query accessToken -o tsv` | `AuthMethod::aad_token(token)`; encryption Required |
| gcp-iam | postgres, mysql | `gcloud auth print-access-token` | token as password; PG user = IAM email minus `.gserviceaccount.com` |

**Where it is called:** three hunks in `db/session.rs`:
1. `SessionState::open`: before `maybe_tunnel`. Note: the token is computed for the **real** host H, not 127.0.0.1, so it must run before the tunnel rewrites host.
2. `test_engine`.
3. `cancel_via_side_connection`: fresh token, because the stored config may hold an expired one.

Reconnect = `open` again, so every reconnect gets a fresh token. Tokens are memory-only: never persisted, never sent to the webview. `open_connection` returns the conn **before** resolve.

**CLI lookup:**
- `which`-style search of `PATH`, plus extra dirs `/opt/homebrew/bin`, `/usr/local/bin`, `~/google-cloud-sdk/bin`. macOS GUI apps do not inherit the shell PATH.
- On Windows try `az.cmd`, `aws.exe`, `gcloud.cmd`. Rust ≥ 1.77.2 escapes `.cmd` args safely.
- Args are validated: region `^[a-z0-9-]+$`, profile `^[A-Za-z0-9._-]+$`, host/user charset as SSH.
- Optional Preferences override `cloudCliDir`, passed through the command arg `cliDir`.

**Errors:** CLI stderr → first line, sanitized. Example: `"aws: Unable to locate credentials — run 'aws sso login' or configure a profile"`.

### 3.6 Connection import/export (`src-tauri/src/connections_io.rs`, new)

```ts
type ConnectionsFile = { format: "re-dbviewer-connections"; version: 1; exportedAt: string;
  connections: { name: string; engine: Engine; isFavorite: boolean; accentColor: string;
                 config: ConnectionConfig; permissions: Permissions }[] };
type ImportReport = { imported: number; skipped: { name: string; reason: string }[] };
```

- `export_connections(path: String, ids: Option<Vec<String>>) -> u32`: reads from the store (not hydrated). It clears `password`, `sshPassword`, `sslKeyPassword` and all `*InKeyring`/`*InVault` flags, sets `storePassword: true`, writes pretty JSON, and returns the count.
- `import_connections(json: String) -> ImportReport`:
  - Limits: ≤ 2 MB, ≤ 500 entries.
  - The engine must be in the supported list; name 1–120 chars.
  - Config goes through serde (unknown keys ignored), then `validate_config`: same SSH/host charset rules as §3.3, ports in range, path strings ≤ 4 KB.
  - Each entry is saved through the existing `save_connection` path, so a present password is stored in keyring/vault and never in SQLite.
  - Name clash → `"<name> (imported)"`.
- Frontend converters, pure TS, to the `ConnectionsFile` shape:
  - `src/lib/importDbeaver.ts`: `data-sources.json` → map `provider`/`driver` (`postgresql`, `mysql`, `mariadb`, `sqlserver`/`mssql`, `sqlite`), `configuration.{host,port,database,user,url}`, and the `handlers.ssh_tunnel.properties` host/port/user. DBeaver passwords live encrypted in `credentials-config.json` and are **not imported**; the report says so.
  - "Paste URLs": one URL per line → `parseConnectionUrl` (existing). Passwords in pasted URLs are kept (the user supplied them) and go to the keyring.
  - TablePlus has no plain export, so its "Copy as URL" output works through Paste URLs.

### 3.7 Data masking / audit → **deferred**

Masking is display-only by column-name rule; it is cheap to fake but easy to get wrong (exports, copy, JSON view, compare would all leak). Query History already acts as a local audit trail. Both go to the roadmap.

## 4. Work breakdown

| # | Task | Owns (exclusive) | Depends | Size |
|---|---|---|---|---|
| T1 | SSH hardening + features + askpass | `src-tauri/src/db/tunnel.rs`, `src-tauri/src/main.rs` | T2 fields | M |
| T2 | Config fields | `src-tauri/src/db/config.rs` (fields + accessors + serde tests) | — | S |
| T3 | TLS parity | `src-tauri/src/db/engines/mysql.rs`, `postgres.rs`, `mssql.rs`, `redis.rs` (connect/opts fns only) | T2 | M |
| T4 | Cloud auth | `src-tauri/src/db/cloud_auth.rs` + the 3 call-site hunks in `db/session.rs` (`open`, `test_engine`, `cancel_via_side_connection`) | T2 | M |
| T5 | Import/export backend | `src-tauri/src/connections_io.rs` | T2 | S |
| T6 | Connection form UI | new `src/components/connection/NetworkFields.tsx` (TLS + SSH, moved out of `Home.tsx:643-744`), new `src/components/connection/AuthMethodFields.tsx`, new `src/components/connection/HostKeyDialog.tsx`, `src/lib/sshApi.ts`, `src/lib/connectionsIoApi.ts`, `src/lib/importDbeaver.ts`, tests under `src/components/connection/__tests__/`, `src/lib/__tests__/importDbeaver.test.ts` | §3 contracts | M |
| T7 | Mock + e2e | `e2e/fixtures/tauriMock.ts` (`ssh_config_hosts`, `ssh_resolve_host`, `ssh_host_fingerprint`, `ssh_trust_host`, `export_connections`, `import_connections`), `e2e/connectivity.spec.ts` | T6 ids | S |
| T8 | Integration | `src-tauri/src/lib.rs` (slot-based secrets §3.2, `mod connections_io`, handlers), `src-tauri/src/db/mod.rs` (`mod cloud_auth`), `src/types.ts` (§3.1 fields), `src/pages/Home.tsx` (use NetworkFields/AuthMethodFields, Import/Export menu, remove "saved; not used"), `src/lib/connectionUrl.ts` (map `?sslmode=`, `sslcert/sslkey/sslrootcert` PG params, `ssh` none), docs | T1–T7 | S |

T2 goes first (half a day). Then T1, T3, T4, T5 and T6 run in parallel. T7 → T8.

## 5. Testing

**Rust unit:**
- `tunnel.rs`, on `ssh_args`:
  - `-oProxyCommand=x` as host/user/jump → Err.
  - `--` precedes the target.
  - keepalive present.
  - `-J a@b:22,c`.
  - strict → `StrictHostKeyChecking=yes`.
  - password mode sets `BatchMode=no` and the env list (return env as a `Vec<(k,v)>` from a pure fn).
  - `~/.ssh/config` parser: wildcards skipped, `Host a b` → two aliases.
  - `ssh -G` output parser.
- `main.rs` askpass: factor `fn askpass_reply(prompt, secret) -> Option<String>` in `tunnel.rs`; OTP/yes-no prompts → None.
- `config.rs`: serde of the new fields; legacy JSON → `sshAuth` derivation.
- `postgres.rs`: Config builder with password `a b'c sslmode=disable` → `config.get_password() == b"a b'c sslmode=disable"` and ssl mode unchanged.
- `mssql.rs`: each sslMode → expected `EncryptionLevel`. Expose `make_config` for test; never panics when a CA is set.
- `mysql.rs`: PEM cert → hint error; `.p12` → opts carry an identity.
- `cloud_auth.rs`: `resolve_auth` with an injected `cli_dir` pointing at a temp dir containing fake `aws`/`az`/`gcloud` shell scripts (`#!/bin/sh\necho TOKEN123`, `chmod +x`; `#[cfg(unix)]`):
  - password becomes the token.
  - ssl raised to require.
  - bad region `eu;rm` → Err.
  - CLI missing → friendly Err.
  - the token never appears in the `Err` strings (fake CLI that prints the token to stderr and exits 1 → assert the message is sanitized and truncated).
- `connections_io.rs`:
  - export strips every secret and flag (assert the JSON has no `"password"` value and no `InKeyring":true`).
  - import rejects a bad engine, too many entries and a malicious sshHost.
  - name clash suffix.
- `lib.rs` slots: hydrate/secure round-trip with the vault (unit test using a temp vault, as in `vault.rs` tests).

**TS:**
- `importDbeaver.test.ts` with a trimmed real `data-sources.json` sample (pg + mysql + ssh handler).
- `connectionUrl.test.ts` additions for PG ssl params.
- `NetworkFields.test.tsx`: auth=password shows the secret field; jump hosts input; MySQL shows the ".p12" hint.

**e2e** (`connectivity.spec.ts`; template-literal rules: double backslashes, no backticks, no `${` in mock code/comments):
1. The SSH alias dropdown fills host/user/port from `ssh_resolve_host`.
2. Trust host key dialog shows the fingerprint, and Confirm invokes `ssh_trust_host`.
3. Export → `export_connections` called with the save-dialog path.
4. Import DBeaver file (dialogOpenResult + `read_text_file` returning sample JSON) → `import_connections` payload has 2 entries without passwords.
5. AWS IAM auth hides the password field and saves `authMethod`.

**Real DB verification:**
- **MySQL mTLS:** the mysql:8 image auto-generates certs. Run
  `docker exec redbv-mysql mysql -uroot -predev -e "CREATE USER 'x509'@'%' IDENTIFIED BY 'redev' REQUIRE X509; GRANT SELECT ON app_demo.* TO 'x509'@'%';"`
  then
  `for f in ca.pem client-cert.pem client-key.pem; do docker cp redbv-mysql:/var/lib/mysql/$f /tmp/redbv-tls/; done`
  then
  `openssl pkcs12 -export -in /tmp/redbv-tls/client-cert.pem -inkey /tmp/redbv-tls/client-key.pem -out /tmp/redbv-tls/client.p12 -passout pass:redev`.
  An ignored Rust test `mysql_mtls_live` (env `REDBV_MYSQL_P12=/tmp/redbv-tls/client.p12`) must connect as `x509` with sslMode require, and fail without the identity.
- **Postgres TLS + password quoting:** `docker exec redbv-postgres psql -U postgres -c "CREATE ROLE q LOGIN PASSWORD 'a b''c'"` → ignored test connects with that password. SSL: the postgres:16 image ships the snakeoil cert only on Debian with ssl off. Enable with `docker exec redbv-postgres sh -c "openssl req -new -x509 -days 30 -nodes -subj /CN=localhost -out /var/lib/postgresql/data/server.crt -keyout /var/lib/postgresql/data/server.key && chown postgres /var/lib/postgresql/data/server.* && chmod 600 /var/lib/postgresql/data/server.key"` then `docker exec redbv-postgres psql -U postgres -c "ALTER SYSTEM SET ssl=on" -c "SELECT pg_reload_conf()"` → test `sslMode=require` ok, `verify-full` with that crt as CA ok.
- **SSH:** add an optional `ssh` profile to `~/Projects/re-dbviewer-seeds/docker-compose.yml` (owned by T7):
  - `bastion` = `lscr.io/linuxserver/openssh-server`, `PASSWORD_ACCESS=true`, `USER_NAME=dev`, `USER_PASSWORD=redev`, port `2222:2222`, `DOCKER_MODS=linuxserver/mods:openssh-server-ssh-tunnel` (enables `AllowTcpForwarding`).
  - a second `inner` with no published port for the jump test.
  - Start: `docker compose --profile ssh up -d`.
  - Checks: password-auth tunnel to MySQL with host `mysql`, port 3306 via bastion `127.0.0.1:2222`. Jump: `sshJumpHosts=dev@127.0.0.1:2222`, ssh host `inner:2222`. Strict policy against a fresh known_hosts → friendly error, then Trust → ok.
- **Redis TLS:** start a throwaway `redis:7` with `--tls-port 6380 --port 0 --tls-cert-file … --tls-ca-cert-file …` (certs from Redis `utils/gen-test-certs.sh`) → CA + client cert connect. Owner-run, documented in the PR.

**Cannot verify locally:**
- AWS RDS IAM, Azure Entra (PG/MySQL/SQL), GCP Cloud SQL IAM, Windows `az.cmd` lookup, macOS PATH lookup. Owner manual checklist: one RDS PG + RDS MySQL with IAM enabled (`aws sso login` profile), one Azure SQL DB with Entra admin, one Cloud SQL PG with an IAM user. Each test: connect, reconnect after 16 min (token refresh), cancel query.
- Windows OpenSSH askpass behaviour. Owner checks password tunnel on Windows 11.

## 6. Docs to update

`docs/USER_GUIDE.md`:
- Add-connection steps (Authentication row, TLS/SSH split).
- New **SSH tunnels** subsection: auth modes, jump hosts, config aliases, host-key policy, keepalive.
- TLS table per engine, including the MySQL PKCS#12 rule and the SQL Server modes.
- New **Cloud IAM sign-in** subsection: required CLIs, commands used, token lifetime, SSL forced.
- **Import / export connections** (passwords never exported; DBeaver passwords not imported).
- Password storage: SSH password and PKCS#12 passphrase slots.
- Remove "password auth is not supported" (`:417`) and "MySQL … cert/key saved but not used" (`:73`).

Release notes: note the two security fixes (SSH option injection, PG conn-string quoting).

## 7. Acceptance criteria

- [ ] `sshHost`/`sshUser`/jump values starting with `-` or containing spaces/`;` are rejected in Rust (test), and the target follows `--`.
- [ ] SSH password, key passphrase, ssh-agent, key file and jump host all connect against the docker bastion; keepalive flags present; strict policy + Trust host key flow works.
- [ ] Postgres passwords with spaces/quotes work; no parameter injection.
- [ ] MySQL connects with a PKCS#12 client identity; a PEM pair gives the conversion hint; the UI no longer says "not used".
- [ ] SQL Server honours SSL modes; encrypted connection works against `mcr.microsoft.com/mssql/server` with `require`.
- [ ] Redis honours CA + client cert.
- [ ] Cloud IAM: token fetched via CLI on open/test/cancel/reconnect; never stored or logged; friendly errors; owner checklist signed off.
- [ ] Export JSON contains no secrets; import validates and stores passwords only via keyring/vault.
- [ ] Every new command is in `generate_handler!` with a TS wrapper; `db/permissions.rs` is untouched.
- [ ] Security checklist below passes; vitest, cargo test, playwright are green; docs updated.

**Security review checklist** (reviewer ticks each):
- [ ] No password/token/passphrase in: `Err` strings, `log::*`, `diagnostics` lines, toasts, status bar, Output log, `export_connections` file, e2e snapshots.
- [ ] Every spawned process (`ssh`, `ssh-keyscan`, `ssh-keygen`, `aws`, `az`, `gcloud`) uses an args array (no `sh -c`), validated values, `--` before positional args, a timeout, and stdin null.
- [ ] `REDBV_SSH_SECRET` only on the ssh child env; askpass refuses OTP/yes-no prompts.
- [ ] `~/.ssh/known_hosts` is written only after an explicit user confirm of the displayed fingerprint.
- [ ] Imported JSON goes through the same validation as IPC input; size and count limits apply.
- [ ] `db/permissions.rs` is unchanged; Safe mode unaffected.
- [ ] `capabilities/default.json` is unchanged (no new plugins).

## 8. Risks, non-goals, deferrals

- **Askpass on Windows / old OpenSSH (< 8.4, no `SSH_ASKPASS_REQUIRE`):** the fallback `DISPLAY` trick works on Linux/macOS without a tty. If it fails on Windows, password tunnels are shown "not supported on this OS" there. An embedded SSH client (`russh`, Apache-2.0) is the upgrade path, deferred because of its size and the loss of `~/.ssh/config` semantics.
- **Keyboard-interactive with OTP/2FA:** deferred. Only a single password prompt is answered.
- **MySQL PEM client certs:** need either switching mysql_async to `default-rustls` (regression risk for old TLS 1.0/1.1 servers, different invalid-cert handling) or a PKCS#12 builder crate. Deferred (PKCS#12 only in v1).
- **Cloud IAM needs vendor CLIs.** Native AWS SigV4 (static/env creds only) is a follow-up. Cloud SQL Auth Proxy and Azure managed identity outside the CLI are deferred. Redis/Mongo IAM (ElastiCache IAM, Atlas AWS auth) are deferred.
- **Encrypted password export** (passphrase + existing Argon2/AES-GCM) is deferred. v1 never exports secrets.
- **Data masking, audit log:** deferred (§3.7).
- **Existing exposure, not changed here:** `list_connections` / `open_connection` send hydrated DB passwords to the webview. Removing that needs the connect/edit UX reworked. Recommend a follow-up.

## 9. Effort & order

Overall **M** (~8–10 days). Order:
1. T2 (fields), then T1 security part first (validation + `--`). Ship that even if the rest slips.
2. T3 PG quoting.
3. T3 rest ∥ T4 ∥ T5 ∥ T6.
4. T7 → T8.
5. Real-DB checks, then the owner's cloud checklist.

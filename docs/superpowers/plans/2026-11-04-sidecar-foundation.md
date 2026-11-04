# Sidecar Foundation (Milestone 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A single host runs `shoes-admin` as a hub. It:

- supervises stock shoes as a child process;
- stores one admin account in SQLite;
- serves the panel under a random path over HTTPS;
- proxies the Phase 1 controller views (REST and live streams) to the local shoes controller;
- installs with Docker Compose or `install.sh`.

**Architecture:** There is a new Rust crate, `sidecar/` (binary `shoes-admin`), built on axum and tokio, with rusqlite on a blocking thread. The SPA is embedded with rust-embed. Its `<base href>` is rewritten per request, so the panel works under `/<panel_path>/`.

The frontend gains a **hub mode**, read from `config.json`. In that mode:

- the browser vault, welcome and unlock flows are skipped;
- the user signs in with a cookie session;
- the single implicit server is the hub's controller proxy.

Direct mode (today's panel image) is unchanged. Remote agents, config writes, users and sharing are later milestones.

**Tech Stack:**

- **Sidecar:** Rust 2024 (toolchain 1.99.1), axum, tokio, rusqlite (`bundled`), argon2, rcgen + rustls (via axum-server `tls-rustls`), tokio-tungstenite, hyper-util client, rust-embed, clap, serde/toml/serde_json, tracing.
- **Frontend:** Vue 3 / Pinia / Vitest, as today.
- **Install:** Docker, POSIX sh.

**Spec:** `specs/24-deep-integration.md` (umbrella design; this plan is its §12 milestone 1). Task 1 creates `specs/25-sidecar-foundation.md`. Research: `specs/research/shoes-runtime.md`.

## Global Constraints

- **shoes is stock upstream `cfal/shoes`, pinned to `v0.3.6`.** The pin lives in exactly one file, `deploy/shoes-pins.env`:
  - `SHOES_VERSION=v0.3.6`
  - `SHOES_SHA256_x86_64_unknown_linux_musl=d09a9f5915ae8c3fc933bd86c025f2d8878d45e1dee8f0e2bb404c920de8c707`
  - `SHOES_SHA256_aarch64_unknown_linux_musl=e1ec216b01ccc729629dfe92dc0fdbf219de6481f6660cc589bd3c4293547657`
- **Platforms:** Linux x86_64 and aarch64 (musl) only. v0.3.6 ships no armv7 and no `SHA256SUMS` file; checksums come from the release API's per-asset `digest`.
- **shoes invocation:** always `shoes --no-reload <config_dir>/main.yaml <config_dir>/panel.shoes.yaml`. The agent is its parent process.
- **shoes output lines** (exact, on stdout/stderr):
  - `Servers ready`
  - `Reload rejected; current servers retained: …`
  - `Reload rejected; previous servers restored: …`
  - a line starting `shoes: Reload activation failed:`
  - `shoes version` / `shoes --version` prints `shoes 0.3.6`.
- **`shoes check <files…>`:** exit 0 prints `Configuration valid`; exit 1 prints `shoes: <error>` on stderr.
- **A controller-only `main.yaml` plus `panel.shoes.yaml` containing `[]`** passes `shoes check`, and starts with `Servers ready` (verified on 0.3.6).
- **Defaults:**

  | Setting | Default |
  |---|---|
  | data dir | `/var/lib/shoes-admin` |
  | config dir | `/etc/shoes` |
  | hub listen | `0.0.0.0:8443` |
  | controller | `127.0.0.1:19090` |
  | controller secret | 32 random bytes, hex |
  | panel path | 16 chars `[a-z0-9]` |
  | admin username | `admin` |
  | admin password | 20 chars `[A-Za-z0-9]` |

- **Session:** cookie `shoes_admin_session`. HttpOnly; SameSite=Strict; Secure unless plain HTTP; `Path=/<panel_path>/`. Absolute lifetime 7 days. The DB stores only the token's SHA-256.
- **Login rate limit:** 5 failed attempts per client IP within 15 minutes → `429 {"message":"Too many attempts, try again later"}` until the window passes.
- **Error bodies:** every API error is JSON `{"message": "..."}`, matching shoes' controller.
- **Supervisor restart backoff:** 1, 2, 5, 10, 30 s, the same ladder as the frontend `useStream`. It resets after 60 s of uptime.
- **Permissions:**
  - data dir `0700`;
  - `shoes-admin.toml`, `admin.db`, the TLS key and `main.yaml` `0600`;
  - `panel.shoes.yaml` `0600`.
- **Plain HTTP** only when the listen IP is loopback, or with `--insecure-http`. Otherwise TLS: the cert/key from `shoes-admin.toml` if set, else a self-signed cert (rcgen) generated at init. `init` prints its SHA-256 fingerprint.
- **Nothing is served outside `/<panel_path>/`.** Any other path gets a 404 with an empty body.
- **Commit messages:** conventional commits, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Frontend rules:** CLAUDE.md applies (scoped CSS, theme tokens, DataCard, 375/768/1280 px checks).

## Review Focus

1. **Browser headers leaking to the controller.** shoes rejects any request carrying an `Origin` that isn't in `cors_origins` (403 `Origin is not allowed`). The proxy must strip `Origin`, `Cookie` and any client `Authorization` header and `token` query parameter, then add `Authorization: Bearer <secret>`. Test in Task 9.
2. **shoes failing at startup** (port already taken, bad operator file). This must not become a tight restart loop. Status shows `state: "exited"`, the restart count, and the last stderr line, and the backoff caps at 30 s. Test in Task 5.
3. **Deep-link reload under the panel path.** `GET /<p>/settings` and `GET /<p>` (no trailing slash) must serve the app: the first returns index.html with `<base href="/<p>/">`, the second redirects 308 to `/<p>/`. Static assets must never fall back to index.html. Test in Task 6.
4. **Password change and logout.** Changing the password ends every other session, and logout ends the current one. A cookie used afterwards gets a 401. Test in Task 7.
5. **Session expiry while the panel is open.** In hub mode, a REST 401 sends the user to the login view with a `redirect` back. A WebSocket closed because the session expired stops reconnecting once `/auth/me` returns 401, and redirects too. Test in Task 11.

---

## File Structure

```
sidecar/
  Cargo.toml                 crate shoes-admin, edition 2024, rust-version 1.99.1
  migrations/0001_init.sql   accounts, sessions, audit_log
  src/main.rs                clap CLI: init | serve | reset-password | version
  src/config.rs              AdminConfig (shoes-admin.toml) load/save/defaults
  src/db.rs                  Db handle, migrations runner
  src/accounts.rs            account + session + audit queries
  src/init.rs                first-run: dirs, toml, main.yaml, panel.shoes.yaml, admin, TLS cert
  src/supervisor.rs          spawn/watch/restart shoes, output line parsing, state
  src/http/mod.rs            router assembly, AppState, listener (TLS or plain)
  src/http/ui.rs             embedded/overridden SPA assets, <base> rewrite, config.json
  src/http/auth.rs           login/logout/me/password handlers, session extractor, rate limit, origin check
  src/http/status.rs         GET /api/v1/status
  src/http/proxy.rs          /api/v1/hosts/local/controller/* REST + WS proxy
  src/error.rs               ApiError → {message} responses
  tests/                     integration tests (fake-shoes script, HTTP via reqwest)
  tests/fixtures/fake-shoes.sh
deploy/
  shoes-pins.env             the single shoes pin
  Dockerfile                 frontend + sidecar build, verified shoes download, non-root runtime
  docker-compose.yml         host networking, volumes, NET_BIND_SERVICE
  install.sh                 bare install/upgrade/uninstall for systemd
  shoes-admin.service        systemd unit template
  test-install.sh            CI test of install.sh against local tarballs
frontend/
  index.html                 + <base href="/">
  vite.config.ts             base './'
  src/lib/runtime-config.ts  + mode
  src/lib/app-mode.ts        getAppMode(), hubApiBase()
  src/lib/endpoint.ts        hub-mode branch
  src/router/index.ts        history base from document.baseURI, hub guard
  src/stores/session.ts      hub sign-in state
  src/views/LoginView.vue
  src/components/settings/SettingsAccount.vue
.github/workflows/sidecar.yml  fmt, clippy, test, install test, image build
```

---

### Task 1: Milestone spec, tracking issue and corrections

**Files:**
- Create: `specs/25-sidecar-foundation.md`
- Modify: `specs/24-deep-integration.md` (§8a platforms and checksum facts), `ROADMAP.md` (add 24 and 25 under a new "Phase 2 — Manage" heading)

- [ ] **Step 1: Write `specs/25-sidecar-foundation.md`.** Use the repo's spec format: header line, Goal, Non-goals, Implementation steps (one per task below), and Acceptance criteria copied from this plan's Goal and Review Focus.
  - **Non-goals:** remote agents, config writes, TOTP, ACME, users, sharing, encryption of secrets at rest. No secret other than password hashes enters the DB in this milestone. The controller secret lives in `0600` `shoes-admin.toml` and `main.yaml`.
- [ ] **Step 2: Correct spec 24 §8a.**
  - Platforms: "Linux x86_64 and aarch64 (musl); armv7 once upstream ships it".
  - Checksums: shoes is verified against pinned sha256 values in `deploy/shoes-pins.env`, taken from the release API asset digests, because v0.3.6 publishes no `SHA256SUMS`.
- [ ] **Step 3: Open the issue.** Use `gh issue create --repo AYastrebov/shoes-panel --title "Sidecar foundation" --body-file <tmp>`, with the body holding the Goal and acceptance checklist. Add `**Issue:** #N` to the spec 25 header.
- [ ] **Step 4: Commit on `docs/24-deep-integration`, push, and open the docs PR** with spec 24, the research, spec 25 and this plan. After it merges, create `feat/25-sidecar-foundation` from master for Tasks 2–15.

```bash
git add specs docs ROADMAP.md
git commit -m "docs: spec 25 sidecar foundation and M1 plan"
```

---

### Task 2: Crate scaffold, config file and CI

**Files:**
- Create: `sidecar/Cargo.toml`, `sidecar/src/main.rs`, `sidecar/src/config.rs`, `sidecar/src/error.rs`, `.github/workflows/sidecar.yml`
- Create: `sidecar/rust-toolchain.toml` (`channel = "1.99.1"`)
- Test: unit tests in `sidecar/src/config.rs`

**Interfaces:**
- Produces:
  - `pub struct AdminConfig { data_dir: PathBuf, config_dir: PathBuf, shoes_bin: PathBuf, listen: SocketAddr, insecure_http: bool, tls_cert: Option<PathBuf>, tls_key: Option<PathBuf>, panel_path: String, controller_addr: SocketAddr, controller_secret: String, ui_dir: Option<PathBuf> }` (serde, all fields `pub`).
  - `impl AdminConfig { pub fn load(path: &Path) -> anyhow::Result<Self>; pub fn save(&self, path: &Path) -> anyhow::Result<()>; pub fn path_in(data_dir: &Path) -> PathBuf /* data_dir/shoes-admin.toml */; pub fn uses_tls(&self) -> bool }`
  - `pub enum ApiError { Unauthorized, Forbidden(String), NotFound, TooManyRequests, BadRequest(String), Upstream(String), Internal(anyhow::Error) }` implementing `IntoResponse`, giving statuses 401/403/404/429/400/502/500 with a `{"message"}` body. `NotFound` has an empty body.

- [ ] **Step 1: Write failing tests** in `config.rs`:
  - `save_then_load_round_trips`: every field survives.
  - `save_sets_mode_0600`: `std::fs::metadata(path).permissions().mode() & 0o777 == 0o600`.
  - `uses_tls_false_only_for_loopback_or_insecure`:
    - `listen = 127.0.0.1:8443, insecure_http = false` → `uses_tls() == false`;
    - `0.0.0.0:8443, insecure_http = false` → `true`;
    - `0.0.0.0:8443, insecure_http = true` → `false`.
- [ ] **Step 2:** Run `cargo test --manifest-path sidecar/Cargo.toml config`. Expected: FAIL (does not compile).
- [ ] **Step 3: Implement `AdminConfig`** with toml serialization; write the file with `OpenOptions::mode(0o600)`. Implement `ApiError`. Write `main.rs` with clap subcommands `init`, `serve`, `reset-password`, `version`, stubs except `version`, which prints `shoes-admin <CARGO_PKG_VERSION>`. A global flag `--data-dir` defaults to `/var/lib/shoes-admin`.
- [ ] **Step 4:** Run `cargo test --manifest-path sidecar/Cargo.toml`. Expected: PASS.
- [ ] **Step 5: Add `.github/workflows/sidecar.yml`.** On push and PR touching `sidecar/**`, `deploy/**` or `frontend/**`:
  - job `rust` (ubuntu-latest, toolchain 1.99.1): `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`;
  - an `npm ci && npm run build` step in `frontend/` before the cargo steps, so the embed folder exists.
- [ ] **Step 6: Commit** `feat(sidecar): crate scaffold, config file and CI`.

---

### Task 3: SQLite and migrations

**Files:**
- Create: `sidecar/migrations/0001_init.sql`, `sidecar/src/db.rs`
- Test: unit tests in `db.rs`

**Interfaces:**
- Produces:
  - `pub struct Db` (Clone).
  - `Db::open(path: &Path) -> anyhow::Result<Db>` opens with WAL mode and `foreign_keys=ON`, creates the file `0600`, and runs migrations.
  - `Db::open_in_memory() -> anyhow::Result<Db>`.
  - `Db::call<F, T>(&self, f: F) -> impl Future<Output = anyhow::Result<T>> where F: FnOnce(&mut rusqlite::Connection) -> rusqlite::Result<T> + Send + 'static, T: Send + 'static` runs on `spawn_blocking` behind a `Mutex`.
  - `pub fn schema_version(conn: &Connection) -> rusqlite::Result<i64>`.
- **Schema** (`0001_init.sql`):
  - `accounts(id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`
  - `sessions(token_hash BLOB PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`
  - `audit_log(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '')`
  - Times are unix seconds.
- **Migration bookkeeping:** `PRAGMA user_version`. Migrations are an embedded ordered list `[(1, include_str!("../migrations/0001_init.sql"))]`, each applied in one transaction.

- [ ] **Step 1: Write failing tests:**
  - `fresh_db_is_at_latest_version`: `schema_version == 1`.
  - `reopening_does_not_reapply`: open twice on a temp file; the second open succeeds and the version is still 1.
  - `db_file_is_0600`.
  - `migration_0001_creates_tables`: `SELECT name FROM sqlite_master` contains `accounts`, `sessions`, `audit_log`.
- [ ] **Step 2:** Run `cargo test db::`. Expected: FAIL.
- [ ] **Step 3: Implement** `db.rs` and the SQL.
- [ ] **Step 4:** Run `cargo test db::`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidecar): sqlite with numbered migrations`.

---

### Task 4: Accounts, sessions, audit and the `init` / `reset-password` commands

**Files:**
- Create: `sidecar/src/accounts.rs`, `sidecar/src/init.rs`
- Modify: `sidecar/src/main.rs` (wire `init`, `reset-password`)
- Test: unit tests in `accounts.rs`; `sidecar/tests/init.rs`

**Interfaces:**
- Consumes: `Db`, `AdminConfig`.
- Produces (`accounts.rs`, all `async`, taking `&Db`):
  - `create_account(db, username: &str, password: &str) -> Result<i64>`. Errors if the username exists.
  - `set_password(db, account_id: i64, password: &str) -> Result<()>`. Also deletes all that account's sessions.
  - `verify_login(db, username: &str, password: &str) -> Result<Option<i64>>`: argon2id, constant work even when the user is missing (verify against a dummy hash).
  - `create_session(db, account_id: i64, now: i64) -> Result<String>`: returns the raw token (32 random bytes, base64url). Stores its SHA-256 with `expires_at = now + 604800`.
  - `session_account(db, raw_token: &str, now: i64) -> Result<Option<(i64, String)>>`: returns (account_id, username) if the session exists and hasn't expired.
  - `delete_session(db, raw_token: &str) -> Result<()>`.
  - `delete_other_sessions(db, account_id: i64, keep_raw_token: &str) -> Result<()>`.
  - `audit(db, actor: &str, action: &str, detail: &str, now: i64) -> Result<()>`.
  - `pub fn generate_password() -> String`: 20 chars `[A-Za-z0-9]`, from `OsRng`.
- Produces (`init.rs`):
  - `pub struct InitOptions { data_dir, config_dir, shoes_bin, listen, insecure_http }`.
  - `pub struct InitOutcome { config: AdminConfig, admin_password: String, panel_url_path: String, tls_fingerprint: Option<String> }`.
  - `pub async fn run_init(opts: InitOptions) -> anyhow::Result<InitOutcome>`. It refuses with "already initialized" when `shoes-admin.toml` exists.
- **What `init` writes:**
  - `<config_dir>/main.yaml`, exactly:

    ```yaml
    # Written by shoes-admin init. Restart-only; do not edit.
    - clash_api_address: "127.0.0.1:19090"
      secret: "<controller_secret>"
    ```

  - `<config_dir>/panel.shoes.yaml` containing `[]\n`.
  - `<data_dir>/tls/cert.pem` and `key.pem` (rcgen self-signed, SAN = `localhost` plus the hostname) when TLS is used.
  - `shoes-admin.toml` and `admin.db` with account `admin`.

  `init` prints:

  ```
  shoes-admin initialized.
  Panel:    https://<host>:8443/<panel_path>/
  Username: admin
  Password: <password>          (shown once)
  TLS SHA-256 fingerprint: <AA:BB:…>
  ```

- `reset-password` prints `New password for admin: <password>` and ends all sessions.

- [ ] **Step 1: Write failing tests:**
  - `verify_login_accepts_correct_rejects_wrong`;
  - `verify_login_unknown_user_returns_none`;
  - `session_expires_after_seven_days`: `session_account(token, now + 604801)` is `None`;
  - `set_password_ends_all_sessions`;
  - `delete_other_sessions_keeps_current`;
  - `generate_password_is_20_alnum`;
  - `tests/init.rs`:
    - `init_writes_files_with_modes`: data dir `0700`; toml, db and `main.yaml` `0600`; `main.yaml` contains `clash_api_address: "127.0.0.1:19090"`;
    - `panel_shoes_yaml_is_empty_list`;
    - `second_init_refuses`;
    - `init_with_loopback_listen_skips_tls`.
- [ ] **Step 2:** Run `cargo test accounts:: --test init`. Expected: FAIL.
- [ ] **Step 3: Implement** `accounts.rs` (argon2 crate defaults, `sha2` for token hashes) and `init.rs`. Wire both CLI commands.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Optional real-shoes check, gated on `SHOES_BIN`.** Test `init_output_passes_shoes_check`: runs `$SHOES_BIN check main.yaml panel.shoes.yaml` and expects exit 0 with `Configuration valid`. It's skipped when the env var is unset. CI sets `SHOES_BIN` after downloading the pinned musl binary (add that step to `sidecar.yml`).
- [ ] **Step 6: Commit** `feat(sidecar): admin account, sessions, init and reset-password`.

---

### Task 5: shoes supervisor

**Files:**
- Create: `sidecar/src/supervisor.rs`, `sidecar/tests/fixtures/fake-shoes.sh`
- Test: unit tests (line parsing, backoff) and `sidecar/tests/supervisor.rs`

**Interfaces:**
- Consumes: `AdminConfig` (`shoes_bin`, `config_dir`).
- Produces:
  - `pub enum OutputEvent { Ready, RejectedRetained(String), RejectedRestored(String), ActivationFailed(String), Other }` and `pub fn parse_line(line: &str) -> OutputEvent`. This is the M2 reload pipeline's input; M1 uses `Ready` and the last error.
  - `pub enum ShoesState { Starting, Ready, Exited }`.
  - `pub struct ShoesStatus { state: ShoesState, pid: Option<u32>, restarts: u32, version: Option<String>, last_error: Option<String> }` (Serialize, lowercase state).
  - `pub struct Supervisor`, with `Supervisor::start(bin: PathBuf, args: Vec<OsString>) -> Supervisor` (spawns a tokio task), `status(&self) -> ShoesStatus`, `recent_lines(&self) -> Vec<String>` (ring of the last 200 lines, stdout and stderr interleaved in arrival order), `shutdown(&self) -> impl Future<Output = ()>` (SIGTERM, wait up to 10 s, then SIGKILL).
  - `pub fn backoff_for(attempt: u32) -> Duration`: 1, 2, 5, 10, 30, 30… seconds.
- **Behaviour:**
  - `version` is filled once at start from `<bin> --version`.
  - On child exit, `state = Exited`, `last_error` = the last stderr line, and the supervisor sleeps `backoff_for(restarts)` before respawning.
  - `restarts` resets to 0 after 60 s of continuous uptime.
  - On respawn, `state = Starting` until a `Ready` line.
- **`fake-shoes.sh`** behaves according to the `FAKE_SHOES_MODE` env var:
  - `ready`: print `Servers ready`, sleep forever;
  - `crash`: print `shoes: bind 127.0.0.1:19090: address in use` to stderr, exit 1;
  - `--version`: print `shoes 0.3.6`.

- [ ] **Step 1: Write failing tests:**
  - `parse_line_recognizes_each_outcome`, with the exact strings from Global Constraints. `Reload rejected; current servers retained: boom` → `RejectedRetained("boom")`.
  - `backoff_ladder`: attempts 0..6 give `[1,2,5,10,30,30]` seconds.
  - `tests/supervisor.rs` (tokio, paused time where possible):
    - `reaches_ready_with_fake_shoes`: state goes Starting → Ready; `version == Some("shoes 0.3.6")`.
    - `crash_loop_backs_off_and_reports_error`: after two crashes, `restarts >= 2`, `state == Exited` or `Starting`, `last_error == Some("shoes: bind 127.0.0.1:19090: address in use")`, and the gap between spawns is ≥ 2 s on the second retry.
    - `shutdown_stops_child`: the pid no longer exists afterwards.
- [ ] **Step 2:** Run `cargo test supervisor`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use `tokio::process::Command` with `kill_on_drop(true)`, read stdout and stderr with line readers, and use `nix::sys::signal::kill` for SIGTERM.
- [ ] **Step 4:** Run `cargo test supervisor`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidecar): supervise shoes as a child process`.

---

### Task 6: HTTP server, SPA under the panel path, TLS

**Files:**
- Create: `sidecar/src/http/mod.rs`, `sidecar/src/http/ui.rs`
- Modify: `sidecar/src/main.rs` (`serve`: load config, open DB, start supervisor, run server, shut down on SIGTERM/SIGINT)
- Modify: `frontend/index.html` (add `<base href="/">` as the first child of `<head>`), `frontend/vite.config.ts` (`base: './'`)
- Test: `sidecar/tests/http_ui.rs`

**Interfaces:**
- Consumes: `AdminConfig`, `Db`, `Supervisor`.
- Produces:
  - `pub struct AppState { config: Arc<AdminConfig>, db: Db, supervisor: Supervisor }` (Clone). Task 7 adds `login_limiter: Arc<LoginLimiter>`; Task 9 adds `http: HttpClient`.
  - `pub fn router(state: AppState, assets: Assets) -> axum::Router`.
  - `pub async fn serve(state: AppState, assets: Assets) -> anyhow::Result<()>`: TLS via axum-server rustls with the configured or generated cert, or plain HTTP when `!uses_tls()`.
  - `pub enum Assets { Embedded, Dir(PathBuf) }`. `Dir` is used when `ui_dir` is set, and in tests.
  - rust-embed folder: `$CARGO_MANIFEST_DIR/../frontend/dist`.
- **Routes under `/<p>`:**

  | Request | Response |
  |---|---|
  | `GET /<p>` | 308 to `/<p>/` |
  | `GET /<p>/config.json` | `{"mode":"hub"}`, no-store |
  | `GET /<p>/assets/*` | the file, or 404, **never** index.html, with `Cache-Control: public, max-age=31536000, immutable` |
  | `GET /<p>/` and any other `GET /<p>/*` without a file extension | index.html with `<base href="/">` replaced by `<base href="/<p>/">`, `Cache-Control: no-cache` |
  | anything outside `/<p>/` | 404, empty body |

  On every response:
  - `X-Content-Type-Options: nosniff`;
  - `Referrer-Policy: no-referrer`;
  - `Content-Security-Policy: default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com`.

- [ ] **Step 1: Write failing tests** in `tests/http_ui.rs`. Each builds the router with `Assets::Dir(<tempdir with index.html containing <base href="/"> and assets/app.js>)` and `panel_path = "abc123"`, using `tower::ServiceExt::oneshot`:
  - `index_has_rewritten_base`: `GET /abc123/` body contains `<base href="/abc123/">`.
  - `deep_link_serves_index`: `GET /abc123/settings` → 200, same body.
  - `missing_slash_redirects`: `GET /abc123` → 308, `location: /abc123/`.
  - `missing_asset_is_404_not_index`: `GET /abc123/assets/nope.js` → 404.
  - `outside_panel_path_is_404`: `GET /` and `GET /other/` → 404, empty body.
  - `config_json_reports_hub`.
- [ ] **Step 2:** Run `cargo test --test http_ui`. Expected: FAIL.
- [ ] **Step 3: Implement** `ui.rs` and `mod.rs`. Apply the frontend `index.html` and `vite.config.ts` changes, and confirm `npm run build` still passes and `dist/index.html` contains `<base href="/">`.
- [ ] **Step 4:** Run `cargo test --test http_ui && (cd frontend && npm run build && npm test)`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidecar): serve the panel under a random path over TLS`.

---

### Task 7: Sign-in API, session extractor, rate limit, origin check

**Files:**
- Create: `sidecar/src/http/auth.rs`
- Modify: `sidecar/src/http/mod.rs` (mount routes and middleware)
- Test: `sidecar/tests/http_auth.rs`

**Interfaces:**
- Consumes: the `accounts.rs` functions, `AppState`.
- Produces:
  - `pub struct Session { account_id: i64, username: String, raw_token: String }`, an axum extractor that reads the cookie. A missing or invalid cookie gives `ApiError::Unauthorized` (`{"message":"Not signed in"}`).
  - `pub struct LoginLimiter`, with `fn check(&self, ip: IpAddr, now: Instant) -> bool` and `fn record_failure(&self, ip, now)`. It's in-memory; see Global Constraints for the limits.
  - Middleware `same_origin_guard`: for non-GET/HEAD requests under `/<p>/api/`, the request is rejected with 403 `{"message":"Cross-origin request refused"}` if:
    - the `Origin` header is present and its host:port doesn't match the request's `Host`, or
    - `Content-Type` isn't `application/json`, when there's a body.
- **Routes:**

  | Route | Behaviour |
  |---|---|
  | `POST /<p>/api/v1/auth/login` `{username,password}` | 204 + `Set-Cookie`; 401 `{"message":"Wrong username or password"}`; 429 when limited. Audits `login` / `login_failed` (detail = IP). |
  | `POST /<p>/api/v1/auth/logout` | 204, clears the cookie (`Max-Age=0`), deletes the session. |
  | `GET /<p>/api/v1/auth/me` | `{"username":"admin"}` or 401. |
  | `POST /<p>/api/v1/auth/password` `{current,new}` | 204. 400 `{"message":"New password must be at least 12 characters"}` when `new` is shorter than 12. 401 when `current` is wrong. Ends other sessions; audits `password_changed`. |

- [ ] **Step 1: Write failing tests** (router with in-memory DB and a seeded admin):
  - `login_sets_cookie_with_flags`: `Set-Cookie` contains `HttpOnly`, `SameSite=Strict`, `Path=/abc123/`, and `Secure` when the config uses TLS.
  - `me_requires_session`: 401 without the cookie, 200 `{"username":"admin"}` with it.
  - `wrong_password_401_then_429_after_five`: five bad logins give 401, the sixth gives 429 with the exact message.
  - `logout_invalidates_cookie`: `me` with the old cookie → 401.
  - `password_change_ends_other_sessions`: sessions A and B; change via A; `me` with B → 401, with A → 200.
  - `cross_origin_post_refused`: login with `Origin: https://evil.example` → 403.
  - `short_new_password_rejected`.
- [ ] **Step 2:** Run `cargo test --test http_auth`. Expected: FAIL.
- [ ] **Step 3: Implement.** The client IP comes from the connection's `ConnectInfo<SocketAddr>`. Don't trust `X-Forwarded-For` in M1.
- [ ] **Step 4:** Run `cargo test --test http_auth`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidecar): cookie sign-in with rate limiting`.

---

### Task 8: Status endpoint

**Files:**
- Create: `sidecar/src/http/status.rs`
- Test: `sidecar/tests/http_status.rs`

**Interfaces:**
- Consumes: `Session`, `Supervisor::status()`.
- Produces: `GET /<p>/api/v1/status` (session required), returning:

  ```json
  {"admin_version":"0.1.0","mode":"hub","shoes":{"state":"ready","pid":123,"restarts":0,"version":"shoes 0.3.6","last_error":null},"features":["controller-proxy"]}
  ```

  `features` is the capability list the panel gates on (spec 24 §3). M1 ships exactly `["controller-proxy"]`.

- [ ] **Step 1: Write failing tests:**
  - `status_requires_session`: 401 without a session.
  - `status_reports_supervisor_state`: with the fake shoes in `ready` mode, `shoes.state == "ready"`, `features == ["controller-proxy"]`, and `admin_version` equals `env!("CARGO_PKG_VERSION")`.
- [ ] **Step 2:** Run `cargo test --test http_status`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `cargo test --test http_status`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidecar): status endpoint with capabilities`.

---

### Task 9: Controller proxy (REST and WebSocket)

**Files:**
- Create: `sidecar/src/http/proxy.rs`
- Test: `sidecar/tests/http_proxy.rs` (with an in-test fake controller: an axum server on `127.0.0.1:0` that records request headers and serves `/version`, `/proxies/x`, and a WS `/traffic` sending two frames)

**Interfaces:**
- Consumes: `Session`, `AdminConfig { controller_addr, controller_secret }`.
- Produces:
  - `pub type HttpClient = hyper_util::client::legacy::Client<hyper_util::client::legacy::connect::HttpConnector, axum::body::Body>`, built once in `serve` and stored in `AppState.http`.
  - `ANY /<p>/api/v1/hosts/local/controller/{*path}` (session required). It forwards the method, path, query, `Content-Type` and body (capped at 64 KiB, matching shoes' own limit) to `http://<controller_addr>/<path>?<query>`.
  - It returns the controller's status, `Content-Type` and body unchanged, so shoes' `{message}` errors reach the panel as-is.
  - **Headers:** drops `Origin`, `Cookie`, `Authorization`, `Host` and hop-by-hop headers. Removes any `token` query parameter. Adds `Authorization: Bearer <controller_secret>`.
  - **Upgrades:** when the request is a WebSocket upgrade, it first dials `ws://<controller_addr>/<path>?<query>` with the Bearer header (a failed dial returns 502 before any upgrade), then accepts the browser socket and relays text, binary and close frames both ways until either side closes.
  - **Controller unreachable:** 502 `{"message":"shoes controller unreachable"}`.
  - **Streaming:** chunked NDJSON responses are streamed through, not buffered.

- [ ] **Step 1: Write failing tests:**
  - `proxies_get_with_bearer_and_no_origin`: browser request with `Origin: https://hub.example`, `Cookie` and `?token=leak`. The fake controller sees `authorization: Bearer <secret>`, no `origin`, no `cookie`, and no `token` in the query.
  - `passes_controller_errors_through`: the fake returns 400 `{"message":"Must be a Selector"}` for `PUT /proxies/x`; the browser gets the same status and body.
  - `put_body_forwarded`: `{"name":"b"}` arrives intact.
  - `requires_session`: 401 without a cookie, and the fake receives nothing.
  - `unreachable_controller_502`.
  - `websocket_frames_relayed`: a tokio-tungstenite client connects to `/abc123/api/v1/hosts/local/controller/traffic` with the session cookie and receives both fake frames in order.
- [ ] **Step 2:** Run `cargo test --test http_proxy`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use a hyper-util legacy client for REST and tokio-tungstenite `connect_async` with a custom request for WS.
- [ ] **Step 4:** Run `cargo test --test http_proxy`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidecar): proxy controller REST and streams`.

---

### Task 10: Frontend hub mode: mode detection, router base, endpoint

**Files:**
- Create: `frontend/src/lib/app-mode.ts`
- Modify: `frontend/src/lib/runtime-config.ts` (`mode?: 'hub' | 'direct'`), `frontend/src/lib/endpoint.ts`, `frontend/src/router/index.ts`
- Test: `frontend/src/lib/__tests__/app-mode.spec.ts`, `frontend/src/lib/__tests__/endpoint.spec.ts`

**Interfaces:**
- Produces:
  - `export type AppMode = 'hub' | 'direct'`.
  - `export function getAppMode(): AppMode`: `'hub'` iff `getRuntimeConfig().mode === 'hub'` and the build isn't mock mode.
  - `export function appBasePath(): string`: `new URL(document.baseURI).pathname` with a trailing `/`.
  - `export function hubApiBase(): string`: `${location.origin}${appBasePath()}api/v1`.
  - In hub mode, `resolveEndpoint(serverId?)` returns `{ base: hubApiBase() + '/hosts/local/controller', token: null }` without touching the server store. Direct mode is unchanged.
  - The router uses `createWebHistory(appBasePath())`.

- [ ] **Step 1: Write failing tests:**
  - `app-mode.spec.ts`:
    - `hub mode only when config says hub`;
    - `base path follows document.baseURI`: set `<base href="/abc123/">` in jsdom → `appBasePath() === '/abc123/'`, `hubApiBase() === 'http://localhost:3000/abc123/api/v1'` (jsdom origin as configured).
  - `endpoint.spec.ts`: `hub mode resolves to the controller proxy with no token`.
- [ ] **Step 2:** Run `cd frontend && npx vitest run src/lib/__tests__/app-mode.spec.ts src/lib/__tests__/endpoint.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `useStream`, `token: null` already means no `?token=`. The session cookie rides on the same-origin WebSocket automatically, so no stream code changes.
- [ ] **Step 4:** Run `npm test && npx vue-tsc --noEmit -p tsconfig.app.json`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(panel): hub mode endpoint and base path`.

---

### Task 11: Frontend sign-in, guards and session expiry

**Files:**
- Create: `frontend/src/stores/session.ts`, `frontend/src/views/LoginView.vue`
- Modify: `frontend/src/router/index.ts` (route `/login`, `meta.blank`; hub-mode guard), `frontend/src/composables/useApi.ts` (hub-mode 401 → login), `frontend/src/composables/useStream.ts` (hub-mode close → check session)
- Test: `frontend/src/stores/__tests__/session.spec.ts`, `frontend/src/router/__tests__/hub-guard.spec.ts`

**Interfaces:**
- Consumes: `getAppMode()`, `hubApiBase()`.
- Produces (`useSessionStore`):
  - state `username: string | null`, `checked: boolean`;
  - `refresh(): Promise<boolean>`: `GET /auth/me`; on 401 sets `username = null`;
  - `login(username, password): Promise<void>`: throws `ApiRequestError` carrying the server message, so a 429 message is shown verbatim;
  - `logout(): Promise<void>`;
  - `changePassword(current, next): Promise<void>`.
- **Hub-mode guard:**
  - `refresh()` once per page load, then trust the state.
  - Not signed in and route ≠ `login` → `{ name: 'login', query: { redirect: to.fullPath } }`.
  - Signed in and on `login` → `redirect` or `/`.
  - The vault, welcome and unlock checks are skipped entirely in hub mode.
- **Session expiry:**
  - In hub mode, a `useApi` 401 calls `useSessionStore().refresh()`. If that confirms the user is signed out, it pushes to `login` with the current path as `redirect`.
  - `useStream` in hub mode does the same check on a socket close before scheduling a reconnect. If signed out, it sets status `'error'` and stops.
- **LoginView** follows the auth-page look of `UnlockView` (`meta.blank`): username and password fields, a submit button, and the error shown in `.error-banner`. Touch targets are at least 44 px.

- [ ] **Step 1: Write failing tests** (fetch mocked with `vi.fn`):
  - `refresh sets username on 200 and clears on 401`.
  - `login surfaces the server message on 429` (`'Too many attempts, try again later'`).
  - `hub guard sends signed-out users to login with redirect`: navigating to `/settings` lands on `login` with `redirect: '/settings'`.
  - `hub guard never visits welcome or unlock`.
  - `api 401 in hub mode redirects to login`.
  - `stream close with expired session stops reconnecting`: after close plus `me` → 401, `status === 'error'` and no reconnect timer is set.
- [ ] **Step 2:** Run `npx vitest run src/stores src/router`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `npm test && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(panel): hub sign-in and session expiry handling`.

---

### Task 12: Frontend settings and sidebar in hub mode

**Files:**
- Create: `frontend/src/components/settings/SettingsAccount.vue`
- Modify: `frontend/src/views/SettingsView.vue`, `frontend/src/components/sidebar/SidebarNav.vue`, `frontend/src/views/DashboardView.vue` (controller label)
- Test: `frontend/src/components/settings/__tests__/SettingsAccount.spec.ts`

**Interfaces:**
- Consumes: `useSessionStore`, `getAppMode()`.
- **Behaviour:**
  - In hub mode, Settings shows Account (new), Appearance and About, and hides Servers and Auth (vault).
  - SettingsAccount shows the signed-in username and a change-password form: current, new and confirm, with a minimum of 12 characters checked client-side using the server's message text. It has a **Sign out** button.
  - In hub mode the sidebar's lock button becomes **Sign out**.
  - The Dashboard's InstanceCard "Controller" row shows `hub (local)`.
  - About shows `shoes-admin <admin_version>` from `/api/v1/status`.
- **Visual check:** 375 / 768 / 1280 px, both themes.

- [ ] **Step 1: Write failing tests:**
  - `shows username and signs out`;
  - `rejects mismatched confirmation before calling the API`;
  - `shows server error on wrong current password`.
- [ ] **Step 2:** Run `npx vitest run src/components/settings`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `npm test && npm run build`. Then run the sidecar locally:

  ```
  cargo run -- init --data-dir /tmp/sa --config-dir /tmp/sa/etc --listen 127.0.0.1:8443 --shoes-bin <shoes>
  cargo run -- serve --data-dir /tmp/sa
  ```

  Sign in at `http://127.0.0.1:8443/<p>/` and check that the dashboard streams live traffic through the proxy, at 375 and 1280 px.
- [ ] **Step 5: Commit** `feat(panel): account settings and sign out in hub mode`.

---

### Task 13: Docker image and Compose

**Files:**
- Create: `deploy/shoes-pins.env`, `deploy/Dockerfile`, `deploy/docker-compose.yml`, `deploy/docker-entrypoint-admin.sh`
- Modify: `.github/workflows/sidecar.yml` (image build job, pushed to `ghcr.io/<owner>/shoes-admin` on master and tags)

**Interfaces:**
- **Dockerfile stages:**
  1. `node:24-alpine`: `npm ci && npm run build` in `frontend/`.
  2. `rust:1.99.1-alpine`: build `shoes-admin` for `$TARGETARCH`-musl in release mode, with the stage 1 `dist` copied into `frontend/dist`.
  3. `alpine:3.22` downloader: read `shoes-pins.env`, download `https://github.com/cfal/shoes/releases/download/${SHOES_VERSION}/shoes-${ARCH}-unknown-linux-musl.tar.gz`, verify the pinned sha256 (fail the build on mismatch), extract.
  4. Runtime `alpine:3.22`, with `libcap` installed only to run `setcap cap_net_bind_service=+ep /usr/local/bin/shoes`, then removed. User `65532:65532`.
- **Paths and ports:** volumes `/var/lib/shoes-admin` and `/etc/shoes`; `EXPOSE 8443`.
- **Entrypoint script:** if `/var/lib/shoes-admin/shoes-admin.toml` is missing, run `shoes-admin init --config-dir /etc/shoes --shoes-bin /usr/local/bin/shoes`, which prints the credentials to the container log. Then `exec shoes-admin serve`.
- **Compose:** service `shoes-admin` with `network_mode: host`, `cap_add: [NET_BIND_SERVICE]`, `restart: unless-stopped`, named volumes for both directories, and `stop_grace_period: 15s`.

- [ ] **Step 1: Write the failing check.** Add a CI job step `deploy/test-image.sh` that:
  1. builds the image;
  2. runs it detached with `--network host`;
  3. waits up to 30 s for `Servers ready` and `Password:` in `docker logs`;
  4. `curl -sk https://127.0.0.1:8443/<p>/config.json` (path parsed from the log) and expects `{"mode":"hub"}`;
  5. asserts the process inside runs as uid 65532 (`docker exec … id -u`).
- [ ] **Step 2:** Run `deploy/test-image.sh` locally (`container` or Docker). Expected: FAIL (no Dockerfile).
- [ ] **Step 3: Implement** the Dockerfile, entrypoint and Compose file.
- [ ] **Step 4:** Run `deploy/test-image.sh`. Expected: PASS. Also run once with a corrupted sha256 in a copy of the pins file and confirm the build fails at the verify step.
- [ ] **Step 5: Commit** `feat(deploy): shoes-admin image and compose bundle`.

---

### Task 14: Bare install script and systemd unit

**Files:**
- Create: `deploy/install.sh`, `deploy/shoes-admin.service`, `deploy/test-install.sh`
- Modify: `.github/workflows/sidecar.yml` (run `shellcheck deploy/*.sh` and `deploy/test-install.sh` in a `debian:stable-slim` container)

**Interfaces:**
- **Usage:** `install.sh [--upgrade | --uninstall [--purge]] [--listen ADDR] [--no-systemd]`.
- **Environment overrides** (used by the test): `SHOES_TARBALL`, `SHOES_ADMIN_TARBALL` (local files instead of downloads), `PREFIX` (default `/`), `SHOES_ADMIN_VERSION` (default: the version baked into the script at release).
- **Steps:**
  1. Require root and Linux; detect `x86_64` or `aarch64` with `uname -m`, refusing anything else with `Unsupported architecture: <arch> (x86_64 and aarch64 only)`.
  2. Download, or take from the overrides, both tarballs. shoes is verified against the sha256 baked in from `shoes-pins.env`, and shoes-admin against a `.sha256` file published next to its release asset.
  3. Install to `$PREFIX/usr/local/bin/{shoes,shoes-admin}`.
  4. Create system user `shoes` with no login shell, plus `$PREFIX/var/lib/shoes-admin` (`0700`, owned by `shoes`) and `$PREFIX/etc/shoes` (`0750`).
  5. Unless `--upgrade`, run `shoes-admin init` as `shoes` and print its output.
  6. Install the unit to `$PREFIX/etc/systemd/system/shoes-admin.service` and, unless `--no-systemd`, run `systemctl daemon-reload && systemctl enable --now shoes-admin`.
- `--upgrade` replaces the binaries and restarts the service; data is kept.
- `--uninstall` stops and removes the service and binaries. `--purge` also removes data and config.
- **Unit file:** `User=shoes`, `AmbientCapabilities=CAP_NET_BIND_SERVICE`, `CapabilityBoundingSet=CAP_NET_BIND_SERVICE`, `NoNewPrivileges=true`, `ProtectSystem=strict`, `ReadWritePaths=/var/lib/shoes-admin /etc/shoes`, `ExecStart=/usr/local/bin/shoes-admin serve`, `Restart=on-failure`, `KillMode=mixed`, `TimeoutStopSec=15`.

- [ ] **Step 1: Write the failing test.** `deploy/test-install.sh` takes the musl shoes-admin tarball and the pinned shoes tarball from `SHOES_ADMIN_TARBALL` / `SHOES_TARBALL` (CI builds them). It runs `PREFIX=$tmp install.sh --no-systemd --listen 127.0.0.1:8443` and asserts:
  - both binaries are executable;
  - the data dir is mode `700` and owned by `shoes`;
  - the output contains `Password:`;
  - `$tmp/etc/shoes/main.yaml` exists;
  - the unit file contains `AmbientCapabilities=CAP_NET_BIND_SERVICE`.

  It then runs `--upgrade` and asserts the toml is unchanged, and finally `--uninstall --purge` and asserts nothing is left under `$tmp` except empty parents. It also asserts that a corrupted `SHOES_TARBALL` fails with `checksum mismatch`.
- [ ] **Step 2:** Run `deploy/test-install.sh` in `debian:stable-slim`. Expected: FAIL.
- [ ] **Step 3: Implement** `install.sh` (POSIX sh, `set -eu`, clean under shellcheck) and the unit.
- [ ] **Step 4:** Run `shellcheck deploy/*.sh && deploy/test-install.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(deploy): bare install script with systemd unit`.

---

### Task 15: Release artifacts and docs

**Files:**
- Modify: `.github/workflows/release.yml` (on a signed tag, also build `shoes-admin-<version>-{x86_64,aarch64}-unknown-linux-musl.tar.gz` with `.sha256` files via `cross`, attach them and `deploy/install.sh` to the release with the version and pins baked in, and push the image tag)
- Modify: `README.md` (an "Install with shoes-admin" section: Compose and `curl …/install.sh | sh`, first sign-in, the self-signed fingerprint note), `CLAUDE.md` (sidecar build/test commands, the `sidecar/` layout, hub vs direct mode), `CHANGELOG.md`, `ROADMAP.md` (25 under Already implemented after merge), `specs/25-sidecar-foundation.md` (status implemented, acceptance ticked)

- [ ] **Step 1:** Extend `release.yml`. Verify with `act` or a dry-run job on a test tag (`v0.0.0-test`) in a fork branch that the assets are named exactly as `install.sh` expects.
- [ ] **Step 2: Update the docs.** README commands must match `install.sh` flags and Compose service names exactly.
- [ ] **Step 3: Full verification:**
  - `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` in `sidecar/`;
  - `npm test && npm run build` in `frontend/`;
  - `deploy/test-image.sh`;
  - `deploy/test-install.sh`;
  - a manual end-to-end check in the image: sign in, live dashboard, password change, sign out, deep-link reload.
- [ ] **Step 4: Commit** `docs: shoes-admin install and hub mode`, then open the PR with `Closes #<issue from Task 1>`.

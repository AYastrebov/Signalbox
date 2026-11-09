# AGENTS.md: sidecar (shoes-admin)

The `shoes-admin` Rust crate (lib + bin). Repo-wide rules (commits, specs, releases, security) are in the [root AGENTS.md](../AGENTS.md). Design: [spec 24](../specs/24-deep-integration.md), milestone 1 in [spec 25](../specs/25-sidecar-foundation.md). shoes runtime facts this code relies on (CLI, reload behavior, output lines): [specs/research/shoes-runtime.md](../specs/research/shoes-runtime.md).

## Commands

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test                         # SHOES_BIN=/path/to/shoes also runs the real-shoes e2e test
cargo build --release              # embeds ../frontend/dist; run `npm run build` there first
```

The toolchain is pinned at Rust 1.99.1 (`rust-version`, edition 2024). CI builds the release binaries and images through `deploy/Dockerfile`'s `agent` stage (musl, native per arch, no QEMU).

## Layout

```
src/
├── main.rs          CLI (clap): init, serve, reset-password, version; global --data-dir
├── lib.rs           module list (the integration tests use the library)
├── config.rs        AdminConfig ↔ shoes-admin.toml
├── db.rs            SQLite: one connection behind a mutex, numbered migrations (migrations/*.sql, PRAGMA user_version); a database newer than `LATEST_VERSION` is refused before any write, and an existing one is snapshotted to `admin.db.pre-v<N>` (online backup API, 0600, newest three kept) before it's migrated
├── accounts.rs      argon2 passwords, sessions (SHA-256 token hashes), audit log, compare-and-swap writes
├── init.rs          first-run setup: config, admin account, TLS cert, main.yaml with the controller entry
├── panel_config/    the apply pipeline: render.rs (panel.shoes.yaml from custom text, item lines and ends), managed.rs (form-managed rows and their rendering, YAML→JSON; `entry_kind` in shoes 0.3.7's order, `global_settings` (or its old name `global_limits`) first and `rule_source_group` before `rule_group`; plain scalars resolved by serde_yaml 0.9's rules rather than saphyr's, repeated keys and odd anchor names refused), names.rs (names unique per kind, as in shoes; a managed row is called by its kind's noun and name, "the panel's DNS group `x`", from `managed.rs` `kind_noun`, the table revision messages use; rule groups and rule-set groups share one set of names; inline client names in group members, rule chains and pools, and a client group's `{name, chain}` members, claim controller names too; one global_settings (a `global_limits` counts as one) and one cache_file_path across all sources), adopt.rs (taking an item, with the comments above it, out of the custom text and appending one; refuses unless every other item reads back unchanged), store.rs (revisions, drift hash), impact.rs (reload or restart: fake IP pools, TUN routes, cache_file_path and global_settings' (or global_limits') rule_cache_dir need a restart, and so does any key of a managed TUN's compared spec while `auto_route` is on; compares values as shoes reads them, leading-zero strings included), pipeline.rs (the worker; `check` runs one `shoes check` at a time, callers taking turns, and cancels one only when its caller drops it; every SIGHUP or restart holds a `Supervisor::apply_window` guard until its confirm ends, a silent run's until its late answer is taken), check.rs (the `shoes check` runner and candidate files), confirm.rs (reading shoes' answer from supervisor events, late answers included), disk.rs (the cached disk hashes behind `status()`), files.rs (private writes, tolerant reads)
├── supervisor.rs    runs shoes as a child in the config dir (--no-reload main.yaml panel.shoes.yaml, as `shoes check` runs), parses its output, restarts with backoff; the version is `shoes -V` (one line); a reload answer (`Servers ready` from a running shoes, `Reload rejected; …`) outside every apply window is one shoes gave on its own (a remote rule source refreshed): logged, not an event, `last_error` untouched
├── generate.rs      keys and IDs: shoes' generators (fixed argv, 5 s cap, strict parsers, key-like text scrubbed from errors) plus WireGuard keypairs, Reality short ids and Reality and WireGuard public keys (derived from a private key) made in-process
├── acme_terms.rs    an ACME directory's terms URL for the Certificates form: the hub's one outbound HTTPS request (https only, no redirects, 64 KiB, 5 s, an https terms URL only, rustls + ring with webpki-roots)
├── error.rs         ApiError → JSON { message } responses
└── http/
    ├── mod.rs       AppState, router, serve (axum-server + rustls)
    ├── auth.rs      login/logout/me/password, session extractor, same-origin guard, login rate limiter
    ├── status.rs    GET /api/v1/status (session required, no-store): `admin_version`, `instance_id` (random per `serve` start, `AppState::instance_id`; not secret: with `admin_version` it lets an open tab tell a restart from an upgrade), shoes' state, `features`, `config`, `dirs`
    ├── config.rs    /api/v1/config*: the editor's routes over the pipeline, and reload (no revision, for files shoes reads that the hub does not write)
    ├── entries.rs   /api/v1/entries*: form-managed rows (every kind but the controller; an entry written with `global_limits`, the old name of `global_settings`, is a 422), check (an optional `enabled: false` with `id` checks the row turned off, for the Disable and Delete reviews' impact), Adopt (renames an adopted `global_limits` to `global_settings`, and says so in the revision message), Edit as YAML
    ├── generate.rs  /api/v1/generate/{kind}: the generators and acme-terms, no-store, nothing logged or audited
    ├── apply_response.rs  what both share: If-Match, bodies, secret scrubbing, ApplyResult → HTTP status
    ├── proxy.rs     /api/v1/hosts/local/controller/ and /* → the shoes controller (REST, 30 s to the response headers then streamed untimed, 504 past it; WebSocket: both sides pinged every 30 s, close 1008 when the session ends and 1011 when the controller side fails)
    └── ui.rs        embedded or ui_dir SPA under /<panel_path>/, <base href> rewrite (index.html too), no hidden files, /config.json; `assets/*` is immutable-cached and a missing one is a bare 404 (never index.html), which the panel's update banner relies on
tests/               integration tests per area; common/mod.rs holds the shared HTTP helpers
tests/fixtures/      fake-shoes.sh: a scriptable stand-in for shoes (mode in $1, or the name of the symlink it is run through);
                     presets/*.json: the panel's eight stage 1 presets, written by the frontend's presets.spec.ts
                     exits/, exits-refused/, stage4/ (with files/), stage4-refused/: the panel's stage 3 and 4 entries, written by exit-fixtures.spec.ts and stage4-fixtures.spec.ts
```

All HTTP routes live under the random `/<panel_path>/`. Anything outside it gets an empty 404, and an unknown `/<p>/api/*` path gets a JSON 404.

## Conventions

- **Errors:** use `anyhow` inside the crate and `ApiError` at the HTTP edge. Request handlers and the supervisor loop must not `unwrap()`, `expect()` or panic.
- **SQLite stays off the async threads:** go through `Db::call`, which runs the closure on the blocking pool behind the connection mutex. Never use the connection directly from async code, and hash passwords with `spawn_blocking` too.
- **Check-then-write is a single SQL statement** (`… WHERE password_hash = ?`), as in `create_session_if_unchanged` and `change_password_if_unchanged`. Don't read in one call and write in another.
- **The proxy dials the controller before upgrading the browser's WebSocket** (a failed dial is a 502). It forwards only allowlisted request headers, adds the Bearer secret and strips `token` from the query.
- **Supervisor output goes through `writeln!`, with errors ignored** (`println!` panics on EPIPE). New log line formats from shoes belong in `parse_line`, with a test.
- **The rust-embed folder is `../frontend/dist`, relative to Cargo.toml.** Never write `$CARGO_MANIFEST_DIR/...`: without the `interpolate-folder-path` feature it's taken literally and the binary silently embeds nothing. Release builds refuse to start without `index.html`.
- **Use rustls with the `ring` provider only.** Keep `default-features = false` on crates that would pull in aws-lc.
- **One pipeline worker owns `panel.shoes.yaml`.** Nothing else writes it (the file is rendered, never edited). The worker checks a candidate in the config dir, swaps with two renames, reloads and records a revision, and applies never run concurrently. New callers go through `Pipeline::apply`.
- **Timing in tests:** use `SupervisorTiming::scaled` and generous bounds (CI runners are slow). Never assert an exact elapsed time.
- **Shell around the sidecar** (`deploy/install.sh`, `deploy/*.sh`, `tools/*.sh`) is POSIX `sh` and must pass `shellcheck`.

## Testing notes

- HTTP tests build the router in-process with the helpers in `tests/common/mod.rs` (`ctx`, `login`, `get`/`post`). Reuse them rather than copying them. Per area: `entries.rs` (the entries routes), `config_managed.rs` (managed rows through the pipeline and the editor routes), `generate.rs` (the generators). The unit tests of `names.rs`, `adopt.rs`, `managed.rs` and `impact.rs` sit in the files.
- Supervisor tests drive `tests/fixtures/fake-shoes.sh` through modes (`ready`, `crash`, `readyinfo`, `badutf8`, `pwd` (prints its working directory), plus `check <main> <panel>`, which fails on a `# fake: check-fail <message>` or hangs on `# fake: check-hang`, and `reloadable <main> <panel>`, which answers SIGHUP by marker: `hup-retained`, `hup-slow-retained`, `hup-restored`, `hup-fatal`, `hup-slow-fatal`, `hup-silent`, `hup-late <seconds>` and `hup-late-rejected <seconds>` (answer `Servers ready` or a rejection that much later, from the background), otherwise `Servers ready`; independently, `reload-unprompted <seconds>` makes it reload on its own that long after starting and after each SIGHUP's answer, printing `Servers ready` and then `Reload rejected; current servers retained: fake unprompted`, as shoes 0.3.7 does on a remote rule refresh). Its `-V` prints `shoes 0.3.7` and `--version` three lines, as 0.3.7's do. Reload answers count only inside an apply window, so a supervisor test that SIGHUPs directly takes `sup.apply_window()` first. The generator modes are named after the shoes subcommand (`generate-reality-keypair`, `generate-reality-mldsa65-keypair`, `generate-shadowsocks-2022-password <cipher>`, `generate-vless-user-id`, `generate-vless-encryption`, which echoes its options into the strings), so the hub's direct calls reach them; `generate-hang`, `generate-garbage` and `generate-fail` are reached through a symlink named `shoes-<mode>` to the fake, whose name is its mode (see `tests/generate.rs`'s `script`; never write and exec a script in a test, which races with other threads' forks as ETXTBSY; and `ctx_gen` in `tests/common/mod.rs`, which runs the generators from another binary under a short timeout). Add a mode for new shoes behavior instead of depending on a real binary.
- `tests/acme_terms.rs` serves a directory over TLS on localhost with a self-signed root it hands to the hub (`AcmeFetch::with_roots`, `ctx_acme`). Its `--ignored` test reads the real Let's Encrypt staging directory and needs the network.
- `tests/e2e_config.rs` runs the pipeline against a real shoes when `SHOES_BIN` is set; it skips otherwise. It includes `presets_pass_shoes_check`, which renders every `tests/fixtures/presets/*.json` as a managed row (a throwaway certificate filled into the presets that come without one) and runs the pinned `shoes check` on it. Regenerate the fixtures with `UPDATE_PRESET_FIXTURES=1 npx vitest run src/forms/__tests__/presets.spec.ts` in `frontend/` after a preset changes; the test fails if the file count isn't eight. `exits_pass_shoes_check`/`exit_refusals_match_shoes` and `stage4_passes_shoes_check`/`stage4_refusals_match_shoes` do the same for `exits/`, `exits-refused/`, `stage4/` and `stage4-refused/` (written by `exit-fixtures.spec.ts` and `stage4-fixtures.spec.ts`); stage 4's run in a directory holding `stage4/files/` (rule-set files made by `make-files.mjs` there) and a throwaway `test.crt`/`test.key`, and a refusal with `hub` must also be reported by `name_clashes`. The e2e needs the pinned shoes (`SHOES_VERSION` in `deploy/shoes-pins.env`, v0.3.7), not whatever `shoes` is on the PATH: download the release asset `shoes-<arch>-unknown-linux-musl.tar.gz` from `https://github.com/cfal/shoes/releases/download/<SHOES_VERSION>/`, check it against the matching `SHOES_SHA256_<arch>_unknown_linux_musl` in the pins file (the `Fetch pinned shoes` step in `.github/workflows/sidecar.yml` does exactly this), unpack it and set `SHOES_BIN` to the `shoes` binary.
- `deploy/test-install.sh` covers `install.sh` end to end: install, upgrade, purge, refusing files it didn't install, marker migration, checksums, and shoes' licence files (`/usr/local/share/licenses/shoes`, including an upgrade from an install without them). Run it as root in a Debian container with `SHOES_TARBALL` and `SHOES_ADMIN_TARBALL` set.

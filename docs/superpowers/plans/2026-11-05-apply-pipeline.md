# Apply Pipeline and YAML Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The hub applies config changes through check → swap → SIGHUP → confirm → roll back, keeps revisions, and the panel edits a verbatim custom-entries block in a lazy CodeMirror editor with schema completion.

**Architecture:**
- **Sidecar:** a new `panel_config` module (render, impact, store, pipeline) owns `panel.shoes.yaml` through one worker task. It drives the existing `Supervisor`, which gains an event stream, `reload()` and `restart_now()`. New `/api/v1/config*` routes expose it.
- **Panel:** a `/config` view in hub mode with a lazily loaded editor chunk, a review dialog and history. `mock/hub.ts` lets `npm run dev` exercise all of it without a sidecar.

**Tech Stack:**
- Rust 1.99.1: axum 0.8, rusqlite, tokio, and `saphyr` 0.3 for YAML with positions.
- Vue 3.5 / TS with vue-i18n 11.
- Editor: CodeMirror 6 (`codemirror` 6.0.2, `@codemirror/lang-yaml` 6.1.3, `@codemirror/merge` 6.12.3, `@codemirror/lint` 6.9.7, `@codemirror/autocomplete` 6.20.4) and `codemirror-json-schema` 0.8.1 (`/yaml` export).
- Tests: `ajv` 8.20.0 and `yaml` 2.9.1, dev-only.

**Spec:** [`specs/26-apply-pipeline.md`](../../../specs/26-apply-pipeline.md), approved; tracking issue #57. Research: [`specs/research/shoes-runtime.md`](../../../specs/research/shoes-runtime.md), [`specs/research/shoes-config-model.md`](../../../specs/research/shoes-config-model.md).

## Global Constraints

**Repo and process**
- Branch `feat/26-apply-pipeline` off `master`. Commits are signed, conventional and authored as `ayastrebov@gmail.com` (see `AGENTS.md`). Never bypass signing.
- Every task leaves `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` (in `sidecar/`) and `npm run lint && npm test && npm run build` (in `frontend/`) green.
- The sidecar uses rustls with the `ring` provider only; add no crate that pulls in aws-lc. New Rust dependency: `saphyr = "0.3"` only. New panel runtime dependencies: the CodeMirror packages above; dev-only: `ajv`, `yaml`.
- Mock-first: views never import from `src/mock/`.

**Values pinned by the spec**
- Check timeout 15 s; confirmation timeout 30 s; batch window default 3000 ms (`apply_batch_window_ms` in `shoes-admin.toml`, `#[serde(default)]`); keep the latest 200 revisions and never delete the live one; request body cap 1 MiB; check debounce 800 ms in the panel.
- Rendered file text:
  - The header is the exact line `# Written by shoes-admin from its database. Do not edit: changes here are reported as drift.`
  - The custom marker is the exact line `# --- custom entries (YAML editor) ---`.
  - When there are no entries, the body is `[]`.
- The controller secret is shown as `••••••`.
- The `/status` feature flag is `config-apply`.
- Panel layout:
  - Editor read-only below 600 px; fully usable at 768 px.
  - The lazy chunk loads only on `/config`, and the main bundle grows by less than 5 KB gzip.
- Copy rules:
  - Every string in English and Russian, through vue-i18n; `npm run lint` fails on untranslated text.
  - State is never shown by color alone.
  - Follow `DESIGN.md` and `frontend/AGENTS.md`.

## Review Focus

These are failure modes the spec implies but doesn't name. Each has a test in the task that owns the code.

1. **Hub restarted mid-apply.** The hub dies between the swap and the confirmation, so a `pending` revision is left and the disk holds its file. On start, the revision becomes `unconfirmed` and live when the disk hash matches it, or `interrupted` when it doesn't. It is not reported as drift. Test in Task 6.
2. **Two tabs press Apply against the same live revision.** The first applies; the second gets 412, because `If-Match` is evaluated when its run starts, not when it was queued. Test in Task 5.
3. **Custom text with CRLF line endings, a leading BOM, or no trailing newline.** It renders to a file shoes parses. The editor text is stored unchanged, the BOM is stripped only in the rendered file, and a newline is always placed between parts. Test in Task 1.
4. **Alias bomb or huge YAML.** More than 64 aliases in the custom text is a 422 before `shoes check` runs; bodies over 1 MiB are 413. Tests in Task 1 and Task 7.
5. **A `shoes check` that hangs.** It's killed at 15 s, the outcome is `check_failed` with "shoes check timed out after 15 s", and the candidate temp file is gone. Test in Task 5.

---

## File Structure

```
sidecar/
  Cargo.toml                           + saphyr
  migrations/0002_config.sql           config_revisions, config_state
  src/lib.rs                           + pub mod panel_config
  src/config.rs                        + apply_batch_window_ms
  src/supervisor.rs                    + SupervisorEvent stream, reload(), restart_now()
  src/panel_config/mod.rs              shared types (Outcome, Problem, Impact, RevisionSummary, …)
  src/panel_config/render.rs           custom-text rules, render(), redact_main_yaml(), shoes error → Problem
  src/panel_config/impact.rs           reload vs restart, dropped listeners
  src/panel_config/store.rs            revision + state persistence, retention
  src/panel_config/pipeline.rs         worker: check, swap, reload, confirm, roll back, coalesce, startup reconcile
  src/http/config.rs                   /api/v1/config* routes
  src/http/mod.rs, status.rs           AppState.pipeline, route wiring, status fields
  src/main.rs                          start Pipeline in serve
  tests/fixtures/fake-shoes.sh         + check subcommand, + `reloadable` mode
  tests/supervisor.rs                  + events / reload / restart_now tests
  tests/pipeline.rs                    pipeline behaviour against fake-shoes
  tests/http_config.rs                 routes, status codes, redaction
  tests/e2e_config.rs                  real shoes (SHOES_BIN), skips otherwise
schema/
  shoes-config.v0.3.6.json             JSON Schema 2020-12
  fixtures/shoes-v0.3.6/*.yaml + LICENSE   shoes' examples at v0.3.6 (MIT)
deploy/Dockerfile                      agent stage: COPY schema/ schema/
.github/workflows/sidecar.yml          paths: + "schema/**"
frontend/
  package.json                         + codemirror deps, ajv/yaml dev deps
  vite.config.ts                       manualChunks codemirror; server.fs.allow ../schema
  scripts/check-bundle.mjs             entry gzip ≤ baseline + 5120 B; codemirror not statically imported
  bundle-baseline.json                 entry gzip size before this work
  src/types/hub.ts                     mirrors panel_config JSON shapes
  src/lib/hub-api.ts                   + hubFetch(), mock-hub aware
  src/lib/app-mode.ts                  + VITE_MOCK_HUB
  src/lib/config-draft.ts              localStorage drafts
  src/mock/hub.ts                      mock hub: auth, status, config routes
  src/stores/session.ts                + features (from /status)
  src/composables/useHubConfig.ts      config API client + state
  src/router/index.ts, components/sidebar/SidebarNav.vue   /config route + gated nav item
  src/views/ConfigView.vue
  src/components/config/               YamlEditor.vue (lazy), ProblemsPanel.vue, MainYamlPanel.vue,
                                       HistoryPanel.vue, ReviewDialog.vue, ConfigStatusStrip.vue, DriftBanner.vue
  src/i18n/locales/{en,ru}/config.json + nav.config
  src/schema/__tests__/schema.spec.ts  vendored examples validate against the schema
```

## Shared JSON shapes

These are serialized by serde (snake_case) and mirrored in `frontend/src/types/hub.ts`. Every task uses exactly these names.

```
Outcome         = "pending" | "applied" | "unconfirmed" | "check_failed" | "rejected"
                | "failed_restored" | "interrupted"            (stored)
ApplyOutcome    = Outcome | "unchanged"                        (responses only)
Problem         { source: "yaml"|"rules"|"shoes", line: u32|null, entry: u32|null, message: string }
Impact          { kind: "none"|"reload"|"restart", dropped: string[] }
RevisionSummary { id, created_at (unix s), actor, message, outcome: Outcome,
                  shoes_message: string|null, restored_from: id|null }
Revision        RevisionSummary + { custom_yaml, rendered_yaml }
ConfigView      { live: RevisionSummary|null, custom_yaml, rendered_yaml, main_yaml, drift: bool,
                  schema_version: "0.3.6" }            ETag: "\"<live id, or 0>\""
CheckResult     { ok: bool, problems: Problem[], impact: Impact|null }
ApplyResult     { outcome: ApplyOutcome, revision: RevisionSummary|null, problems: Problem[],
                  shoes_message: string|null }
ConfigStatus    { live_revision: id|null, outcome: Outcome|null, drift: bool }   (in /status as `config`)
```

---

### Task 1: Custom-text rules and rendering

**Files:**
- Modify: `sidecar/Cargo.toml` (add `saphyr = "0.3"`), `sidecar/src/lib.rs` (`pub mod panel_config;`)
- Create: `sidecar/src/panel_config/mod.rs`, `sidecar/src/panel_config/render.rs`
- Test: unit tests in `render.rs`

**Interfaces:**
- Produces (in `mod.rs`): the `Outcome`, `ApplyOutcome`, `Problem`, `ProblemSource`, `Impact`, `ImpactKind`, `RevisionSummary`, `Revision`, `ConfigStatus`, `CheckResult` and `ApplyResult` types (serde, as in Shared JSON shapes). `Outcome::as_str()` and `Outcome::parse(&str) -> Option<Outcome>` handle the DB column.
- Produces (in `render.rs`):
  - `pub struct CustomInfo { pub item_lines: Vec<u32> }`, the 1-indexed start line of each top-level item.
  - `pub fn validate_custom(text: &str) -> Result<CustomInfo, Vec<Problem>>`
  - `pub fn render(managed: &str, custom: &str) -> String`. `managed` is rendered YAML items; it's empty in M2.
  - `pub fn redact_main_yaml(text: &str) -> String`
  - `pub fn map_shoes_error(stderr: &str, candidate_path: &str, managed_items: u32, info: &CustomInfo) -> Problem`
  - `pub fn rendered_hash(text: &str) -> String`, as SHA-256 hex.

- [ ] **Step 1: Write the failing tests** in `render.rs`:
  - `empty_custom_renders_empty_list`: `render("", "")` equals `HEADER + "\n[]\n"`.
  - `custom_only_keeps_comments_verbatim`: `render("", "# hi\n- address: 127.0.0.1:1080 # inline\n  protocol: {type: socks}\n")` equals `HEADER + "\n" + MARKER + "\n" + that text`.
  - `managed_then_custom_order`: the managed text comes before `MARKER`.
  - `crlf_bom_no_trailing_newline`: `render("", "\u{feff}- address: a:1\r\n  protocol: {type: socks}")` has no BOM, ends with `"\n"`, and parses as a 1-item sequence with saphyr.
  - Six `validate_custom` cases:
    - `""` and `"# only a comment\n"` give `Ok` with 0 items;
    - `"[1, 2]"` gives `Err` with message `"Write entries as a block list, one '- ' item per entry, not [ … ]"` and `line == Some(1)`;
    - `"address: a:1\n"` gives `Err` "The top level must be a list of entries";
    - `"- clash_api_address: 127.0.0.1:9\n"` gives `Err` "The controller is defined in main.yaml; remove clash_api_address" at `line == Some(1)`;
    - `"  - address: a:1\n"` (indented) gives `Err` "Top-level entries must start at column 1";
    - a parse error gives `Err` with `source == Yaml` and saphyr's line.
  - `alias_bomb_refused`: text with 65 `*a` aliases gives `Err` "Too many YAML aliases (limit 64)".
  - `multi_document_refused`: `"- a: 1\n---\n- b: 2\n"` gives `Err` "Only one YAML document is allowed".
  - `item_lines`: `"- a: 1\n\n# c\n- b: 2\n"` gives `item_lines == [1, 4]`.
  - `redaction`: `redact_main_yaml("- clash_api_address: \"127.0.0.1:19090\"\n  secret: \"abc\"\n")` contains `secret: "••••••"` and not `abc`.
  - `map_error_into_custom`: stderr `"shoes: /etc/shoes/.panel.shoes.yaml.candidate-x: config[1]: unknown field `adress`"` with `managed_items = 0` and `item_lines [1, 4]` gives `Problem { source: Shoes, entry: Some(1), line: Some(4), message }`. The message has the candidate path replaced by `panel.shoes.yaml`.
  - `map_error_without_index`: gives `line: None, entry: None`.

- [ ] **Step 2: Run** `cargo test -p shoes-admin --lib panel_config::render`. Expected: compile errors (module missing).

- [ ] **Step 3: Implement.**
  - Validate with `saphyr::MarkedYamlOwned::load_from_str`. Take spans from `node.span.start.line()`; the "block, column 1" rule is the first non-comment, non-blank character being `-` at column 0.
  - Count aliases by scanning saphyr's event stream (`saphyr_parser`) or the loaded nodes.
  - `HEADER` and `MARKER` are `pub const`s with the exact text from Global Constraints.
  - `render` strips one leading BOM from `custom` only, and always ensures a `\n` before `MARKER` and at the end.
  - Redaction rewrites the value of any `secret:` key in mappings; a line-based regex over `^\s*secret:\s*.*$` is acceptable.

- [ ] **Step 4: Run the tests.** Expected: all pass. Also run `cargo clippy --all-targets -- -D warnings`.

- [ ] **Step 5: Commit** `feat(sidecar): render panel.shoes.yaml from a verbatim custom block`.

---

### Task 2: Reload impact and restart-only detection

**Files:**
- Create: `sidecar/src/panel_config/impact.rs`
- Test: unit tests in `impact.rs`

**Interfaces:**
- Consumes: `Impact`, `ImpactKind` (Task 1).
- Produces: `pub fn impact(old_rendered: &str, new_rendered: &str, main_yaml: &str) -> Impact`, where `kind` is `None` only when `rendered_hash(old) == rendered_hash(new)`. Also `pub const RESTART_KEYS: &[&str]`.

- [ ] **Step 1: Write the failing tests:**
  - `unchanged_is_none`.
  - `plain_change_is_reload_with_no_drops` (two socks listeners).
  - `quic_listener_dropped`: a server with `transport: quic` named `hy`, whether old or new, gives `dropped` containing `"hy"`.
  - `hysteria2_and_tuic_by_type`: `protocol.type` `hysteria2`, `hy2`, `tuic` or `tuicv5` without an explicit transport gives `dropped`.
  - `wireguard_dropped`: `protocol.type: wireguard`.
  - `tun_dropped`: an entry with `device_name: tun0` gives `dropped` `"tun0"`.
  - `label_fallback`: an entry without `name` is labelled by `address`, then `addresses[0]`, then `device_name`, then `"config[N]"`.
  - `fake_ip_range_change_is_restart`: `dns.fake_ip.ipv4_range` changes under a listener.
  - `fake_ip_state_file_change_is_restart`.
  - `managed_tun_route_change_is_restart`: `route_address` on a `device_name` entry.
  - `unrelated_dns_change_is_reload`: `bypass_domains`.
  - `main_yaml_listeners_counted`: listeners from `main_yaml` that match the QUIC/WG/TUN rules appear in `dropped` too.

- [ ] **Step 2: Run** `cargo test --lib panel_config::impact`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - `RESTART_KEYS` = `ipv4_range`, `ipv6_range`, `max_entries`, `state_file` (under any `fake_ip` mapping), plus `auto_route`, `auto_redirect`, `addresses`, `route_address`, `route_exclude_address`, `linux` (under entries with `device_name`/`device_fd`).
  - Collect `(entry index path, key) → value` for each file and compare. Moving an entry counts as a change, which errs toward restarting.
  - `dropped` is the sorted, de-duplicated union of old and new.

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(sidecar): reload impact and restart-only detection`.

---

### Task 3: Revision storage

**Files:**
- Create: `sidecar/migrations/0002_config.sql`, `sidecar/src/panel_config/store.rs`
- Modify: `sidecar/src/db.rs` (`MIGRATIONS` gains `(2, include_str!("../migrations/0002_config.sql"))`)
- Test: unit tests in `store.rs`

**Interfaces:**
- Consumes: `Db::call`, `Outcome`, `RevisionSummary`, `Revision` (Task 1).
- Produces (all `async`, on `&Db`):
  - `insert_revision(db, NewRevision { actor, message, custom_yaml, rendered_yaml, rendered_hash, outcome, shoes_message, restored_from }) -> anyhow::Result<i64>`
  - `set_outcome(db, id, outcome: Outcome, shoes_message: Option<String>) -> anyhow::Result<()>`
  - `live_revision(db) -> anyhow::Result<Option<Revision>>`. This is the newest whose outcome is `applied` or `unconfirmed`.
  - `get_revision(db, id) -> anyhow::Result<Option<Revision>>`
  - `list_revisions(db, before: Option<i64>, limit: u32) -> anyhow::Result<Vec<RevisionSummary>>`, capped at 100.
  - `pending_revisions(db) -> anyhow::Result<Vec<Revision>>`
  - `disk_hash(db) -> anyhow::Result<Option<String>>` and `set_disk_hash(db, &str)`
  - `prune(db, keep: u32 = 200)`

- [ ] **Step 1: Write the failing tests:**
  - `migration_creates_tables`: `schema_version == 2`.
  - `live_is_latest_applied_or_unconfirmed`: insert applied 1, rejected 2, unconfirmed 3 and check_failed 4; live is 3.
  - `list_newest_first_with_before_cursor`.
  - `prune_keeps_200_and_live`: insert 205 rows with the live one at id 1. After pruning, 200 rows remain and id 1 is still there.
  - `disk_hash_roundtrip`.
  - `custom_yaml_bytes_preserved`: a text with CRLF, a BOM and comments comes back identical.

- [ ] **Step 2: Run** `cargo test --lib panel_config::store`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - The tables, from the spec: `config_revisions(id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, actor TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', custom_yaml TEXT NOT NULL, rendered_yaml TEXT NOT NULL, rendered_hash TEXT NOT NULL, outcome TEXT NOT NULL, shoes_message TEXT, restored_from INTEGER)` and `config_state(id INTEGER PRIMARY KEY CHECK (id = 1), disk_hash TEXT)`.
  - The live revision is derived by query, not stored. (The spec's `live_revision_id` column is dropped as redundant; update the spec's Storage section in this task.)

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(sidecar): config revision storage (migration 0002)`.

---

### Task 4: Supervisor events, reload and restart-now; fake shoes

**Files:**
- Modify: `sidecar/src/supervisor.rs`, `sidecar/tests/fixtures/fake-shoes.sh`
- Test: `sidecar/tests/supervisor.rs`

**Interfaces:**
- Produces:
  - `pub enum SupervisorEvent { Output(OutputEvent), Exited { code: Option<i32> } }`. `Clone`, broadcast with capacity 64; `OutputEvent::Other` is not broadcast.
  - `impl Supervisor { pub fn subscribe(&self) -> broadcast::Receiver<SupervisorEvent>; pub fn reload(&self) -> anyhow::Result<()>; pub fn restart_now(&self); }`
    - `reload` sends SIGHUP to the current child's pid, and errs with "shoes is not running" when there's none.
    - `restart_now` SIGTERMs a running child, or wakes a pending backoff sleep, so the next spawn starts at once without counting as a failed restart.
- Fake shoes contract (used by Tasks 5, 7 and 12):
  - `fake-shoes.sh check <main> <panel>`: if the panel file contains a line `# fake: check-fail <msg>`, print `shoes: <panel path>: config[0]: <msg>` to stderr and exit 1. If it contains `# fake: check-hang`, sleep 100000. Otherwise print `Starting dry run.` and `Configuration valid` and exit 0.
  - `fake-shoes.sh reloadable <main> <panel>`:
    - At start, if the panel file contains `# fake: start-crash`, exit 1 with `shoes: fake start failure`; otherwise print `Servers ready`.
    - It traps HUP and increments a counter in `<panel>.hups`.
    - On HUP it reads the panel file's marker and prints accordingly:

      | Marker | Output |
      |---|---|
      | none | `Servers ready` |
      | `# fake: hup-retained` | `Reload rejected; current servers retained: fake` |
      | `# fake: hup-restored` | `Reload rejected; previous servers restored: fake` |
      | `# fake: hup-fatal` | `shoes: Reload activation failed: fake; rollback failed: fake; shutdown: ()`, then exit 1 |
      | `# fake: hup-silent` | nothing |

    - It must stay one process that keeps handling HUP, so use a `while :; do sleep 1 & wait $!; done` loop, not `exec sleep`.

- [ ] **Step 1: Write the failing tests** in `tests/supervisor.rs`, using `SupervisorTiming::scaled(50 ms)` and the fake with args `["reloadable", main, panel]` in a tempdir:
  - `reload_emits_ready`: subscribe, `reload()`, and receive `Output(Ready)` within 5 s; `<panel>.hups` reads `1`.
  - `reload_retained_event`: with the marker, receive `Output(RejectedRetained("fake"))`.
  - `fatal_reload_emits_exit`: receive `Output(ActivationFailed(_))`, then `Exited { code: Some(1) }`.
  - `reload_when_not_running_errs`.
  - `restart_now_skips_backoff`: crash-loop with the `start-crash` marker. Remove the marker, call `restart_now()`, and see `Output(Ready)` well before the backoff, at less than 3 units after the call.
  - `restart_now_restarts_running_child`: the pid changes and `Ready` arrives.

- [ ] **Step 2: Run** `cargo test --test supervisor`. Expected: FAIL (no `subscribe`).

- [ ] **Step 3: Implement.**
  - Add a `broadcast::Sender<SupervisorEvent>` and a `tokio::sync::Notify` named `kick` to `Shared`.
  - `handle_line_to` sends the non-`Other` events; `run_loop` sends `Exited` after each run.
  - The backoff `select!` also waits on `kick.notified()`. `restart_now` sets a `skip_backoff` flag (an `AtomicBool`) read by the delay computation, which leaves `restarts` unchanged.
  - Existing status behaviour is unchanged; the existing tests must still pass.

- [ ] **Step 4: Run** `cargo test --test supervisor`. Expected: all pass, the 5 existing tests included.

- [ ] **Step 5: Commit** `feat(sidecar): supervisor event stream, SIGHUP reload and restart-now`.

---

### Task 5: The apply pipeline worker

**Files:**
- Create: `sidecar/src/panel_config/pipeline.rs`
- Test: `sidecar/tests/pipeline.rs`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces:
  ```rust
  pub struct PipelineDeps { pub db: Db, pub supervisor: Supervisor, pub shoes_bin: PathBuf, pub config_dir: PathBuf }
  pub struct PipelineTiming { pub check_timeout: Duration, pub confirm_timeout: Duration, pub batch_window: Duration }
  impl PipelineTiming { pub fn production(batch_window: Duration) -> Self /* 15 s, 30 s */ }
  pub enum Urgency { Now, Batched }
  pub struct ApplyRequest { pub custom_yaml: String, pub message: String, pub actor: String,
                            pub expected_live: Option<i64>, pub urgency: Urgency, pub restored_from: Option<i64> }
  pub enum ApplyError { Stale { live: Option<i64> }, Invalid(Vec<Problem>), Drift, Internal(anyhow::Error) }
  #[derive(Clone)] pub struct Pipeline { /* Arc inner + mpsc to worker */ }
  impl Pipeline {
      pub async fn start(deps: PipelineDeps, timing: PipelineTiming) -> anyhow::Result<Pipeline>; // runs Task 6 reconcile first
      pub async fn check(&self, custom_yaml: &str) -> anyhow::Result<CheckResult>;
      pub async fn apply(&self, req: ApplyRequest) -> Result<ApplyResult, ApplyError>;
      pub async fn view(&self) -> anyhow::Result<ConfigView>;   // ConfigView struct lives in mod.rs
      pub fn status(&self) -> ConfigStatus;
  }
  ```
- Files: `panel.shoes.yaml`, `panel.shoes.yaml.prev` and `.panel.shoes.yaml.candidate-<8 random hex>`, all in `config_dir`. `main.yaml` is read from `config_dir`.

- [ ] **Step 1: Write the failing tests** in `tests/pipeline.rs`. A helper builds a tempdir with `main.yaml` (`- clash_api_address: "127.0.0.1:1"\n  secret: "s"\n`), `panel.shoes.yaml` (`[]`), a `Db::open_in_memory`, the fake supervisor in `reloadable` mode, and `PipelineTiming { check_timeout: 2 s, confirm_timeout: 2 s, batch_window: 300 ms }`. Every test asserts both the `ApplyResult` and the file on disk.
  - `applied_on_servers_ready`: outcome `Applied`; the disk equals `render("", custom)`; `.prev` exists; `.hups` is 1; the revision is live.
  - `unchanged_does_not_reload`: apply the same text twice; the second gives `Unchanged`, no new revision, and `.hups` stays 1.
  - `check_failed_leaves_disk`: with marker `check-fail bad key`, the outcome is `CheckFailed`, the problem message contains `bad key`, the disk is unchanged, no candidate file is left, and `.hups` is 0.
  - `check_timeout` (Review Focus 5): with marker `check-hang`, the outcome is `CheckFailed` with "shoes check timed out after 2 s" (the message uses the configured timeout), no candidate file is left, and the check child is gone.
  - `rejected_retained_restores_prev` and `rejected_restored_restores_prev`: the outcome is `Rejected`, the disk equals the previous file, and the live revision is unchanged.
  - `fatal_reload_restores_and_restarts`: the outcome is `FailedRestored`, the disk equals the previous file, shoes is `Ready` again, and the shoes message mentions the restart result.
  - `silent_is_unconfirmed`: the outcome is `Unconfirmed`, the disk is the new file, and the revision is live.
  - `recovers_when_shoes_is_down`: start with `start-crash` in the live file so shoes crash-loops, then apply a good text. The outcome is `Applied`, reached through `restart_now`.
  - `invalid_custom_is_422_before_check`: `"[1]"` gives `ApplyError::Invalid`.
  - `stale_if_match_at_run_time` (Review Focus 2): two concurrent `apply(Now)` calls with `expected_live = current`. One is `Applied`, the other is `Stale { live: Some(new id) }`.
  - `batched_requests_coalesce`: 10 `apply(Batched)` calls spawned within 100 ms with different texts give one run, `.hups == 1`, the disk holds the last text, and all 10 get the same revision id.
  - `restart_only_change_restarts`: a fake-ip `ipv4_range` change goes through `restart_now` (the pid changes, `.hups` doesn't).
  - `check_reports_impact`: `check()` with a hysteria2 entry gives `ok: true`, `impact.kind == Reload`, and `dropped` contains its name.

- [ ] **Step 2: Run** `cargo test --test pipeline`. Expected: FAIL.

- [ ] **Step 3: Implement the worker.**
  - A single `tokio::spawn`ed loop receives `(ApplyRequest, oneshot::Sender<…>)` over an `mpsc`. `Now` requests run in arrival order. `Batched` requests are held until `batch_window` passes with no new `Batched` request, then run once with the latest text, and every waiter gets the result.
  - Per run:
    1. Check for drift.
    2. Check `expected_live` against `store::live_revision`, here and not earlier.
    3. Run `validate_custom`.
    4. Render; on a matching hash, return `Unchanged`.
    5. Insert the revision as `Pending`.
    6. Write the candidate and run `shoes check` (`tokio::process::Command`, `kill_on_drop`, timeout).
    7. Swap with renames.
    8. Subscribe, *then* trigger (`reload`, or `restart_now` when shoes isn't `Ready` or `impact.kind == Restart`).
    9. Await events per the spec's outcome table until the confirmation timeout.
    10. Restore `.prev` by rename when the table says so.
    11. Set the outcome and `set_disk_hash` for whatever file remains, then `prune`.
  - `check()` runs steps 3 and 6 only, outside the worker; there's one semaphore permit, and a newer call aborts the older.

- [ ] **Step 4: Run** `cargo test --test pipeline` twice to catch flakiness. Expected: all pass.

- [ ] **Step 5: Commit** `feat(sidecar): apply pipeline with check, swap, SIGHUP, confirm and rollback`.

---

### Task 6: Startup reconcile, import and drift; wiring into `serve`

**Files:**
- Modify: `sidecar/src/panel_config/pipeline.rs`, `sidecar/src/config.rs`, `sidecar/src/main.rs`, `sidecar/src/http/mod.rs` (`AppState.pipeline: Pipeline`), `sidecar/tests/common/mod.rs` (build a `Pipeline` in `ctx_opts`)
- Test: `sidecar/tests/pipeline.rs`

**Interfaces:**
- Produces:
  - `pub enum DriftResolution { Import, Overwrite }`
  - `impl Pipeline { pub async fn resolve_drift(&self, how: DriftResolution, actor: &str) -> Result<ApplyResult, ApplyError>; }`
  - `AdminConfig.apply_batch_window_ms: u64` (serde default 3000).
- Reconcile, inside `Pipeline::start`, before the worker accepts requests:
  1. For each `pending` revision: if its hash equals the disk hash, set it to `unconfirmed`; otherwise set it to `interrupted`.
  2. If there are no revisions and the trimmed disk file isn't empty or `[]`, insert revision 1 with message `Imported from disk`, custom text equal to the file, rendered text equal to the file, and outcome `applied`.
  3. If `disk_hash` is unset, set it from the disk.
  4. Drift is `hash(disk) != disk_hash`, re-evaluated before every run and by `status()`.

- [ ] **Step 1: Write the failing tests:**
  - `fresh_install_no_revision_no_drift`: the file is `[]`, so there's no revision and no drift.
  - `hand_edited_file_imported`: the file holds a socks listener with a comment; revision 1 is `Imported from disk` with byte-identical text, and there's no drift.
  - `edit_on_disk_is_drift_and_blocks_apply`: after a successful apply, append to the file. `status().drift` is true and `apply` gives `ApplyError::Drift`.
  - `resolve_drift_import`: a new revision with the disk text, no drift, no reload, `.hups` unchanged.
  - `resolve_drift_overwrite`: the live revision's rendered text is re-applied and the outcome is `Applied`.
  - `pending_matching_disk_becomes_unconfirmed` (Review Focus 1): seed a `pending` revision whose hash equals the disk; after `start`, it's `unconfirmed`, it's live, and there's no drift.
  - `pending_not_matching_becomes_interrupted`.
  - `config_batch_window_default`: a toml without the key loads 3000.

- [ ] **Step 2: Run** `cargo test --test pipeline`. Expected: the new tests fail.

- [ ] **Step 3: Implement** as specified.
  - In `main.rs` `serve`, start the pipeline after the supervisor with `PipelineTiming::production(Duration::from_millis(config.apply_batch_window_ms))`, and put it in `AppState`.
  - Imported revisions keep the file as their custom text, so the first apply after import wraps it with `HEADER` and `MARKER`. That's expected, and the pipeline test asserts it.

- [ ] **Step 4: Run** `cargo test`. Expected: all pass, including the existing HTTP tests with the new `ctx_opts`.

- [ ] **Step 5: Commit** `feat(sidecar): import hand edits, report drift, reconcile interrupted applies`.

---

### Task 7: Hub config routes and status

**Files:**
- Create: `sidecar/src/http/config.rs`
- Modify: `sidecar/src/http/mod.rs` (nest the routes; 1 MiB `DefaultBodyLimit` on them), `sidecar/src/http/status.rs` (`FEATURES = ["controller-proxy", "config-apply"]`, `config: ConfigStatus`), `sidecar/src/error.rs` (`ApiError::Conflict(Value)`, `PreconditionFailed(Value)`, `Unprocessable(Value)`, `Locked(String)` and `PayloadTooLarge` as JSON bodies)
- Test: `sidecar/tests/http_config.rs`

**Interfaces:**
- Consumes: `Pipeline` (Tasks 5–6), `Session`, `accounts::audit`.
- Routes (under `/api/v1`; status codes from the spec's table):

  | Route | Handler behaviour |
  |---|---|
  | `GET /config` | `ConfigView` (main.yaml redacted); `ETag` |
  | `POST /config/check` `{custom_yaml}` | `CheckResult`; 422 when `validate_custom` fails, with `{problems}` |
  | `PUT /config` `{custom_yaml, message?}` | `If-Match` is required (428 `{message:"If-Match required"}` without it). 200 applied/unchanged, 202 unconfirmed, 409 not live, 412 `{message, live}`, 422 `{problems}`, 423 drift |
  | `GET /config/revisions?before&limit` | `RevisionSummary[]` |
  | `GET /config/revisions/{id}` | `Revision`, or 404 JSON |
  | `POST /config/revisions/{id}/restore` | `If-Match`; same responses as `PUT` |
  | `POST /config/drift/import` · `POST /config/drift/overwrite` | `ApplyResult`; 409 `{message:"No drift"}` when there's no drift |
  | `GET /config/schema` | the embedded `schema/shoes-config.v0.3.6.json` (`Cache-Control: no-cache`), served from `include_str!` in Task 8; this task serves a `{}` placeholder from the same constant |

  - Audit actions: `config_applied`, `config_unconfirmed`, `config_rejected`, `config_check_failed`, `config_failed_restored`, `config_restored`, `config_drift_import`, `config_drift_overwrite`; detail `rev=<id>`.

- [ ] **Step 1: Write the failing tests** (`tests/http_config.rs`, using `common::ctx`, which now builds the pipeline on the fake shoes):
  - `config_requires_session`: 401.
  - `get_config_redacts_secret`: the body has no `SECRET` and contains `••••••`; the ETag is `"0"` on a fresh install.
  - `put_without_if_match_is_428`.
  - `put_applies_and_sets_etag`: 200 with `outcome == "applied"`; then `GET` has an `ETag` equal to the new id.
  - `put_stale_is_412_with_live`.
  - `put_invalid_is_422_with_problem_line`.
  - `put_check_failed_is_409_with_message`.
  - `put_silent_is_202`.
  - `drift_is_423`.
  - `cross_origin_put_refused`: an `Origin` header for another host is refused by the existing guard.
  - `body_over_1mib_is_413` (Review Focus 4).
  - `restore_creates_new_revision_with_restored_from`.
  - `status_has_config_and_feature`.
  - `audit_row_written_on_apply`.

- [ ] **Step 2: Run** `cargo test --test http_config`. Expected: FAIL.

- [ ] **Step 3: Implement the handlers** as thin adapters over `Pipeline`. Parse `If-Match` as a quoted integer; `"0"` means "no live revision" (`expected_live: None`). Actor is the session username.

- [ ] **Step 4: Run** `cargo test`. Expected: all pass.

- [ ] **Step 5: Commit** `feat(sidecar): /api/v1/config routes, status and audit`.

---

### Task 8: The config schema and its contract test

**Files:**
- Create: `schema/shoes-config.v0.3.6.json`, `schema/fixtures/shoes-v0.3.6/*.yaml` (every `examples/*.yaml` from shoes tag `v0.3.6`), `schema/fixtures/shoes-v0.3.6/LICENSE` (shoes' MIT license), `schema/README.md` (where it came from and how to bump it), `frontend/src/schema/__tests__/schema.spec.ts`
- Modify: `sidecar/src/http/config.rs` (`include_str!("../../../schema/shoes-config.v0.3.6.json")`), `deploy/Dockerfile` (agent stage: `COPY schema/ schema/` before the build), `.github/workflows/sidecar.yml` (push and PR `paths` gain `"schema/**"`), `frontend/package.json` (dev: `ajv@8.20.0`, `yaml@2.9.1`), `AGENTS.md` (Conventions: "When `SHOES_VERSION` in `deploy/shoes-pins.env` changes, update `schema/` (schema and fixtures) in the same PR.")

**Interfaces:**
- Produces: a JSON Schema 2020-12 document whose root is `{"type":"array","items":{"$ref":"#/$defs/entry"}}`.
  - `entry` is a `oneOf` over the entry kinds in `specs/research/shoes-config-model.md` §1: global_settings, clash_api, cache_file, certificate_source, pem, client_group, rule_source_group, rule_group, dns_group, tun, and server. Each is discriminated by its required key in shoes' order.
  - Server and client protocol `type` enums include their aliases, and each field has a `description` (used for hover).
  - `"x-shoes-version": "0.3.6"` sits at the root.

- [ ] **Step 1: Write the failing test** `schema.spec.ts`:
  - Glob `../../../../schema/fixtures/shoes-v0.3.6/*.yaml` with `fs`, parse each with `yaml`, and validate with `new Ajv2020({ strict: false, allErrors: true })`.
  - `it.each(file)('%s validates', …)` expects `errors` to be `null`, and reports the errors on failure.
  - Also check that the fixture count is at least 59 and that the schema's `x-shoes-version` equals the version in `deploy/shoes-pins.env` without its `v`.

- [ ] **Step 2: Run** `npx vitest run src/schema`. Expected: FAIL (no schema).

- [ ] **Step 3: Write the schema** from shoes' `src/config/` at tag `v0.3.6` (check out `~/VibeCode/shoes` at that tag) and the research docs. Loosen (`additionalProperties: true` with a `description` saying so) only where shoes accepts arbitrary maps.

- [ ] **Step 4: Run** `npx vitest run src/schema` until every fixture validates. Then run `cargo test` (the include compiles) and `docker build -f deploy/Dockerfile --target agent .`, or `container build` locally.

- [ ] **Step 5: Commit** `feat: JSON Schema for shoes 0.3.6 config, tested against shoes' examples`.

---

### Task 9: Panel plumbing: mock hub, types, client, route and nav

**Files:**
- Create: `frontend/src/types/hub.ts`, `frontend/src/mock/hub.ts`, `frontend/src/mock/__tests__/hub.spec.ts`, `frontend/src/composables/useHubConfig.ts`, `frontend/src/composables/__tests__/useHubConfig.spec.ts`, `frontend/src/lib/config-draft.ts` (+ spec), `frontend/src/i18n/locales/{en,ru}/config.json`, `frontend/src/views/ConfigView.vue` (shell with loading/error states only)
- Modify: `frontend/src/lib/app-mode.ts`, `frontend/src/lib/hub-api.ts`, `frontend/src/stores/session.ts`, `frontend/src/router/index.ts`, `frontend/src/components/sidebar/SidebarNav.vue`, `frontend/src/i18n/locales/{en,ru}/nav.json`, `frontend/src/i18n/locales/{en,ru}/index.ts`, `frontend/.env` (comment documenting `VITE_MOCK_HUB`), `frontend/vite.config.ts` (`server.fs.allow` includes `../schema`)

**Interfaces:**
- Produces:
  - `types/hub.ts`: TS mirrors of every shape in Shared JSON shapes, with the same names.
  - `lib/app-mode.ts`: `getAppMode()` returns `'hub'` when `VITE_MOCK === 'true' && VITE_MOCK_HUB === 'true'`.
  - `lib/hub-api.ts`: `export function hubFetch(path: string, init?: RequestInit): Promise<Response>`. In mock-hub mode it calls `mockHubFetch`; otherwise it calls `fetch(hubApiBase() + path, init)`. `fetchHubStatus` and `stores/session.ts` switch to it.
  - `mock/hub.ts`: `export function mockHubFetch(path: string, init?: RequestInit): Promise<Response>`.
    - It serves `/auth/login|logout|me` (user `admin`, password `admin`), `/status` (features include `config-apply`) and every config route, with the spec's statuses.
    - It keeps revisions in memory.
    - It recognises three mistakes:
      - a duplicate `name:` value gives a 409 `check_failed` "duplicate name '<n>'" on that item's line;
      - `type: sock` gives a 409 "unknown protocol type 'sock'";
      - a line `# mock: reject` gives a 409 `rejected` "Reload rejected; current servers retained: mock".
    - `# mock: silent` gives a 202 `unconfirmed`, and `# mock: drift` puts drift into the next `GET`.
    - It imports the real schema JSON for `/config/schema`.
  - `stores/session.ts`: adds `features: string[]`, loaded from `/status` after `refresh()` and `login()` succeed.
  - `useHubConfig.ts`:
    ```ts
    export interface ApplyResponse { status: 200 | 202 | 409 | 412 | 422 | 423; result?: ApplyResult; problems?: Problem[]; live?: number | null; message?: string }
    export function useHubConfig(): {
      view: Ref<ConfigView | null>; etag: Ref<string | null>; loading: Ref<boolean>; error: Ref<string | null>
      load(): Promise<void>
      check(customYaml: string): Promise<CheckResult>            // aborts the previous in-flight check
      apply(customYaml: string, message?: string): Promise<ApplyResponse>
      revisions(before?: number): Promise<RevisionSummary[]>
      revision(id: number): Promise<Revision>
      restore(id: number): Promise<ApplyResponse>
      resolveDrift(how: 'import' | 'overwrite'): Promise<ApplyResponse>
      schema(): Promise<object>                                   // cached
    }
    ```
    Mutations reload `view` after any 200, 202 or 409.
  - `lib/config-draft.ts`: `loadDraft(liveId: number | null): string | null`, `saveDraft(liveId, text)` and `clearDraft(liveId)`. The key is `panel.configDraft.v1:<appBasePath()>:<liveId ?? 0>`, and every access is wrapped in try/catch.
  - Route: `{ path: '/config', name: 'config', component: () => import('../views/ConfigView.vue') }`.
    - The nav item is `{ to: { name: 'config' }, label: 'nav.config', icon: 'config', match: ['config'], feature: 'config-apply' }`, placed before Settings.
    - Items with `feature` render only when `getAppMode() === 'hub'` and `session.features` includes it. The router guard redirects `/config` to `/` when the feature is missing.

- [ ] **Step 1: Write the failing tests:**
  - `mock/__tests__/hub.spec.ts` pins each status in the spec's PUT table, the ETag round trip, redaction (`••••••`) and the three mistakes with their lines.
  - `useHubConfig.spec.ts` covers abort-on-newer-check, 412 handling returning `live`, and the reload after apply.
  - `config-draft.spec.ts` covers key scoping per live id, and that a throwing `localStorage` is swallowed.
  - The existing `hub-guard.spec.ts` gains: the `/config` redirect without the feature, and the nav item hidden in direct mode.

- [ ] **Step 2: Run** `npx vitest run src/mock src/composables src/lib src/router`. Expected: the new tests fail.

- [ ] **Step 3: Implement** to the interfaces above. Add i18n keys for the view shell (`config.title`, `config.loading`, `config.loadError`) and `nav.config` ("Config" / "Конфигурация").

- [ ] **Step 4: Run** `npm run lint && npm test && npm run build`. Expected: green. Also run `VITE_MOCK_HUB=true npm run dev`: sign in as admin/admin, and the Config nav item appears.

- [ ] **Step 5: Commit** `feat(panel): hub config client, mock hub and the /config route`.

---

### Task 10: The editor

**Files:**
- Create: `frontend/src/components/config/YamlEditor.vue`, `ProblemsPanel.vue`, `MainYamlPanel.vue`, `ConfigStatusStrip.vue`, `frontend/scripts/check-bundle.mjs`, `frontend/bundle-baseline.json`, view tests under `frontend/src/components/config/__tests__/`
- Modify: `frontend/src/views/ConfigView.vue`, `frontend/package.json` (deps `codemirror@6.0.2`, `@codemirror/lang-yaml@6.1.3`, `@codemirror/merge@6.12.3`, `@codemirror/lint@6.9.7`, `@codemirror/autocomplete@6.20.4`, `codemirror-json-schema@0.8.1`; script `"check:bundle": "node scripts/check-bundle.mjs"`), `frontend/vite.config.ts` (`build.manifest: true`; `manualChunks` puts `codemirror`, `@codemirror/*`, `@lezer/*` and `codemirror-json-schema` in a `codemirror` chunk), `.github/workflows/docker-build.yml` (run `npm run check:bundle` after build), `frontend/src/i18n/locales/{en,ru}/config.json`

**Interfaces:**
- Consumes: `useHubConfig`, `config-draft`, and the types from Task 9.
- Produces:
  - `YamlEditor.vue`:
    - Props: `{ modelValue: string; readonly: boolean; problems: Problem[]; schema: object | null; names: string[] }`.
    - Emits: `update:modelValue` and `ready`.
    - Exposes `focusLine(line: number)`.
    - `ConfigView` loads it with `defineAsyncComponent(() => import(...))`, so it's the only importer of CodeMirror.
  - `ConfigView.vue` owns the custom text, the 800 ms debounced `check()`, the draft save (on change, debounced 1 s) and restore banner, and the tabs: Problems, main.yaml and History (an empty slot until Task 11).
    - Below 600 px: `readonly` is true, with the note `config.phoneReadOnly`.
- Bundle check:
  - Record `bundle-baseline.json` `{ "entryGzipBytes": N }` from `master` before adding the CodeMirror deps (Step 1).
  - `check-bundle.mjs` reads `dist/.vite/manifest.json` and fails when the entry chunk's gzip size is more than `N + 5120`, or when the `codemirror` chunk is in the entry's static `imports` rather than only reachable through `dynamicImports`.

- [ ] **Step 1: Record the baseline.** Build `master` and write `bundle-baseline.json` with the entry gzip size.

- [ ] **Step 2: Write the failing tests:**
  - `ProblemsPanel.spec.ts`: problems sorted by line; clicking emits `jump(line)`; problems without a line render under "Whole file"; each kind has a text label, not color alone.
  - `ConfigView.spec.ts` (mock the editor component with a textarea stub):
    - typing triggers one `check` after 800 ms (fake timers);
    - a draft for the live id is offered on mount with "Restore draft" and "Discard" (discard asks for confirmation);
    - at a 375 px `matchMedia` the editor is read-only with the note;
    - the main.yaml tab shows the redacted text read-only.
  - `MainYamlPanel.spec.ts`: renders the text in `<pre>` with the copy disabled for the secret line.

- [ ] **Step 3: Run** `npx vitest run src/components/config src/views`. Expected: FAIL.

- [ ] **Step 4: Implement.**
  - CodeMirror setup: the `yaml()` language, line numbers, folding, and history.
  - A theme built from CSS custom properties (`--bg-elevated`, `--text-primary`, `--accent` …, as in `DESIGN.md`). No hex values.
  - From `codemirror-json-schema/yaml`: `yamlSchema(schema)` for completion, hover and lint.
  - An extra completion source that offers `names` after `client_chain:`, `rules:`, `rule_group:`, `certificate_source:`, `pem:` and `dns:`.
  - A `linter` that turns `problems` into diagnostics at their lines.
  - `names` comes from parsing the custom text plus `main_yaml` with `yaml`, collecting the `name`, `client_group`, `rule_group`, `pem`, `dns_group` and `certificate_source` values.

- [ ] **Step 5: Run** `npm run lint && npm test && npm run build && npm run check:bundle`. Expected: all green, and the check prints the entry delta at under 5120 B.

- [ ] **Step 6: Run the design pass.** Use `/impeccable critique` on `/config` at 375, 768 and 1280 px in both themes, and fix any findings that touch this task's components.

- [ ] **Step 7: Commit** `feat(panel): YAML editor with schema completion, problems and drafts`.

---

### Task 11: Review dialog, outcomes, history, restore and drift

**Files:**
- Create: `frontend/src/components/config/ReviewDialog.vue`, `HistoryPanel.vue`, `DriftBanner.vue`, plus their tests
- Modify: `frontend/src/views/ConfigView.vue`, `ConfigStatusStrip.vue`, `frontend/src/i18n/locales/{en,ru}/config.json`

**Interfaces:**
- Consumes: `useHubConfig`; `@codemirror/merge` (`unifiedMergeView`), loaded inside the lazy chunk via `ReviewDialog`'s own `defineAsyncComponent` import of a `DiffView.vue`.
- Produces:
  - `ReviewDialog.vue`: props `{ open: boolean; base: string; next: string; impact: Impact | null; mode: 'apply' | 'restore' }`; emits `confirm(message: string)` and `close`; shows a phase prop (`'idle' | 'checking' | 'reloading' | 'done'`) and an outcome prop (`ApplyResponse | null`).
  - The copy is exact, in both locales. The English keys:
    - `config.impact.reload`: "Applying reloads shoes. TCP listeners on unchanged addresses keep their connections."
    - `config.impact.restart`: "This change needs a full restart of shoes; every connection drops."
    - `config.impact.dropped`: "Sessions on these listeners drop: {list}"
    - `config.outcome.applied`: "Applied revision {id}. shoes reloaded."
    - `config.outcome.unconfirmed`: "shoes didn't confirm within 30 s. It may be running the new config. Check Logs."
    - `config.outcome.rejected`: "shoes refused the reload: {message} The previous config is running again."
    - `config.outcome.failedRestored`: "shoes failed to activate the config and stopped: {message} The previous config was restored."
    - `config.outcome.checkFailed`: "shoes check found problems. Nothing was applied."
    - `config.stale`: "Someone applied revision {id} while you were editing."
    - `config.drift`: "panel.shoes.yaml was changed outside the panel."
  - `HistoryPanel.vue`: a paged list (25 per page, "Load older"). Each row shows the outcome as a text label plus an icon shape; actions: View, "Diff against live" and Restore (opens `ReviewDialog` in restore mode).
  - `DriftBanner.vue`: "Import the file on disk" / "Overwrite with revision {id}". Overwrite asks for confirmation.

- [ ] **Step 1: Write the failing tests:**
  - `ReviewDialog.spec.ts`:
    - one rendering per outcome, checking the exact English copy;
    - for 409 `check_failed`, closing returns to the editor with the text intact and the problems populated;
    - the impact sentences for `reload` and `restart`, with the dropped list.
  - `ConfigView.spec.ts` additions:
    - 412 shows the stale copy with "Load it" (keeps the user's text as a draft) and "Copy my text" (clipboard);
    - 423 shows `DriftBanner`;
    - Apply is disabled while drift is unresolved and while the editor is read-only.
  - `HistoryPanel.spec.ts`: paging with `before`; restore calls `restore(id)` after confirmation in the dialog.

- [ ] **Step 2: Run** `npx vitest run src/components/config src/views`. Expected: FAIL.

- [ ] **Step 3: Implement.** The flow is: Apply → `check` → dialog (`checking`) → `apply` (`reloading`) → outcome (`done`). Phases are announced through an `aria-live="polite"` region.

- [ ] **Step 4: Run** `npm run lint && npm test && npm run build && npm run check:bundle`. Expected: green.

- [ ] **Step 5: Check by hand in `VITE_MOCK_HUB=true npm run dev`.** Cover each mock mistake, `# mock: reject`, `# mock: silent`, `# mock: drift`, the 412 (two tabs), and restore; at 768 and 1280 px; in en and ru.

- [ ] **Step 6: Commit** `feat(panel): review and apply, outcomes, history, restore and drift`.

---

### Task 12: Real-shoes end-to-end test and docs

**Files:**
- Create: `sidecar/tests/e2e_config.rs`
- Modify: `README.md` (the hub section gains "Editing the config"), `ROADMAP.md` (M2 to "Already implemented" after merge, or as part of this PR), `CHANGELOG.md` (Unreleased: Added), `frontend/AGENTS.md` (Two modes: the Config view, `VITE_MOCK_HUB`), `sidecar/AGENTS.md` (layout: `panel_config/`; conventions: one pipeline worker owns `panel.shoes.yaml`; fake-shoes `reloadable`/`check`), `specs/26-apply-pipeline.md` (status: implemented; storage note from Task 3)

**Interfaces:**
- Consumes: everything above. The e2e test skips with `eprintln!("SHOES_BIN not set; skipping")` when `SHOES_BIN` is unset, like `tests/init.rs`.

- [ ] **Step 1: Write the e2e test** `config_pipeline_with_real_shoes`. It uses a tempdir config dir, a real `main.yaml` with `clash_api_address: 127.0.0.1:<free port>`, and the real supervisor with `--no-reload main.yaml panel.shoes.yaml`.
  1. Apply a SOCKS listener on a free port; the outcome is `Applied`, and a TCP connect plus a SOCKS5 greeting gets the `05 00` reply.
  2. Apply `- address: 127.0.0.1:1\n  protocol: {type: sock}\n`: `CheckFailed` with shoes' message.
  3. Apply a listener on a port held by a `std::net::TcpListener` in the test: `Rejected` or `FailedRestored`, with the previous listener still answering.
  4. Restore revision 1: `Applied`.

- [ ] **Step 2: Run** `SHOES_BIN=<path to shoes v0.3.6> cargo test --test e2e_config -- --nocapture`. Expected: PASS. CI already sets `SHOES_BIN`.

- [ ] **Step 3: Update the docs** listed above, then run `npm run lint` (for the frontend docs) and a link check over the changed Markdown.

- [ ] **Step 4: Commit** `test(sidecar): config pipeline against real shoes; docs for the Config view`.

- [ ] **Step 5: Open the PR** from `feat/26-apply-pipeline` with `Closes #57`.

---

## After merge (not part of the PR)

Release (minor bump), then on the Oracle VPS, following its memory rules:
1. Upgrade with `install.sh --upgrade`.
2. Through `/config`, add a SOCKS listener on TCP 2083 and check it answers.
3. Remove the listener again.

Touch nothing else.

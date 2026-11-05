# Protocol forms, stage 1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An operator adds, edits, disables, reorders and deletes listeners for the common protocols from forms, adopts listeners written in the YAML editor and moves them back, all through the M2 apply pipeline.

**Architecture:** Managed entries are shoes-shaped JSON objects carried in each revision (`managed_json`) next to the custom text. The hub renders them into the managed slot of `panel.shoes.yaml` and exposes an entries API over the existing pipeline worker. The panel renders forms from the generated JSON Schema plus a UI overlay (`frontend/src/forms/`), behind a lazy `/listeners` route.

**Tech Stack:** Rust 1.99.1 (axum 0.8, rusqlite, saphyr 0.3, serde_json), Vue 3 + TypeScript (vue-i18n, `yaml`, `ajv`), Vitest.

**Spec:** `specs/27-protocol-forms.md` (stage 1). Read with `specs/26-apply-pipeline.md` (the pipeline this builds on), `specs/research/shoes-protocols.md`, `specs/research/shoes-config-model.md` §8 and `specs/research/shoes-runtime.md` §5.

## Global Constraints

- Targets the pinned shoes, 0.3.6 (`deploy/shoes-pins.env`); master-only fields from the research stay out.
- Hub routes sit under `/<p>/api/v1/`, need a session, pass the same-origin guard on mutation, cap bodies at 1 MiB, and return errors as `{ "message": … }`.
- Every mutating entries route takes `If-Match: "<live revision id>"` and answers like M2's `PUT config`: 200 (`applied`/`unchanged`), 202 (`unconfirmed`), 409 (`check_failed`/`rejected`/`failed_restored`), 412 (stale), 422 (invalid), 423 (drift).
- Nothing but the pipeline worker writes `panel.shoes.yaml`; new callers go through `Pipeline::apply`.
- Never log or return the controller secret; generated private keys are never logged, audited or put in revision messages.
- rustls/`ring` only; new crates: `x25519-dalek` (with `static_secrets`, `default-features = false`) and serde_json's `preserve_order` feature. Nothing else, except `saphyr-parser` (already in the tree through saphyr, same version), which became a direct dependency in Task 4 so entries can load with scalars unresolved.
- The forms load lazily: `npm run check:bundle` must pass with the `/listeners` route's code outside the entry's static closure.
- Every form is usable at 375 px; English and Russian for every string (the i18n lint fails otherwise); the accessibility floor in `frontend/AGENTS.md`.
- Feature flags in `/status`: `forms-listeners` and `forms-adopt`.
- Conventional, signed commits ending with the `Co-Authored-By` line; never bypass signing.

## Review Focus

1. **Adopting an item with comments around it**: comment lines directly above the *next* item stay with that item, and a comment block above the adopted item goes with it. Pinned in Task 4 (`adopt_keeps_neighbours_comments`).
2. **String values YAML would misread** (`"yes"`, `"0123"`, `"1:2"`, `"#x"`, `""`, a leading space): they render quoted and parse back as the same strings. Pinned in Task 1 (`render_quotes_ambiguous_strings`).
3. **A form saved after someone else applied**: 412, and the panel keeps the form open with the operator's values. Pinned in Task 4 (`stale_entry_save_is_412`) and Task 10 (`keeps the form on 412`).
4. **A disabled row's name**: still reserved, so re-enabling it can never clash. Pinned in Task 3 (`disabled_rows_reserve_names`).
5. **The controller secret in `GET entries`**: `main.yaml`'s entry comes back redacted. Pinned in Task 4 (`entries_redact_main_secret`).

---

### Task 1: Managed entries and their rendering (sidecar)

**Files:**
- Create: `sidecar/src/panel_config/managed.rs`
- Modify: `sidecar/src/panel_config/mod.rs` (module), `sidecar/src/panel_config/render.rs` (`strip_rendered` drops `# managed: N` lines), `sidecar/Cargo.toml` (serde_json `preserve_order`)
- Modify: `specs/27-protocol-forms.md` (Config model, Storage, Decisions: the two rulings below)

**Interfaces:**
- Produces:
  ```rust
  #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
  pub struct ManagedEntry {
      pub id: u32,
      pub enabled: bool,
      #[serde(default)] pub note: String,
      pub entry: serde_json::Value, // a JSON object, shoes' own shape
  }
  pub fn render_managed(entries: &[ManagedEntry]) -> String;
  pub fn render_item(entry: &serde_json::Value) -> String; // one "- …" sequence item, ends with '\n'
  pub fn entry_kind(entry: &serde_json::Value) -> &'static str;
  // "clash_api" | "cache_file" | "global_limits" | "certificate_source" | "pem" | "client_group"
  // | "rule_group" | "dns_group" | "tun" | "server", picked by key presence in that order (shoes' order, see the schema's `entry` description)
  ```

Rulings to record in the spec (replacing the `managed_entries` table): managed rows live in the revision (`managed_json`), like the custom text, so the live revision is the desired state and a failed apply needs no rollback of a table. Key order is the stored JSON order; the panel sorts keys in schema order before sending (Task 7).

- [ ] **Step 1: Write the failing tests** in `managed.rs` `#[cfg(test)]`:
  - `render_round_trips_fixtures`: for every entry of every `schema/fixtures/shoes-v0.3.6/*.yaml` (load with saphyr, convert to `serde_json::Value`), `render_item` then load gives the same value.
  - `render_quotes_ambiguous_strings`: strings `yes`, `No`, `null`, `~`, `0123`, `1e3`, `1:2`, `#x`, `-`, `""`, ` lead`, `a: b`, `[x]`, `*a`, `&a`, `!t`, `|`, `>` each render quoted and round-trip; `vless`, `0.0.0.0:443`, `example.com`, `/etc/x.pem` render plain.
  - `render_managed_skips_disabled_and_marks_ids`: two rows (id 3 enabled, id 5 disabled) render as `# managed: 3\n- …` only.
  - `render_is_deterministic`: rendering the same rows twice is byte-identical, and key order follows the JSON object's order.
  - `empty_containers`: `{}` and `[]` values render as `{}` / `[]` and round-trip.
  - `entry_kind_follows_shoes_order`: `{pem, path}` → `pem`; `{address, protocol}` → `server`; `{device_name}` → `tun`; `{rule_group, rules}` → `rule_group`.
  - in `render.rs` tests: `strip_rendered(render(&render_managed(rows), custom))` equals the managed items followed by the custom text, with no `# managed:` lines.

- [ ] **Step 2: Run** `cd sidecar && cargo test managed` — expected: compile failure (module missing).

- [ ] **Step 3: Implement `managed.rs`.** Block style throughout, two-space indent, sequences of mappings as `- key: …` with following keys aligned. Scalars: numbers, booleans and null as-is; a string plain only if it matches `^[A-Za-z0-9_./+-][A-Za-z0-9_./+@:-]*$` (no leading `@`: YAML reserves it), contains no `: `, isn't a YAML 1.1/1.2 boolean or null word (case-insensitive `y|n|yes|no|on|off|true|false|null|~`) and doesn't look numeric; otherwise JSON-quoted (`serde_json::to_string`, which is valid YAML double-quoted). Enable `preserve_order` on serde_json.

- [ ] **Step 4: Run** `cargo test managed render` — PASS.

- [ ] **Step 5: Commit** `feat(sidecar): render managed entries`.

### Task 2: Revisions carry managed entries (sidecar)

**Files:**
- Create: `sidecar/migrations/0003_managed.sql`
- Modify: `sidecar/src/db.rs` (register 0003), `sidecar/src/panel_config/store.rs`, `sidecar/src/panel_config/pipeline.rs`, `sidecar/src/panel_config/mod.rs` (`Revision`, `ConfigView`), `sidecar/src/http/config.rs`
- Test: `sidecar/tests/config_managed.rs` (new), `store.rs` tests

**Interfaces:**
- Consumes: Task 1's `ManagedEntry`, `render_managed`.
- Produces:
  - Migration: `ALTER TABLE config_revisions ADD COLUMN managed_json TEXT NOT NULL DEFAULT '[]';`
  - `NewRevision.managed: Vec<ManagedEntry>`, `Revision.managed: Vec<ManagedEntry>`; `ConfigView.managed: Vec<ManagedEntry>` (from the live revision; `[]` without one).
  - `ApplyRequest.managed: Option<Vec<ManagedEntry>>` — `None` keeps the live revision's rows (the editor's `PUT config`, restore of a pre-0003 revision passes `Some(vec![])`).
  - `Pipeline::check(&self, custom_yaml: &str, managed: Option<Vec<ManagedEntry>>) -> anyhow::Result<CheckResult>`.

- [ ] **Step 1: Write the failing tests** (`tests/config_managed.rs`, using `tests/common` and fake shoes `reloadable`):
  - `editor_put_keeps_managed_rows`: apply with `managed: Some([row])`, then the editor's `PUT config` with new custom text → the new revision's `managed` still holds the row and the rendered file contains `# managed: 1`.
  - `restore_brings_back_managed`: revisions A (one row) and B (no rows); restoring A gives a revision with A's row and A's custom text.
  - `same_desired_state_is_unchanged`: applying the live rows and text again → `unchanged`, no new revision.
  - `import_moves_everything_to_custom`: drift import of a file holding a managed item → the new revision has `managed: []` and the item in its custom text (no `# managed:` line).
  - `pre_0003_revisions_have_no_rows`: a row inserted without `managed_json` reads back as `[]`.
- [ ] **Step 2: Run** `cargo test --test config_managed` — FAIL.
- [ ] **Step 3: Implement.** In `run()`, take `req.managed.unwrap_or(live's rows)` after the stale check, render with `render(&render_managed(&rows), &req.custom_yaml)`, store the rows in the revision. `check_only` renders the same way. Overwrite reapplies the live revision's rows and text; Import passes `Some(vec![])`. `GET config` returns `managed`.
- [ ] **Step 4: Run** `cargo test` — PASS (all existing pipeline tests unchanged).
- [ ] **Step 5: Commit** `feat(sidecar): revisions carry managed entries`.

### Task 3: One namespace across managed, custom and main.yaml (sidecar)

**Files:**
- Create: `sidecar/src/panel_config/names.rs`
- Modify: `sidecar/src/panel_config/pipeline.rs` (refuse before `shoes check`)

**Interfaces:**
- Produces:
  ```rust
  /// The names an entry defines: its top-level `name`, `client_group`, `rule_group`, `pem`, `dns_group`, `certificate_source` string values.
  pub fn defined_names(entry: &serde_json::Value) -> Vec<(&'static str, String)>;
  /// Every clash among managed rows (enabled or not), the custom text's items and main.yaml's items, as problems
  /// (`source: Rules`, `line` set for custom items, message naming both places: "name `edge` is already defined by panel entry 3").
  pub fn name_clashes(managed: &[ManagedEntry], custom: &str, main_yaml: &str) -> Vec<Problem>;
  ```

- [ ] **Step 1: Write the failing tests:** `clash_between_managed_and_custom` (problem with the custom item's line), `clash_with_main`, `disabled_rows_reserve_names`, `distinct_kinds_share_one_namespace` (`rule_group: x` vs server `name: x` clash), `unnamed_entries_never_clash`, and a pipeline test `apply_refuses_duplicate_name` → `ApplyError::Invalid` with no revision recorded.
- [ ] **Step 2: Run** `cargo test names` — FAIL.
- [ ] **Step 3: Implement** with saphyr for the two texts (reuse `validate_custom`'s item lines for line numbers); call it in `run()` and `check_only` after `validate_custom`.
- [ ] **Step 4: Run** `cargo test` — PASS.
- [ ] **Step 5: Commit** `feat(sidecar): refuse names defined twice`.

### Task 4: The entries API, Adopt and Edit as YAML (sidecar)

**Files:**
- Create: `sidecar/src/http/entries.rs`, `sidecar/src/panel_config/adopt.rs`
- Modify: `sidecar/src/http/mod.rs` (mount), `sidecar/src/http/status.rs` (flags `forms-listeners`, `forms-adopt`), `sidecar/src/panel_config/render.rs` (item spans)
- Test: `sidecar/tests/entries.rs`, `adopt.rs` unit tests
- Modify: `specs/27-protocol-forms.md` (Adopt step 3: the order finding)

**Interfaces:**
- Consumes: Tasks 1–3; `Pipeline::apply`, `Pipeline::check`, `redact_main_yaml`.
- Produces:
  ```rust
  // adopt.rs
  /// Removes custom item `index` and returns the new text and the item as JSON.
  /// Removed: from the item's first line back over the comment and blank lines directly above it
  /// (up to the previous item's last content line), down to its last content line.
  /// Comment lines after its last content line belong to the next item and stay.
  pub fn take_item(custom: &str, index: usize) -> Result<(String, serde_json::Value), Vec<Problem>>;
  /// Appends `render_item(entry)` to the custom text, separated by one newline.
  pub fn append_item(custom: &str, entry: &serde_json::Value) -> String;
  ```
  HTTP (JSON bodies; `EntryRow` is also the panel's type, Task 6):
  ```
  EntryRow { id?: u32, source: "panel"|"custom"|"main", index: u32, kind: String, type?: String,
             name?: String, enabled?: bool, note?: String, entry: Value }
  GET    entries                       → { live: Option<i64>, rows: [EntryRow] }  (render order: enabled+disabled panel rows, custom, main)
  POST   entries/check   { entry, id? } → CheckResult
  POST   entries         { entry, note?, position?, message? }  + If-Match → ApplyResponse (new id = max id + 1, from 1)
  PUT    entries/{id}    { entry, note?, enabled?, message? }   + If-Match
  DELETE entries/{id}                                           + If-Match
  POST   entries/{id}/move { position }                         + If-Match
  POST   entries/adopt   { index, message? }                    + If-Match  (new row last among panel rows)
  POST   entries/{id}/to-yaml { message? }                      + If-Match
  ```
  Each mutation reads the live revision, builds the new `(managed, custom)`, and calls `Pipeline::apply` with `expected_live` from `If-Match`, `Urgency::Now`, and a default message (`"Add listener edge"`, `"Adopt entry 2"`, …) when none is given. `entry` must be a JSON object whose kind is `server` (stage 1; others → 422 "forms for this entry kind come in a later stage").

- [ ] **Step 1: Find out whether entry order matters.** In `~/VibeCode/shoes` at tag `v0.3.6` (`git -C ~/VibeCode/shoes show v0.3.6:src/config/mod.rs` and the validate/compile paths it calls), check whether any entry kind's behaviour depends on its position in the merged list. Record the answer, with file:line citations, in spec 27's Adopt step 3. If a kind does depend on it, `adopt` refuses for that kind with a 422 explaining why.
- [ ] **Step 2: Write the failing tests:**
  - `adopt.rs`: `take_item_middle` (items 0..3, take 1, lines of 0 and 2 byte-identical), `adopt_keeps_neighbours_comments` (comment block above item 1 goes; comment directly above item 2 stays), `take_last_item`, `take_only_item_leaves_empty`, `append_item_after_text_without_trailing_newline`, `adopt_then_to_yaml_round_trips` (the value is equal).
  - `tests/entries.rs`: `list_shows_all_sources` (panel row, custom item, main.yaml controller), `entries_redact_main_secret` (the secret string appears nowhere in the body), `add_edit_disable_delete` (each a revision; disable removes it from the rendered file), `move_reorders_render`, `stale_entry_save_is_412`, `non_server_kind_is_422`, `adopt_then_to_yaml_records_two_revisions`, `check_reports_shoes_problem` (fake `check-fail` marker inside the entry's note-free body → problem), `routes_need_session_and_same_origin`.
- [ ] **Step 3: Run** `cargo test --test entries adopt` — FAIL.
- [ ] **Step 4: Implement.** Parse custom and main items with saphyr into JSON for `GET entries`; `type` is `entry.protocol.type` when present; `main.yaml` rows go through `redact_main_yaml` before parsing. Reuse `config.rs`'s scrub and response mapping (move the shared helpers to a `http/apply_response.rs` if both files need them).
- [ ] **Step 5: Run** `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` — PASS.
- [ ] **Step 6: Commit** `feat(sidecar): entries API with adopt and edit as YAML`.

### Task 5: Generators (sidecar)

**Files:**
- Create: `sidecar/src/generate.rs`, `sidecar/src/http/generate.rs`
- Modify: `sidecar/Cargo.toml` (`x25519-dalek = { version = "2", default-features = false, features = ["static_secrets"] }`), `sidecar/tests/fixtures/fake-shoes.sh` (generator modes), `sidecar/src/lib.rs`
- Test: `generate.rs` unit tests (parsers on the sample outputs in `specs/research/shoes-runtime.md` §5), `sidecar/tests/generate.rs`

**Interfaces:**
- Produces:
  ```rust
  pub enum Generated { RealityKeypair { private_key: String, public_key: String },
      MlDsa65Keypair { private_key: String, public_key: String }, Password(String), Uuid(String),
      VlessEncryption { decryption: String, encryption: String },
      WireguardKeypair { private_key: String, public_key: String }, ShortId(String) }
  pub async fn generate(shoes_bin: &Path, req: GenerateRequest) -> Result<Generated, GenerateError>;
  // GenerateRequest: RealityKeypair | MlDsa65Keypair | Ss2022Password { cipher } | Uuid
  //   | VlessEncryption { auth: Vec<String>, mode, rtt, lifetime } | WireguardKeypair | ShortId
  ```
  `POST generate/{kind}` with kinds `reality-keypair`, `reality-mldsa65-keypair`, `ss2022-password` `{cipher}`, `uuid`, `vless-encryption` `{auth, mode, rtt, lifetime}`, `wireguard-keypair`, `short-id` → the variant's fields as JSON (snake_case), `Cache-Control: no-store`. Parse failure → 502 with shoes' output; bad arguments → 422 (cipher must be one of the six `2022-blake3-*`/legacy names; vless-encryption values from the research's lists).

- [ ] **Step 1: Write the failing tests:** each parser against the research doc's sample output; `cipher_must_be_known` (422); `wireguard_public_matches_private` (derive the public key from the returned private key); `short_id_is_16_hex`; `generate_times_out` (fake mode that hangs, 5 s cap scaled in tests); `keys_never_logged` (capture the tracing/log output of a request and assert the key is absent); HTTP `generate_needs_session`.
- [ ] **Step 2: Run** `cargo test generate` — FAIL.
- [ ] **Step 3: Implement** with `tokio::process::Command` and a fixed argument vector (no shell), 5 s timeout, stdout parsed strictly. WireGuard: 32 bytes from `rand`, `StaticSecret::from`, base64 standard. Short id: 8 random bytes, lowercase hex.
- [ ] **Step 4: Run** the sidecar checks — PASS.
- [ ] **Step 5: Commit** `feat(sidecar): key and ID generators`.

### Task 6: Panel types, client and mock hub

**Files:**
- Modify: `frontend/src/types/hub.ts`, `frontend/src/mock/hub.ts`
- Create: `frontend/src/composables/useHubEntries.ts`
- Test: `frontend/src/mock/__tests__/hub-entries.spec.ts`, `frontend/src/composables/__tests__/useHubEntries.spec.ts`

**Interfaces:**
- Consumes: Task 4's routes and `EntryRow`; Task 5's generator kinds.
- Produces:
  ```ts
  export interface ManagedEntry { id: number; enabled: boolean; note: string; entry: Record<string, unknown> }
  export type EntrySource = 'panel' | 'custom' | 'main'
  export interface EntryRow { id?: number; source: EntrySource; index: number; kind: string; type?: string; name?: string; enabled?: boolean; note?: string; entry: Record<string, unknown> }
  export interface EntriesView { live: number | null; rows: EntryRow[] }
  export type GenerateKind = 'reality-keypair' | 'reality-mldsa65-keypair' | 'ss2022-password' | 'uuid' | 'vless-encryption' | 'wireguard-keypair' | 'short-id'
  export function useHubEntries(): {
    view: Ref<EntriesView | null>; loading: Ref<boolean>; error: Ref<ApiRequestError | null>
    load(): Promise<void>
    check(entry: object, id?: number): Promise<CheckResult>
    add(entry: object, opts?: { note?: string; position?: number; message?: string }): Promise<ApplyResponse>
    replace(id: number, entry: object, opts?: { note?: string; enabled?: boolean; message?: string }): Promise<ApplyResponse>
    remove(id: number): Promise<ApplyResponse>
    move(id: number, position: number): Promise<ApplyResponse>
    adopt(index: number): Promise<ApplyResponse>
    toYaml(id: number): Promise<ApplyResponse>
    generate(kind: GenerateKind, body?: object): Promise<Record<string, string>>
  }
  ```
  `ApplyResponse` and the 412/409/422 handling are `useHubConfig`'s; extract the shared `settle`/`errorFrom` into `frontend/src/lib/hub-apply.ts` and use it from both.

- [ ] **Step 1: Write the failing tests:** the mock serves every route with the hub's status codes (stale If-Match → 412, duplicate name → 422, non-server kind → 422), shares its revisions with `/config` (an entries add shows in History, the editor's apply keeps the rows), adopt removes the custom item's text and to-yaml appends it, generators return well-formed fake values; the composable sends `If-Match` from `view.live` and reloads after a mutation.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/mock src/composables/__tests__/useHubEntries.spec.ts` — FAIL.
- [ ] **Step 3: Implement.** The mock's adopt may use the `yaml` package's document ranges; it doesn't have to match the hub's comment rules byte for byte (the hub's tests own those).
- [ ] **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Commit** `feat(panel): entries client and mock hub`.

### Task 7: The schema walker and the registry overlay

**Files:**
- Create: `frontend/src/lib/schema-walk.ts` (moved out of `schema-completion.ts`), `frontend/src/forms/registry/types.ts`, `frontend/src/forms/registry/index.ts`, `frontend/src/forms/registry/server/*.ts` (one per protocol), `frontend/src/forms/registry/__tests__/coverage.spec.ts`
- Modify: `frontend/src/lib/schema-completion.ts` (import the walker), `frontend/src/i18n/locales/{en,ru}/forms.json` (new namespace), `frontend/src/i18n/locales/en/index.ts`

**Interfaces:**
- Produces:
  ```ts
  // schema-walk.ts (the existing deref/expand/resolve, exported)
  export type Schema = Record<string, unknown>
  export function deref(node: unknown, root: Schema): Schema | null
  export function expand(node: unknown, data: Map<string, string> | undefined, root: Schema): Schema[]
  export function propertiesOf(parts: Schema[]): Map<string, Schema[]>   // name → its schemas, schema order
  export function sortKeys(value: unknown, node: unknown, root: Schema): unknown // keys in schema property order, unknown keys after, alphabetically; recursive
  // registry/types.ts
  export type Side = 'server' | 'client'
  export type Widget = 'address' | 'certificate' | 'generate' | 'secret' | 'string-list' | 'modifier'
  export interface FieldSpec { key: string; section: 'main' | 'more'; widget?: Widget; generate?: GenerateKind; labelKey: string; helpKey?: string }
  export interface ProtocolSpec {
    type: string; sides: Side[]; docs: string; titleKey: string
    fields: Record<Side, FieldSpec[]>            // the protocol object's own keys
    wrappers?: string[]                          // wrapper types it may sit inside (server side)
    outermost?: boolean                          // must be outermost (Hysteria2, TUIC, WireGuard)
    transport?: 'tcp' | 'quic' | 'udp'           // forced listener transport
  }
  export interface Preset { id: string; titleKey: string; build(gen: Generators): Promise<Record<string, unknown>> }
  export const SERVER_PROTOCOLS: ProtocolSpec[]  // stage 1: vless, hysteria2, tuic, trojan, shadowsocks, anytls, socks, http, mixed, tls (with tls_targets and reality_targets)
  export const LISTENER_FIELDS: FieldSpec[]      // the server entry's own keys (name, address, transport, …)
  ```
- Consumes: Task 6's `GenerateKind`.

- [ ] **Step 1: Move the walker.** Extract `deref`, `expand`, `holds`, `keepMatching`, `children`, `resolve` into `schema-walk.ts` unchanged; `schema-completion.ts` imports them. Run `npx vitest run src/lib` — the 19 completion tests still PASS.
- [ ] **Step 2: Write the failing tests:**
  - `coverage.spec.ts`: for each stage-1 `ProtocolSpec` and side, every property `propertiesOf(expand(<the protocol's branch of serverProtocol>, {type}))` yields is in `fields` (either section), and every `fields` key exists in the schema; the same for `LISTENER_FIELDS` against `serverEntry`; every `labelKey`/`helpKey`/`titleKey` exists in both `en` and `ru`.
  - `schema-walk.spec.ts`: `sortKeys` puts `{protocol, address, name}` as `name, address, protocol` for a server entry, keeps an unknown key last, recurses into `protocol`.
- [ ] **Step 3: Run** `npx vitest run src/forms src/lib` — FAIL.
- [ ] **Step 4: Implement the overlay** from the schema and `specs/research/shoes-protocols.md`: main-section fields are the ones a working listener needs (credentials, the TLS identity, Reality's `dest`/`server_names`/keys/`short_ids`, `transport`), everything else `more`. Docs URLs point at `https://shoes-rs.github.io/protocols/<page>/`.
- [ ] **Step 5: Run** — PASS. **Commit** `feat(panel): schema walker and listener registry`.

### Task 8: Field rules and entry YAML helpers

**Files:**
- Create: `frontend/src/forms/rules.ts`, `frontend/src/forms/entry-yaml.ts`, `frontend/src/forms/validate.ts`
- Modify: `frontend/package.json` (move `ajv` from devDependencies to dependencies)
- Test: `frontend/src/forms/__tests__/{rules,entry-yaml,validate}.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface FieldProblem { path: string; messageKey: string; params?: Record<string, string | number> } // path like "protocol.reality_targets.example.com.private_key"
  export function fieldRules(entry: Record<string, unknown>): FieldProblem[]   // rules.ts
  export function splitKnown(entry: Record<string, unknown>, known: Set<string>): { known: Record<string, unknown>; other: Record<string, unknown> }
  export function mergeOther(known: Record<string, unknown>, otherYaml: string): { entry: Record<string, unknown> } | { error: string }
  export function entryToYaml(entry: unknown): string                          // what "View YAML" shows
  export function validateEntry(entry: unknown, schema: object): FieldProblem[] // validate.ts: ajv 2020 against $defs/entry, mapped to paths
  ```

- [ ] **Step 1: Write the failing tests.** `rules.spec.ts`, one test per rule, each citing its row in `specs/research/shoes-config-model.md` §8: a listener needs `address`/`addresses`/`path`; `transport: udp` is refused for non-WireGuard; `quic_settings` is required with `quic` and refused otherwise; `tcp_settings` only with `tcp`; `path` only with `tcp`; TLS/QUIC identity is `certificate_source` XOR (`cert` AND `key`); Hysteria2 and TUIC force `transport: quic`; `vision: true` on VLESS needs a TLS or Reality wrapper or native encryption (research §8 and shoes-protocols §8); a hybrid-only `key_exchange_groups` excludes `vision` and `zero_rtt_handshake`; SS2022 passwords are base64 of 16 bytes (aes-128) or 32 bytes (aes-256, chacha20). `entry-yaml.spec.ts`: `mergeOther` with bad YAML returns `error`, with a key the form also has prefers the form's value, and with a non-mapping returns `error`. `validate.spec.ts`: an unknown server key and a wrong enum come back with their paths.
- [ ] **Step 2: Run** `npx vitest run src/forms` — FAIL.
- [ ] **Step 3: Implement.** `validate.ts` compiles the schema once per schema object with `ajv/dist/2020` (`strict: false`, `allErrors: true`); it's only imported from the lazy forms code.
- [ ] **Step 4: Run** — PASS. **Commit** `feat(panel): field rules and entry YAML helpers`.

### Task 9: The form framework and widgets

**Files:**
- Create: `frontend/src/components/forms/EntryForm.vue`, `SchemaField.vue`, `ProtocolSection.vue`, `OtherFields.vue`, `AddressField.vue`, `GenerateButton.vue`, `CertificateField.vue`, `ViewYaml.vue`, `frontend/src/composables/useEntryDraft.ts`
- Test: `frontend/src/components/forms/__tests__/*.spec.ts`

**Interfaces:**
- Consumes: Tasks 6–8.
- Produces:
  ```ts
  // EntryForm.vue
  props: { modelValue: Record<string, unknown>; schema: object; side: Side; existingNames: string[]; usedPorts: number[] }
  emits: { 'update:modelValue': [entry]; problems: [FieldProblem[]] }
  // useEntryDraft.ts — per-viewer browser storage, wrapped in try/catch like config-draft.ts
  export function useEntryDraft(key: string): { load(): Record<string, unknown> | null; save(entry: object): void; clear(): void }
  ```
  `SchemaField` renders by schema type: string → text input, integer → number input, boolean → switch, enum/const → select, string-or-list → `string-list`; nullable fields can be cleared back to "not set". Every control has a visible label from the overlay, help text linked with `aria-describedby`, and its problems shown under it (`role="alert"` only on submit). `ProtocolSection` picks the protocol body from `SERVER_PROTOCOLS` by `type` and nests wrapper sections (TLS → targets → inner protocol). `OtherFields` is a plain `<textarea>` YAML block (not CodeMirror, to stay light), shown under "More options". `AddressField` handles one address, a list, a port range and a Unix path, and warns when the port is in `usedPorts`. `GenerateButton` calls `useHubEntries().generate` and fills its fields; on failure it shows the hub's message.

- [ ] **Step 1: Write the failing tests:** `EntryForm` round-trips an entry with an unknown key untouched (`modelValue` in, the same object out after editing an unrelated field); a field rule problem shows under its field; switching protocol type keeps `name` and `address`; `GenerateButton` fills Reality's `private_key` and the public key display from a mocked generate; `AddressField` warns on a used port; drafts restore after remount; at a 375 px container the form has no horizontal overflow (check computed widths in jsdom only where reliable; otherwise assert the single-column class).
- [ ] **Step 2: Run** `npx vitest run src/components/forms` — FAIL.
- [ ] **Step 3: Implement** with the design system's existing form tokens and components in `frontend/src/components/common/` (read `.claude/skills/shoes-panel/` references first).
- [ ] **Step 4: Run** `npm run lint && npm test` — PASS. **Commit** `feat(panel): entry form framework`.

### Task 10: The Listeners page, presets, Adopt and Edit as YAML

**Files:**
- Create: `frontend/src/views/ListenersView.vue`, `frontend/src/components/listeners/{ListenerList,ListenerRow,AddListenerDialog,AdoptDialog}.vue`, `frontend/src/forms/presets.ts`, `frontend/src/i18n/locales/{en,ru}/listeners.json`
- Modify: `frontend/src/components/config/HistoryPanel.vue` (entry changes per revision)
- Modify: `frontend/src/router/index.ts` (lazy `/listeners`, `meta.feature: 'forms-listeners'`), `frontend/src/components/sidebar/SidebarNav.vue` (a "Configure" group: Listeners, Config), `frontend/src/views/ConfigView.vue` (custom entries that were adopted link to their form: not needed in stage 1 beyond a "Manage in Listeners" link when `forms-listeners` is on)
- Test: `frontend/src/views/__tests__/ListenersView.spec.ts`, `frontend/src/forms/__tests__/presets.spec.ts`

**Interfaces:**
- Consumes: Tasks 6–9; `useReviewDialog` (the M2 review dialog) and `useInbounds` (live connection counts by listener name).
- Produces: `PRESETS: Preset[]` with ids `vless-reality-vision`, `hysteria2`, `tuic`, `trojan-tls`, `ss2022`, `anytls`, `socks5`, `http`. Each `build` asks the generators for its keys and returns a complete server entry on a free port (first unused from 20000 up).

- [ ] **Step 1: Write the failing tests:**
  - `presets.spec.ts`: with a fake generator each preset passes `validateEntry` and `fieldRules` with no problems; `vless-reality-vision` has `vision: true` inside a Reality target; `hysteria2` and `tuic` have `transport: quic` and `quic_settings`; the port avoids `usedPorts`. Write each built entry to `sidecar/tests/fixtures/presets/<id>.json` (a test that fails when the file differs, so the sidecar e2e below checks the same entries).
  - `HistoryPanel.spec.ts` (extend the existing one): a revision's detail lists the panel entries it added, changed and removed by name (or `#id` when unnamed), comparing its `managed` with the previous revision's (`GET config/revisions/{id}` returns `managed`; add it in Task 2 if missing).
  - `AddListenerDialog.spec.ts`: the routing step offers "everything direct" (no `rules` key) or an existing `rule_group` by name, in the shape `specs/research/shoes-config-model.md` §5 gives for a rule-group reference; the list of groups comes from `GET entries` across all sources.
  - `ListenersView.spec.ts` (mock hub): lists panel, YAML-editor and main.yaml rows with their labels and protocol layers (`VLESS · Reality · Vision`); adding from a preset opens the review dialog and, after Apply, shows the row; disable/enable, move and delete each go through the review dialog; Adopt shows the custom diff and the comments note, then the row becomes a panel row; Edit as YAML sends it back; `keeps the form on 412` (the mock answers 412, the form stays open with the values and a reload prompt); the page is hidden without `forms-listeners`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Phone: list, then a full-screen form; desk (≥ 1024 px): list and form side by side. Saving sorts keys with `sortKeys` before sending.
- [ ] **Step 4: Sidecar e2e:** in `sidecar/tests/e2e_config.rs` (skips without `SHOES_BIN`), `presets_pass_shoes_check`: each `tests/fixtures/presets/*.json` (TLS certificates point at a test cert the test writes) rendered with `render_managed` passes `shoes check`.
- [ ] **Step 5: Run** the panel and sidecar checks (Global Constraints), including `npm run check:bundle` — PASS. **Commit** `feat(panel): listeners page with presets and adopt`.

### Task 11: Docs, design pass and the VPS check

**Files:**
- Modify: `specs/27-protocol-forms.md` (Status: stage 1 implemented; any divergence), `CHANGELOG.md` (Unreleased: Added), `.claude/skills/shoes-panel/` references (forms architecture), `frontend/AGENTS.md` (the forms folder and overlay rules), `sidecar/AGENTS.md` (layout: `managed.rs`, `names.rs`, `adopt.rs`, `generate.rs`, `http/entries.rs`, `http/generate.rs`), `README.md` if it lists features
- [ ] **Step 1:** `/impeccable critique` then `polish` on the Listeners page and forms, at 375 px and desk, light and dark, English and Russian; fix what it finds.
- [ ] **Step 2:** Update the docs above.
- [ ] **Step 3:** Run every check in the Global Constraints, plus `SHOES_BIN=… cargo test` with a v0.3.6 shoes.
- [ ] **Step 4:** Open the PR (`Refs #70`, not Closes: stages 2–5 remain), listing each stage-1 acceptance criterion and how it was checked.
- [ ] **Step 5 (after the user merges, with their go-ahead):** deploy to the test VPS (ports 2053/2083 only, hands-off rules in memory) and connect a real client to each stage-1 preset, removing the test listeners afterwards.

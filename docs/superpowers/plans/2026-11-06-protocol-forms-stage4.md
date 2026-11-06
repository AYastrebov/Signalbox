# Protocol forms, stage 4 (routing, certificates, global) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three Configure pages:
- **Routing:** rule groups (policies and rule-set files) and DNS groups.
- **Certificates:** certificate sources (files and ACME) and PEMs.
- **Global:** limits and the selection cache.

Listener forms then pick from these entries: TLS and QUIC identities from certificate sources or PEMs, routing from rule groups, DNS from DNS groups.

**Architecture:**
- **Hub:** the entries routes take six more kinds. Two new routes: a reload with no revision (`POST config/reload`) and an ACME terms fetch (`generate/acme-terms`). Three fixes ship with them:
  - `global_limits` and `cache_file_path` are refused when they already exist in another source;
  - a `cache_file_path` change counts as a restart;
  - the supervisor starts shoes in the config dir.
- **Panel:** stage 4's part of the registry overlay and its field rules. New form bodies for rules, rule-set files, DNS servers, fake IP, certificate sources, PEMs, limits and the cache. Three pages built on `useEntriesPage`. The TLS and QUIC identity becomes a choice between a certificate source and a certificate and key.

**Tech Stack:** Vue 3.5 + TypeScript, vue-i18n 11, Vitest 5; Rust 1.99.1 (axum, serde_json, saphyr). New cargo dependencies, for the terms fetch only: `webpki-roots`, and `tokio-rustls` and `hyper` (both already in the lockfile) as direct dependencies with the client features. No new npm dependencies.

**Spec:** [`specs/27-protocol-forms.md`](../../../specs/27-protocol-forms.md):
- "Stage 4", the Stage 4 lines of "Acceptance criteria", and "Implementation steps (stage 4)";
- the `config/reload` row in "Hub API" and the `acme-terms` row in "Generators".

The rest of the spec still applies unchanged. Branch: `feat/27-protocol-forms-stage4`. Tracking issue: #70.

## Global Constraints

- **Pinned shoes.** Target `v0.3.6` (`deploy/shoes-pins.env`). Check every shoes fact with `git -C <shoes checkout> show v0.3.6:<path>`, never master. The checkout is `~/VibeCode/shoes` on the Mac and `~/VibeProjects/shoes` on the Fedora box. Cite the source path in a comment beside each field rule. The spec's citations are where to start reading.
- **Schema.** Field names, types, enums and defaults come only from `schema/shoes-config.v0.3.6.json`. The defs this stage uses: `ruleGroupEntry`, `rule`, `rules`, `masks`, `maskPredicate`, `ruleSource`, `ruleGroupItem`, `dnsGroupEntry`, `dnsServerSpec`, `dnsServers`, `fakeIp`, `certificateSourceEntry`, `pemEntry`, `globalLimitsEntry`, `cacheFileEntry`.
- **Dependencies.** No npm dependencies. The cargo additions above only. Stay on rustls with `ring`: `cargo tree -i aws-lc-rs` must stay empty, and `cargo tree -i aws-lc-sys` too.
- **Strings.** Every visible string goes through `t()`, in English and Russian:
  - files: `forms.json`, `nav.json`, and new `routing.json`, `certificates.json`, `global.json` (each added to `locales/{en,ru}/index.ts`);
  - glossary: rule «правило», rule group «группа правил», rule-set file «файл набора правил», DNS group «группа DNS», fake IP «fake IP», certificate source «источник сертификатов», PEM «PEM», limits «лимиты», selection cache «кэш выбора»;
  - hub and shoes messages are shown verbatim.
- **Phones.** Every form and page is usable at 375 px, with 44 × 44 px touch targets (`.touch-target` for compact links), labelled inputs and `aria-hidden` SVGs. The phone Configure menu (spec 27, Pages) takes the three new items.
- **Bundle.** `components/forms/` and `forms/validate.ts` load only from lazy routes (`npm run check:bundle`). The entry validator is compiled ahead of time (`npm run gen:validator`), never in the browser.
- **`main.yaml`.** The panel never writes it. Its rows are read-only, with no Adopt.
- **Secrets.** A PEM's `data` and anything under `certificate_source` never reach a log line, the audit log or a revision message. The hub logs no response body from the terms fetch.
- **Checks.** Each task ends with its checks green:
  - panel: `cd frontend && npm run lint && npm test`, plus `npm run build && npm run check:bundle` for tasks that add components or routes;
  - sidecar: `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`.
- **Commits.** Conventional, signed, authored `Andrey Yastrebov <ayastrebov@gmail.com>`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never bypass signing.

## Review Focus

1. **Masks round-trip.** A rule written the short way must save back byte-equal when nothing changed, and must open as conditions rather than Match as YAML. The short ways: the `mask` alias, a single predicate not in a list, legacy strings, or a list of legacy strings. `all`, `not` and a nested `any` open as Match as YAML and come back unchanged. Tests in Tasks 8 and 9.
2. **Switching the action to Block and back.** The chain and `override_address` aren't written under Block, and they come back on switching to allow. Test in Task 9.
3. **The identity choice on a TLS target or `quic_settings`.** A save never writes `certificate_source` together with `cert`/`key`, or only one of `cert` and `key`. An adopted target that has both keeps them and is flagged; it is not "fixed". Test in Task 12.
4. **Singletons from other sources.** A `global_limits` in the YAML editor or `main.yaml` shows on the Global page with Adopt or read-only, and the page offers no second one. The hub refuses one anyway. Tests in Tasks 2 and 13.
5. **Relative paths.** A relative PEM `path` and `cache_file_path` resolve against the config dir both in `shoes check` and in the running shoes. Test in Task 3.
6. **The terms fetch.** It must refuse a non-HTTPS URL and a redirect, cap the body and the time, log no body, and stay behind the session and the same-origin guard like any other generator. Test in Task 5.
7. **DNS routes.** `udp` and `h3` servers offer Direct only, and `system` offers no route. An adopted `udp` server with a non-direct chain is flagged, not rewritten. Test in Task 10.

---

### Task 1: The hub takes the stage 4 kinds (sidecar)

**Files:**
- Modify: `sidecar/src/http/entries.rs` (`require_form_kind` at ~158, `label`/`new_label` at ~172)
- Modify: `sidecar/src/http/status.rs` (`FEATURES` at ~14, the response body)
- Test: `sidecar/tests/entries.rs`, `sidecar/tests/http_status.rs`

**Interfaces:**
- `POST/PUT entries`, `POST entries/check`, Adopt and Edit as YAML accept these `entry_kind`s:
  - `server`, `tun`, `client_group` (already accepted);
  - `rule_group`, `dns_group`, `certificate_source`, `pem`, `global_limits`, `cache_file`.

  `clash_api` and `unknown` are still a 422: "Forms for … entries come in a later stage". Reword the message for `clash_api`: "The controller is defined in main.yaml".
- Default messages use the existing verbs with these nouns:
  - `rule group <name>`, `DNS group <name>`, `certificate <name>`, `PEM <name>`;
  - `global limits`, which is unnamed;
  - the selection cache, phrased as on/off/change: `Turn on the selection cache`, `Turn off the selection cache`, `Change the selection cache`.
- `/status` features add `forms-routing`, `forms-certificates` and `forms-global`. The body adds `dirs: { config: <abs path>, data: <abs path> }`.

- [ ] **Step 1: Write the failing tests.**
  - `stage4_entries_have_forms` (`tests/entries.rs`) loops over one valid entry per kind: add, edit, adopt from custom text, to-yaml. It expects 200 and the messages above.
  - `controller_entry_stays_in_main_yaml` expects the 422 wording.
  - In `tests/http_status.rs`, assert the three features and that both `dirs` values are absolute.
- [ ] **Step 2: Run them.** `cargo test --test entries stage4` fails with 422.
- [ ] **Step 3: Implement.** Extend the match in `require_form_kind`. Make `label` table-driven (kind → noun, name key). `dirs` comes from `AdminConfig` (`config_dir`, and the `--data-dir` the server was started with). Canonicalize both when the state is built, and fail start-up if either doesn't resolve.
- [ ] **Step 4: Run the sidecar checks.**
- [ ] **Step 5: Commit** `feat(sidecar): rule, DNS, certificate, PEM and global entries in the entries routes`.

### Task 2: Singletons and the selection cache restart (sidecar)

**Files:**
- Modify: `sidecar/src/panel_config/names.rs`, `sidecar/src/panel_config/impact.rs` (`restart_values` at ~180)
- Test: unit tests in both files; `sidecar/tests/config_managed.rs`

**Interfaces:**
- **Singletons.** The name check reports a second `global_limits` or `cache_file_path` across managed rows (enabled or not), custom items and `main.yaml`, with the panel's message: `global_limits is already defined in <where>; shoes allows one` (`validate.rs:138`, `:147`). It goes through the same 422 path as a duplicate name, before `shoes check`, and `PUT config` gets it too.
- **Impact.** `restart_values` records the `cache_file_path` value under the key `[cache_file_path]`, so adding, changing or removing it makes `kind = restart` (`control/runtime.rs:195-200`, `process.rs:80-86`).

- [ ] **Step 1: Write the failing tests.**
  - `second_global_limits_is_refused` (managed plus custom);
  - `cache_file_in_main_yaml_blocks_a_managed_one`;
  - `cache_file_path_change_is_restart`, `cache_file_path_added_is_restart`, `cache_file_path_removed_is_restart`;
  - `global_limits_change_is_reload`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.** Count singletons in the same walk that collects names. Report the second one in render order, with its line for custom text.
- [ ] **Step 4: Run the sidecar checks.**
- [ ] **Step 5: Commit** `fix(sidecar): one global_limits and cache_file_path; a cache path change restarts shoes`.

### Task 3: shoes runs in the config dir (sidecar)

**Files:**
- Modify: `sidecar/src/supervisor.rs` (`Supervisor::start`/`start_with_timing` at ~188, `run_once` at ~472), `sidecar/src/main.rs` (~117)
- Test: `sidecar/tests/supervisor.rs`, with a new `fake-shoes.sh` mode `pwd`

**Interfaces:**
- `Supervisor::start(bin, args, cwd: PathBuf)`, and the same for `start_with_timing`. `run_once` sets `.current_dir(cwd)`. `main.rs` passes the canonical `config_dir`. The `main.yaml` and `panel.shoes.yaml` arguments become absolute paths.

- [ ] **Step 1: Write the failing test.** `child_runs_in_the_config_dir`: the fake's `pwd` mode prints `cwd=<dir>` and then `Servers ready`. Assert the parsed line.
- [ ] **Step 2: Run it.** It fails: the child prints the test runner's directory.
- [ ] **Step 3: Implement**, then update every `Supervisor::start` caller in the tests.
- [ ] **Step 4: Run the sidecar checks**, and the e2e with `SHOES_BIN` if it's available.
- [ ] **Step 5: Commit** `fix(sidecar): run shoes in the config dir, as its check runs`.

### Task 4: Reload without a revision (sidecar)

**Files:**
- Modify: `sidecar/src/panel_config/pipeline.rs` (a new request kind beside `apply`), `sidecar/src/http/config.rs` (route at ~29)
- Test: `sidecar/tests/http_config.rs`, using `fake-shoes.sh reloadable`

**Interfaces:**
- `Pipeline::reload(expected_live: u64) -> Result<ApplyResult, ApplyError>`. It runs on the worker, like an apply:
  1. drift check: a drifted file is `ApplyError::Drift` (409);
  2. `shoes check` on the live rendered file;
  3. SIGHUP and confirm through `confirm.rs`, with the same outcomes as an apply (retained, restored, fatal).

  It records no revision and one audit entry: `reload`, by the user, with the outcome.
- `POST config/reload` takes `If-Match: "<live>"` and answers like `PUT config`. A mismatched `If-Match` is a 412.

- [ ] **Step 1: Write the failing tests.**
  - `reload_confirms_and_records_no_revision` (the revision count is unchanged, and the audit has one `reload`);
  - `reload_with_stale_if_match_is_412`;
  - `reload_over_drift_is_409`;
  - `reload_rejected_keeps_servers` (`hup-retained` → 422 carrying shoes' reason; the live revision is unchanged).
- [ ] **Step 2: Run them.** 404.
- [ ] **Step 3: Implement.** Reuse the apply path's check and confirm. Don't fork them.
- [ ] **Step 4: Run the sidecar checks.**
- [ ] **Step 5: Commit** `feat(sidecar): reload shoes without a config change`.

### Task 5: The ACME terms fetch (sidecar)

**Files:**
- Modify: `sidecar/Cargo.toml`, `sidecar/src/generate.rs`, `sidecar/src/http/generate.rs`
- Test: `sidecar/tests/generate.rs`, with a local rustls test server whose self-signed root the test injects through a test-only constructor

**Interfaces:**
- The `acme-terms` kind takes `{ directory_url }`. It returns `{ terms_of_service: string | null }`:
  - `null` when the directory has no `meta.termsOfService`;
  - a 422 for a URL that isn't `https://` with a host;
  - a 502 for a connect, TLS or HTTP error, a status other than 200, a redirect (3xx is never followed), a body over 64 KiB, JSON that doesn't parse, a `termsOfService` that isn't a string, or more than 5 s in all.
- Roots: `webpki-roots` in production, and an injected root store in tests (`AcmeFetch::with_roots`). One HTTP/1.1 `GET`, `Accept: application/json`, `User-Agent: shoes-admin/<version>`.
- Nothing is logged except, at debug level, the host and the outcome class. Every response is `no-store`, like the other generators.

- [ ] **Step 1: Write the failing tests:**
  - `acme_terms_reads_meta`;
  - `acme_terms_null_without_meta`;
  - `acme_terms_refuses_http_url` (422);
  - `acme_terms_does_not_follow_redirects`;
  - `acme_terms_caps_body`;
  - `acme_terms_times_out` (with a scaled timeout);
  - `acme_terms_needs_a_session` (401 without a cookie).
- [ ] **Step 2: Run them.** 404 for an unknown kind.
- [ ] **Step 3: Implement.** Add `webpki-roots`, `tokio-rustls` (`default-features = false`, `ring`) and `hyper` (`client`, `http1`). Run `cargo tree -i aws-lc-rs`; it must print nothing. Diff the whole `Cargo.lock` and read it (memory: `cargo update` moves range edges).
- [ ] **Step 4: Run the sidecar checks.**
- [ ] **Step 5: Commit** `feat(sidecar): fetch an ACME directory's terms of service`.

### Task 6: Panel types, validator and mock hub

**Files:**
- Modify: `tools/gen-entry-validator.mjs` (the def list at ~67, the names at ~72), regenerating `frontend/src/forms/entry-validator.generated.{js,d.ts}`
- Modify: `frontend/src/forms/validate.ts` (`EntryKind`, `VALIDATORS` at ~12), `frontend/src/types/hub.ts` (status `dirs`), `frontend/src/composables/useHubConfig.ts` (`reload`) and `useHubEntries.ts` (`generate('acme-terms')`), `frontend/src/mock/hub.ts` (features at ~278, the kind gate at ~568, the labels at ~575, the name check at ~399–482)
- Test: `entry-validator.spec.ts`, `validate.spec.ts`, `frontend/src/mock/__tests__/hub-entries.spec.ts`

**Interfaces:**
- `EntryKind` becomes `'server' | 'tun' | 'client_group' | 'rule_group' | 'dns_group' | 'certificate_source' | 'pem' | 'global_limits' | 'cache_file'`. Each new kind has a generated validator (`validateRuleGroupEntry`, …).
- The mock hub mirrors Tasks 1–5: the kinds and messages, the flags, `dirs: { config: '/etc/shoes', data: '/var/lib/shoes-admin' }`, singletons, the cache restart impact, `config/reload`, and `acme-terms`. `acme-terms` returns a fixed Let's Encrypt-shaped URL for any https URL and a 502 for `https://unreachable.example`.

- [ ] **Step 1: Write the failing tests.**
  - Each generated validator agrees with a runtime ajv compile on a valid and an invalid sample.
  - `validateEntry` reports a missing `rules` on a rule group at path `rules`.
  - Mock: `accepts stage 4 kinds and names their revisions`, `refuses a second global_limits`, `cache path change is a restart`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement**, then run `npm run gen:validator`.
- [ ] **Step 4: Run the panel checks**, plus build and bundle. The validator chunk grows and must stay off the entry chunk.
- [ ] **Step 5: Commit** `feat(panel): stage 4 validators and mock hub`.

### Task 7: The registry overlay for stage 4

**Files:**
- Create: `frontend/src/forms/registry/routing.ts` (rule group, rule, mask predicate, rule source, DNS group, DNS server, fake IP), `frontend/src/forms/registry/certificates.ts` (certificate source files/ACME, challenge, PEM), `frontend/src/forms/registry/global.ts` (limits, cache)
- Modify: `frontend/src/forms/registry/index.ts`, `types.ts`, `frontend/src/i18n/locales/{en,ru}/forms.json`
- Test: `frontend/src/forms/registry/__tests__/coverage.spec.ts`

**Interfaces:**
- Field lists: `RULE_GROUP_FIELDS`, `RULE_FIELDS`, `CONDITION_TYPES` (the spec's Match table in order, each `{ key, label, value: 'names' | 'cidrs' | 'ports' | 'ranges' | 'group' | 'source' | 'none' | 'legacy' }`), `RULE_SOURCE_FIELDS`, `DNS_GROUP_FIELDS`, `DNS_SERVER_FIELDS`, `FAKE_IP_FIELDS`, `CERT_SOURCE_FIELDS` (by `type`), `ACME_CHALLENGE_FIELDS`, `PEM_FIELDS`, `GLOBAL_LIMIT_FIELDS` (each with `unit: 'count' | 'bytes' | 'seconds'` and the range from the spec table), `CACHE_FIELDS`.
- `DNS_PROTOCOLS`: `system | udp | tcp | tls | https | h3`, with default ports and `path` for `https`/`h3` (`dns/parsed.rs:180-250`).
- `RULE_SOURCE_FORMATS` with `behavior`/`code`/`attributes` visibility (`rule_set/mod.rs:257-309`).

- [ ] **Step 1: Extend the coverage test.** Walk every stage 4 def listed in Global Constraints. Fail on an unplaced property or a missing en/ru label.
- [ ] **Step 2: Run it.** It fails, listing the properties.
- [ ] **Step 3: Fill the overlay and the labels.** Main fields are the ones a working entry needs. The rest go under "More options".
- [ ] **Step 4: Run the panel checks.**
- [ ] **Step 5: Commit** `feat(panel): registry overlay for rules, DNS, certificates and global settings`.

### Task 8: Field rules for stage 4

**Files:**
- Create: `frontend/src/forms/routing-rules.ts`, `frontend/src/forms/certificate-rules.ts`, `frontend/src/forms/global-rules.ts`, `frontend/src/forms/masks.ts`
- Test: one spec per file in `frontend/src/forms/__tests__/`

**Interfaces:**
- `masks.ts`:
  - `readMasks(value: unknown): { conditions: Condition[] } | { yaml: true }`;
  - `writeMasks(conditions: Condition[], original: unknown): unknown`. It returns `original` itself when the conditions are unchanged, so a no-op save stays byte-equal (Review Focus 1). One condition is a single predicate, several are a list, and legacy strings stay strings.
- `routing-rules.ts`:
  - `ruleGroupRules(entry, ctx)`: the empty and mixed-group checks, a name clashing with the built-ins, a policy group naming a source group, `*.x`/`.x` legacy masks, port ranges, rule strings that aren't ASCII or are over 64 KiB, the block + `no_resolve` IP warning, and the `.dat` format requirement;
  - `ruleSourceRules`;
  - `dnsGroupRules(entry, ctx)`: at least one server; composition unknown/cycle; composing a fake IP group without your own policy; bootstrap a hostname, an unknown group or WireGuard-routed; `system` with a chain or `native_cache_secs` misplaced; `udp`/`h3` with a non-direct chain; fake IP ranges, family, `max_entries`, `state_file`, and the TUN/DNS-server overlap (using TUN entries from every source).

  `ctx` carries every rule group, DNS group, client group and TUN from all sources.
- `certificate-rules.ts`: `certSourceRules` (the name charset and length; inline material in files; ACME domains, contacts, directory scheme, listen count and ports, `state_dir`), the cross-entry `acmeRules(ctx)` (HTTP-01 overlap with each other and with TCP listeners, SNI ⊆ domains, TLS-ALPN-01 coverage, distinct `state_dir`), `pemRules`, and `identityRules(target)` (source XOR cert/key, both cert and key).
- `global-rules.ts`: the limit ranges (0 refused: "omit for unlimited"), `cache_file_path` non-empty and not ending in `.lock`, and no overlap with a fake IP `state_file` or its lock.
- Every problem has a `messageKey`, and each rule cites its v0.3.6 source in a comment.

- [ ] **Step 1: Write the failing tests:** one accepted and one refused case per rule, using the message strings the spec cites in the test names. `masks.spec.ts` covers Review Focus 1 shape by shape.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the panel checks.**
- [ ] **Step 5: Commit** `feat(panel): field rules for rules, DNS, certificates and limits`.

### Task 9: The rules and rule-set files forms

**Files:**
- Modify: `frontend/src/components/forms/EntryForm.vue`, `context.ts`
- Create: `frontend/src/components/forms/RulesSection.vue` (rule cards that reorder), `RuleCard.vue`, `ConditionList.vue`, `MatchYaml.vue`, `RuleSourcesSection.vue`
- Test: `frontend/src/components/forms/__tests__/stage4-rules.spec.ts`

**Interfaces:**
- `EntryForm` accepts `kind: 'rule_group'`. The type (Rules / Rule-set files) comes from the items, and a new group starts as Rules. `FormContext` gains `ruleGroups`, `dnsGroups`, `tuns: Map<string, Obj>` and `dirs`.
- `RuleCard` covers Match (`ConditionList`, or `MatchYaml` when `readMasks` says so), Action (Direct / Exit / Chain / Block, using `ChainEditor` and `chainRules`), and More options (`override_address`, `no_resolve`). An inline client in a chain opens the action as YAML.
- `RuleSourcesSection` covers path (showing the resolved path under `dirs.config`), format, and behavior/code/attributes by format.

- [ ] **Step 1: Write the failing tests:**
  - `a policy group with legacy masks opens as conditions and saves unchanged`;
  - `all and not open as Match as YAML and survive a save of another field`;
  - `block drops the chain and override_address and restores them` (Review Focus 2);
  - `a rule through a chain checks its hops`;
  - `a rule-set source asks for a format for .dat and code for DAT`;
  - `switching Rules to Rule-set files with items asks first`;
  - `the condition picker offers only policy-free rule-set groups for the rule-set condition`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the panel checks**, plus build and bundle.
- [ ] **Step 5: Commit** `feat(panel): rule group forms`.

### Task 10: The DNS group form

**Files:**
- Create: `frontend/src/components/forms/DnsServersSection.vue`, `DnsServerCard.vue`, `FakeIpSection.vue`, `frontend/src/forms/dns-presets.ts`
- Modify: `EntryForm.vue`
- Test: `frontend/src/components/forms/__tests__/stage4-dns.spec.ts`, `frontend/src/forms/__tests__/dns-presets.spec.ts`

**Interfaces:**
- `EntryForm` accepts `kind: 'dns_group'`. A server card is either a group reference (a picker over `ctx.dnsGroups`, minus this group) or a server: protocol, host, port, path, `server_name`, bootstrap (None / IP URL / group), route (Direct / Exit / Chain; `udp`/`h3` Direct only; `system` none), and More options. A server with only defaults stays a URL string.
- `FakeIpSection` offers Off / On / Custom. Values switched away from stay in the form's memory.
- `DNS_PRESETS`: Cloudflare, Google, Quad9 (DoH on their IPs) and "Fake IP for TUN".

- [ ] **Step 1: Write the failing tests:**
  - `a URL server stays a string until an option changes`;
  - `udp offers Direct only and flags an adopted non-direct chain` (Review Focus 7);
  - `system hides the route and allows native_cache_secs`;
  - `composition lists other groups and flags a cycle`;
  - `fake IP custom flags a range with host bits and a TUN address inside it`;
  - `presets pass the panel's rules`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the panel checks**, plus build and bundle.
- [ ] **Step 5: Commit** `feat(panel): DNS group form with fake IP and presets`.

### Task 11: The Routing page

**Files:**
- Create: `frontend/src/views/RoutingView.vue`, `frontend/src/components/routing/RoutingList.vue`, `RoutingRow.vue`, `AddRoutingDialog.vue`, `routing-info.ts`, `frontend/src/i18n/locales/{en,ru}/routing.json`
- Modify: `frontend/src/composables/useEntriesPage.ts` (`page` union at ~54), `frontend/src/router/index.ts`, `frontend/src/components/sidebar/SidebarNav.vue` (after Exits, `feature: 'forms-routing'`), `nav.json`, `frontend/src/components/forms/RouteChoice.vue` (the policy-only group picker and the links to `/routing`)
- Test: `frontend/src/views/__tests__/RoutingView.spec.ts`, `frontend/src/components/routing/__tests__/AddRoutingDialog.spec.ts`

**Interfaces:**
- `routing-info.ts`:
  - `ruleGroups(rows)`, `dnsGroups(rows)`;
  - `ruleGroupKind(entry): 'policy' | 'source'`;
  - `summary(entry): string`;
  - `usedBy(rows, kind, name)`: by shape, across `rules`, `override_rules`, `{rule_group}` masks, `dns.servers`, DNS members and `bootstrap_url`.
- `useEntriesPage({ page: 'routing', kinds: ['rule_group', 'dns_group'] })`. Drafts live under `routing:`.
- A rule-set row offers **Reload shoes** (`POST config/reload`, with the review dialog's confirm step and no diff).

- [ ] **Step 1: Write the failing tests:**
  - `lists rule and DNS groups from every source in two sections`;
  - `adds a rule group and a DNS group from a preset through the review dialog` (with the messages);
  - `warns before deleting a rule group a listener uses`;
  - `the listener's rule-group picker lists policy groups only`;
  - `reload shoes confirms and shows the outcome`;
  - `hides the page without forms-routing`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement**: phone list then form, desk side by side.
- [ ] **Step 4: Run the panel checks**, plus build and bundle.
- [ ] **Step 5: Commit** `feat(panel): routing page`.

### Task 12: The Certificates page and the certificate picker

**Files:**
- Create: `frontend/src/views/CertificatesView.vue`, `frontend/src/components/certificates/CertificateList.vue`, `CertificateRow.vue`, `AddCertificateDialog.vue`, `AcmeTerms.vue`, `certificate-info.ts`, `frontend/src/i18n/locales/{en,ru}/certificates.json`
- Create: `frontend/src/components/forms/IdentityChoice.vue`
- Modify: `frontend/src/components/forms/CertificateField.vue` (PEM names in reference mode), `frontend/src/forms/registry/index.ts` (~98) and `server/tls.ts` (~62: `certificate_source`/`cert`/`key` become one `identity` widget), `frontend/src/forms/presets.ts` (open on the source picker when a source exists), router, `SidebarNav.vue`, `nav.json`, `useEntriesPage.ts`
- Test: `CertificatesView.spec.ts`, `AddCertificateDialog.spec.ts`, `frontend/src/components/forms/__tests__/IdentityChoice.spec.ts`

**Interfaces:**
- `IdentityChoice` props: `{ value: Obj; segments: string[] }`. Its modes are Certificate source and Certificate and key, with the other mode kept in memory (Review Focus 3). The source picker lists `ctx.certificateSources` and flags SNIs outside an ACME source's domains.
- `CertificateField` gains `pems: string[]` and offers them as suggestions in reference mode.
- ACME form:
  - `directory_url` select: Let's Encrypt, LE staging, Other;
  - contacts as emails, written `mailto:`;
  - challenge: HTTP-01 prefilled with `0.0.0.0:80`, or TLS-ALPN-01;
  - `state_dir` defaults to `<dirs.data>/acme/<name>`, and a new one is proposed when the domains or the directory change;
  - `AcmeTerms` fetches through `generate('acme-terms')`, shows the link, writes `terms_of_service` only after the box is ticked, and offers a paste field on failure.
- A row links to `/logs?q=certificate%20source%20<name>` for ACME.

- [ ] **Step 1: Write the failing tests:**
  - `lists sources and PEMs from every source with their users`;
  - `adds a files source and an ACME source through the review dialog`;
  - `terms are written only after accepting, and a failed fetch offers paste`;
  - `changing ACME domains proposes a new state_dir`;
  - `identity switch never writes source and cert together` (Review Focus 3);
  - `an adopted target with both is flagged, not rewritten`;
  - `PEM names are offered in cert and key`;
  - `hides the page without forms-certificates`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the panel checks**, plus build and bundle.
- [ ] **Step 5: Commit** `feat(panel): certificates page and certificate picker`.

### Task 13: The Global page

**Files:**
- Create: `frontend/src/views/GlobalView.vue`, `frontend/src/components/global/LimitsForm.vue` (or `EntryForm` with `kind: 'global_limits'` and a size widget), `CacheSwitch.vue`, `frontend/src/i18n/locales/{en,ru}/global.json`
- Modify: router, `SidebarNav.vue` (last in Configure, before Config), `nav.json`, `useEntriesPage.ts`
- Test: `frontend/src/views/__tests__/GlobalView.spec.ts`

**Interfaces:**
- One limits form and one cache switch. Each shows the panel row, or the custom row with Adopt, or the `main.yaml` row read-only. When none exists, saving adds it (Review Focus 4).
- The size widget shows KiB or MiB and writes bytes. An empty field means no key.
- The cache switch writes `<dirs.data>/selections.json`. The review dialog shows it as a restart.

- [ ] **Step 1: Write the failing tests:**
  - `edits limits and writes bytes`;
  - `an empty limit removes the key`;
  - `a custom global_limits is shown with Adopt and no second form`;
  - `turning on the cache is reviewed as a restart`;
  - `hides the page without forms-global`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the panel checks**, plus build and bundle.
- [ ] **Step 5: Commit** `feat(panel): global settings page`.

### Task 14: Fixtures through the pinned shoes

**Files:**
- Create: `frontend/src/forms/__tests__/stage4-fixtures.spec.ts`, `sidecar/tests/fixtures/stage4/*.json`, `sidecar/tests/fixtures/stage4-refused/*.json`
- Modify: `sidecar/tests/e2e_config.rs`

**Interfaces:**
- Fixture format as in stage 3. Accepted fixtures:
  - a policy group through an exit and a chain;
  - a rule-set group with an `srs` file and a `geosite_dat` file;
  - a DNS group per protocol, one with composition, one with a bootstrap group, one with fake IP, and the presets;
  - a files certificate source, with the throwaway certificate the preset test already makes;
  - an ACME source of each challenge type;
  - a PEM by `data` and by `path`;
  - limits with every field;
  - the cache.

  The rule-set files are tiny ones committed under `sidecar/tests/fixtures/stage4/files/`, made with a script that is committed beside them. Paths are relative, so they also exercise Task 3's working directory.
- Refused fixtures: one per refused case in the spec's Stage 4 text, each with `expect` as a substring of shoes' message.

- [ ] **Step 1: Write the panel test and generate:** `UPDATE_STAGE4_FIXTURES=1 npx vitest run src/forms/__tests__/stage4-fixtures.spec.ts`.
- [ ] **Step 2: Write** `stage4_passes_shoes_check` and `stage4_refusals_match_shoes`. Both skip without `SHOES_BIN`.
- [ ] **Step 3: Run** `SHOES_BIN=<pinned 0.3.6 shoes> cargo test --test e2e_config`. Where shoes disagrees with a panel rule, fix the rule and its test, not the fixture. Resolve the spec's "Not checked" item about `/logs` here: run a source that fails, and check whether its line reaches the controller's `/logs`. If it doesn't, drop the Logs link.
- [ ] **Step 4: Commit** `test: stage 4 entries checked by the pinned shoes`.

### Task 15: Docs and the design pass

**Files:**
- Modify:
  - `specs/27-protocol-forms.md`: the status; the Stage 4 criteria ticked, each with how it is checked; anything that diverged;
  - `ROADMAP.md` and `AGENTS.md` (the status sentences);
  - `frontend/AGENTS.md`: the layout (`components/routing/`, `certificates/`, `global/`, the new views and rule files);
  - `sidecar/AGENTS.md`: the layout (the reload route, the terms fetch, the supervisor's working directory, the `pwd` fake mode);
  - `.claude/skills/shoes-panel/SKILL.md` and its `references/`;
  - `CHANGELOG.md` (`[Unreleased]`).

- [ ] **Step 1: The design pass.** Run every new form and page in Chromium against the mock hub at 375 and 1280 px, in en/ru and both themes, with every "More options" open, several rules and servers added, and Match as YAML showing. Check for horizontal overflow, controls under 44 px, unlabelled inputs and console errors, and look at the screenshots. Run `.claude/skills/impeccable/scripts/impeccable detect --json` over the changed components and fix what it finds.
- [ ] **Step 2: Update the docs** listed above.
- [ ] **Step 3: Run every check:** panel lint, test, build and bundle; sidecar fmt, clippy, and test with `SHOES_BIN`; `shellcheck deploy/*.sh tools/*.sh`.
- [ ] **Step 4: Commit** `docs: stage 4 of the protocol forms`. Push and open the PR, with `Refs #70`, the stage 4 acceptance table and the checks run. Report it to the owner, who merges.

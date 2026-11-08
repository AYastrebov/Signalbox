# Spec 28 — shoes 0.3.7

**Status:** draft · **Priority:** P0 for stage A (it must land before any release that pins 0.3.7), P2 for stage B · **Difficulty:** L (stage A); stage B items are sized below · **Depends on:** [27](27-protocol-forms.md) (merged)

Moves the pin from shoes v0.3.6 to v0.3.7 and keeps every hub user's config running across the upgrade. What changed in shoes, with citations and the e2e run against the real 0.3.7 binary: [research/shoes-0.3.7.md](research/shoes-0.3.7.md) (called "the research" below). Citations are `path:line` in shoes at tag `v0.3.7` unless marked v0.3.6. Never read shoes master for this spec.

## Goal

1. The hub ships shoes 0.3.7, and the forms, schema, fixtures and hub kinds match what 0.3.7 accepts.
2. A hub upgraded from a 0.3.6 release starts shoes with the operator's config, without SSH and without hand edits, wherever the panel can rewrite that config without changing what it means.
3. Where it can't (the YAML editor's text, `main.yaml`, or a change of meaning), the panel says what is wrong and what to write instead, on the Config page and on the page that lists the entry.
4. Later (stage B), the operator can use 0.3.7's new options from forms.

**Why now:** 0.3.7 breaks three shapes the 0.3.6 forms write: fallback groups, file-backed `rule_group` rows and `{rule_group: x}` masks. It also silently changes what a DNS `client_chain: [a, b]` means. A release that bumps the pin without this spec leaves upgraded hubs with shoes failing to start.

## Non-goals

- Rewriting the YAML editor's text or `main.yaml`. The hub flags those entries and never edits them. Adopt is the way to move one into a form (below).
- Managed TUN forms (`auto_route` and friends). The deploys have no CAP_NET_ADMIN, no `nft` and no writable `/run/shoes` (research §2.6). Only the restart keys are in scope.
- The `sudoku_mask` wrappers, tendns (`generate-tendns-txt`), `cleanup-tun`, XHTTP `pool.h2_receive_admission`.
- Multi-hop members in client groups (`client_chains: [[a, b]]`). Spec 27 deferred them, and they stay deferred. The Exits form keeps one hop per member.
- Supporting 0.3.6 and 0.3.7 at the same time. The hub supports the pinned shoes only.

## Anti-goals

- **A migration that changes meaning without saying so.** Every managed-row rewrite is listed in its revision message. The one rewrite that isn't exactly lossless, Fallback → URL test, is an owner decision and is spelled out the same way.
- **A migration that leaves shoes worse off.** If the rewritten config fails `shoes check` where the old one passed, the hub keeps the old one (see "When the check fails").
- **Flags that never go away.** A flag clears once the entry is fixed, or, for a note about changed meaning, once the operator dismisses it.

## What breaks and what changes

From the research's summary, as it affects stored panel state:

| Shape (as the 0.3.6 forms write it) | Under 0.3.7 | Managed rows | Custom text and `main.yaml` |
|---|---|---|---|
| `rule_group` of rule-set files (bare strings or `{path, …}` objects) | Bare strings: parse error ("action-free file sources moved to rule_source_group", `src/config/types/groups.rs:511-514`). Objects: they parse, but as `allow` policies (`src/config/types/rules.rs:299-321`) | Migrated to `rule_source_group` | Flagged: **breaks** (bare strings) or **changed** (objects) |
| `masks: {rule_group: x}`, at any depth | Parse error: "rule_group predicate was renamed; use {rule_source_group: name} …" (`src/rules/config.rs:121-123`) | Migrated to `{rule_source_group: x}` | Flagged: **breaks** |
| `client_group` `type: fallback` with `health_check` | Parse error: "unknown field `health_check`" | Migrated to URL test (decision 2) | Flagged: **breaks** |
| `global_limits` | Accepted, with a WARN; an alias of `global_settings` (`src/config/types/groups.rs:712-730`) | Migrated to `global_settings` | Flagged: **deprecated** |
| DNS server `client_chain: [a, b]` (two or more items) | Accepted, but now one chain a → b, where 0.3.6 read two alternatives | Migrated to the alternatives form (decision 3) | Flagged: **changed** |
| `client_group` with `client_proxies` | Accepted, with a WARN; still alternatives | Kept until edited, flagged **deprecated** (decision 4) | Flagged: **deprecated** |
| Round-robin over nested groups | Accepted; each listed alternative now gets one turn instead of each flattened leaf (research B6) | Not migrated (nothing to rewrite) | Not flagged; the Exits help text says it |

## Verified for this spec

Two items the research marked unverified, and the url-test mapping, checked in the source at `v0.3.7` and with the released x86_64 binary (`shoes check`).

**DNS accepts the alternatives wrapper.** A DNS server's `client_chain` (alias `client_chains`) is `NoneOrSome<ClientChain>` (`src/config/types/dns.rs:43-44`). `NoneOrSome` is `#[serde(untagged)]` and tries `One(T)` before `Some(Vec<T>)` (`src/option_util.rs:32-41`). So:

- `[a, b]` is read as one `ClientChain` from a sequence of hops (`src/config/types/rules.rs:132`). That's one chain, a → b.
- `[{chain: [a]}, {chain: [b]}]` fails as one chain, because a hop object without `pool` must be an inline client and `chain` is no client field (`rules.rs:514-543`). It is then read as `Some`: two chains, each `{chain: […]}` (`rules.rs:170-183`).
- Each chain is compiled on its own (`src/config/validate.rs:1104`), and two or more become one round-robin chain group (`src/dns/builder.rs:1083-1091`).
- shoes' own test covers `{chain: [a, b]}` and `[{chain: [a, b]}]` as one chain (`src/config/validate/tests.rs:1867-1898`).

With the binary:

| `client_chain` on the DNS server | 0.3.6 | 0.3.7 |
|---|---|---|
| `tcp://…` with `[a, direct]` | valid | refused: "Direct connectors can only be used at hop 0, not hop 1" |
| `tcp://…` with `[{chain: [a]}, {chain: [direct]}]` | valid | valid |
| `tls://…` with `[{chain: [a]}, {chain: [b]}]` | — | valid |
| `tls://…` with `{chain: [{pool: [a, b]}]}` | — | valid |
| `udp://…` with `[{chain: [a]}, {chain: [b]}]` | — | refused: "UDP DNS only supports direct client_chain" (unchanged rule, `validate.rs:1131`) |

The first row shows that 0.3.6 read the list as alternatives and 0.3.7 reads it as a chain. The second shows that both versions accept the wrapper and read it as alternatives. **So decision 3 holds as written, with no fallback needed.** The wrapper form is also what shoes' own deprecation message recommends for groups (`src/config/types/groups.rs:193`).

**`rule_group` and `rule_source_group` share one namespace.** Both kinds insert into one `names` set, which refuses a repeat with "duplicate or empty rule group name: {name}" (`src/rule_set/mod.rs:607-626`). With the binary, a `rule_source_group: x` beside a `rule_group: x` is refused with that message, and so are two `rule_source_group: x`. `names.rs` must give them one namespace.

**URL test fields at 0.3.7** (`src/config/types/groups.rs:134-141`, `:220-231`, `:244-258`):

| Field | Default | Rule |
|---|---|---|
| `url` | required | http(s), checked by the same probe policy as 0.3.6's `health_check.url` (`validate_automatic_target`) |
| `interval` (s) | 300 | 1..=86400 |
| `timeout` (ms) | 5000 | 1..=60000 and at most `interval` × 1000 |
| `tolerance` (ms) | 50 | |
| `lazy` | true | |

0.3.6's `health_check` held `url`, `interval_secs` (1..=86400, required), `timeout_ms` (default 5000, 1..=32767) and `expected_status` (default 204, 100..=599) (v0.3.6 `src/config/types/groups.rs:42-59`, `src/control/health.rs:57-68`). A URL test has no expected status: any HTTP response counts as up (`src/control/probes.rs:738`). The default `timeout` of 5000 is refused when `interval` is under 5 s; the binary confirms it ("url-test interval must be 1..86400 seconds; timeout 1..60000 ms and no longer than interval"). So the migration always writes `timeout` (below).

**Client groups accept the alternatives wrapper with selectors and URL tests.** With the binary: a selector with `client_chains: [{chain: [a]}, {chain: [b]}, {chain: [direct]}]`, a selector whose `default` names an inline client inside a wrapper, a selector with only `[{chain: [direct]}]`, and a URL test with wrapped members all pass `shoes check`.

## Stage A: compatibility

Ships in one PR with the pin bump. Until it lands, master must not pin 0.3.7.

### Pins, schema and deploy

- `deploy/shoes-pins.env`: `SHOES_VERSION=v0.3.7`, `SHOES_SHA256_x86_64_unknown_linux_musl=c594d7b30b474b6b3ab4cd30cc0996ba39aac2e66ffaadd725894037866a2705`, `SHOES_SHA256_aarch64_unknown_linux_musl=37f6d7da72bbef195287eb2c94fd23ab3930b237b420ddb1a9e0a03db9d05d28`. Both match the release's `SHA256SUMS` (checked again for this spec).
- The schema, following `schema/README.md` "Bumping shoes": 62 fixtures from `v0.3.7` (research §1.7), `SHOES_VERSION` in `tools/gen-shoes-schema.mjs`, the entry `oneOf` order (`global_settings` first, `rule_source_group` before `rule_group`; research §1.1), and the defs from research §4 "Schema". The removed defs: `fallback`, `health_check` and the `{rule_group}` predicate. Then `SCHEMA_VERSION` (`sidecar/src/panel_config/mod.rs:142`), the `include_str!` in `sidecar/src/http/config.rs`, `sidecar/tests/http_config.rs`, the frontend fixture count, and `npm run gen:validator`.
- The schema covers every 0.3.7 key, including stage B's and the deferred ones, so the YAML editor completes them. The forms' coverage test then lists what the forms don't place yet. Stage A adds each new property to `COVERAGE_EXCEPTIONS` with "stage B" or "deferred" as the reason, and stage B removes them as it places them.
- The licences. The 0.3.7 tarball has `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/`, and the release notes ask distributors to keep them:
  - The image copies them to `/usr/share/licenses/shoes/` (`deploy/Dockerfile`).
  - `install.sh` installs them to `/usr/local/share/licenses/shoes/` and records them in its installed list, so an uninstall or reinstall handles them like the binary.
  - `deploy/test-install.sh` and `deploy/test-image.sh` check that they're there.

### Hub kinds and names

- `managed.rs` `entry_kind`: a `global_settings` or `global_limits` key gives the kind `global_settings`, checked first, as shoes does now. `rule_source_group` is a kind, checked before `rule_group`. `kind_noun`: `rule_source_group` → ("rule-set group", `rule_source_group`); `global_settings` → ("global settings", none).
- `names.rs`:
  - `NAME_KEYS` gains `rule_source_group`, and `namespace` gives it the rule group namespace (verified above).
  - `SINGLETONS` is `global_settings` and `cache_file_path`, and a `global_limits` key counts as `global_settings`. The message names whichever key the other entry uses ("global_limits is already defined in the YAML editor; shoes allows one global_settings").
  - The inline-name walk follows `client_chains`/`client_chain` in groups, into `{chain: […]}` and `{pool: […]}`. A named member (`{name, chain}`) claims a control name, as an inline client's `name` does (research §1.3, `src/config/validate.rs:733-734`).
- `http/entries.rs` `require_form_kind` accepts `rule_source_group` and `global_settings`, not `global_limits`. A `global_limits` entry posted by an old tab is refused with a 422 that says to reload the page.
- Revision messages: "Add rule-set group lists", "Change global settings".

### Restart rules (`impact.rs`)

- `rule_cache_dir` under `global_settings` or `global_limits`: adding, changing or removing it is a restart ("changing rule_cache_dir requires a restart", `src/process.rs:64-70`).
- Managed TUN: when `auto_route` is true on the old or the new side of a TUN, a change to any key in the compared spec is a restart: `device_name`, `name`, `address`, `netmask`, `addresses`, `mtu`, `segmentation_offload`, `route_address`, `route_exclude_address`, `bootstrap_dns`, `auto_redirect`, `auto_dns`, `dns_hijack`, `icmp_enabled` and `linux` (`src/desktop/linux/spec.rs:15-27`, refused at `src/desktop/linux/mod.rs:184-190`). `auto_route` itself stays in `TUN_RESTART_KEYS`. Without `auto_route`, these keys keep today's reload behaviour.
- The citation comments move to v0.3.7 lines.

### Supervisor

- `read_version` runs `shoes -V`, which prints one line (`shoes 0.3.7`). `--version` now prints three (research §2.3).
- **Reload results that no apply asked for.** shoes reloads itself when a remote rule source refreshes, under `--no-reload` too (research §2.1). A `Servers ready` or `Reload rejected; …` line that arrives while no apply is in flight is logged at info (a rejection at warn, with shoes' message) and otherwise ignored. It doesn't set `status.last_error` (today `supervisor.rs:370` sets it) and doesn't count as any apply's answer. The pipeline marks the window from its signal to the end of its confirm, and the supervisor reads that mark.
- Inside that window the supervisor can't tell the two apart, and that's accepted. shoes reloads from the files on disk, which are the apply's files from the swap on, so a `Servers ready` there tells the truth about the file the apply wrote.

### The startup migration

A new module, `sidecar/src/panel_config/compat.rs`, holds two pure functions over JSON:

- `migrate(rows) -> (rows, Vec<Change>)` rewrites managed rows, enabled and disabled alike, and lists what it did.
- `scan(managed, custom, main) -> Vec<CompatNote>` finds what still needs the operator.

Both are table-tested with each shape above.

**What `migrate` rewrites** (it returns rows unchanged when none applies, so it is idempotent):

1. **Rule-set groups.** A `rule_group` row whose every `rules` item is a string or an object without `action` becomes `{rule_source_group: <name>, rules: <same items>}`. 0.3.6 refused a group that mixed the two, so the test is exact. Other keys on the row are kept.
2. **Masks.** Every `{rule_group: x}` predicate in a managed row's rules becomes `{rule_source_group: x}`, at any depth: in a rule's `masks`/`mask`/`conditions`, inside `all`, `any` and `not`, in policy rows and in listeners' inline rules. In 0.3.6 a `{rule_group}` predicate could only name a file group (a policy group was refused: research, `policy-group-as-mask`), so the rewrite is exact even when `x` lives in the custom text.
3. **Global settings.** `{global_limits: {…}}` becomes `{global_settings: {…}}`, with the same fields.
4. **Fallback groups → URL test** (decision 2). `type: fallback` with `health_check: {url, interval_secs, timeout_ms?, expected_status?}` becomes `type: url-test`, `url`, `interval: interval_secs`, `timeout: min(timeout_ms or 5000, interval_secs × 1000)`. Members and every other key are kept. `expected_status` has no URL-test field and is dropped. The change lists the dropped status and a clamped timeout, if any. A fallback row without a usable `health_check` (which 0.3.6 never accepted) is left alone and flagged.
5. **DNS alternatives** (decision 3). On every DNS server object in a managed row (`dns_group` rows, a listener's or TUN's inline `dns`), a `client_chain`/`client_chains` list of two or more items becomes the alternatives form. Each item is wrapped on its own:
   - a group name or an inline client `e` becomes `{chain: [e]}`;
   - a list `[x, y]` (a multi-hop alternative in 0.3.6) becomes `{chain: [x, y]}`;
   - an item already shaped `{chain: …}` is kept.

   The key keeps its spelling. A single string, a one-item list and an already wrapped list are left alone.

`client_proxies` is never renamed by the migration (decision 4).

**When it runs.** In `serve` (`sidecar/src/main.rs`), before `Supervisor::start`:

1. Read `shoes -V`. If the binary isn't 0.3.7 or newer, skip the migration and log why. A hub pointed at an older `shoes_bin` keeps working as before, apart from the forms.
2. If `panel.shoes.yaml` has drifted (its hash isn't the stored `disk_hash`), skip. The drift banner gets a line saying the 0.3.7 migration waits for the drift to be resolved. "Discard the edit" (`DriftResolution::Overwrite`) runs `migrate` on the live rows before it re-applies them. "Keep the file" (`Import`) moves the file into the custom text, where `scan` flags what's left.
3. Take the live revision's rows and run `migrate`. If nothing changed, stop: no revision.
4. Render the new desired state and `shoes check` it, and, if it fails, the current file too. Then:
   - **The new state passes:** write `panel.shoes.yaml`, store its hash, and insert one revision: actor `system`, outcome `applied`, the same custom text, the migrated rows.
   - **The new state fails, but the current file passed:** keep the current file, insert nothing, and log the check's message. `scan` raises a `migration_failed` note naming that message. This means a bug in `migrate`, so the test suite must make it unreachable for every shape it rewrites.
   - **Both fail** (the rest of the failure is in text the hub doesn't rewrite): write the migrated state anyway and record it as above. The rows are strictly closer to what 0.3.7 accepts. shoes then exits at startup as it would have, and the existing supervisor and Config page UX takes over, with `scan`'s notes saying which custom entries to change.
5. Start the supervisor and the pipeline as today. Reconcile sees the stored hash and finds no drift.

**The revision message** starts "Migrate to shoes 0.3.7:" and lists each change on its own line, by kind and name. For example:

```
Migrate to shoes 0.3.7:
- rule-set group lists: rule_group → rule_source_group
- rule group policy: 2 conditions {rule_group: lists} → {rule_source_group: lists}
- global limits → global_settings
- exit auto: Fallback → URL test (https://www.gstatic.com/generate_204, every 300 s, timeout 5000 ms; expected status 204 dropped)
- DNS group secure, server 1: route [nl, de] kept as alternatives ([{chain: [nl]}, {chain: [de]}])
```

The revision appears in History like any other and is restorable like any other.

**Restore.** Restoring a revision from before the migration runs `migrate` on its rows first. The restore's revision message adds the same change list. Otherwise every such restore is refused by `shoes check`, and the operator would have to redo the migration by hand.

**The report.** Migration `0004` adds a table `shoes_migrations (shoes_version TEXT PRIMARY KEY, ran_at INTEGER, revision_id INTEGER NULL, report_json TEXT, dismissed_at INTEGER NULL)`. On the first start on a given shoes version, the hub stores the changes and the **changed**-severity notes that `scan` found in the custom text and `main.yaml`. Those notes are about meaning, and nothing in the text says whether the operator already took them into account. So they come from this report and stay until dismissed. The other notes are computed live and clear when the text is fixed.

### Flags (`scan`)

A `CompatNote` is `{ source: "panel" | "custom" | "main", id?, index?, line?, kind, name?, severity: "breaks" | "changed" | "deprecated", code, message, fix }`. `message` and `fix` are English text from the hub, and the panel translates them by `code`.

| `code` | Severity | Where it's raised | `fix` says |
|---|---|---|---|
| `fallback_group` | breaks | custom, main (and a managed row the migration couldn't convert) | Change it to `type: url-test` with `url` and `interval`, or Adopt it, which converts it as the migration does |
| `rule_group_files` | breaks | custom, main: bare string items | Rename the key to `rule_source_group` |
| `rule_group_file_objects` | changed | custom, main: only `{path}` items, no actions | Rename the key to `rule_source_group`. As a `rule_group`, each file is now an `allow` policy |
| `rule_group_mask` | breaks | custom, main | Write `{rule_source_group: x}` and declare `x` with `rule_source_group` |
| `global_limits` | deprecated | custom, main | Rename the key to `global_settings` |
| `client_proxies` | deprecated | panel, custom, main | Panel row: a **Convert** action (below). Text: write `client_chains` with each member wrapped, `[{chain: [a]}, {chain: [b]}]`. A bare `[a, b]` would be one chain |
| `dns_chain_list` | changed | custom, main (from the report) | `[a, b]` is now a chain a → b. For alternatives, write `[{chain: [a]}, {chain: [b]}]` |
| `migration_failed` | breaks | panel | The check message. shoes runs the previous file |

Where they show:

- **`GET config`** returns `compat: CompatNote[]`. The Config page shows a banner above the editor ("N entries need changes for shoes 0.3.7") with one line per note, jumping to its line as problems do, and its fix. Dismissing the changed-severity notes calls a new route, `POST config/compat/dismiss` (same guards as every mutating route, no revision). While the latest migration's revision is live, the banner also links to it ("The hub migrated N panel entries; see revision #k").
- **`GET entries`** rows carry `compat?: CompatNote[]`. The Exits, Routing and Global pages show a "Needs attention" state in the row (the state stays in the row, as spec 27's pages do) with the fix behind it. A YAML-editor row's Adopt runs `migrate` on the adopted entry, and the dialog lists what it rewrote. So Adopt is the one-click fix for a flagged custom entry whose kind has a form.
- **Convert** (Exits, panel rows with `client_proxies`): a More-menu action that rewrites the row's members to `client_chains` with each wrapped, through the usual review dialog.
- If shoes can't start, the Config page's existing "shoes exited" state shows these notes first, since they're the likely cause.

### Panel

- **Routing:**
  - Rule-set groups become `rule_source_group` rows. The rule-set files form writes `{rule_source_group, rules}`. It drops the 0.3.6 mixed-group checks that no longer hold (research B2) and adds the new refusals: a bare string in a `rule_group`, a source group named in listener `rules`, an unknown source group, a policy group named in `{rule_source_group}` (research B1 lists the messages).
  - The condition picker's "rule-set group" condition writes `{rule_source_group: x}` and reads `{rule_group: x}` only to flag it.
  - The name check puts both kinds in one namespace.
  - Reload shoes applies to `rule_source_group` rows.
  - Files: `forms/routing-rules.ts`, `forms/masks.ts`, `forms/registry/routing.ts`, `components/routing/routing-info.ts`, `views/RoutingView.vue`, `forms/entry-kinds.ts` (`EntryKind`, `ENTRY_DEFS`), `ConditionList.vue`, `RuleCard.vue`, the locales (research §4 has the lines).
- **Global:** the page reads `global_settings` and `global_limits` and writes `global_settings`. Editing a `global_limits` row saves it as `global_settings`, and the review diff shows the rename. `GlobalView.vue`, `global-info.ts`, `forms/registry/global.ts`, `forms/global-rules.ts` (messages now start `global_settings.`), `LimitsForm.vue`, `useEntriesPage.ts`.
- **Exits:**
  - Fallback goes: `AddExitDialog.vue`, `forms/registry/client/group.ts`, `forms/exit-rules.ts`, the `health_check` section of `EntryForm.vue`, `ExitsView.vue:124`, `ExitRow.vue`, and the `exits.type.fallback`, `exits.pick.fallback` and `exit.healthCheck*` keys.
  - New and edited groups write `client_chains: [{chain: [m1]}, {chain: [m2]}, …]`, each member wrapped, including a one-server exit's single inline client. A row keeps `client_proxies` while its members are untouched. Changing the members, or the Convert action, writes `client_chains`.
  - The members editor reads both spellings. A member it can't express as one hop (a multi-hop chain, a pool) shows as a YAML member card and is kept unchanged.
  - `exit-rules.ts` checks members through the wrapper, with stage 3's hop rules inside each chain.
  - The help text for round robin says each listed member gets one turn, and a nested group keeps its own policy.
- **DNS** (`DnsServerCard.vue`, `forms/routing-rules.ts`):
  - The route choice gains **One of these exits**, which reads and writes the alternatives form (a list of `{chain: [name]}`). The migrated rows open in it.
  - **Through a chain of exits** writes `[a, b]` and now means it, as a route's `client_chain` does. Its hop checks are stage 3's: direct and WireGuard only at hop 0 (`stage4/dns-tls.json`'s `["nl", "de"]` still passes).
  - The help text under each choice says what shoes does with it.
- **Mock and types:**
  - `mock/hub.ts`: the new kinds, `global_settings`, the version `0.3.7`, a seeded migration revision and notes.
  - `mock/data.ts`: rule payloads wrapped in `{"masks": …}`, `Relay` nodes, no `Fallback`.
  - `types/api.ts`: `sniffProtocol` on `ConnectionMetadata`.
  - The Proxies and Exits views render `Relay` nodes (`api.ts` already has `RelayProxy`) as plain entries with their hops; no new design.
- en and ru for every new string.

### Fixtures

Written by `exit-fixtures.spec.ts` and `stage4-fixtures.spec.ts`, as today, and run by `e2e_config.rs`, whose asserted counts change with them:

- Dropped: `exits/group-fallback.json`, `exits-refused/fallback-duplicate-members.json`.
- Changed:
  - `stage4/rule-set-files.json` and the `source-*` fixtures use `rule_source_group`.
  - The `expect` substrings follow research §"E2E evidence": `limits-grace-long`, `limits-window-small`, `masks-empty`, `policy-group-as-mask` (through `{rule_source_group: policy}`), `unknown-rule-group-mask` ("unknown rule source group: nope"). `limits-twice` too, if its substring names `global_limits`.
- Replaced: `rule-group-mixed.json` and `source-group-in-rules.json` (now accepted) by `rule-group-bare-string.json` and `source-group-as-listener-rules.json`.
- Added:
  - `exits/group-chains.json` (selector and URL test with wrapped members, a one-server exit);
  - `exits/group-url-test-from-fallback.json` (the migration's output for `interval_secs: 3`, `timeout_ms: 5000`);
  - `stage4/dns-alternatives.json`, `stage4/global-settings.json`;
  - `stage4-refused/dns-chain-direct-hop1.json`, `stage4-refused/global-settings-and-limits.json` (with `hub`, since `name_clashes` reports it too).
- Migration: `sidecar/tests/fixtures/migration/` holds 0.3.6-shaped managed rows, one per row of the table at the top. A new e2e test, `migration_passes_shoes_check`, runs `migrate` on them and checks the result with the pinned shoes.

### Docs

- `schema/README.md`: the "v0.3.6 differences" list goes (or says how 0.3.7 differs from master, if anything does), along with the `health_check` "strict key" and the version mentions.
- The version mentions in `sidecar/AGENTS.md` (Testing notes) and the header of `sidecar/tests/e2e_config.rs`.
- `.claude/skills/shoes-panel/references/clash-api.md` recaptured from 0.3.7 (`/version`, rule payloads, `sniffProtocol`, Relay); `architecture.md` and `component-patterns.md` version mentions.
- `ROADMAP.md`'s cross-cutting note ("tested with 0.3.6") and M2's schema version.
- `CHANGELOG.md`: the pin, the migration and what it rewrites, the flags.
- Spec 27 gets one line under its intro pointing here for 0.3.7.

## Stage B: new options as forms

Each item is its own PR after stage A, in this order. Sizes use the roadmap's legend.

| # | Item | Size | Priority | Notes |
|---|---|---|---|---|
| B1 | `network` and `protocol` conditions | S | P1 | Two condition types in `CONDITION_TYPES` (`network: tcp \| udp`, `protocol: stun \| dtls`), under `conditions:` (research §1.3). The help text says `protocol` makes the listener peek at the first UDP datagram. |
| B2 | DNS `hosts` | S | P1 | A host → IP list editor on DNS groups (and on inline DNS where the form shows one). Field rules: valid hostname, no unspecified address, no duplicate, no overlap with fake IP (`src/dns/hosts.rs:22-64`). TTL 60 is shown, not editable. |
| B3 | Global `ntp`, `rule_cache_dir` | S | P2 | `ntp`: `server` (host:port), `interval_secs` 60..=86400, `timeout_secs` 1..=30 (`src/config/types/ntp.rs:8-58`). It reloads. `rule_cache_dir`: a path picker defaulting under the hub's data dir (the systemd unit can only write there or `/etc/shoes`, research §2.6), refused if world-writable. The review shows a restart. |
| B4 | Global `default_dns` | M | P2 | Reuses the listener DNS choice (stage 2). The Listeners page's DNS choice says "inherits the global default" when one is set (`validate.rs:314-321`). |
| B5 | Hysteria2 and TUIC exits | M | P1 | `CLIENT_PROTOCOLS` gains `hysteria2` (password, Salamander `obfs` with a ≥ 4 byte password, port `hopping`, `udp_enabled`) and `tuic` (uuid, password, `udp_relay_mode`, `heartbeat_interval_secs`). `transport: quic` is fixed. The chain checks add "native QUIC clients require transport: quic at hop 0" (`src/config/types/quic_client.rs`, `quic_client/mod.rs:28-42`). These are the exits a stage 1 Hysteria2 or TUIC listener pairs with. |
| B6 | WebSocket early data | S | P2 | `max_early_data` and `early_data_header_name` on the server and client WebSocket (`src/websocket/early_data.rs:76-112`). The server help text mentions the 2048-byte default and that other subprotocol tokens are now decoded or refused. |
| B7 | AnyTLS client reuse | S | P3 | The four reuse fields under "More options", defaults from the schema. |
| B8 | `quic_socket_buffer` text | S | P3 | The default (now 8 MiB) comes from the schema. The help text says it also covers outbound QUIC and DoH3. |
| B9 | `sniffProtocol` and Relay on the dashboard | S | P3 | A Connections column or detail row for `sniffProtocol`. Relay nodes in the route flow. |
| B10 | Nested conditions (`all`, `any`, `not`) | M | P3 | A tree editor in `ConditionList.vue`, replacing "Match as YAML" for these three. Spec 27 stage 4 kept them as YAML on purpose, so this goes last among the conditions work. |
| B11 | Remote rule sources | L | P2 | Needs the pipeline change below. |

**Remote rule sources (B11).** `shoes check` never downloads, and it refuses a remote source that has no cached copy (`src/rule_set/mod.rs:681-701`). A real reload fetches it (`src/process.rs:89-99`). So check-then-SIGHUP can't add one today. The design, my default:

1. The rule-set files form offers a remote source (`url`, `download.client_chain`, `download.bootstrap_url`, `update_interval`, `format`) only when `global_settings.rule_cache_dir` is set, so the source survives restarts and later checks pass from the cache.
2. **Stub check.** Before `shoes check`, the hub swaps each remote source with no cached file for a local empty file of the same `format` in a temp dir. The rest of the config is then checked for real, references to the group included.
3. The apply goes ahead by SIGHUP, with the confirm timeout raised to 150 s for an apply that adds or changes an uncached remote source (shoes' download cap is 120 s, `src/rule_updater/mod.rs:27-33`). If the download fails, shoes rejects the reload and keeps its servers ("Reload rejected; current servers retained"), and the pipeline rolls back as it does today.
4. The review dialog says the source is downloaded on apply and how long that can take.
5. Refreshes later on are shoes' own reloads, which stage A's supervisor change already ignores.

Unverified, to check before building: what shoes does at **startup** when a remote source has no cache and the download fails. A hub restart in that state must not leave shoes down. If it does, the form requires a successful first apply (which fills the cache) before the row counts as applied.

## Deferred

- Managed TUN forms. The restart keys are in stage A. The forms need a deploy that grants CAP_NET_ADMIN, `nft` and `/run/shoes`, and no deploy plans to.
- `sudoku_mask` (client and server), `generate-tendns-txt` (shoes doesn't resolve tendns yet), `cleanup-tun`, XHTTP `pool.h2_receive_admission`.
- Multi-hop group members, as in spec 27.

## Acceptance criteria

### Stage A

- [ ] `deploy/shoes-pins.env` pins v0.3.7 with the hashes above, and the image and `install.sh` install the binary plus `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/` (`deploy/test-image.sh`, `deploy/test-install.sh`).
- [ ] The schema is generated for 0.3.7. All 62 fixtures validate, the contract test's negative cases fail with the 0.3.7 `shoes check`, and `entry-validator.spec.ts` passes after `npm run gen:validator`.
- [ ] `SHOES_BIN=<pinned 0.3.7> cargo test --test e2e_config` is green: the six existing tests (`config_pipeline_with_real_shoes`, `presets_pass_shoes_check`, `exits_pass_shoes_check`, `exit_refusals_match_shoes`, `stage4_passes_shoes_check`, `stage4_refusals_match_shoes`) with the fixtures above, plus `migration_passes_shoes_check`.
- [ ] A hub whose live revision holds every 0.3.6 shape in the table above starts on 0.3.7 with shoes running. It records exactly one `system` revision listing each change, and restoring the revision before it, then restarting, migrates again with no other loss. Tested in `sidecar/tests/` with a fake shoes and in the e2e with the real one.
- [ ] A second start records no revision (idempotent).
- [ ] The migration doesn't run when the file has drifted. "Discard the edit" applies the migrated rows, and "Keep the file" leaves the custom text flagged.
- [ ] A migration whose result fails `shoes check` where the old file passed leaves the file and the revisions unchanged and raises `migration_failed`.
- [ ] A fallback group becomes a URL test with its members, probe URL and interval, and a `timeout` no longer than the interval. `interval_secs: 3` produces `timeout: 3000`.
- [ ] A managed DNS route `[a, b]` becomes `[{chain: [a]}, {chain: [b]}]`. One string or a one-item list is untouched. The DNS form opens the result as **One of these exits**.
- [ ] The YAML editor's text and `main.yaml` are never modified by the migration (byte comparison in the tests). Each shape in them is flagged with its `code` on the Config page, and on the Exits, Routing or Global page for its row.
- [ ] Changed-severity notes stay until dismissed. The other notes clear once the text is fixed.
- [ ] Adopting a flagged custom entry migrates it, and the dialog lists the rewrite.
- [ ] Exits: no Fallback anywhere. New and changed groups write wrapped `client_chains`. A `client_proxies` row is flagged deprecated, stays unchanged until its members change, and Convert rewrites it.
- [ ] Routing writes `rule_source_group` and `{rule_source_group: x}`, and refuses a `rule_group` and a `rule_source_group` with one name (inline and with a 422 from the hub).
- [ ] Global writes `global_settings`. A `global_settings` beside a `global_limits` anywhere is refused before `shoes check`.
- [ ] `impact.rs` reports a restart for a `rule_cache_dir` change and for managed-TUN spec keys with `auto_route`, with tests.
- [ ] `/status` `shoes.version` is one line, `shoes 0.3.7`.
- [ ] A `Servers ready` or reload rejection with no apply in flight doesn't change `last_error` or any revision's outcome (supervisor test with a fake shoes).
- [ ] The mock hub runs every new state (migration revision, notes, Convert) with `npm run dev`. en and ru are complete, and the pages work at 375 px.
- [ ] `cd frontend && npm run lint && npm test && npm run build` and `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` pass.

### Stage B

- [ ] Each item B1–B11 that ships adds its fields to the registry and removes its `COVERAGE_EXCEPTIONS` entries, with en and ru labels.
- [ ] Each ships with fixtures that pass the pinned `shoes check` and refusals that match shoes' message.
- [ ] B5: a Hysteria2 and a TUIC exit, with Salamander and port hopping, pass `shoes check`, and a native QUIC client at hop 1 is refused by the form and by shoes.
- [ ] B11: adding a remote source to a hub without a cached copy applies after the download and rolls back when the download fails. A stub check catches an unrelated error in the same apply.

## Implementation steps (stage A)

1. Pins, schema generator, fixtures, `SCHEMA_VERSION`, validator; the `COVERAGE_EXCEPTIONS` for new keys. Licences in the Dockerfile and `install.sh`, with their tests.
2. Sidecar: kinds, names and singletons, `entries.rs`, `impact.rs`, `read_version`, reload results with no apply in flight.
3. Sidecar: `compat.rs` (`migrate`, `scan`) with table tests; migration `0004`; the startup step in `serve`; restore and drift Overwrite through `migrate`; Adopt through `migrate`; `compat` in `GET config` and `GET entries`; `POST config/compat/dismiss`.
4. Panel: Routing (source groups, masks, names), Global (`global_settings`), Exits (no Fallback, wrapped `client_chains`, Convert, the members editor), DNS (the two routes), the flags on every page and the Config banner.
5. Panel: mock hub and controller data, `api.ts`, Relay rendering; locales.
6. Fixtures regenerated and added; `migration_passes_shoes_check`; the e2e against the pinned 0.3.7.
7. Docs (the list above), `CHANGELOG.md`; the design pass at 375 px in both languages for the changed pages.

## Implementation steps (stage B)

Per item, in the table's order: registry and coverage, field rules with citations, form, locales, fixtures through the pinned `shoes check`, mock hub. B11 also changes the pipeline (stub check, the longer confirm) and gets a hub test with a fake shoes that downloads slowly.

## Decisions

**The owner's (binding):**

1. **Migration:** automatic on hub start, lossless, managed rows only, one `system` revision. The custom text and `main.yaml` are flagged, never rewritten.
2. **Fallback → URL test**, keeping members, probe URL and interval. The Exits page no longer offers Fallback.
3. **DNS `[a, b]` keeps its 0.3.6 meaning** through the alternatives wrapper. From then on the form's chain route means a chain. Verified: 0.3.7 accepts the wrapper on DNS servers (above).
4. **Exits write `client_chains`** with each member wrapped. `client_proxies` rows stay until edited and are flagged deprecated.

**My calls (open to challenge):**

- The migration is a pure function run on every start, not a one-time marker, so it also serves restore, drift Overwrite and Adopt. The `shoes_migrations` table records only the report for the changed-severity notes.
- `timeout` is always written on a migrated URL test: `min(timeout_ms or 5000, interval × 1000)`. shoes' default of 5000 is refused when the interval is under 5 s.
- `expected_status` is dropped: a URL test has no such field and counts any HTTP response.
- A migration that fails `shoes check` only where the old file passed is not written. When both fail, the migrated rows are written anyway.
- The migration is skipped when `shoes -V` is older than 0.3.7, so a hub pointed at an old binary doesn't break itself.
- Restore runs `migrate` on old revisions instead of letting `shoes check` refuse them.
- Remote rule sources are stage B, with a stub check and a longer confirm, and only with `rule_cache_dir` set.
- Reload results with no apply in flight are logged and ignored.
- Managed TUN forms are deferred. `impact.rs` learns their restart keys now.
- `sudoku_mask`, tendns and `cleanup-tun` are deferred.
- shoes' `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/` ship in the image and with `install.sh`, in stage A.
- `/status` reads the version with `shoes -V`.
- The schema covers every 0.3.7 key from stage A, and the forms catch up through `COVERAGE_EXCEPTIONS`.

**Open questions for the owner:**

1. **Fallback's ordering.** A fallback group used the first healthy member in order. A URL test uses the fastest within `tolerance`. Should the migration set a large `tolerance` (e.g. 60000) to make it closer to "stay on the current member", or keep shoes' 50?
2. **Restore.** Is re-running the migration on restore right, or should an old revision restore as it was (and be refused by `shoes check`)?
3. **Remote sources at startup.** If shoes can't fetch an uncached source at startup, does it start without it or exit? That decides whether B11 needs the "first apply fills the cache" rule (to verify with the binary before B11).
4. **Self-reloads during an apply.** Is it acceptable that a remote-source refresh landing in an apply's confirm window counts as that apply's answer? The argument above says it's truthful, but it hasn't been seen live.
5. **Release pairing.** Does stage A ship as a minor release (0.4.0) because of the startup migration, or as a patch?

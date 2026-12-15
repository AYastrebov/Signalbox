# Spec 28 — shoes 0.3.7

**Status:** stage A merged ([#89](https://github.com/AYastrebov/signalbox/pull/89), ships as 0.3.4); stage B merged ([#88](https://github.com/AYastrebov/signalbox/issues/88)): B1 to B11 done, in the next release · **Priority:** P0 for stage A (it must land before any release that pins 0.3.7), P2 for stage B · **Difficulty:** L (stage A); stage B items are sized below · **Depends on:** [27](27-protocol-forms.md) (merged)

The panel and the hub target shoes v0.3.7. What 0.3.7 accepts, with citations and the e2e run against the real binary: [research/shoes-0.3.7.md](research/shoes-0.3.7.md) (called "the research" below). Citations are `path:line` in shoes at tag `v0.3.7`. Never read shoes master for this spec.

## Goal

1. The hub ships shoes 0.3.7, and the forms, schema, fixtures and hub kinds produce and check what 0.3.7 accepts.
2. Every form writes 0.3.7's shapes: `rule_source_group`, `global_settings`, `client_chains`, and DNS chains with 0.3.7's meaning.
3. Later (stage B), the operator can use 0.3.7's new options from forms.

**Why now:** the forms of spec 27 write three shapes that 0.3.7 refuses (fallback groups, file-backed `rule_group` entries, `{rule_group: x}` masks) and one whose meaning 0.3.7 changed (a DNS `client_chain: [a, b]`). The pin can't move without this spec.

## Non-goals

- Migrating configs written for 0.3.6. The panel is in active development, so there are no installs to carry over. A stored row or a revision in a 0.3.6 shape is refused by `shoes check` like any other invalid entry.
- Supporting 0.3.6 and 0.3.7 at the same time. The hub supports the pinned shoes only.
- Managed TUN forms (`auto_route` and friends). The deploys have no CAP_NET_ADMIN, no `nft` and no writable `/run/shoes` (research §2.6). Only the restart keys are in scope.
- The `sudoku_mask` wrappers, tendns (`generate-tendns-txt`), `cleanup-tun`, XHTTP `pool.h2_receive_admission`.
- Multi-hop members in client groups (`client_chains: [[a, b]]`). Spec 27 deferred them, and they stay deferred. The Exits form keeps one hop per member.

## Anti-goals

- **A form that writes a shape 0.3.7 refuses or deprecates.** Fallback, `health_check`, `{rule_group}` masks, file items in a `rule_group`, `global_limits` and `client_proxies` are never written.
- **A save that changes meaning.** Reading `client_proxies` and writing `client_chains` wraps each member on its own, so the members stay alternatives.

## What 0.3.7 changes for the panel

| Area | The panel produces (0.3.7) | The panel stops producing (0.3.6) |
|---|---|---|
| Rule-set files | `rule_source_group: x` with `rules: [<path> \| {path, format, …}]` (`src/config/types/groups.rs:519-542`) | A `rule_group` of files. A bare string there is a parse error, and a `{path}` object there is an `allow` policy (`src/config/types/rules.rs:299-321`) |
| Masks naming a rule-set group | `{rule_source_group: x}`, at any depth (`src/rules/config.rs:96-127`) | `{rule_group: x}`: a parse error, "rule_group predicate was renamed…" (`:121-123`) |
| Client group types | `round-robin`, `selector`, `url-test` (`groups.rs:217-233`) | `fallback` and `health_check` (removed) |
| Client group members | `client_chains: [{chain: [a]}, {chain: [b]}]`: each member is its own alternative (`groups.rs:139-205`) | `client_proxies`: still accepted, with a deprecation WARN (`groups.rs:191-195`) |
| Global entry | `global_settings`, with 0.3.7's keys (`src/config/types/global.rs:3-42`) | `global_limits`: an alias, with a WARN (`groups.rs:712-730`) |
| DNS server route | `client_chain: [a, b]` is a chain a → b, as in a rule; alternatives are `[{chain: [a]}, {chain: [b]}]` or a group | `[a, b]` read as alternatives (0.3.6 only) |
| Validation messages | `global_settings.…`, "rule expression list cannot be empty", "unknown rule source group: x" (research B5) | The 0.3.6 messages in the stage 4 fixtures |

Round robin over nested groups also changed: each listed member gets one turn, and a nested group keeps its own policy (research B6). The configs are the same; the Exits help text says it.

## Verified for this spec

Checked in the source at `v0.3.7` and with the released x86_64 binary (`shoes check`).

**DNS reads a list as one chain, and accepts the alternatives wrapper.** A DNS server's `client_chain` (alias `client_chains`) is `NoneOrSome<ClientChain>` (`src/config/types/dns.rs:43-44`). `NoneOrSome` is `#[serde(untagged)]` and tries `One(T)` before `Some(Vec<T>)` (`src/option_util.rs:32-41`). So:

- `[a, b]` is read as one `ClientChain` from a sequence of hops (`src/config/types/rules.rs:132`). That's one chain, a → b.
- `[{chain: [a]}, {chain: [b]}]` fails as one chain, because a hop object without `pool` must be an inline client and `chain` is no client field (`rules.rs:514-543`). It is then read as `Some`: two chains (`rules.rs:170-183`).
- Each chain is compiled on its own (`src/config/validate.rs:1104`), and two or more become one round-robin chain group (`src/dns/builder.rs:1083-1091`).

With the binary:

| `client_chain` on the DNS server | `shoes check` |
|---|---|
| `tcp://…` with `[a, direct]` | refused: "Direct connectors can only be used at hop 0, not hop 1" |
| `tcp://…` with `[{chain: [a]}, {chain: [direct]}]` | valid |
| `tls://…` with `[{chain: [a]}, {chain: [b]}]` | valid |
| `tls://…` with `{chain: [{pool: [a, b]}]}` | valid |
| `udp://…` with `[{chain: [a]}, {chain: [b]}]` | refused: "UDP DNS only supports direct client_chain" (`validate.rs:1131`) |

**`rule_group` and `rule_source_group` share one namespace.** Both kinds insert into one `names` set, which refuses a repeat with "duplicate or empty rule group name: {name}" (`src/rule_set/mod.rs:607-626`). With the binary, a `rule_source_group: x` beside a `rule_group: x` is refused with that message, and so are two `rule_source_group: x`.

**URL test fields** (`src/config/types/groups.rs:134-141`, `:220-231`, `:244-258`):

| Field | Default | Rule |
|---|---|---|
| `url` | required | http(s), checked by the probe policy (`validate_automatic_target`) |
| `interval` (s) | 300 | 1..=86400 |
| `timeout` (ms) | 5000 | 1..=60000 and at most `interval` × 1000 |
| `tolerance` (ms) | 50 | |
| `lazy` | true | |

Any HTTP response counts as up (`src/control/probes.rs:738`). With the binary, `interval: 3` with no `timeout` is refused, because the default 5000 ms is longer than the interval. The form's check catches it.

**Client groups accept the alternatives wrapper.** With the binary, these all pass `shoes check`:

- a selector with `client_chains: [{chain: [a]}, {chain: [b]}, {chain: [direct]}]`;
- a selector whose `default` names an inline client inside a wrapper;
- a selector with only `[{chain: [direct]}]`;
- a URL test with wrapped members.

## Stage A: target 0.3.7

Ships in one PR with the pin bump.

### Pins, schema and deploy

- `deploy/shoes-pins.env`:
  - `SHOES_VERSION=v0.3.7`
  - `SHOES_SHA256_x86_64_unknown_linux_musl=c594d7b30b474b6b3ab4cd30cc0996ba39aac2e66ffaadd725894037866a2705`
  - `SHOES_SHA256_aarch64_unknown_linux_musl=37f6d7da72bbef195287eb2c94fd23ab3930b237b420ddb1a9e0a03db9d05d28`

  Both hashes match the release's `SHA256SUMS`.
- The schema, following `schema/README.md` "Bumping shoes":
  - the 62 fixtures from `v0.3.7` (research §1.7) and `SHOES_VERSION` in `tools/gen-shoes-schema.mjs`;
  - the entry `oneOf` order: `global_settings` first, `rule_source_group` before `rule_group` (research §1.1);
  - the new defs from research §4 "Schema", and the removed ones: `fallback`, `health_check` and the `{rule_group}` predicate;
  - then `SCHEMA_VERSION` (`sidecar/src/panel_config/mod.rs:142`), the `include_str!` in `sidecar/src/http/config.rs`, `sidecar/tests/http_config.rs`, the frontend fixture count, and `npm run gen:validator`.
- The schema covers every 0.3.7 key, including stage B's and the deferred ones, so the YAML editor completes them. The forms' coverage test then lists what the forms don't place yet. Stage A adds each new property to `COVERAGE_EXCEPTIONS` with "stage B" or "deferred" as the reason, and stage B removes them as it places them.
- The licences. The 0.3.7 tarball has `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/`, and the release notes ask distributors to keep them:
  - The image copies them to `/usr/share/licenses/shoes/` (`deploy/Dockerfile`).
  - `install.sh` installs them to `/usr/local/share/licenses/shoes/` and records them in its installed list, so an uninstall or reinstall handles them like the binary.
  - `deploy/test-install.sh` and `deploy/test-image.sh` check that they're there.

### Hub kinds and names

- `managed.rs` `entry_kind`: a `global_settings` or `global_limits` key gives the kind `global_settings`, checked first, as shoes does. `rule_source_group` is a kind, checked before `rule_group`. `kind_noun`: `rule_source_group` → ("rule-set group", `rule_source_group`); `global_settings` → ("global settings", none).
- `names.rs`:
  - `NAME_KEYS` gains `rule_source_group`, and `namespace` gives it the rule group namespace (verified above).
  - `SINGLETONS` is `global_settings` and `cache_file_path`. A `global_limits` key counts as `global_settings`, since shoes allows one across both spellings ("global_settings may only be specified once across all config files").
  - The inline-name walk follows `client_chains`/`client_chain` in groups, into `{chain: […]}` and `{pool: […]}`. A named member (`{name, chain}`) claims a control name, as an inline client's `name` does (research §1.3, `src/config/validate.rs:733-734`).
- `http/entries.rs` `require_form_kind` accepts `rule_source_group` and `global_settings`. An entry sent with the `global_limits` key is refused (422), so nothing is written with the old name. Adopting a `global_limits` entry from the YAML editor renames the key to `global_settings` and keeps its values and its place among the keys (comments go, as with any Adopt); the revision message says so ("Adopt global settings, renaming global_limits to global_settings"), and the dialog shows the rename.
- Revision messages: "Add rule-set group lists", "Change global settings". A form save of either singleton is "Change …" ("Change selection cache" too), since neither has a name to edit.
- The `/status` features don't change: the hub and the panel ship together, and `forms-routing` and `forms-global` already gate the pages.
- The inline-name walk doesn't yet follow a remote rule source's `download.client_chain` or `global_settings.default_dns`: both come with their stage B forms.

### Restart rules (`impact.rs`)

- `rule_cache_dir` under `global_settings` (or the alias): adding, changing or removing it is a restart ("changing rule_cache_dir requires a restart", `src/process.rs:64-70`).
- Managed TUN: when `auto_route` is true on the old or the new side of a TUN, a change to any key in the compared spec is a restart (`src/desktop/linux/spec.rs:15-27`, built at `:171-184`, refused at `src/desktop/linux/mod.rs:184-190`). The keys are:
  - `device_name`, `addresses`, `mtu`, `segmentation_offload`;
  - `route_address`, `route_exclude_address`, `bootstrap_dns`;
  - `auto_redirect`, `auto_dns`, `dns_hijack`, `icmp_enabled`, `linux`.

  The entry's `name` isn't in the spec (`Spec.name` is the `device_name`), and a managed TUN refuses `address` and `netmask` (`spec.rs:69-73`), so those three aren't compared.

  `auto_route` itself stays in `TUN_RESTART_KEYS`. Without `auto_route`, these keys keep today's reload behaviour.
- The citation comments move to v0.3.7 lines.

### Supervisor

- `read_version` runs `shoes -V`, which prints one line (`shoes 0.3.7`). `--version` prints three (research §2.3).
- **Reload results that no apply asked for.** shoes reloads itself when a remote rule source refreshes, under `--no-reload` too (research §2.1). A `Servers ready` or `Reload rejected; …` line that arrives while no apply is in flight is logged and otherwise ignored: info for `Servers ready`, warn with shoes' message for a rejection. It doesn't set `status.last_error` (today `supervisor.rs:370` sets it) and doesn't count as any apply's answer. The pipeline marks the window from its signal to the end of its confirm, and the supervisor reads that mark: `Supervisor::apply_window()` returns a guard that holds an atomic count open until it's dropped. A silent run keeps its guard with its kept event stream, so its late answer still counts until the next run takes it. A `Servers ready` while shoes is starting is its startup, and always counts.
- Inside that window the supervisor can't tell the two apart, and that's accepted. shoes reloads from the files on disk, which are the apply's files from the swap on, so a `Servers ready` there tells the truth about the file the apply wrote.

### Panel

- **Routing:**
  - File-backed groups are `rule_source_group` entries. The rule-set files form writes `{rule_source_group, rules}`.
  - `rule_group` holds policies only. Its form doesn't offer a file item: a `{path}` item there is an `allow` policy in 0.3.7.
  - The condition picker's "rule-set group" condition writes `{rule_source_group: x}`.
  - The checks drop the 0.3.6 mixed-group rules (research B2) and add 0.3.7's refusals: a bare string in a `rule_group`, a source group named in listener `rules`, an unknown source group, and a policy group named in `{rule_source_group}` (research B1 has the messages).
  - The name check puts both kinds in one namespace.
  - Reload shoes applies to `rule_source_group` rows.
  - The page lists both kinds in its first section, each row with its kind (Rules, Rule-set group), since they share one namespace. The Add dialog chooses: Rules starts a `rule_group`, Rule-set files a `rule_source_group`. Neither form switches kinds. A `rule_group` with a bare path or a flat `{path}` source, or a `rule_source_group` with an expression or a remote source, opens its items as YAML, unchanged.
  - The checks also catch "cyclic rule source group: x" (`src/rules/config.rs:28`) and keep the built-in names (`allow-all-direct`, `block-all`) out of both kinds. A `{path}` item in a `rule_group` gets the rule-set file checks, as the flat source policy it is.
  - Files: `forms/routing-rules.ts`, `forms/masks.ts`, `forms/registry/routing.ts`, `components/routing/routing-info.ts`, `views/RoutingView.vue`, `forms/entry-kinds.ts` (`EntryKind`, `ENTRY_DEFS`), `ConditionList.vue`, `RuleCard.vue`, the locales (research §4 has the lines).
- **Global:**
  - The entry is `global_settings`, and the page writes it. The form can open a `global_limits` entry, and saving writes `global_settings`.
  - Stage A keeps today's fields (the limits). 0.3.7's new keys come in stage B.
  - Files: `GlobalView.vue`, `global-info.ts`, `forms/registry/global.ts`, `forms/global-rules.ts` (messages start `global_settings.`), `LimitsForm.vue`, `useEntriesPage.ts`.
- **Exits:**
  - The group types are round robin, selector and URL test. Fallback and its `health_check` section go from `AddExitDialog.vue`, `forms/registry/client/group.ts`, `forms/exit-rules.ts`, `EntryForm.vue`, `ExitsView.vue:124` and `ExitRow.vue`. The `exits.type.fallback`, `exits.pick.fallback` and `exit.healthCheck*` keys go too.
  - The form writes `client_chains: [{chain: [m1]}, {chain: [m2]}, …]`, each member wrapped, including a one-server exit's single inline client. The Add dialog writes groups of existing exits the same way.
  - Reading follows `OneOrSome<ClientGroupMember>` (`groups.rs:149-155`, tried as One first): a plain list of hops (`client_chains: [a, b]`, no `{chain}` item and no inner list) is one member, the chain a → b; a list with a `{chain}` or a list item is a list of members; `{name, chain}` is a named member.
  - It reads `client_proxies`/`client_proxy` too (0.3.7 still accepts them, and shoes logs a deprecation warning for them), each item an alternative. A row opens respelled (`entry-kinds.ts` `asWritten`, through `group-members.ts` `withWrappedMembers`): each item becomes its own `{chain: [m]}`, and a plain list of hops becomes `[{chain: [a, b]}]`, its hops unchanged. Saving or toggling the row writes that, and the review diff shows the respelling. Adopt keeps a YAML entry as written, as the hub does. A group with both spellings is refused (`groups.rs:185-188`) and left as it is, with `client_proxies` in Other fields.
  - A member the editor can't express as one hop (a multi-hop chain, a pool, a named chain) shows as a YAML member card and is kept unchanged until the operator types in it.
  - `exit-rules.ts` checks members through the wrapper. Each member's hops get stage 3's position rules (direct, WireGuard and XHTTP over QUIC only at hop 0, QUIC key exchange groups only at hop 0), since shoes compiles each member as a chain and checks positions there, whether or not anything routes through the group (`validate.rs:730-737`, `compiler.rs:211`, `composition.rs:63-85`). A group reached at a later hop counts with every client of every hop of its members. Native QUIC clients (Hysteria2, TUIC) are refused past hop 0 too (`compiler.rs:242`), which the rules check since B5.
  - Members are compared by controller name (`catalog.rs:142-156`): a wrapper and a bare name are one member, and an unnamed plain direct client is DIRECT. A selector (`selection.rs:150-170`) and a URL test (`url_test.rs:72-77`) refuse a repeat; a round robin allows it. A selector member needs an explicit name (`catalog.rs:233-236`), so an unnamed multi-hop or pooled member is refused there. A named member claims a controller name, like an inline client.
  - The fallback-only rules go with Fallback: `config/health.rs` is gone at 0.3.7.
  - The round robin help text says each listed member gets one turn, and a nested group keeps its own policy.
- **DNS** (`DnsServerCard.vue`, `ExitAlternatives.vue`, `forms/routing-rules.ts`):
  - **Through a chain of exits** writes `[a, b]`, a chain a → b, as a rule's `client_chain` is. Its hop checks are stage 3's: direct, WireGuard and XHTTP over H3 only at hop 0. `stage4/dns-tls.json`'s `["nl", "de"]` still passes.
  - A new route, **One of these exits**, writes the alternatives form (`[{chain: [a]}, {chain: [b]}]`, each alternative one exit) and reads it back. **Through an exit** (a group name) stays. Any other shape (an inline client, a multi-hop or pooled alternative, a lone `{chain}`, a mix of names and wrappers) opens as **Route as YAML**, kept as written.
  - The route is written under `client_chain`, the key the schema treats as canonical. The `client_chains` alias (`dns.rs:43`) is read, and a change writes `client_chain` in its place.
  - The help text under each choice says what shoes does with it. Alternatives become one `ClientChainGroup` (`dns/builder.rs:1083-1091`), which takes the next chain for each new connection, with no failover (`client_proxy_chain.rs:804-805`).
  - `dnsGroupRules` reads the value through `group-members.ts` `readChains` and checks each chain's hops by position. UDP and H3 still need every chain direct (`validate.rs:1122-1140`), and WireGuard in any chain needs a literal upstream IP (`:1143-1149`). A rule's `client_chain` is the same type (`rules.rs:279-282`), so the listener rules' chain check reads alternatives the same way.
- **Mock and types:**
  - `mock/hub.ts`: the new kinds, `global_settings`, the version `0.3.7`.
  - `mock/data.ts`: rule payloads wrapped in `{"masks": …}`, `Relay` nodes, no `Fallback`.
  - `types/api.ts`: `sniffProtocol` on `ConnectionMetadata`.
  - The Proxies and Exits views render `Relay` nodes (`api.ts` already has `RelayProxy`) as plain entries with their hops; no new design. Done as: a Chains section on the Proxies page (`ExitCard`s with their hops, no connections link or live load, since a connection's `chains` names the hops and never the Relay), a member row's tooltip, and the Exits page's live pick (`via-nl (nl → de)`).
  - The Rules page and the route breadcrumbs show a masks-only rule's masks unwrapped (`utils/rules.ts` `criteriaLabel`); any other expression stays as shoes prints it. *Since then every expression is in words (`utils/rule-criteria.ts`).*
  - The connection drawer shows `sniffProtocol` when set (B9's detail row; the column stays in B9).
- en and ru for every new string.

### Fixtures

Written by `exit-fixtures.spec.ts` and `stage4-fixtures.spec.ts`, as today, and run by `e2e_config.rs`, whose asserted counts change with them:

- Dropped: `exits/group-fallback.json`, `exits-refused/fallback-duplicate-members.json`.
- Changed:
  - `stage4/rule-set-files.json` and the `source-*` fixtures use `rule_source_group`.
  - The `expect` substrings follow the research's "E2E evidence": `limits-grace-long`, `limits-window-small`, `masks-empty`, `policy-group-as-mask` (through `{rule_source_group: policy}`), `unknown-rule-group-mask` ("unknown rule source group: nope"). `limits-twice` too, if its substring names `global_limits`.
  - Every exit fixture's groups use wrapped `client_chains`, and so do the stage 4 fixtures' exits (built with `oneServerExit`).
- Replaced: `rule-group-mixed.json` and `source-group-in-rules.json` (0.3.7 accepts both) by `rule-group-bare-string.json` and `source-group-as-listener-rules.json`.
- Added with Task 5: `stage4-refused/source-group-shares-name.json` (a `rule_group` and a `rule_source_group` with one name, with `hub`) and `stage4-refused/source-group-cycle.json`.
- Added (`stage4/global-settings.json` is an entry written `global_limits` as the Global page saves it, beside `global-limits.json`, the page's full set of limits):
  - `exits/group-chains.json` (selector and URL test with wrapped members, a one-server exit, a selector whose default is a named chain, and a pool member);
  - `exits-refused/url-test-duplicate-members.json`, `exits-refused/selector-duplicate-members.json` (a wrapper and a bare name, or two wrappers, of one group) and `exits-refused/member-chain-direct-past-hop-0.json` (a member chain `[nl, direct]` in a group nothing routes through);
  - `stage4/dns-alternatives.json`, `stage4/global-settings.json`;
  - `stage4-refused/dns-chain-direct-hop1.json`;
  - `stage4-refused/global-settings-and-limits.json` (with `hub`, since `name_clashes` reports it too).

### Docs

- `schema/README.md`:
  - The "v0.3.6 differences" list becomes a short 0.3.7 note: what the pinned schema follows, and where it differs from master, if anywhere.
  - The `health_check` "strict key" and the version mentions go.
- The version mentions in `sidecar/AGENTS.md` (Testing notes) and the header of `sidecar/tests/e2e_config.rs`.
- `.claude/skills/signalbox/references/clash-api.md` recaptured from 0.3.7 (`/version`, rule payloads, `sniffProtocol`, Relay); `architecture.md` and `component-patterns.md` version mentions.
- `ROADMAP.md`'s cross-cutting note ("tested with 0.3.6") and M2's schema version.
- `CHANGELOG.md`: the pin and the shapes the forms now write.
- Spec 27 gets one line under its intro pointing here for 0.3.7.

## Stage B: new options as forms

Each item is its own PR after stage A, in this order. Sizes use the roadmap's legend.

| # | Item | Size | Priority | Notes |
|---|---|---|---|---|
| B1 | `network` and `protocol` conditions | S | P1 | Two condition types in `CONDITION_TYPES`, written under `conditions:` (research §1.3): `network` is `tcp` or `udp`, `protocol` is `stun` or `dtls`. The help text says `protocol` makes the listener peek at the first UDP datagram. *Done: a `choices` condition kind, shown as checkboxes in shoes' order. One pick writes a value and several a list, under whichever key the rule already uses (`masks` or `conditions`: shoes reads the predicates under either, and a new rule's `masks` stays as in stage 4). An empty list, which shoes takes but never matches, is flagged (`rule.choicesEmpty`). A value shoes doesn't know keeps the rule as Match as YAML, where the schema's enum flags it. Fixtures: `stage4/traffic-conditions` (both keys, one value and lists), and `stage4-refused/network-unknown` and `protocol-unknown` ("unknown variant"), all through the pinned `shoes check`.* |
| B2 | DNS `hosts` | S | P1 | A host → IP list editor on DNS groups, and on inline DNS where the form shows one. Field rules (`src/dns/hosts.rs:22-64`): a valid hostname, no unspecified address, no duplicate, no overlap with fake IP. The 60 s TTL is shown, not editable. *Done: Static hosts under a DNS group's More options (`HostsSection`, `forms/hosts.ts`), a card per hostname with its addresses; one address writes a string, several a list, and an unchanged save gives the value back. A host not named yet, or a name typed twice, stays on screen and is reported, not written. Hosts the cards can't show stay a YAML field. A listener's inline DNS opens as custom, as before, so its `hosts` stays YAML. Field rules: the hostname as shoes canonicalises it (`dns/mod.rs:40-57`), a duplicate after that, an unspecified address, and an address shoes reserves. That last one is broader than the table said: with any fake IP pool, every pool plus every TUN endpoint (address, destination, `addresses`), and without one, the TUN endpoints while a TUN routes or hijacks DNS (`config/fake_dns.rs:170-210, :283-290`, "static hosts address overlaps an active fake IP range or TUN endpoint"). Fixtures: `stage4/dns-hosts` (inheritance through composition, hosts beside a pool) and four refusals.* |
| B3 | Global `ntp`, `rule_cache_dir` | S | P2 | `ntp` (`src/config/types/ntp.rs:8-58`): `server` (host:port), `interval_secs` 60..=86400, `timeout_secs` 1..=30. A change reloads. `rule_cache_dir`: a path picker defaulting under the hub's data dir, since the systemd unit can write only there or in `/etc/shoes` (research §2.6). A world-writable dir is refused, and the review shows a restart. *Done: both under the Global form's More options, before the QUIC sizes (`GLOBAL_SETTINGS_FIELDS`). NTP is a group switched on and off (`presence`, `NTP_FIELDS`). Its rules: host:port with a port (shoes says "invalid net location"), not port 0, a unicast IP, and not an address shoes reserves (a fake IP pool, or a guarded TUN endpoint: the same rule as B2's hosts, `reservedAddress`, `config/fake_dns.rs:182-189`). The intervals' ranges are the schema's. The folder is `RuleCacheDirField`: it offers `<dirs.data>/rule-cache` while empty, says where a relative path resolves, and refuses an empty one, `..` and `/` (`rule_set/mod.rs:544-586`). Whether it's world-writable only the disk shows (`rule_updater/install.rs:494`), so the help text says so. A change restarts, in the hub's `impact.rs` (stage A) and now in the mock. The Global row's summary names both. Fixtures: `stage4/global-ntp-rule-cache` and six refusals (`ntp-interval-short` only the schema flags).* |
| B4 | Global `default_dns` | M | P2 | Reuses the listener DNS choice (stage 2). When a default is set, the Listeners page's DNS choice says "inherits the global default" (`validate.rs:314-321`). *Done: Default DNS under the Global form's More options is the listener's `RouteChoice` with `global`, where no key reads "No default (system resolver)". On the Listeners page, a listener or TUN form gets the default from whichever source holds the settings (`listener-info.ts` `globalDefaultDns`, form context `defaultDns`). Its no-`dns` choice then reads "Global default (<group>)" (or "custom DNS"), and a System resolver choice writes `{servers: system}`, which a default doesn't replace. That choice also appears whenever a listener already has that value. The rules flag a default naming an unknown group ("unknown dns_group in global_settings.default_dns", `validate.rs:1050-1060`), and the Global row's summary names the default. Fixtures: `stage4/global-default-dns` (a listener inheriting, one opting out) and `stage4-refused/default-dns-unknown-group`.* |
| B5 | Hysteria2 and TUIC exits | M | P1 | New `CLIENT_PROTOCOLS`: `hysteria2` (password, Salamander `obfs` with a password of at least 4 bytes, port `hopping`, `udp_enabled`) and `tuic` (uuid, password, `udp_relay_mode`, `heartbeat_interval_secs`). `transport: quic` is fixed. The chain checks add "native QUIC clients require transport: quic at hop 0" (`src/config/types/quic_client.rs`, `quic_client/mod.rs:28-42`). These are the exits a stage 1 Hysteria2 or TUIC listener pairs with. *Done: the `hysteria2` and `tuic` registry entries have a client side (aliases `hy2`, `tuicv5`), marked `hop0` and offered at the top level only. Hysteria2 has its password, Salamander (`obfs`, a switch that writes `type: salamander` through the `presence` group's new `seed`, then the password) and port hopping (`hopping`: ports, one interval or a min/max pair) under More options; TUIC its UUID, password, `udp_relay_mode` and `heartbeat_interval_secs`. The client card offers only quic as their transport, shows QUIC settings without an explicit `transport: quic`, and hides TCP settings. `exit-rules.ts` checks the transport and TCP settings, a native QUIC client inside a wrapper ("native QUIC cannot be used as an inner proxy protocol"), past hop 0 in a chain or a group's member chain, the Hysteria2 password as an HTTP header, the hopping ports and intervals, and the TUIC UUID. Salamander's 4-byte minimum is the schema's `minLength`. Fixtures: `exits/client-hysteria2` (Salamander, hopping with a min/max pair) and `exits/client-tuic`, and eight refusals in `exits-refused/`.* |
| B6 | WebSocket early data | S | P2 | `max_early_data` and `early_data_header_name` on the server and client WebSocket (`src/websocket/early_data.rs:76-112`). The server help text gives the 2048-byte default and says other subprotocol tokens are now decoded or refused. *Done: both sit under More options, on a server target (`WS_TARGET_FIELDS`) and on the client. `forms/early-data.ts` mirrors `validate_early_data` for both (from `rules.ts` per target, from `exit-rules.ts` per client): a header needs a size above 0; path mode on a server target needs `matching_path` and no `?`; the path must be ASCII with no space or `#`; the header must be a valid name, not `Host` or one the handshake sets, and not also a matching header; the encoded data must fit one HTTP line (the message gives the ceiling, `earlyDataCeiling`: 3053 bytes for `/ws` in `Sec-WebSocket-Protocol`); the headers must fit the request; and a client needs a `Host` matching header and can't set the handshake's own headers. Fixtures: `exits/websocket-early-data` (a listener with a path-mode and a header-mode target, a client at 2048 and one at the 3053 ceiling) and six refusals in `exits-refused/` (3054 bytes among them).* |
| B7 | AnyTLS client reuse | S | P3 | The four reuse fields under "More options", with defaults from the schema. *Done: `disable_reuse`, `idle_session_check_interval_secs`, `idle_session_timeout_secs` and `min_idle_session` on the AnyTLS client, under More options, with the schema's defaults as placeholders. shoes checks none of them; the help says an interval of 5 or less means 30 (`anytls_client_pool.rs`) and that `min_idle_session` never dials ahead. The `exits/client-anytls` fixture sets all four.* |
| B8 | `quic_socket_buffer` text | S | P3 | The default (now 8 MiB) comes from the schema. The help text says it also covers outbound QUIC and DoH3. *Done: the field already took the schema's 8 MiB default as its placeholder (tested against the schema). Its help now names every socket it sizes: QUIC listeners, QUIC exits (`socket_connector_impl.rs`) and DNS over H3 servers (`dns/proxy_runtime.rs`; shoes has no DoQ). It also says Linux caps the buffer at `net.core.rmem_max`/`wmem_max`, and shoes then logs one warning and keeps the smaller buffer (`socket_util.rs:150-177`).* |
| B9 | `sniffProtocol` and Relay on the dashboard | S | P3 | A Connections column or detail row for `sniffProtocol`, and Relay nodes in the route flow. *Done: a sniffed flow carries a `stun` or `dtls` tag beside its `udp` tag in the Connections table and the phone cards (a column of its own would be empty for nearly every row; the drawer's row is stage A's), and the search box matches it. In the route flow, a connection through a group's chain member ends at that chain as its exit, named with its hops in the tooltip, the accessible name and the phone list (`via-home (home-wg → hk-reality)`). A connection's `chains` never names the Relay, so `utils/flow.ts` `relayOf` matches it: the Relay from `/proxies` whose hops the chain follows in order, under a group in the chain that has it as a member, the longest one winning. `useRelays` loads `/proxies` as `useInbounds` loads the listeners (mount, stream reopen, new generation), and without the list a chain shows by its last hop, as before. The node links to Connections by hop (`?group=<first hop>&exit=<last hop's exit>`, the exit dropped when the last hop picked different clients). Not matched: a rule's inline chain, which shoes already names (`chain[h1 -> h2]`), and Top destinations, which keeps the last hop. Seen in Chromium against the mock at 1280 and 375 px.* |
| B10 | Nested conditions (`all`, `any`, `not`) | M | P3 | A tree editor in `ConditionList.vue`, replacing "Match as YAML" for these three. Spec 27 stage 4 kept them as YAML on purpose, so this comes last of the conditions work. *Done: see "B10 as built" under "Implementation steps (stage B)".* |
| B11 | Remote rule sources | L | P2 | Needs the pipeline change below. *Done: see "As built" under the design below.* |

**Remote rule sources (B11).** `shoes check` never downloads, and it refuses a remote source that has no cached copy (`src/rule_set/mod.rs:681-701`). A real reload fetches it (`src/process.rs:89-99`). So check-then-SIGHUP can't add one today. The design, my default:

1. The rule-set files form offers a remote source only when `global_settings.rule_cache_dir` is set, so the source survives restarts and later checks pass from the cache. Its fields are `url`, `download.client_chain`, `download.bootstrap_url`, `update_interval` and `format`.
2. **Stub check.** Before `shoes check`, the hub swaps each remote source with no cached file for a local empty file of the same `format` in a temp dir. The rest of the config is then checked for real, including references to the group.
3. The apply goes ahead by SIGHUP. For an apply that adds or changes an uncached remote source, the confirm timeout is raised to 150 s, since shoes' download cap is 120 s (`src/rule_updater/mod.rs:27-33`). If the download fails, shoes rejects the reload and keeps its servers ("Reload rejected; current servers retained"), and the pipeline rolls back as it does today.
4. The review dialog says the source is downloaded on apply and how long that can take.
5. Later refreshes are shoes' own reloads, which stage A's supervisor change already ignores.

Unverified, to check before building: what shoes does at **startup** when a remote source has no cache and the download fails. A hub restart in that state must not leave shoes down. If it would, the form requires a successful first apply (which fills the cache) before the row counts as applied.

**What the live checks found** (the pinned 0.3.7 binary, SHA-checked, in a container; 2026-11-10):

- **Startup.** With a remote source, no cached copy and an unreachable URL, shoes exits 1 ("rule bootstrap <cache path>: configured rule download chain failed; no direct fallback"), with or without `rule_cache_dir`. With the cached copy it starts offline. So the "first apply fills the cache" rule applies: an apply counts only once the cache holds the source.
- **A reload that can't download** answers at once when the connection is refused: "Reload rejected; current servers retained: … rule bootstrap …", and shoes keeps running. One that can saves `<sha>.rules` in the cache folder before it prints `Servers ready`, and `shoes check` passes from then on.
- **The stub.** An empty file passes `shoes check` only as Mihomo text with a behavior; an empty SRS, MRS or DAT is refused. So the stub is always `{path: <empty file>, format: mihomo_text, behavior: domain}`, whatever the source's own format.
- **Self-reloads** print exactly what a SIGHUP's reload prints (`Starting …`, `Servers ready`), with nothing to tell them apart at the default log level, and they read the config files again. shoes handles one change at a time (`src/process.rs:882-1019`), so a SIGHUP that arrives during a self-reload is answered after it. The first `Servers ready` after an apply's SIGHUP can therefore be about the old file. "Wait for a line that follows the SIGHUP" is not enough.

**As built.**

- *Hub, `panel_config/remote.rs` and `pipeline.rs`.* The real `shoes check` runs first. Only when it fails with "remote cache unavailable" and the managed rows hold a remote source (`{url, download}`, at any depth) are the rows rendered again with every such source swapped for the stub, and checked. A source's own keys (`url`, `download`, `update_interval`, the format keys) are replaced; keys beside them (a flat source's `action`) stay. The candidate that is swapped in is the real text. Remote sources written by hand (the YAML editor, `main.yaml`) are not stubbed: they need a cached copy, as before. Without `rule_cache_dir` shoes' message is "remote rules unavailable in memory", and no stub is tried.
- *The check's answer* carries `impact.downloads: true`, and the review dialog says the list is downloaded on apply, that it can take up to two minutes, and that the change was checked without it.
- *Confirm.* An apply that downloads waits `download_confirm_timeout` (150 s) on a reload or a restart. On a reload, a `Servers ready` counts only once the real `shoes check` of the applied file passes, which it does when the cache holds every source; until then the wait goes on. A reload that answers but leaves no cache ends `unconfirmed`, with its reason.
- *Self-reload race, any apply.* When the old file, the new file or `main.yaml` names a remote source (they all have `bootstrap_url`), a `Servers ready` waits `reload_settle` (2 s) for a second answer, and a refusal or an exit in that time is the answer. It costs such hubs 2 s per apply. A queued reload slower than that (it would have to download, which the rule above covers, or retire QUIC listeners for longer) can still be missed.
- *Panel.* The rule-set group form's cards are files or downloads (`RuleSourceFields` shows either; `REMOTE_SOURCE_FIELDS`): URL, format (read from the URL's path), behavior, code, "Refresh every", and under More options attributes and the download's resolver (`bootstrap_url`) and route (`client_chain`, YAML, `direct` by default). **Add download** shows only when some source sets `rule_cache_dir`; otherwise a line links to the Global page. An existing download with no cache folder is flagged, not hidden. A remote source that names its own cache `path` opens the items as YAML. Field rules (`ruleSourceRules`): the URL (http or https, a host, no credentials or fragment, 8192 bytes), the interval (1s to 365d), both download keys, and a resolver that is `system`, a DNS URL with an IP, or a group name. The help says the first download needs `system` or an IP URL and `direct` or an inline server, since shoes takes named groups only once it has a cached copy (docs, routing/remote-sources). A flat remote source in a rule group still opens as YAML, as flat local ones do.
- *Fixtures.* `stage4-refused/remote-source-uncached` (the form's output, refused by `shoes check` for the missing cache alone), `remote-source-credentials` and `remote-source-interval`. `remote_rule_source_with_real_shoes` (`sidecar/tests/e2e_config.rs`) runs the pipeline against the pinned shoes with a local HTTP server: the stub check, the apply after the download, the cache file, the real check passing afterwards, and a second source nothing serves rolling back. `tests/pipeline.rs` covers the same with the fake (`check-uncached`, `hup-download`, `hup-own-first`), plus an unrelated error caught by the stub check and both self-reload races.
- *Left as shoes does it, on purpose.* A hub whose cache is deleted while the URL is unreachable can't start shoes: shoes 0.3.7 fetches a missing cache at startup and exits when it can't (`src/rule_set/mod.rs`, "daemon startup fetches remote sources"). The supervisor retries with backoff, `/status` shows shoes' message, and shoes starts once the URL answers. The only hub-side way round it is to start shoes with the list empty, which turns a missing block list into traffic let through: fail-closed is shoes' choice and the hub keeps it. Revisit only as the owner's decision.
- *Done after B11 (`fix/small-fixes`).* "Reload shoes" (`config/reload`) settles as an apply does, with `reload_settle` when the live file or `main.yaml` has a remote source (`tests/pipeline.rs` `a_reload_waits_out_an_own_reload`). The review diff and View YAML hide a `url` with credentials or a query (`forms/secrets.ts` `urlHoldsSecret`); the hub doesn't mask it, since the API serves entries to the admin in full, as it does passwords.

## Deferred

- Managed TUN forms. The restart keys are in stage A. The forms need a deploy that grants CAP_NET_ADMIN, `nft` and `/run/shoes`, and no deploy plans to.
- `sudoku_mask` (client and server), `generate-tendns-txt` (shoes doesn't resolve tendns yet), `cleanup-tun`, XHTTP `pool.h2_receive_admission`.
- Multi-hop group members, as in spec 27.

## Acceptance criteria

### Stage A

Each item says how it's checked.

- [x] `deploy/shoes-pins.env` pins v0.3.7 with the hashes above. The image and `install.sh` install the binary plus `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/` (`deploy/test-image.sh`, `deploy/test-install.sh`). Checked by those two scripts' new assertions; they run in CI (sidecar / image, sidecar / install-script), not on the dev machine.
- [x] The schema is generated for 0.3.7:
  - all 62 fixtures validate (`schema.spec.ts`);
  - the contract test's negative cases fail with the 0.3.7 `shoes check` (checked by hand with the pinned binary in Task 2);
  - `entry-validator.spec.ts` passes after `npm run gen:validator`.
- [x] `SHOES_BIN=<pinned 0.3.7> cargo test --test e2e_config` is green with the fixtures above. That's all six tests: `config_pipeline_with_real_shoes`, `presets_pass_shoes_check`, `exits_pass_shoes_check`, `exit_refusals_match_shoes`, `stage4_passes_shoes_check` and `stage4_refusals_match_shoes` (23 + 14 exit fixtures, 25 + 72 stage 4 fixtures).
- [x] Exits:
  - no Fallback anywhere (the registry, dialog, rules and locales; `coverage.spec.ts`);
  - every save writes wrapped `client_chains` (`exit-fixtures.spec.ts` "writes every group with wrapped client_chains", `group-members.spec.ts`);
  - a `client_proxies` group opens in the form and saves as `client_chains` with the same members as alternatives (`ExitsView.spec.ts`, and seen in the review diff in the design pass).
- [x] Routing:
  - writes `rule_source_group` and `{rule_source_group: x}`, and never a file item in a `rule_group` (`stage4-rules.spec.ts`, `RoutingView.spec.ts`, the `rule-set-files` fixture);
  - refuses a `rule_group` and a `rule_source_group` with one name, both inline (`RoutingView.spec.ts` "one namespace") and from the hub (`names.rs`; `tests/config_managed.rs` `apply_refuses_a_rule_group_named_as_a_rule_set_group`, an `ApplyError::Invalid` the entries routes answer with 422; `tests/entries.rs` `check_reports_a_rule_set_group_named_as_a_rule_group`; the `source-group-shares-name` fixture).
- [x] Global writes `global_settings` and never `global_limits` (`tests/entries.rs` `global_limits_key_is_422`, `adopt_renames_global_limits`; the `global-settings` fixture). A `global_settings` beside a `global_limits` anywhere is refused before `shoes check` (`names.rs` `global_limits_counts_as_global_settings`; the `global-settings-and-limits` fixture, through `name_clashes` and shoes).
- [x] DNS:
  - the chain route writes `[a, b]` with stage 3's hop checks, and the form refuses direct at hop 1 (`stage4-dns.spec.ts`, `routing-rules.spec.ts`; the `dns-chain-direct-hop1` fixture);
  - **One of these exits** writes and reads `[{chain: [a]}, {chain: [b]}]` (`stage4-dns.spec.ts`; the `dns-alternatives` fixture).
- [x] `impact.rs` reports a restart for a `rule_cache_dir` change and for managed-TUN spec keys with `auto_route`, with tests (`rule_cache_dir_added_changed_or_removed_is_restart`, `every_managed_tun_key_is_restart_with_auto_route`).
- [x] `/status` `shoes.version` is one line: `shoes 0.3.7` (`tests/http_status.rs`, with the fake shoes' `-V`).
- [x] A `Servers ready` or reload rejection with no apply in flight doesn't change `last_error` or any revision's outcome (supervisor test with a fake shoes: `tests/supervisor.rs` `unprompted_reload_answers_are_ignored`, `tests/pipeline.rs` `unprompted_reload_answers_settle_no_revision`).
- [x] The mock hub runs the new kinds with `npm run dev`. en and ru are complete, and the changed pages work at 375 px (the locale lint and `coverage.spec.ts`; the design pass: Exits, Routing, Global, the DNS card, Proxies' Chains and the connection drawer at 375 and 1280 px, en and ru, light and dark, with no overflow, small touch targets, unlabelled fields or console errors).
- [x] These pass:
  - `cd frontend && npm run lint && npm test && npm run build`
  - `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`

### Stage B

- [x] Each item B1–B11 that ships adds its fields to the registry and removes its `COVERAGE_EXCEPTIONS` entries, with en and ru labels. *All eleven shipped; what `COVERAGE_EXCEPTIONS` still marks `spec28` is the deferred list (managed TUN, `sudoku_mask`, XHTTP `h2_receive_admission`).*
- [x] Each ships with fixtures that pass the pinned `shoes check` and refusals that match shoes' message. *B7 and B8 have no refusals (shoes checks neither), and B9 is dashboard only.*
- [x] B5: a Hysteria2 and a TUIC exit, with Salamander and port hopping, pass `shoes check`. A native QUIC client at hop 1 is refused by the form and by shoes.
- [x] B11: adding a remote source on a hub without a cached copy applies after the download, and rolls back when the download fails. A stub check catches an unrelated error in the same apply.

## Implementation steps (stage A)

1. Pins, schema generator, fixtures, `SCHEMA_VERSION`, validator; the `COVERAGE_EXCEPTIONS` for new keys. Licences in the Dockerfile and `install.sh`, with their tests.
2. Sidecar: kinds, names and singletons, `entries.rs` (with Adopt's rename of `global_limits`), `impact.rs`, `read_version`, reload results with no apply in flight.
3. Panel: Routing (source groups, masks, names), Global (`global_settings`), Exits (no Fallback, wrapped `client_chains`, the members editor), DNS (the chain and alternatives routes).
4. Panel: mock hub and controller data, `api.ts`, Relay rendering; locales.
5. Fixtures regenerated and added; the e2e against the pinned 0.3.7.
6. Docs (the list above), `CHANGELOG.md`; the design pass at 375 px in both languages for the changed pages.

## Implementation steps (stage B)

For each item, in the table's order:

1. registry and coverage;
2. field rules with citations;
3. the form;
4. locales;
5. fixtures through the pinned `shoes check`;
6. the mock hub.

B11 also changes the pipeline (stub check, the longer confirm) and gets a hub test with a fake shoes that downloads slowly.

**B10 as built** (the nested conditions; the table's row has the plan). `all`, `any` and `not` are condition types of their own (**All of these**, **Any of these**, **None of these**, last in the type picker), each holding a nested `ConditionList` of the conditions inside it, to any depth; conditions inside are numbered 1.1, 1.2.1 and so on. A Match that uses them opens as conditions, no longer as Match as YAML.

- *Reading and writing* (`forms/masks.ts`). shoes reads each child of `all` and `any` as an expression of its own (`rules/config.rs:136-144`), so inside them a string is one mask, and several masks that match as one are a `{masks: [...]}` leaf (`:96-108`): an Address masks condition there is written as a string for one value and as that leaf for more, and both, with a list of strings, are read back as one condition. `not` takes one expression, read and written as a rule's whole Match is, so its conditions are an implicit any and it matches when none of them does. An unchanged save still hands back the value as it was read, whatever its spelling. A `{masks}` leaf is read at the top of a Match too.
- *Turning a condition into `all`, `any` or `not`* puts it inside; switching between the three keeps what is inside; switching back to the type of the one condition inside takes it out.
- *Problems* sit on the condition they belong to at any depth (`rules.0.masks.all.1.not.destination_port.0`); the outermost list owns the mask's problems and hands them down. An emptied `all`, `any` or `not` stays on screen and is flagged ("all/any requires at least one predicate", "rule expression list cannot be empty"), and that one problem stands for the schema's leftovers across the Match.
- *Still Match as YAML:* a shape shoes refuses, a list nested straight inside a list, and a remote source as a condition. The coverage test no longer excepts any mask predicate.
- *Fixtures:* `stage4/nested-conditions` (written with `writeMasks`: an `all` with a `{masks}` leaf and a `not` inside, an `any` and an `all` inside a list, a `not` over two masks) passes the pinned `shoes check`; `stage4-refused/all-empty` and `not-empty` match shoes' messages. Seen in Chromium against the mock hub at 1280 and 375 px.

## Decisions

**The owner's (binding):**

1. **The panel targets shoes 0.3.7.** There is no migration from 0.3.6: the panel is in active development.
2. **Exits:** no Fallback. Groups are round robin, selector or URL test. The form writes `client_chains` with each member wrapped as its own alternative. It reads `client_proxies`/`client_proxy` and writes `client_chains` on save.
3. **DNS:** `client_chain: [a, b]` is a chain, as in 0.3.7 and in rules. Alternatives are the explicit `{chain: …}` wrappers or a group, and the form writes and labels each that way.

**My calls (open to challenge):**

- `global_limits` is read (form, Adopt) and counted by the singleton check, but never written: Adopt renames it, and the entries routes refuse it.
- The DNS form offers alternatives as their own route (**One of these exits**) rather than only through a group.
- Remote rule sources are stage B, with a stub check and a longer confirm, and only with `rule_cache_dir` set.
- Reload results with no apply in flight are logged and ignored.
- Managed TUN forms are deferred. `impact.rs` learns their restart keys now.
- `sudoku_mask`, tendns and `cleanup-tun` are deferred.
- shoes' `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/` ship in the image and with `install.sh`, in stage A.
- `/status` reads the version with `shoes -V`.
- The schema covers every 0.3.7 key from stage A, and the forms catch up through `COVERAGE_EXCEPTIONS`.

**Owner answers (2026-11-08):**

1. **Remote sources at startup.** *Checked: shoes exits, so B11 has the "first apply fills the cache" rule (see "What the live checks found").* No preference. B11 starts by running the pinned binary with an uncached source it can't fetch, and builds on what it does: if shoes starts without the source, B11 needs no extra rule; if it exits, B11 adds the "first apply fills the cache" rule.
2. **Self-reloads during an apply.** *Checked: the outcome wasn't truthful as it stood, and a line that follows the SIGHUP can still be the self-reload's; B11 adds the cache rule and the settle wait instead.* Unsure, so B11 checks it live before relying on it. Until then, a remote-source refresh that lands in an apply's confirm window counts as that apply's answer (the argument above), and B11's acceptance includes a test that triggers one on purpose and confirms the outcome is still truthful. If it isn't, the confirm step waits for a reload line that follows the apply's own SIGHUP.
3. **Release pairing.** Stage A ships as a patch release, 0.3.4.

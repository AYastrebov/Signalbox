# shoes v0.3.7 vs v0.3.6: what changes for shoes-panel

Research for the pin bump from `SHOES_VERSION=v0.3.6` (`deploy/shoes-pins.env`) to v0.3.7, as of shoes-panel master `066538c`.

- **Sources:**
  - shoes tags `v0.3.6` and `v0.3.7` in `~/VibeProjects/shoes`, from the `upstream` remote (cfal/shoes). master was not read.
  - The v0.3.7 release notes (`gh release view v0.3.7 -R cfal/shoes`). They were used as a list of claims to check, not as the source of truth.
  - The released `shoes-x86_64-unknown-linux-musl.tar.gz`, run against the panel's own fixtures.
- **Citations:** `path:line` means the v0.3.7 tree unless marked v0.3.6.
- **Unverified items:** marked **(unverified)**.

## Summary

| # | Change in v0.3.7 | Category | Panel impact | Verdict |
|---|---|---|---|---|
| 1 | File-backed `rule_group` replaced by a new `rule_source_group` entry. The mask predicate `{rule_group: x}` is now a parse error. | Breaking | Routing page (rule-set groups, `{rule_group}` masks), `routing-rules.ts`, `masks.ts`, registry `routing.ts`, `routing-info.ts`, hub kinds (`managed.rs`, `names.rs`, `entries.rs`), schema, stage 4 fixtures, migration of stored rows | **must change** |
| 2 | `rule_group` items that are objects with `path` but no `action` are now *accepted*, as flat source policies (implicit `allow`). | Breaking (meaning) | The two "mixed / source group as rules" refusals no longer hold. A source group used as listener `rules:` now parses. | **must change** (rules and fixtures) |
| 3 | `type: fallback` client groups and `health_check` removed. | Breaking (removed) | Exits page: AddExitDialog, `exit-rules.ts`, registry `client/group.ts`, `EntryForm.vue` health section, ExitsView `Fallback` branch, locales, fixtures, migration | **must change** |
| 4 | DNS server `client_chain: [a, b]` now means a sequential chain, where it used to mean alternatives. No warning. | Breaking (meaning) | `DnsServerCard.vue` already labels a list "Through a chain of exits". v0.3.6 read it as alternatives, so the label becomes true, but existing rows silently change routing. | **must decide** (migration) |
| 5 | `global_limits` → `global_settings`. The old name is an alias with a WARN. Messages now say `global_settings.*`. Moved to the top of the dispatch. | Changed / deprecated | Global page, `global-rules.ts`, registry `global.ts`, hub singletons and kinds, stage 4 refused fixtures, migration | **must change** (fixtures); **should** rename rows |
| 6 | Messages renamed: "masks cannot be empty" → "rule expression list cannot be empty", and others. | Changed | `stage4-refused` `expect` strings; the panel's own message keys are fine | **must change** (fixtures) |
| 7 | Client groups gain `client_chains`/`client_chain`, where `[a,b]` is one sequential member. `client_proxies` is deprecated (WARN) but keeps alternatives. | New / deprecated | The Exits form writes `client_proxies`, which is fine for 0.3.7. **A naive rename to `client_chains` would change meaning.** | can defer (should, later) |
| 8 | Round-robin over nested groups weights immediate alternatives instead of flattened leaves. | Changed (runtime) | Exits help text, if it describes the weighting | can defer |
| 9 | `global_settings.rule_cache_dir`. Changing it requires a restart. | New | `impact.rs` restart rules, Global form | **must change** (impact); should support |
| 10 | Remote rule sources (`url`, `download`, `update_interval`). `shoes check` refuses an uncached remote source. shoes may reload itself on refresh. | New | The pipeline's check-before-apply cannot add one. Supervisor/confirm see unsolicited reload lines. | should support (needs pipeline design); **must** tolerate unsolicited reload lines |
| 11 | `conditions` with `all`/`any`/`not`, `network`, `protocol` predicates | New | Routing condition list (`ConditionList.vue`, `masks.ts`) | should support |
| 12 | `global_settings.default_dns` | New | Global or Routing page | should support |
| 13 | DNS `hosts` (static mappings) | New | DNS group form | should support |
| 14 | `global_settings.ntp` | New | Global form | should support |
| 15 | Native Hysteria2 and TUIC clients (+ Salamander, port hopping) | New | Exits client protocols, registry `client/` | should support |
| 16 | `sudoku_mask` client and server wrapper | New | Listeners and Exits wrappers | can defer |
| 17 | WebSocket early data (`max_early_data`, `early_data_header_name`) | New | WebSocket registry (server and client) | should support (small) |
| 18 | AnyTLS client session reuse fields | New | AnyTLS client registry | should support (small) |
| 19 | XHTTP `pool.h2_receive_admission`; H2 window default 64 MiB for clients | New / changed default | XHTTP client registry | can defer |
| 20 | Managed TUN (`auto_route`, `auto_redirect`, `auto_dns`, `dns_hijack`, `bootstrap_dns`, …) | New | TUN form, `impact.rs` restart keys. The deploy can't run it (no CAP_NET_ADMIN, no `nft`). | **must** (impact keys only); defer forms |
| 21 | `quic_socket_buffer` default 1 MiB → 8 MiB, now also for outbound QUIC and DoH3 | Changed default | Global form help and default text | should |
| 22 | `--version` prints 3 lines; `-V` prints 1 | CLI | `supervisor.rs` `read_version` → `/status` `shoes.version` | should |
| 23 | Generators | CLI | None: identical output | — |
| 24 | `generate-tendns-txt`, `cleanup-tun` | CLI, new | None yet | defer |
| 25 | Controller `/proxies`: no `Fallback`, new `Relay` nodes for group chain members | Controller | `ExitsView.vue` (dead branch), `api.ts` already has `RelayProxy` | must remove the fallback branch; should show Relay |
| 26 | `/rules` and `/connections` `rulePayload` wrap address leaves in `{"masks": …}` | Controller | Opaque to the panel; the mock and `clash-api.md` examples go stale | should |
| 27 | `/connections` `metadata.sniffProtocol` | Controller | `api.ts` `ConnectionMetadata`, mock | should |
| 28 | Pins and SHA-256; the tarball adds a top-level `LICENSE` | Deploy | `shoes-pins.env`. Dockerfile and install.sh extraction still works. | **must change** |
| 29 | Schema and fixtures for 0.3.7 (54 → 62 examples) | Tooling | `tools/gen-shoes-schema.mjs`, `schema/`, `SCHEMA_VERSION`, validator | **must change** |

## E2E evidence: `SHOES_BIN=<0.3.7> cargo test --test e2e_config`

I downloaded the official x86_64 musl tarball, checked it against `SHA256SUMS` and unpacked it. 2 tests pass and 4 fail. Each test collects every failure, so the lists below are complete.

| Test | Result | Failing fixtures |
|---|---|---|
| `config_pipeline_with_real_shoes` | ok | — ("Servers ready" and "Reload rejected; current servers retained:" still parsed) |
| `presets_pass_shoes_check` | ok | — (all 8 stage 1 presets) |
| `exits_pass_shoes_check` | FAILED | `exits/group-fallback.json`: `invalid client config group: unknown field `health_check`` |
| `exit_refusals_match_shoes` | FAILED | `exits-refused/fallback-duplicate-members.json`: refused, but for `unknown field health_check` rather than "fallback members must be nonempty and distinct" |
| `stage4_passes_shoes_check` | FAILED | `stage4/rule-set-files.json`: `rules[0]: rule_group predicate was renamed; use {rule_source_group: name} and declare the group with rule_source_group` |
| `stage4_refusals_match_shoes` | FAILED | 7 fixtures, listed below |

The 7 `stage4_refusals_match_shoes` failures:

- `limits-grace-long.json`: now `global_settings.reload_grace_secs must be at most 86400` (prefix renamed).
- `limits-window-small.json`: now `global_settings.quic_receive_window must be in 65536..=67108864` (prefix renamed).
- `masks-empty.json`: now `rule expression list cannot be empty`.
- `policy-group-as-mask.json`: now fails earlier, on "rule_group predicate was renamed". The old message still exists, but only when reached through `{rule_source_group: <policy group>}` (`rules/compile.rs:198`).
- `unknown-rule-group-mask.json`: same rename error. The new equivalent is "unknown rule source group: {name}" (`rules/compile.rs:210`).
- `rule-group-mixed.json`: **accepted** (a file item with no action is a flat `allow` source policy).
- `source-group-in-rules.json`: **accepted** (same reason).

Every other stage 4 fixture, stage 3 exit, routing mode and refused case behaves as it did under 0.3.6. That covers the DNS protocols, fake IP, ACME, PEM, cache, and the 17 client protocols.

---

## 1. Config model

### 1.1 Entry dispatch (`Config::deserialize`, `src/config/types/groups.rs:692-830`)

shoes reads the first key present, in this order (v0.3.7):

1. `rule_cache_dir` at the top level is rejected: "rule_cache_dir must be inside global_settings" (`:707-711`).
2. `global_settings` / `global_limits` (`:712-730`):
   - `GlobalSettingsEntry` with `deny_unknown_fields` and `alias = "global_limits"`.
   - `null` means defaults.
   - Errors read "invalid global settings: {e}".
   - The alias logs WARN "global_limits will be deprecated in the next version; rename it to global_settings" (`:723-725`).
   - In v0.3.6 this key came after `rule_set` and before `certificate_source`. It is now first.
3. `clash_api_address` / `clash_api_path` (`:731`).
4. `cache_file_path` (`:736`).
5. `rule_set` is rejected with "rule_set was replaced by rule_source_group with file paths in rules" (`:759-762`). The message changed from "…by rule_group…".
6. `certificate_source`, then `pem`, then `client_group`.
7. **`rule_source_group`** (new, `:779`): "invalid rule source group: {e}".
8. `rule_group`, then `dns_group`, then `device_name`/`device_fd` (TUN), then the server keys.

Serialization always writes `global_settings` (`:845-849`). The fallback "unknown entry" error now names `global_settings` (`:826`).

**Panel impact:** `managed.rs` `entry_kind` (`sidecar/src/panel_config/managed.rs:42-70`) has the v0.3.6 order and kinds. It needs `global_settings` (with `global_limits` as the same kind) and `rule_source_group`. The order matters only for an entry with several kind keys, so the move of `global_settings` changes nothing in practice. Update the schema generator's `entry` `oneOf` order (see `schema/README.md`, "How it's built").

### 1.2 Breaking for configs v0.3.6 accepted

**B1. File-backed rule groups → `rule_source_group`**

- v0.3.6 shape:
  - `- rule_group: lists` with `rules: [files/ads.srs, {path: …, format: …}]`, referenced as `masks: {rule_group: lists}`.
  - A `rule_group` held either rules or files, never both.
- v0.3.7 shape:
  - `- rule_source_group: lists` with `rules: [<path string> | <RuleSource object>]` (`groups.rs:519-527`, `540-542`; bare strings allowed).
  - Referenced as `masks: {rule_source_group: lists}` (`src/rules/config.rs:96-127`). See `examples/rule_sources.yaml`.
- Errors:
  - `{rule_group: x}` in a mask: "rule_group predicate was renamed; use {rule_source_group: name} and declare the group with rule_source_group" (`src/rules/config.rs:121-123`). This is a parse error, shown as `invalid rule config group: rules[i]: …`.
  - A bare string item in a `rule_group`: "action-free file sources moved to rule_source_group; rule_group requires policy objects" (`groups.rs:511-514`).
  - A source group used as listener `rules:`: "'{name}' is a rule source group; reference it with masks: {rule_source_group: {name}} and an action" (`rule_set/mod.rs:632-636`).
  - Unknown source group: "unknown rule source group: {name}" (`rules/compile.rs:210`).
  - A policy group named in `{rule_source_group}`: "rule group '{name}' contains policies with actions; use it in rules, not masks" (`rules/compile.rs:198`).
- Still emitted: "unknown rule group: {name}" (`rule_set/mod.rs:638`), "duplicate or empty rule group name: {name}" (`:623`) and "rule group cannot be empty".
- New messages: "rule source group cannot be empty" and "cyclic rule source group: {name}".

**B2. Object file items inside `rule_group` are now flat source policies.** A `rules:` item that is an object with `path` (or `url`) and no `action` deserializes as a policy whose condition is that source, with action defaulting to `allow` (`types/rules.rs:299-321`, `:332`). The 0.3.7 binary confirms it: `rule-group-mixed.json` and `source-group-in-rules.json` now pass `shoes check`.

So a v0.3.6 file-only `rule_group` that a listener names directly in `rules:` was refused by v0.3.6. It now parses, with each file as an `allow` policy. The panel's forms never wrote that shape. **(unverified)** What happens to traffic that matches no file: the end-of-rules default applies, and I did not trace it.

**B3. `type: fallback` and `health_check` removed.**

- `RawClientGroup` is `deny_unknown_fields` (`groups.rs:136-157`). Its keys are:
  - `client_group`, `type` (default `round-robin`), `default`;
  - `client_chains`/`client_chain`, `client_proxies`/`client_proxy`;
  - `url`, `interval`, `timeout`, `tolerance`, `lazy`.
- `health_check` fails first, with "unknown field `health_check`, expected one of …".
- `type: fallback` without `health_check` fails with "unknown client group type: fallback" (`groups.rs:232`).
- `src/config/health.rs` and `src/control/health.rs` are deleted.
- The supported types are `round-robin`, `selector` and `url-test`. Protocol auth `fallback` fields (vless, anytls, naiveproxy servers) are unrelated and unchanged.

**B4. DNS `client_chain` meaning.**

- v0.3.6 type: `NoneOrSome<ConfigSelection<ClientChain>>` (v0.3.6 `types/dns.rs:45`). `[a, b]` meant two one-hop alternatives.
- v0.3.7 type: `NoneOrSome<ClientChain>` with alias `client_chains` (`types/dns.rs:43-44`). `[a, b]` means one sequential chain a → b; see the test at `config/validate/tests.rs:1868-1898`.
- No warning and no legacy reading. For alternatives, use a named client group, or the explicit `{chain: …}` wrappers, if DNS accepts them **(unverified)**.
- A single string (`client_chain: nl`) means the same in both versions.

**B5. Message renames** that break the panel's `expect` substrings:

- Limits messages are prefixed `global_settings.` even when the entry is written `global_limits` (`types/global.rs:107`, `:141`, `:148`).
- The singleton message is "global_settings may only be specified once across all config files" (`validate.rs:167`). A `global_settings` plus a `global_limits` counts as two.
- "masks cannot be empty" → "rule expression list cannot be empty" (`src/rules/config.rs:77`).
- "a masks object requires exactly one predicate or a path" → "a rule expression object requires exactly one predicate or a source" (`:88`).

**B6. Round-robin weighting (runtime only).** A pool gives each listed alternative one turn, and a nested group keeps its own policy (`types/rules.rs:442-455`, `config/composition.rs:141-172`). v0.3.6 flattened nested groups into leaves. In `examples/multi_hop_chain.yaml` the shares go from 1/3 each to 1/2 + 1/2. Configs still parse, but the traffic split changes.

### 1.3 New

- **`global_settings`** (`types/global.rs:3-42`): one flat map holding the limits fields (unchanged keys, ranges and `deny_unknown_fields`) plus `rule_cache_dir`, `default_dns` and `ntp`. Still one per process across all files.
- **`rule_cache_dir`** (`rule_set/mod.rs:543-585`):
  - Absolute after anchoring to the config dir.
  - Checked for overlap with TUN state, PEM, socket, state and ACME paths.
  - Must not be world-writable. Startup creates missing directories.
  - Changing it needs a restart (§2.5).
- **`ntp`** (`types/ntp.rs:8-58`, `deny_unknown_fields`):
  - `server` (`host:port`, required), `interval_secs` (default 1800, 60..=86400), `timeout_secs` (default 5, 1..=30).
  - Errors are prefixed "global_settings.ntp: ".
  - Never sets the OS clock.
  - Reload-safe: an unchanged block keeps its samples, and a changed one queries once during activation.
- **`default_dns`**:
  - Same type as a listener's `dns`. Listeners, TUNs and WireGuard inbounds with `dns` absent or null inherit it (`validate.rs:314-321`). An explicit `dns` replaces it whole.
  - Inline fake-IP defaults share one pool.
  - Errors carry the context "global_settings.default_dns".
- **DNS `hosts`** (`types/dns.rs:193-208`, `dns/hosts.rs:22-64`):
  - A map from hostname to an IP or a list of IPs, on `dns_group`, inline DNS and `default_dns`. TTL 60.
  - Errors: "invalid hosts hostname", "unspecified hosts address", "duplicate hosts hostname", plus an overlap error with fake IP.
- **Remote rule sources** (`RuleSource`, `rule_set/mod.rs:44-69`, `deny_unknown_fields`):
  - `path`; `url`; `download {client_chain, bootstrap_url}` (both required for a remote source: "remote rules require explicit download.client_chain and download.bootstrap_url").
  - `update_interval` (default 24h, 1s..365d); `format` (`srs | singbox_json | mihomo_yaml | mihomo_text | mrs | geosite_dat | geoip_dat`); `behavior`; `code`; `attributes`.
  - Other validation is at `rule_set/mod.rs:187-343` and `validate.rs:519-605`. Bootstrap must be direct, or an inline TCP DNS with an IP or system DNS.
  - A source can be written flat next to a policy's `action` (`types/rules.rs:299-321`).
  - **`shoes check` refuses an uncached remote source** (§2.2).
- **`conditions`** (`types/rules.rs:266-297`):
  - Aliases are `masks`/`mask`, and only one of the three may be given.
  - Predicates (`src/rules/config.rs:96-127`):
    - a `masks` leaf (strings);
    - `any_destination`, `domain*` (lists), `ip_cidr`, `destination_port[_range]`;
    - **`network`** (`tcp | udp`) and **`protocol`** (`stun | dtls`);
    - `rule_source_group`, `all`, `any`, `not`.
  - Predicates must sit under `conditions:`, not flat on the rule (checked with the binary).
  - `protocol` makes a listener peek at the first inner UDP datagram, and fixed-target streams can wait up to 300 ms (release notes; **(unverified)** in source).
- **Client groups `client_chains`/`client_chain`** (`groups.rs:139-205`):
  - Route syntax: `[a, b]` is one sequential member; `[{chain: [a]}, {chain: [b]}]` declares alternatives. Members may be `{name, chain}`.
  - `client_proxies`/`client_proxy` keeps its alternatives meaning and logs a deprecation WARN (`groups.rs:191-195`).
  - Unnamed chain members are labelled `{group}-chain-{n}` in validation (`validate.rs:733-734`). The controller names them `chain-<entry>-<member>` (§3).
  - url-test defaults are unchanged: interval 300, timeout 5000, tolerance 50, lazy true.
- **Native QUIC clients** (`types/quic_client.rs:15-167`, `types/client.rs:354`, `:435-438`, `quic_client/mod.rs:28-42`), both `deny_unknown_fields`:
  - `hysteria2` (alias `hy2`): `password`; `obfs` (Salamander, password ≥ 4 bytes); `hopping {ports, interval_secs | min/max}` (≥ 5, default 30); `udp_enabled`.
  - `tuic` (alias `tuicv5`): `uuid`, `password`, `udp_relay_mode` (`native | quic`), `heartbeat_interval_secs` (default 10, 1..=30), `udp_enabled`.
  - Transport defaults to `quic`. Hop 0 only: "native QUIC clients require transport: quic at hop 0 without TCP settings".
- **`sudoku_mask`** client and server (`sudoku_mask/mod.rs:142-157`):
  - Fields: `password`, `ascii`, `custom_table(s)`, `padding_min`/`padding_max`, `protocol`.
  - Errors: "sudoku_mask must be an outermost protocol layer"; "…requires TCP transport…".
- **WebSocket early data** (`types/server.rs:689-697`, `types/client.rs:685-693`):
  - `max_early_data` (default 0) and `early_data_header_name`, validated in `websocket/early_data.rs:76-112`.
  - Servers accept up to 2048 decoded bytes from `Sec-WebSocket-Protocol` by default, so other non-empty subprotocol tokens are now decoded or refused, not negotiated (release notes).
- **AnyTLS client reuse** (`types/client.rs:576-599`): `idle_session_check_interval_secs` (30), `idle_session_timeout_secs` (30), `min_idle_session` (0), `disable_reuse` (false). Reuse is on by default. I found no range checks.
- **XHTTP** `pool.h2_receive_admission` (default false, `types/xhttp.rs:288`).
- **Managed TUN** (`types/tun.rs:29-210`):
  - Keys: `auto_route`, `auto_redirect`, `auto_dns`, `addresses`, `route_address`, `route_exclude_address`, `bootstrap_dns` (1–8 literal socket addresses, required with `auto_route`), `linux {…}` (table, priority, marks) and `dns_hijack` (true when unset and `auto_route` is on, `process.rs:178-184`).
  - The validation messages are in `desktop/linux/spec.rs:49-211`, for example "TUN network automation options require auto_route", "only one auto_route TUN is supported per process", "auto_route requires 1-8 literal bootstrap_dns socket addresses" and "auto_dns requires dns_hijack".

### 1.4 Changed defaults

- `global_settings.quic_socket_buffer`: 1 MiB → 8 MiB (`types/global.rs:76`). It now also covers outbound QUIC proxies and DoH3.
- XHTTP `h2_connection_window_bytes` is now optional (`types/xhttp.rs:162`): a client defaults to 64 MiB, a server keeps 8 MiB.
- AnyTLS client session reuse is on by default.
- Health checks start each member's timeout after probe admission, so a round can outlast its interval (runtime).

### 1.5 Removed

- `type: fallback`, `health_check`.
- The `{rule_group: x}` mask predicate.
- Bare string items in `rule_group`.
- Top-level `rule_set` still errors, with a new message.

### 1.6 Unchanged (checked)

- Certificate sources and `pem` (every cert, ACME and PEM fixture passes).
- `cache_file_path` and the controller entry.
- WireGuard fields (refactor only).
- The DNS server protocols and their chain restrictions ("UDP DNS only supports direct client_chain", system DNS has no chain, H3 the same). All stage 4 DNS refusals still match.

### 1.7 Examples and docs

- `examples/*.yaml`: 54 → 62 files. Added: `chain_groups`, `dns_static_hosts`, `ntp`, `quic_clients`, `quickstart_socks`, `rule_conditions`, `tun_desktop`, `udp_protocol_routing`. None removed; 14 modified.
- The published docs (shoes-rs.github.io, English and Simplified Chinese) are in the repo under `docs/src/content/docs/`: `config/` (global-settings, tun), `dns/`, `routing/` (rules, remote-sources, groups, chains), `protocols/` (hysteria2, tuic, sudoku, websocket, anytls, …) and `operations/` (cli, reload).

## 2. Runtime and CLI behaviour the hub depends on

### 2.1 Output lines: unchanged

| Hub matcher | v0.3.7 | v0.3.6 |
|---|---|---|
| `Servers ready` (`supervisor.rs:35`) | `src/process.rs:881` (startup), `:1018` (reload) | `:645`, `:753` |
| `Reload rejected; current servers retained:` (`supervisor.rs:38`) | `process.rs:952`, `:963`, `:970` | `:689`, `:700`, `:707` |
| `Reload rejected; previous servers restored:` (`supervisor.rs:41`) | `process.rs:1012` | `:747` |
| `shoes: Reload activation failed:` (`supervisor.rs:44`) | built at `process.rs:1009`, printed `shoes: {error}` by `cli.rs` | `:744` |
| `config[N]` in parse errors (`render.rs:361` `map_shoes_error`) | `src/config/mod.rs:120` | `:97` |
| `Could not validate config files [..]: …` | `process.rs:124` | `:46` |

`config_pipeline_with_real_shoes` passes on 0.3.7. That covers start, reload, a rejected reload and a restored one.

**New: shoes can reload without the hub.**

- When a remote rule source refreshes with changed content, shoes logs "Remote rules updated: …", re-reads the config files and runs a full reload (`process.rs:895`, `:940`, `:1039`; `rule_updater/mod.rs:246-286`). This happens under `--no-reload` too, because it isn't the file watcher.
- The supervisor then sees a `Servers ready` or `Reload rejected; …` that no apply asked for:
  - It can be taken as an in-flight apply's answer (`confirm.rs:58-66`).
  - A stray rejection sets `status.last_error` (`supervisor.rs:370`).
- It only happens once a config has a remote source, which the panel writes since spec 28 B11. Checked live for B11 (2026-11-10): the self-reload prints the same `Servers ready` as a SIGHUP's reload, with nothing to tell them apart at the default log level; see spec 28, "What the live checks found".

### 2.2 `check` / `--dry-run`

- Unchanged:
  - `check` is still `--dry-run` (`cli.rs:92-93`). It prints "Starting dry run." to stdout (`cli.rs:305`) and "Configuration valid" on success (`process.rs:781`).
  - Errors go to stderr as `shoes: …`, exit 1. Success exits 0. Checked with the binary.
  - Still offline: no ACME contact, no state_dir, no downloads (`stage4_passes_shoes_check` asserts the ACME part).
- **New limit:** a remote source with no cached copy fails the check (exit 1). Without `rule_cache_dir`: "remote rules unavailable in memory; offline checks never download; daemon startup fetches remote sources" (`rule_set/mod.rs:681-684`). With it: "remote cache unavailable; offline checks never download; daemon startup can fetch missing caches: …" (`:693-701`).
- A real reload fetches the source (`process.rs:89-99`, `load_candidate(.., for_runtime = true)`). So the hub's check-then-SIGHUP pipeline cannot add a remote source that shoes itself would accept.
- Download caps are 10 s connect, 10 s idle and 120 s total per source (`rule_updater/mod.rs:27-33`). The total exceeds the pipeline's 30 s confirm timeout (`pipeline.rs:63`). **(unverified in practice)**

### 2.3 Version output

- `-V` prints `shoes 0.3.7` (`cli.rs:126-129`).
- `--version` and `version` print three lines (`cli.rs:130-135`):

  ```
  shoes 0.3.7
  target: x86_64-unknown-linux-musl
  compiler: rustc 1.99.1 (58cf8f9c3 2026-10-13)
  ```

  Both printed one line in v0.3.6.
- Hub: `supervisor.rs:380-394` (`read_version`) stores the trimmed `--version` output, so `GET /api/v1/status` `shoes.version` becomes a three-line string. `frontend/src/lib/hub-api.ts:13` types it, but no view renders it; `SettingsAbout.vue:78` uses the controller's `/version`, which returns `{"version":"shoes 0.3.7","meta":false}`.
- Fix: use `-V`, or take the first line.
- `deploy/Dockerfile:50` only echoes `--version`, so it's fine.
- The 12-digit commit suffix for non-official builds is from the release notes. **(unverified)**

### 2.4 Generators (`sidecar/src/generate.rs`): no change

I ran every generator the hub calls on both binaries. The output formats are identical:

- `generate-reality-keypair` (`REALITY private key:`/`REALITY public key:`)
- `generate-reality-mldsa65-keypair` (`mldsa65_seed:`/`mldsa65_verify:`)
- `generate-shadowsocks-2022-password <cipher>` (`Cipher:`/`Password:`)
- `generate-vless-user-id` (`VLESS/VMESS User ID:`)
- `generate-vless-encryption` (`encryption:`/`decryption:`, same option syntax)

In `cli.rs`, the diff touches only usage text, version printing, tendns and `cleanup-tun`. `cargo test --test generate`, `--test supervisor` and `--test init` pass with `SHOES_BIN` set to 0.3.7.

New commands, both deferred:

- `generate-tendns-txt --name OWNER --entry LABEL:TYPE:VALUE … [--valid-for-secs N]` (`cli.rs:172-184`, `src/cli/tendns_generator.rs`). The key comes only from `TENDNS_KEY`. shoes does not resolve tendns yet.
- `cleanup-tun` (Linux, `cli.rs:339-342`, `desktop/linux/mod.rs:474`) recovers managed-TUN state under `/run/shoes`. Startup also recovers it.

### 2.5 Reload vs restart

| shoes refusal | Where (v0.3.7) | New | `impact.rs` today |
|---|---|---|---|
| "controller listeners, credentials, origins, and cache_file_path require a restart" | `control/runtime.rs:200` | no | covered |
| "enabling controller or cache_file_path requires a restart" | `process.rs:197` | no | covered |
| "DNS group '…' changes fake IP pool ownership/range/capacity; explicit restart required" | `dns/builder.rs:950` | no | covered: any `fake_ip` mapping, which includes `global_settings.default_dns.fake_ip`. How inline default pools are named is **(unverified)**. |
| **"changing rule_cache_dir requires a restart"** | `process.rs:64-70` | yes | **missing.** Add `global_settings.rule_cache_dir` and the `global_limits` alias. Per the docs it applies even without remote sources. |
| "enabling managed TUN requires a restart" | `desktop/mod.rs:39-45` | yes | covered (`auto_route` is in `TUN_RESTART_KEYS`) |
| "managed TUN topology changes require a restart" | `desktop/linux/mod.rs:184-190` | yes | **partial.** The compared `Spec` (`desktop/linux/spec.rs:15-27`, `:174-187`) also holds `mtu`, `segmentation_offload`, `bootstrap_dns`, `auto_dns`, `dns_hijack` and `icmp_enabled`, which `TUN_RESTART_KEYS` (`impact.rs:17-24`) lacks. They matter only with `auto_route: true`. |
| rule cache lease lost / replaced / `owner.lock` replaced | `rule_updater/install.rs:49`, `:61`, `:73` | yes | runtime only |

NTP changes reload; they do not need a restart.

### 2.6 Privileges and deploy

- Managed TUN needs:
  - root or CAP_NET_ADMIN (`docs/…/config/tun.md:30`);
  - the `nft` binary (`desktop/linux/mod.rs:46`) and a writable `/run/shoes`;
  - for `auto_dns`: systemd-resolved, `busctl` and the D-Bus system socket (`desktop/linux/resolved.rs:27`). Without resolved, shoes only warns.
- The hub's deploys provide none of this:
  - `deploy/shoes-admin.service:17-21` grants only CAP_NET_BIND_SERVICE, with `NoNewPrivileges` and `ProtectSystem=strict`, and allows writes to `/var/lib/shoes-admin` and `/etc/shoes` only.
  - `deploy/docker-compose.yml:6-7` adds only `NET_BIND_SERVICE` and no `/dev/net/tun`.
  - The Alpine image (`deploy/Dockerfile:52-60`) has no `nft`.
- Plain TUN was already in the same position in v0.3.6.
- Under the systemd unit, a `rule_cache_dir` must sit under `/etc/shoes` or `/var/lib/shoes-admin`.

## 3. Controller (Clash API)

- **Routes:** unchanged. `git diff v0.3.6 v0.3.7` is empty for `src/clash_api/{router,probes,streams}.rs` and `src/control/logs.rs`. `listener.rs:47` only sets a backlog of 1024. `/logs`, `/configs` (`{"mode":"rule","mode-list":["rule"],"log-level":"error"}` live), `/traffic`, `/memory` and `/version` are unchanged.
- **`/proxies`:**
  - **`Fallback` is gone**: `dto.rs:46-51` maps only Selector, LoadBalance and URLTest. In v0.3.6 a fallback group showed as `{"type":"Fallback","all":[…],"udp":true}` with no `now`.
  - **New `Relay` nodes** for group chain members (`dto.rs:34-41`, checked live):
    - A named member becomes its own proxy, e.g. `"viahttp":{"type":"Relay","all":["h1"]}`.
    - An unnamed one is called `chain-<entryIndex+1>-<memberOrdinal+1>` (`control/catalog.rs:236-241`), e.g. `"chain-3-1":{"type":"Relay","all":["h2","h3"]}`. These names shift when entries move, because the index counts across all config files.
    - Pools inside a Relay show as `"pool[a | b]"` (`catalog.rs:128-139`), which is not a proxy name.
    - A one-hop chain collapses to its member.
    - A Relay's `udp` follows its last hop (`dto.rs:101-113`).
  - URLTest uses `peek` instead of `choose` (`dto.rs:90`).
- **`/rules`:**
  - The payload is `"<inbound> (<scope>): "` followed by the expression as JSON (`control/catalog.rs:359-377`, `control/rules.rs:52-59`). Address leaves are now wrapped:

    | v0.3.6 | v0.3.7 |
    |---|---|
    | `entry (root): "example.com"` | `entry (root): {"masks":"example.com"}` |
    | `entry (root): ["example.net","10.0.0.0/8"]` | `entry (root): {"masks":["example.net","10.0.0.0/8"]}` |
    | — | `entry (root): {"all":[{"masks":["example.net"]},{"network":["tcp"]}]}` |

  - A remote source's `url` and `download` are stripped from the payload (`catalog.rs:362-367`).
  - A `sudoku_mask` server reports its inner protocol, with scope `…/sudoku_mask` (`control/rules.rs:155-160`, `:186`).
- **`/connections`:**
  - `rulePayload` is the same string (`client_proxy_chain.rs:909-921`).
  - The rule's target is appended to `chains` when it isn't there already (`:917-919`). The release notes say duplicated group ancestry is fixed. Relay names don't appear in `chains` (checked live): a selector on the Relay `via-hops` (`h1` → `h2`) gives `["client-3-1","h2","client-2-1","h1","picker"]`, and a rule's inline chain ends with `"chain[h1 -> h2]"`.
  - New `metadata.sniffProtocol`: `""`, `"stun"` or `"dtls"` (`control/flows.rs:68`, `:179`).
- **Delay:**
  - Same routes. `GET /proxies/:name/delay` now probes the whole route (`catalog.route(name)`); the leaf expansion `expand()` in `control/probes.rs` is gone.
  - Manual requests keep request-wide deadlines.
  - The response JSON was not re-run live **(unverified, router unchanged)**.
- **Selectors:**
  - Any effective manual change clears every URL-test group's samples and schedules fresh checks (`control/selection.rs:35-43`). After a pick, URLTest groups briefly show no `now`.
  - The health subsystem is deleted.
  - A saved choice that left its group falls back to the default or first member; the cache keeps it (`selection.rs:255-288`).
- **What the panel assumes:**
  - `frontend/src/types/api.ts:69` `GroupType` already lacks `Fallback`, and `api.ts:60` has `RelayProxy`. `.claude/skills/shoes-panel/references/clash-api.md:118-125` lists Relay and no Fallback, so it is right for 0.3.7.
  - `frontend/src/utils/rules.ts:15-20` and `utils/connections.ts:34-37` treat the criteria as opaque text after the prefix. `RulesSection`'s hit matching compares exact strings from the same shoes, so nothing breaks.
  - Stale examples: `frontend/src/mock/data.ts:69-101` (rule payloads) and `clash-api.md` lines 134 and 151.
  - Missing field: `sniffProtocol` is not in `ConnectionMetadata` (`api.ts:160-180`).
  - Dead code: `frontend/src/views/ExitsView.vue:124` (`p.type === 'Fallback'`).

## 4. Panel impact map

### Must change (broken or wrong against 0.3.7)

- **Pins** (`deploy/shoes-pins.env`):
  - `SHOES_VERSION=v0.3.7`
  - `SHOES_SHA256_x86_64_unknown_linux_musl=c594d7b30b474b6b3ab4cd30cc0996ba39aac2e66ffaadd725894037866a2705`
  - `SHOES_SHA256_aarch64_unknown_linux_musl=37f6d7da72bbef195287eb2c94fd23ab3930b237b420ddb1a9e0a03db9d05d28`

  `deploy/Dockerfile:48-49` and `deploy/install.sh:382-384` find the binary with `find … -name shoes`, so the new tarball works. The `.github/workflows/sidecar.yml:63-68` and `:105-108` fetch steps read the pins file. Docs to update: the "v0.3.6" mentions in `sidecar/AGENTS.md` (Testing notes) and the comment at the top of `sidecar/tests/e2e_config.rs`.
- **Schema** (`schema/README.md` "Bumping shoes"):
  - `tools/gen-shoes-schema.mjs` (`SHOES_VERSION`, the entry `oneOf` order).
  - New defs: `global_settings` (alias `global_limits`, plus `rule_cache_dir`, `default_dns`, `ntp`), `rule_source_group`, `RuleSource` (`url`, `download`, `update_interval`), `conditions` and its predicates, DNS `hosts`, the DNS `client_chain` type, group `client_chains`, the `hysteria2`/`tuic`/`sudoku_mask` clients, the `sudoku_mask` server, WebSocket early data, AnyTLS reuse, XHTTP `h2_receive_admission`, managed TUN keys.
  - Removed defs: `fallback`, `health_check` (one of the "four strict keys" in the README goes away), the `{rule_group}` mask.
  - Regenerate `schema/fixtures/shoes-v0.3.7/` (62 files), `SCHEMA_VERSION` (`sidecar/src/panel_config/mod.rs:142`), the `include_str!` (`sidecar/src/http/config.rs:23`), `sidecar/tests/http_config.rs`, the frontend fixture count and `npm run gen:validator`.
  - `schema/README.md`'s "v0.3.6 differences" list becomes obsolete.
- **Hub kinds:**
  - `managed.rs:42-87` (`entry_kind`, `kind_noun`): add `rule_source_group` ("rule-set group"?), and map `global_settings` and `global_limits` to one kind.
  - `names.rs`:
    - `NAME_KEYS` (`:67-74`) gains `rule_source_group`.
    - Its namespace (`:303-313`): shoes keeps one namespace for `rule_group` and `rule_source_group`? **(unverified;** "duplicate or empty rule group name" at `rule_set/mod.rs:623` suggests one).
    - `SINGLETONS` (`:77`): `global_settings`, with `global_limits` counting as the same.
    - `walk` of `client_chains` in groups.
    - Messages ("global_limits is already defined …").
  - `http/entries.rs:159-168` (allowed kinds) and `:507` (comment).
  - The mock's copies in `frontend/src/mock/hub.ts:40`, `:434-457`, `:608`, `:624-628` and `:280` (version `'0.3.6'`).
- **`impact.rs`:** add `rule_cache_dir` (under `global_settings`/`global_limits`) as a restart, and the extra managed-TUN spec keys when `auto_route` is set (§2.5). Update the citation comments (`impact.rs:26-30`).
- **Routing:**
  - `frontend/src/forms/routing-rules.ts:127-131`, `:187-191`, `:286-305`: source groups become their own kind, and the mixed and "source group in rules" refusals no longer match shoes.
  - `forms/masks.ts:18`, `:92`: the `rule_group` condition becomes `rule_source_group`.
  - `forms/registry/routing.ts:8-13`, `:53`, `:67-116`.
  - `components/routing/routing-info.ts:6`, `:23`, `:42`, `:122-182` (`isSourceRow`, `uses`).
  - `views/RoutingView.vue:37-44`, `:83`, `:139`.
  - `forms/entry-kinds.ts` (`EntryKind`, `ENTRY_DEFS`).
  - `components/forms/ConditionList.vue` and `RuleCard.vue` (the condition picker).
  - The en and ru `forms.json` and `routing.json` locales.
- **Exits:**
  - Remove fallback: `components/exits/AddExitDialog.vue:26`, `forms/registry/client/group.ts:6-51`, `forms/exit-rules.ts:332-334`, `:456-511`, `components/forms/EntryForm.vue:284-285`, `:410-449` (the `health_check` section), `views/ExitsView.vue:124`, `components/exits/ExitRow.vue:30`.
  - Locales: `exits.type.fallback`, `exits.pick.fallback`, `exit.healthCheck*`.
- **Global:**
  - `views/GlobalView.vue:3-116`, `components/global/global-info.ts:41-43`, `forms/registry/global.ts:1-21`, `forms/global-rules.ts`, `components/forms/LimitsForm.vue`, `useEntriesPage.ts:68-73` and `:238`.
  - Write `global_settings` for new rows; still read `global_limits`.
- **DNS route semantics:** `components/forms/DnsServerCard.vue:214-246`, `forms/routing-rules.ts:589-609`.
  - The UI's "Through a chain of exits" writes `[a, b]`. That was alternatives in v0.3.6 and is a chain in v0.3.7, so the label was wrong under 0.3.6 and becomes right.
  - Decide the migration (§5). Check whether the "chain" route validation must now apply hop rules: direct, WireGuard and H3 only at hop 0. Per `stage4/dns-tls.json` (`["nl","de"]`), the TLS DNS route checks as a chain and still passes.
- **Fixtures** (`sidecar/tests/fixtures/`, written by `frontend/src/forms/__tests__/exit-fixtures.spec.ts` and `stage4-fixtures.spec.ts`; the counts asserted in `e2e_config.rs:353`, `:386`, `:453`, `:496` change with them):
  - `exits/group-fallback.json`: drop it, or replace it with a `client_chains` group.
  - `exits-refused/fallback-duplicate-members.json`: drop.
  - `stage4/rule-set-files.json`: becomes `rule_source_group` plus `{rule_source_group}`.
  - `stage4-refused/limits-grace-long.json` and `limits-window-small.json`: `expect` becomes `global_settings.…`. Also `limits-twice.json` if its expect names `global_limits`; it passed because its substring still matched **(check)**.
  - `masks-empty.json`: expect "rule expression list cannot be empty".
  - `policy-group-as-mask.json`: use `{rule_source_group: policy}`, which keeps the old message.
  - `unknown-rule-group-mask.json`: expect "unknown rule source group: nope".
  - `rule-group-mixed.json` and `source-group-in-rules.json`: now accepted. Replace them with the new refusals: a bare string in `rule_group`, and a `rule_source_group` used as listener rules.
  - `source-*` fixtures: still pass, but they should be re-pointed at `rule_source_group`.
- **Revision restore:** an old revision restored after the bump renders v0.3.6 shapes. `shoes check` refuses it, so it's safe, but the History panel should explain why (§5).

### Should support (new capability worth forms)

- Rule source groups with remote sources. This needs the pipeline change in §2.2.
- `conditions` with `all`/`any`/`not`, `network` and `protocol` in the condition list.
- DNS `hosts` on DNS groups.
- `global_settings.default_dns`, `ntp` and `rule_cache_dir` on the Global page.
- Hysteria2 and TUIC exits (`forms/registry/client/`), with Salamander and hopping. Mind the hop 0 rule in `exit-rules.ts`'s chain checks.
- WebSocket early data. AnyTLS reuse fields.
- Group `client_chains` (multi-hop members, which spec 27 lists as deferred).
- Show `Relay` nodes on the Exits and Proxies views. Add `sniffProtocol` to `api.ts`, the mock and the connections table.
- `quic_socket_buffer` default text (8 MiB).
- `read_version` → `-V` (`supervisor.rs:380-394`).
- Stale controller examples in `mock/data.ts:69-101` and `clash-api.md`.

### Can defer

- `sudoku_mask` wrappers.
- XHTTP `h2_receive_admission`.
- Managed-TUN forms: the deploy can't run them.
- `generate-tendns-txt`, `cleanup-tun`.
- Moving the Exits form from `client_proxies` to `client_chains`. The deprecation WARN needs `RUST_LOG=warn` to show (seen with the binary, not traced in source), and it is "deprecated", not removed.
- Round-robin weighting text.

## 5. Migration for existing hub users

**How rows are stored.** Managed rows live as JSON in `config_revisions.managed_json` (`sidecar/migrations/0003_managed.sql`). The current state is the latest revision (`sidecar/src/panel_config/store.rs`). Custom text is `custom_yaml` in the same row. `panel.shoes.yaml` is rendered from both (`render.rs`, `managed.rs` `render_managed`).

**What happens on upgrade today.** `install.sh` and the image bump shoes-admin and shoes together, because the pins are baked into the release. On first start, `serve` (`sidecar/src/main.rs:89-130`) starts the supervisor with the existing `panel.shoes.yaml` before anything else runs. A config holding any of these makes shoes 0.3.7 fail to parse:

- a fallback group;
- a file-backed `rule_group` referenced through `{rule_group}`;
- a bare string item in a `rule_group`.

shoes then exits at startup and the supervisor restarts it with backoff. The proxy is down until the user edits the config, and the forms can't open the rows because the hub's kinds don't know them.

What existing rows would hit:

| Row (as the v0.3.6 forms write it) | Under 0.3.7 | Automatic migration |
|---|---|---|
| `client_group` `type: fallback` + `health_check` | Parse error; shoes won't start | No equivalent exists. Options: `url-test` (closest: probes, picks the fastest), keeping the `health_check.url`/`interval_secs` as `url`/`interval`, ignoring `timeout_ms`/`expected_status` (mapping **unverified**); or `selector` with the first member as `default` (closest to ordered "first healthy"). **Owner decision.** |
| `rule_group` of files (bare strings or `{path,…}` objects) | Bare strings fail. Objects parse but as `allow` policies. Any `{rule_group: x}` mask fails. | Mechanical: rename the key to `rule_source_group` and keep `rules`. Rewrite every `{rule_group: x}` predicate (in policy rules, nested in lists) to `{rule_source_group: x}`, both in managed rows and, ideally, in custom text. |
| Policy `rule_group` | Unchanged | — |
| `global_limits` row | Works, with a WARN | Rename to `global_settings` (lossless). Rewrite custom text too, or the singleton check sees two blocks. |
| DNS server `client_chain: [a, b]` | Parses; now a chain, was alternatives | Lossless to keep v0.3.6 behaviour: `[{chain:[a]},{chain:[b]}]`, **if** DNS accepts chain wrappers (unverified), or a generated client group. The form labelled it a chain, though, so the user may have meant the new meaning. **Owner decision.** A single-string route is unaffected. |
| `client_group` with `client_proxies` | Works, WARN only | None needed. **Do not** rename to `client_chains`: `[a, b]` would become one sequential member. |
| Round-robin group of groups | Parses; traffic split changes | Note only |
| Custom text with any of the above | Same failures | The hub doesn't parse custom text into kinds. A migration could rewrite it with the same YAML node edits `adopt.rs` uses (the read-back check), or flag it. |

What the hub could do, from least to most work:

1. **Refuse and explain.** Before starting shoes, run `shoes check` on the existing files. On a parse error matching the known v0.3.7 messages ("rule_group predicate was renamed", "unknown field `health_check`", "unknown client group type: fallback", "action-free file sources moved to rule_source_group"), show a banner with the fix. shoes stays down.
2. **Automatic migration on start** (recommended for the lossless cases):
   - A one-time step, recorded as a revision (actor `system`, message such as "Migrate to shoes 0.3.7").
   - It rewrites the managed rows for `rule_group` → `rule_source_group` (plus masks) and `global_limits` → `global_settings`, then renders and checks.
   - It must run before `Supervisor::start`, or as a restart right after.
   - A DB migration (`0004`) can't do it alone, because the YAML render and check are Rust-side. A `PRAGMA user_version`-style marker in `config_state` could record that it ran.
   - Custom text: the same rewrite where `adopt.rs`-style node editing can prove the read-back. Otherwise leave it and flag it.
3. **Flag in the UI** what can't be migrated losslessly: fallback groups and DNS alternative lists. Use a per-row "needs attention" state on the Exits and Routing pages; the row opens in Edit as YAML.

Revisions from before the migration stay as history. Restoring one renders old shapes, which `shoes check` refuses with the messages above, so the History panel should say "written for shoes 0.3.6".

## 6. Release assets

From the release's `SHA256SUMS` (published 2026-11-08):

| Asset | SHA-256 |
|---|---|
| `shoes-x86_64-unknown-linux-musl.tar.gz` | `c594d7b30b474b6b3ab4cd30cc0996ba39aac2e66ffaadd725894037866a2705` |
| `shoes-aarch64-unknown-linux-musl.tar.gz` | `37f6d7da72bbef195287eb2c94fd23ab3930b237b420ddb1a9e0a03db9d05d28` |

**x86_64 musl tarball:**

- Downloaded and checked: `sha256sum` matches.
- Contents: `shoes` (top level), `LICENSE` (new), `THIRD_PARTY_NOTICES.md`, `licenses/` (more files than in 0.3.6).
- The release notes ask distributors to keep `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/`. Neither the image nor `install.sh` keeps them, and that was already true for 0.3.6.

**aarch64 musl tarball:** I did not download it; the hash is from `SHA256SUMS` only.

**Version commands:**

- `shoes --version` and `shoes version`: three lines (§2.3).
- `shoes -V`: `shoes 0.3.7`.

**`shoes check` on the panel's fixtures:** the e2e results are under "E2E evidence" above. The binary also rejects `--help` ("Invalid argument: --help" plus usage); it did the same before.

New release targets: armv7 gnueabihf and musleabihf, and `mips-unknown-linux-musl`. The hub ships only x86_64 and aarch64 musl.

## Proposed staging

**Stage A: pin bump, compatibility and migration** (one spec, one PR; the panel stays broken against 0.3.7 until it lands):

1. Pins, schema and fixtures, the validator, `SCHEMA_VERSION`, docs (`schema/README.md`, `sidecar/AGENTS.md`, `e2e_config.rs` header, `shoes-runtime.md`, `shoes-config-model.md` where it differs).
2. Hub kinds: `global_settings` (alias), `rule_source_group`, names and singletons, `entries.rs` kinds, `impact.rs` (`rule_cache_dir`, managed-TUN spec keys), `read_version` → `-V`.
3. Panel:
   - Source groups become `rule_source_group` (Routing page, masks, routing rules, registry).
   - Global writes `global_settings`.
   - Remove the fallback type and `health_check` from Exits.
   - DNS chain semantics as decided.
   - The mock hub's kinds and version.
4. Fixtures: regenerate `exits*/` and `stage4*/` from the frontend specs with the new expectations. Add refusals for the new messages.
5. Startup migration of managed rows (lossless cases), a "needs attention" flag for fallback groups and DNS lists, and a pre-start check banner.
6. Tolerate unsolicited `Servers ready`/rejections (remote-source refresh) in `confirm.rs`/`supervisor.rs`, or document it as impossible until remote sources ship.

**Stage B: new forms** (spec 27 follow-ups, roughly by value):

- `conditions` (`network`, `protocol`, `all`/`any`/`not`).
- DNS `hosts`; `default_dns`, `ntp`, `rule_cache_dir` on Global.
- Hysteria2 and TUIC exits.
- WebSocket early data and AnyTLS reuse.
- Group `client_chains`.
- Remote rule sources, after a pipeline decision on uncached sources: apply by restart, or let the check pass with that one error and confirm with the real reload.
- Relay nodes and `sniffProtocol` on the dashboard.

Defer `sudoku_mask`, managed TUN (deploy privileges) and tendns.

## Open questions for the owner

1. **Fallback groups:** on migration, convert to `url-test` (keep probe URL and interval), convert to `selector`, or leave them broken and flagged?
2. **DNS `client_chain: [a, b]`:** preserve v0.3.6 behaviour (rewrite to alternatives) or keep the YAML as-is? Keeping it means the label "chain of exits" becomes true, but routing changes silently. Does the DNS server accept `{chain: …}` alternative wrappers at all? (Unverified; shoes' docs and `examples/chain_groups.yaml` should say.)
3. **Migration placement:** automatic on start (as a `system` revision), or a one-click action in the UI with shoes left down until then? Should custom text be rewritten as well as managed rows?
4. **Remote rule sources:** the hub's check-before-apply can't validate an uncached remote source. Should the pipeline apply such changes by restart, special-case the "offline checks never download" error, or keep remote sources YAML-only?
5. **Self-triggered reloads** (remote refresh): should `status.last_error` and the confirm logic ignore reload results with no apply in flight?
6. **Group members:** keep writing `client_proxies` (deprecated, warns) or move the Exits form to `client_chains`, with the alternatives wrapper, now?
7. **Managed TUN:** is there any plan to grant CAP_NET_ADMIN, `nft` and `/run/shoes` in the systemd unit or the image? If not, managed-TUN forms stay deferred, and only the `impact.rs` keys matter.
8. **Licences:** should the image and `install.sh` keep shoes' `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/`, as the release notes ask?
9. Should `rule_group` and `rule_source_group` share one name namespace in `names.rs`? (Likely yes, from `rule_set/mod.rs:623`. Confirm with the binary before coding.)

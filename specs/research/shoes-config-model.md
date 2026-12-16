# shoes config model inventory (v0.3.7)

This describes the pinned **v0.3.7** (`deploy/shoes-pins.env`, spec [28](../28-shoes-0.3.7.md)). It was checked against the v0.3.7 source (`git show v0.3.7:<path>` in a shoes checkout, tag `ee44a397`), and the line citations are at that tag. shoes' docs live in the repo from this tag on (`docs/src/content/docs/`) and are cited by page. What changed from v0.3.6, and why it matters to the panel, is in [shoes-0.3.7.md](shoes-0.3.7.md); "(new in v0.3.7)" marks the larger additions here. The schema's generator is [`tools/gen-shoes-schema.mjs`](../../tools/gen-shoes-schema.mjs); see [schema/README.md](../../schema/README.md).

Paths are in the shoes repo. `groups.rs` = `src/config/types/groups.rs`, `validate.rs` = `src/config/validate.rs`, `certs/mod.rs` = `src/certificates/mod.rs`, `rule_set/mod.rs` = `src/rule_set/mod.rs`, `composition.rs` = `src/config/composition.rs`. Other `types/…` paths are under `src/config/types/`.

Conventions used throughout:
- `OneOrSome<T>` accepts a scalar or a non-empty list. `NoneOrSome<T>` also accepts empty or absent.
- Many list fields have singular aliases (`rule`↔`rules`, `alpn_protocol`↔`alpn_protocols`, `client_ca_cert`, `client_fingerprint`, `server_fingerprint`, `override_rule`, `client_chain`↔`client_chains`, `client_proxy`↔`client_proxies`).
- Every `Option<_>` field accepts an explicit `null` (serde reads it as `None`). The exceptions use a custom deserializer that rejects null: a client's `transport` (`types/client.rs:329-333`), a client group's `client_chains`/`client_proxies` (`groups.rs:169-175`) and a DNS server's `native_cache_secs` (`types/dns.rs:25-32`).
- Most structs are `deny_unknown_fields`, so the form must not emit unknown keys. The server entry has an explicit whitelist at `types/server.rs:204-217`.

## 1. Top-level entry kinds

A file is a YAML **sequence** of entries (`config/mod.rs:51-77`). Entry errors are prefixed `config[i]`. There is no common `type` key. The kind comes from the keys present, checked in this order (`groups.rs:692-830`):

| Order | Discriminating key | Kind (`Config::`) | Notes |
|---|---|---|---|
| reject | `rule_cache_dir` | error | "rule_cache_dir must be inside global_settings" (`:707-711`) |
| 1 | `global_settings` or `global_limits` | GlobalSettings | wrapper struct allows only that one key, whose value is the settings mapping. `global_limits` is an alias that logs a WARN ("global_limits will be deprecated in the next version; rename it to global_settings", `:712-730`) |
| 2 | `clash_api_address` or `clash_api_path` | ClashApi | |
| 3 | `cache_file_path` | CacheFile | |
| reject | `rule_set` | error | "rule_set was replaced by rule_source_group with file paths in rules" (`:759-762`) |
| 4 | `certificate_source` | CertificateSource | |
| 5 | `pem` | NamedPem | |
| 6 | `client_group` | ClientConfigGroup | |
| 7 | `rule_source_group` | RuleSourceGroup | rule-set files and expressions, see §5 (new in v0.3.7) |
| 8 | `rule_group` | RuleConfigGroup | policy rules only, see §5 |
| 9 | `dns_group` | DnsConfigGroup | |
| 10 | `device_name` or `device_fd` | TunServer | |
| 11 | `address` / `addresses` / `path` / `protocol` | Server | |

An entry with none of these keys fails with "Unable to determine config type" (`:811`). Serialization always writes `global_settings`.

### Field tables

**global_settings** (`types/global.rs:3-153`). At most one across all files: "global_settings may only be specified once across all config files" (`validate.rs:162-168`). A `global_settings` and a `global_limits` entry count as two. The entry is `{global_settings: {…}}`: the fields below sit **inside** that mapping. The limits part is `deny_unknown_fields` (`types/global.rs:46-61`); `rule_cache_dir`, `default_dns` and `ntp` are split off first (`:15-42`). `global_settings:` with no value (null) or `{}` is the defaults. Limit errors are prefixed `global_settings.` even when the entry is written `global_limits` (`:83-150`).
| field | type | req | default | notes |
|---|---|---|---|---|
| max_connections, max_connections_per_ip, max_streams, max_streams_per_connection, max_udp_destinations, quic_memory_bytes | usize? | no | unlimited | each must be 1..=max when set (`max_streams_per_connection` ≤ 65535); omit for unlimited |
| quic_receive_window, quic_send_window | usize | no | 2 MiB | 65536..=64 MiB |
| quic_stream_window | usize | no | 256 KiB | 16384..=64 MiB |
| quic_dns_memory_bytes | usize | no | 16 MiB | 1 MiB..=1 GiB |
| quic_socket_buffer | usize | no | 8 MiB (1 MiB in v0.3.6) | 65536..=16 MiB; now also used for outbound QUIC and DoH3 |
| reload_grace_secs | u64 | no | 300 | ≤ 86400 |
| rule_cache_dir | path? | no | none (remote rules kept in memory) | relative to the declaring file; absolute after anchoring, no `..` (`rule_set/mod.rs:544-594`); restart to change (`src/process.rs:64-70`) |
| default_dns | DnsConfig? | no | none | the same object as a listener's `dns`; inherited by listeners, TUNs and WireGuard inbounds whose `dns` is absent or null (`validate.rs:305-322`) |
| ntp | NtpConfig? | no | disabled | `server` (host:port, required), `interval_secs` 1800 (60..=86400), `timeout_secs` 5 (1..=30), `deny_unknown_fields` (`types/ntp.rs`) |

**clash_api** (`types/clash_api.rs:32-108`)
| field | type | req | default | notes |
|---|---|---|---|---|
| clash_api_address | addr-with-port-range, one or more | exactly one of address/path | | |
| clash_api_path | unix path | exactly one of address/path | | |
| secret | string | **yes** | | must be non-empty (`:65`) |
| cors_origins | [string] | no | [] | `*` or an http(s) origin with a host and no credentials |
| allow_private_network | bool | no | false | |
| connection_notes | bool | no | false | |
More than one clash_api entry is allowed (pushed to `listeners`, `validate.rs:148`).

**cache_file_path**: `{cache_file_path: path}`. At most one across all files (`validate.rs:149-160`).

**certificate_source** (`certs/mod.rs:26-87`)
| field | type | req | notes |
|---|---|---|---|
| certificate_source | name | yes | 1–128 chars from `[A-Za-z0-9-_.]`, unique (`certs/mod.rs:647-657`) |
| type | `files` \| `acme` | yes | |
| files: cert, key | path | yes | file paths only, no inline PEM (`certs/mod.rs:41-64`) |
| acme: see §6 | | | |

**pem** (`groups.rs:559-671`)
| field | type | req | notes |
|---|---|---|---|
| pem | name | yes | unique (`validate.rs:208-222`, `certs/mod.rs:642`) |
| path | string | exactly one of path/data | |
| data | string | exactly one of path/data | |
Paths are read into data before validation. PEM paths resolve against the **CWD**, not the config file (docs `routing/rules.md`, "Local Rule Sources").

**client_group**: see §4. **rule_group** and **rule_source_group**: see §5.

**dns_group** (`types/dns.rs:189-200`): `dns_group` name (unique, `validate.rs:223-231`), `hosts?`, `fake_ip?`, `dns_servers` (alias `dns_server`), NoneOrSome<DnsServerSpec>. Each spec is a URL string or an object with `client_chain(s)`, `server_name`, `bootstrap_url`, `ip_strategy`, `timeout_secs`, `connect_timeout_secs`, `attempts`, and `native_cache_secs` (system only) (`types/dns.rs:34-76`). Rules: system DNS takes no chains, UDP/H3 DNS needs a direct-only chain, and `bootstrap_url` must be an IP-only URL or a dns_group name (`validate.rs:1077-1185`). `fake_ip`, `server_name` and `bootstrap_url` accept null; `native_cache_secs` does not.
- `client_chain` (alias `client_chains`) is `NoneOrSome<ClientChain>` (`types/dns.rs:43-44`) with the routing chain syntax: `[a, b]` is **one sequential chain** a → b, and `[{chain: [a]}, {chain: [b]}]` is two alternatives (docs `dns/configuration.md`). In v0.3.6 a bare `[a, b]` meant two one-hop alternatives; v0.3.7 reads it as a chain with no warning. A single string means the same in both.
- `hosts` (new in v0.3.7, `types/dns.rs:193-194`, `src/dns/hosts.rs:22-64`): a map from hostname to an IP or a list of IPs, also on an inline `dns` and on `default_dns`. Answers have TTL 60 and take precedence over upstreams. Errors: "invalid hosts hostname", "unspecified hosts address", "duplicate hosts hostname", and an overlap error with fake IP ranges.

**TUN** (`types/tun.rs:186-312`), `deny_unknown_fields`. `device_name` | `device_fd`, `address?` (one IP), `netmask?`, `destination?`, `mtu` (default 1500/4064 iOS/9000 Android), `tcp_enabled`, `udp_enabled`, `icmp_enabled` (all default true), `name?`, `sniff`, `segmentation_offload?`, `packet_information?`, `resource_limits{tcp_buffer_size, tcp_memory_bytes?, max_tcp_connections?, max_udp_sessions?, max_udp_destinations?, max_udp_destinations_per_session?, max_udp_queued_bytes?}` (`:52-61`), plus `rules` and `dns` like a server. Out of scope for phase-1 forms.

Managed TUN (new in v0.3.7, `types/tun.rs:186-205`): `addresses` (one CIDR per family; exclusive with the manual address fields), `auto_route`, `auto_redirect`, `auto_dns?`, `route_address`, `route_exclude_address`, `bootstrap_dns` (1–8 literal socket addresses, required with `auto_route`), `linux{table, rule_priority, capture_mark, bypass_mark, mark_mask}` (`:30-47`), `dns_hijack?`. Validation messages are in `src/desktop/linux/spec.rs:49-211`, for example "TUN network automation options require auto_route" and "only one auto_route TUN is supported per process". See [shoes-runtime.md](shoes-runtime.md) §3.

## 2. Server entry (`types/server.rs:160-350`)

Allowed keys: `name, address, addresses, path, protocol, transport, tcp_settings, quic_settings, rules|rule, dns, sniff` (`server.rs:204-217`).

| field | type | req | default | constraints |
|---|---|---|---|---|
| address / addresses | `"ip:port"`, `"ip:p1-p2"`, `"[::]:port"`, or a list of these | one of address/addresses/path | – | the two keys are aliases of one `BindLocation::Address`. If both are given, `address` wins (`server.rs:253`) |
| path | unix socket path | ″ | – | TCP transport only (`validate.rs:1349-1356`) |
| protocol | ServerProxyConfig, tagged by `type` | **yes** | – | |
| name | string | no | – | stable dashboard/controller identity |
| sniff | bool | no | false | TLS SNI and HTTP/1 Host hostname sniffing. Nested `override_rules` inherit it |
| transport | `tcp`\|`quic`\|`udp` | no | tcp (udp for wireguard) | `udp` listener is rejected unless the protocol is wireguard (`validate.rs:1286-1291`) |
| tcp_settings | `{no_delay: bool=true}` | no | – | only with transport tcp (`validate.rs:1315-1320`) |
| quic_settings | ServerQuicConfig | **required iff transport quic** | – | `validate.rs:1322-1347` |
| rules | rule-group name string, list of RuleConfig/names, or null | no | `allow-all-direct` equivalent (`direct_allow_rule`) | wireguard requires explicit non-empty rules |
| dns | DnsConfig (`{servers, hosts, fake_ip}`) or a dns_group name | no | `global_settings.default_dns`, else the system resolver | an explicit `dns`, `dns: {}` included, replaces the default whole |

**ServerQuicConfig** (`types/transport.rs:70-93`): `certificate_source?` | `cert`+`key`, `alpn_protocols`, `client_ca_certs`, `client_fingerprints`, `num_endpoints` (0 = threads), `key_exchange_groups`.

**Server protocol `type` values** (`server.rs:733-900`). Aliases are in parentheses.
- `http {username?, password?}`
- `socks` (socks5) `{username?, password?, udp_enabled=true}`
- `mixed` (http+socks) `{username?, password?, udp_enabled=true}`
- `shadowsocks` (ss) `{cipher, password, udp_enabled=true}`
- `snell {cipher, password, udp_enabled=true}`
- `vless {user_id, decryption?, vision=false, encryption_limits?, udp_enabled=true, fallback?: host:port}`
- `trojan {password, shadowsocks?}`
- `vmess {cipher, user_id, udp_enabled=true}`
- `anytls {users: [{name?, password}], padding_scheme? (alias padding), udp_enabled=true, fallback?}`
- `naiveproxy` (naive) `{users: [{name?, username, password}], padding=true, fallback?: URL|abs path, udp_enabled=true}`
- `hysteria2 {password, udp_enabled=true}`
- `tuicv5` (tuic) `{uuid, password, zero_rtt_handshake=false}`
- `websocket` (ws) `{targets: [WebsocketServerConfig]}` where each target has `matching_path?`, `matching_headers?`, `max_early_data` (default 0), `early_data_header_name?`, `ping_type`, `protocol`, `override_rules` (`server.rs:689-705`). The early-data fields are new in v0.3.7; servers now decode or refuse other non-empty `Sec-WebSocket-Protocol` tokens rather than negotiating them (release notes).
- `portforward` (forward) `{targets: [host:port]}`
- `xhttp` (splithttp) `{host?, …, limits}`, `wireguard`: separate files
- `sudoku_mask` (new in v0.3.7, `src/sudoku_mask/mod.rs:142-157`): `password`, `ascii`, `custom_table(s)`, `padding_min`/`padding_max`, inner `protocol`. It must be the outermost layer and needs TCP transport (`sudoku_mask/mod.rs:29`, `:119`).
- **`tls`** (TLS-by-SNI maps):
  - `tls_targets` (aliases `sni_targets`, `targets`): `{ "<sni>": TlsServerConfig }`
  - `default_tls_target` (alias `default_target`): TlsServerConfig, used as the fallback when no SNI matches
  - `reality_targets: { "<sni>": RealityServerConfig }`
  - `shadowtls_targets: { "<sni>": ShadowTlsServerConfig }`
  - `tls_buffer_size?`

**TlsServerConfig** (`server.rs:411-461`): `certificate_source?`, `cert`, `key`, `key_exchange_groups?`, `alpn_protocols`, `client_ca_certs`, `client_fingerprints`, `vision` (requires inner vless), `protocol` (inner server protocol), `override_rules` (rules replacing the server's rules for this target).

**RealityServerConfig** (`server.rs:356-404`): `private_key`, `short_ids` (alias `short_id`, has a default), `dest` host:port, `max_time_diff?`, `min/max_client_version?` [u8;3], `cipher_suites`, `vision`, `protocol`, `dest_client_chain` (hops), `override_rules`.

**ShadowTlsServerConfig** (`server.rs:468-474`): `password`, `handshake`, `protocol`, `override_rules`. `handshake` is local `{cert, key, alpn_protocols, client_ca_certs, client_fingerprints}` if `cert` or `key` is present, otherwise remote `{address, client_chain}` (default chain = direct) (`server.rs:607-673`).

Fallback in its several forms: `default_tls_target`; vless/anytls `fallback` (host:port); naive `fallback` (URL or absolute dir); REALITY `dest`. (These are protocol fields, unrelated to the `fallback` client group type that v0.3.7 removed.)

## 3. Clients and chains

**Client entry** (`types/client.rs:304-371`), deny_unknown_fields:
| field | type | req | default | notes |
|---|---|---|---|---|
| protocol | ClientProxyConfig | **yes** | – | |
| address | host:port | no | unspecified (`direct` needs none) | |
| name | string | no | – | identity of an inline member in the controller |
| transport | tcp\|quic\|udp | no | udp for wireguard, quic for hysteria2/tuic, else tcp | `transport: null` is rejected (`:350-358`) |
| bind_interface | string | no | – | Linux/Android/Fuchsia |
| tcp_settings | `{no_delay}` | no | | |
| quic_settings | ClientQuicConfig `{verify=true, server_fingerprints, sni_hostname (null suppresses), alpn_protocols, cert?, key?, key_exchange_groups?}` (`types/transport.rs:96-114`) | no | | |

Client protocol `type`s (`client.rs:430-600`): `direct`, `http`, `socks`(socks5), `shadowsocks`(ss), `snell`, `vless`, `trojan`, `reality`, `shadowtls`, `tls` (`{verify=true, server_fingerprints, sni_hostname, alpn_protocols, tls_buffer_size?, cert?, key?, vision, key_exchange_groups?, protocol}`, `client.rs:643-680`), `vmess`, `websocket`(ws), `xhttp`(splithttp), `portforward`(noop), `anytls`, `naiveproxy`(naive), `wireguard`, and, new in v0.3.7, `hysteria2`(hy2), `tuic`(tuicv5) and `sudoku_mask`. Protocols nest through an inner `protocol`. Changes in v0.3.7:
- **Native QUIC clients** (`types/quic_client.rs:15-167`, both `deny_unknown_fields`). `hysteria2`: `password`, `obfs` (Salamander, password ≥ 4 bytes), `hopping {ports, interval_secs | min/max}`, `udp_enabled`. `tuic`: `uuid`, `password`, `udp_relay_mode` (`native | quic`), `heartbeat_interval_secs` (default 10, 1..=30), `udp_enabled`. Hop 0 only, with transport quic and no `tcp_settings`: "native QUIC clients require transport: quic at hop 0 without TCP settings" (`src/quic_client/mod.rs:35`).
- **WebSocket client** early data: `max_early_data` (default 0), `early_data_header_name?` (`client.rs:685-693`).
- **AnyTLS client** session reuse: `idle_session_check_interval_secs` (30), `idle_session_timeout_secs` (30), `min_idle_session` (0), `disable_reuse` (false), so reuse is on by default (`client.rs:576-585`).
- **XHTTP client**: `pool.h2_receive_admission` (default false); `h2_connection_window_bytes` is optional and defaults to 64 MiB for a client (a server keeps 8 MiB) (`types/xhttp.rs:162`, `:288`).

**Chain syntax** (`types/rules.rs`):
- `ClientChain` (`rules.rs:84-220`) can be written as:
  - a string, meaning a single hop that references a group;
  - an array of hops, meaning **sequential** hops (an empty array is an error, "chain cannot be empty");
  - `{chain: [hops]}`;
  - an inline client mapping, meaning a single hop.
- `ClientChainHop` (`rules.rs:446-570`) can be written as:
  - a string (group reference);
  - an inline client;
  - `{pool: [refs or inline clients]}`, a round-robin pool at that hop. Each listed alternative gets one turn; a nested group keeps its own policy (in v0.3.6 nested groups were flattened into leaves, so the traffic split changes).
- `client_chain` and `client_chains` are exact aliases. **The value's shape decides the meaning.** A list of chain-shaped items (`[{chain:[a]},{chain:[b]}]`, or nested lists) means alternatives. A bare `[a, b]` means one sequential path. This holds in rules, client groups and DNS servers alike.
- Group member (`groups.rs:30-123`): a single client/ref, or `{name?, chain: [...]}`. An unnamed single-hop wrapper collapses to the referenced identity (`:46-61`).
- References: a string always means a `client_group` name. `direct` is a built-in group (`validate.rs:112-120`).
- `client_chain` appears in rules, client groups, DNS server specs, `download` of remote sources, the ShadowTLS remote handshake, REALITY `dest_client_chain`, and WireGuard `peer_client_chain`.
- Position limits: direct, WireGuard and XHTTP-H3 clients are allowed only at hop 0 (`composition.rs:63-85`), and so are the native QUIC clients. QUIC `key_exchange_groups` need a non-direct client at hop 0 with transport quic (`client.rs:399-418`).
- Size limits: ≤16,384 nodes, ≤64 nested choices, ≤64 hops (`composition.rs:11-13`).
- In **rules**, `client_proxy/client_proxies` is deprecated (WARN) and becomes a pool at one hop; combining it with `client_chain(s)` is an error (`rules.rs:222-253`). The ShadowTLS remote handshake has the same rule (`server.rs:542-547`).
- In **client groups**, `client_chains` (alias `client_chain`) is the member list. The legacy `client_proxies` (alias `client_proxy`) is still read, keeps its v0.3.6 meaning (each item one alternative) and logs a WARN that asks for `[{chain: [a]}, {chain: [b]}]` (`groups.rs:185-203`). Renaming `client_proxies: [a, b]` to `client_chains: [a, b]` changes its meaning to one chain.

## 4. Groups (`groups.rs:15-262`)

| field | type | req | default | constraint |
|---|---|---|---|---|
| client_group | name | yes | | unique across all files ("client group already exists", `validate.rs:177-190`). `direct` is pre-registered, so it cannot be redefined |
| type | `round-robin`\|`selector`\|`url-test` | no | round-robin | other values error ("unknown client group type: {kind}", `:232`). `fallback` was removed in v0.3.7 and fails here |
| client_chains (alias client_chain) | OneOrSome<member> | yes, unless legacy `client_proxies` | | a member is a group name string, an inline client, or `{name?, chain: [...]}`; a bare list as one member is a sequential path (§3). Exclusive with `client_proxies` (`:187`); neither is "client group requires client_chain/client_chains" (`:203`) |
| client_proxies (alias client_proxy) | OneOrSome<group name or inline client> | legacy | | deprecated, WARN; each item is one alternative |
| default | member label | no | | **selector only** |
| url | http(s) URL | **url-test: required** | | must pass the probe destination policy: no loopback, link-local, 198.18/15, unspecified, multicast or credentials (`:243-262`) |
| interval | u64 s | url-test | 300 | 1..=86400 |
| timeout | u64 ms | url-test | 5000 | 1..=60000 and ≤ interval·1000 |
| tolerance | u16 ms | url-test | 50 | |
| lazy | bool | url-test | true | |

`RawClientGroup` is `deny_unknown_fields` (`groups.rs:143-166`), so `health_check` fails with "unknown field `health_check`". url/interval/timeout/tolerance/lazy on a non-url-test group is an error, and `default` on a non-selector group is an error (`:205-217`). Selector and url-test members must be distinct. Selector members that are inline, pool or multi-hop need an explicit `name` (docs `routing/groups.md`). Round-robin allows duplicates, which act as extra weight. Unknown group references are an error ("Client group '{name}' references unknown group '{dep}'", `validate.rs:717-722`). Cycles are rejected by the topological sort.

## 5. Rules (`types/rules.rs:254-368`)

Rule object (deny_unknown_fields):
| field | type | req | default | notes |
|---|---|---|---|---|
| conditions (aliases masks, mask) | rule expression | **yes**, unless a flat source | | only one of the three keys (`rules.rs:290-299`) |
| no_resolve | bool | no | false | |
| action | `allow`\|`block` | no | allow | anything else is an error |
| override_address | `host[:port]` | no | | allow only |
| client_chain(s) | ClientChain or list of chains | no | direct | allow only. Ignored for block. Legacy `client_proxy/client_proxies` is also accepted (see §3) |
| path / url + format, behavior, code, attributes, download, update_interval | flat source | alt to conditions | | written next to `action`; "a flat rule source cannot also specify conditions, masks, or mask" (`rules.rs:300-321`) |

Rule expressions (`src/rules/config.rs:66-135`):
- a legacy string: CIDR, `ip:port`, or a hostname (the hostname covers its apex and descendants). `*.x` and `.x` are rejected. A list of strings is one legacy leaf.
- a list of expressions: an OR. An empty list is "rule expression list cannot be empty" (`:77`).
- a typed predicate object with exactly one key ("a rule expression object requires exactly one predicate or a source", `:88-92`):
  - `masks` (a string or a non-empty list of strings);
  - `any_destination: true`, `domain`, `domain_suffix`, `subdomains`, `domain_pattern`, `domain_keyword`, `domain_regex`, `ip_cidr`, `destination_port`, `destination_port_range "a:b"`;
  - `network` (`tcp | udp`) and `protocol` (`stun | dtls`) (new in v0.3.7). `protocol` makes a listener peek at the first inner UDP datagram;
  - `rule_source_group: name` (new in v0.3.7);
  - `all`, `any`, `not` (nesting limit 100).
  - `rule_group: name` is a parse error: "rule_group predicate was renamed; use {rule_source_group: name} and declare the group with rule_source_group" (`:121-123`).
- a source object (`path` or `url` present), see "Rule-set files" below.

A plain string is never a group name or a path.

`rules:` on a server, a policy group, or `override_rules` accepts a **string** or a list of mixed rule objects and **rule_group name strings**. Built-in names: `allow-all-direct`, `block-all` (`validate.rs:122-139`, `rule_set/mod.rs:596-600`).

- **rule_group** (`groups.rs:458-504`): `{rule_group, rules|rule}`, `deny_unknown_fields`. Must be non-empty. Every item is a rule object. A bare string item fails: "action-free file sources moved to rule_source_group; rule_group requires policy objects" (`:490-493`). An object with `path` (or `url`) and no `action` is a flat-source rule with action `allow`, so a v0.3.6 file-only group still parses, as `allow` policies. A rule group is referenced by name in a `rules:` list. Since items can't be strings, a policy group can't name another policy group.
- **rule_source_group** (new in v0.3.7, `groups.rs:506-557`): `{rule_source_group, rules|rule}`, `deny_unknown_fields`, non-empty ("rule source group cannot be empty"). Items are path strings, source objects, or any rule expression, including `{rule_source_group: other}`. Depth and cycles are checked ("cyclic rule source group: {name}", `rule_set/mod.rs:628-629`, `src/rules/config.rs:28`). It is referenced only through `{rule_source_group: name}` in an expression plus an action. Naming it in `rules:` fails with "'{name}' is a rule source group; reference it with masks: {rule_source_group: {name}} and an action" (`rule_set/mod.rs:631-636`). A policy group named in `{rule_source_group}` fails with "rule group '{name}' contains policies with actions; use it in rules, not masks" (`src/rules/compile.rs:198`); an unknown one with "unknown rule source group: {name}" (`compile.rs:210`).
- One namespace is shared by rule groups, rule source groups and the built-ins `allow-all-direct` and `block-all`; a duplicate or empty name is "duplicate or empty rule group name: {name}" (`rule_set/mod.rs:596-627`). An unknown name in `rules:` is "unknown rule group: {name}" (`:638`).
- **Rule-set files** (`RuleSource`, `rule_set/mod.rs:42-68`, `deny_unknown_fields`): `{path, url?, download?, update_interval?, format?, behavior?, code?, attributes[]}`.
  - `format` is one of `srs`, `singbox_json`, `mihomo_yaml`, `mihomo_text`, `mrs`, `geosite_dat`, `geoip_dat` (`:30-40`); when omitted it is detected from the content, the URL or the extension.
  - `behavior` is the mihomo behavior (`domain`, `ipcidr`, `classical`); Mihomo YAML/text needs it, and other formats refuse it.
  - `code` is the geosite/geoip code (DAT sources need it) and `attributes` is geosite only.
  - A relative `path` is anchored to the declaring config file's directory (`rule_set/mod.rs:571-594`, called per file at `config/mod.rs:124`).
- **Remote sources** (new in v0.3.7, docs `routing/remote-sources.md`):
  - `url` (https, or explicit http; no credentials or fragment; ≤ 8192 bytes; Unix only) (`rule_set/mod.rs:213-247`)
  - `update_interval` (default `24h`; range 1s..365d; units s/m/h/d) (`:192-211`)
  - `path?` (requires `rule_cache_dir` and must be a direct child of it; generated if omitted) (`:415-475`)
  - `download: {client_chain, bootstrap_url}`, **both required**: "remote rules require explicit download.client_chain and download.bootstrap_url" (`:237-241`). `bootstrap_url` is `system`, a literal-IP udp/tcp/tls/https URL, or a dns_group. A cold-start bootstrap may use only `direct` or inline TCP chains/pools (`validate.rs:504-620`).
  - `shoes check` refuses a remote source with no cached copy (`rule_set/mod.rs:660-700`; [shoes-runtime.md](shoes-runtime.md) §5).

## 6. Security

- **Server TLS identity** (TLS target or server quic_settings): either `certificate_source: <name>` or both `cert` and `key`.
  - Combining them is an error (`certs/mod.rs:722-726`).
  - Giving only one of cert/key is an error (`certs/mod.rs:736-739`).
  - An unknown source is an error (`certs/mod.rs:731`).
  - `cert`/`key` values are resolved in this order (`certs/mod.rs:712-719`): a named PEM first, then a file path if the value looks like one, otherwise inline PEM text.
- **File source**: `{certificate_source, type: files, cert, key}`. Hot-reloaded. Misordered chains are rejected, and expired ones too before panel-0.3.8-5: since then only their own handshakes fail ([spec 36](../36-server-health.md)).
- **ACME** (`certs/mod.rs:67-87, 426-482`):
  - `domains`: 1–100 unique lowercase ASCII DNS names; no wildcards, no IPs.
  - `directory_url`: a valid URL.
  - `state_dir`: required and non-empty. Must be distinct across sources (`certs/mod.rs:677`).
  - `terms_of_service?`: non-empty if given; the exact URL being accepted.
  - `contacts`: `mailto:` only.
  - `challenge`: `{type: http01, listen: [1..16 socket addrs with nonzero port]}` or `{type: tls_alpn01}`.
  - `ca_cert?`: a path.
  - Every TLS target SNI that uses the source must be among its `domains` (`certs/mod.rs:763`).
  - HTTP-01 listen addresses must not overlap each other or a TCP listener (`certs/mod.rs:697, 706`).
  - TLS-ALPN-01 needs an outer TCP TLS target covering every domain (`certs/mod.rs:808`).
- **mTLS**:
  - Server side: `client_ca_certs` and/or `client_fingerprints` (sha256) on a TLS target, quic_settings, or a local ShadowTLS handshake.
  - Client side: `cert`+`key` in client `tls` or `quic_settings`; `verify`, `server_fingerprints`, `sni_hostname`.
- **TLS key exchange** (`types/tls.rs`):
  - `key_exchange_groups`: an ordered non-empty list without duplicates, from `X25519MLKEM768`, `SecP256r1MLKEM768`, `X25519`, `SecP256r1`, `SecP384r1` (case-sensitive).
  - Applies to client tls, server TLS targets, and client/server quic_settings.
  - A hybrid-only list is incompatible with `vision: true` (`tls.rs:66-74`) and with tuic `zero_rtt_handshake` (`tls.rs:76-84`).
  - Rejected on ShadowTLS (`client.rs:231-237`, test at `tls.rs:154-164`). Not applicable to REALITY.

## 7. Naming and references

Unique names (each a separate namespace):
- client_group: `validate.rs:177-190`. `direct` is reserved.
- rule_group and rule_source_group: one namespace that includes `allow-all-direct` and `block-all` (`rule_set/mod.rs:596-627`).
- pem: `validate.rs:208-222`.
- dns_group: `validate.rs:223-231`.
- certificate_source: `certs/mod.rs:647-657`.
- WireGuard server identity: `validate.rs:256-266`.
- Singletons: one global_settings, with `global_limits` counting as one (`validate.rs:162-168`); one cache_file_path (`validate.rs:149-160`).
- Server `name` and client `name` have no uniqueness check in config validation that I found. They are controller labels; selector member labels do not create a routing namespace.

What references what:
| from | to |
|---|---|
| rule `client_chain` / group members / pool / DNS spec / download / ShadowTLS remote / REALITY `dest_client_chain` | client_group by string |
| server/TUN `rules`, `override_rules` | rule_group (policy groups) by string |
| `{rule_source_group: name}` in a rule's expression or in another rule_source_group | rule_source_group |
| any `cert` / `key` / `client_ca_certs` | pem by name (or a path, or inline text) |
| TLS target / quic_settings `certificate_source` | certificate_source |
| server/TUN `dns`, `bootstrap_url`, `global_settings.default_dns`, `download.bootstrap_url` | dns_group |

**Cross-file references: yes, any entry may reference names defined in another file.**
- `load_config_files` parses each file and does `all_configs.append(&mut configs)` into one flat `Vec<Config>` (`src/config/mod.rs:89-129`, append at line 125).
- `create_server_configs_with_memory` then builds single global maps over that whole list:
  - client groups, rule groups, pems, dns groups: `validate.rs:104-233`
  - rule group and rule source group namespace: `validate.rs:102` → `rule_set/mod.rs:596-650`
  - certificate sources: `certs/mod.rs:630-740`
- None of these maps record which file an entry came from, so references are file-agnostic. Duplicate names in different files are errors.
- The docs say the same: "Multiple files are loaded together, so named groups can be referenced across files" (docs `start/configuration-model.md`).
- Entry order across files doesn't matter for client groups, which are resolved topologically (`validate.rs:699-760`).
- One per-file aspect: relative **rule source** paths and `rule_cache_dir` resolve against their own file's directory (`rule_set/mod.rs:571-594`, called per file at `config/mod.rs:124`). PEM paths resolve against the CWD.

## 8. Validation a form must enforce up front

| rule | cite |
|---|---|
| Server needs address/addresses/path unless wireguard. Wireguard: at most one of these keys, and a single literal UDP socket addr | `server.rs:241-273` |
| Unknown server keys are rejected (whitelist) | `server.rs:204-230` |
| `path` only with transport tcp | `validate.rs:1349-1356` |
| transport udp is rejected for non-wireguard listeners | `validate.rs:1286-1291` |
| tcp_settings only with tcp | `validate.rs:1315-1320` |
| quic_settings required with quic and forbidden otherwise | `validate.rs:1322-1347` |
| QUIC XHTTP ALPN must be `h3` | `validate.rs:1277-1285` |
| WireGuard server: UDP, no tcp/quic settings, non-empty explicit rules | `validate.rs:1203-1233` |
| `sudoku_mask` outermost, TCP only | `sudoku_mask/mod.rs:29`, `:119` |
| TLS/QUIC identity: certificate_source XOR (cert AND key) | `certs/mod.rs:720-740` |
| certificate_source name charset/length/unique; files are paths, not inline PEM | `certs/mod.rs:41-64, 647-657` |
| ACME: 1–100 lowercase domains, mailto contacts, non-empty state_dir/ToS, http01 listen 1–16 nonzero ports, distinct state_dir, SNI ⊆ domains | `certs/mod.rs:426-482, 677, 763` |
| NamedPem: exactly one of path/data | `groups.rs:624-637` |
| client group: `client_chains` XOR legacy `client_proxies`, one of them required | `groups.rs:185-203` |
| `default` only for selector | `groups.rs:206-208` |
| url-test fields only for url-test; url required; interval 1..86400; timeout 1..60000 and ≤ interval·1000; url passes probe policy | `groups.rs:209-262` |
| group type is round-robin, selector or url-test; no `health_check` key | `groups.rs:143-166`, `:232` |
| unknown referenced client group | `validate.rs:717-722` |
| direct/wireguard/xhttp-h3 (and hysteria2/tuic) only at hop 0 | `composition.rs:63-85`, `quic_client/mod.rs:35` |
| QUIC client key_exchange_groups only on a non-direct quic client at hop 0 | `client.rs:399-418` |
| chain array non-empty; ≤64 hops, ≤64 depth, ≤16384 nodes | `rules.rs:132-150`; `composition.rs:11-13` |
| rule: one of conditions/masks/mask, or a flat source; action ∈ {allow, block}; override_address must parse; legacy client_proxies XOR client_chains | `rules.rs:254-368` |
| rule expression: non-empty lists, one predicate per object, no `rule_group` predicate | `src/rules/config.rs:66-135` |
| rule_group non-empty and objects only; rule_source_group non-empty | `groups.rs:466-504`, `rule_set/mod.rs:600-614` |
| rule group names unique (shared namespace incl. built-ins and source groups); a source group is referenced via `{rule_source_group}` only | `rule_set/mod.rs:596-640` |
| key_exchange_groups non-empty, no duplicates; hybrid-only excludes vision and zero_rtt | `tls.rs:33-84` |
| ShadowTLS handshake: local if cert/key present, else remote needs address; legacy XOR client_chain | `server.rs:542-547, 607-673` |
| clash_api: exactly one of address/path; secret non-empty; CORS origins valid | `clash_api.rs:32-108` |
| singletons: global_settings (`global_limits` counts), cache_file_path | `validate.rs:149-168` |
| top-level `rule_cache_dir` and `rule_set` are refused | `groups.rs:707-711`, `:759-762` |
| DNS: native_cache_secs only for system; UDP/H3 need direct chains; bootstrap_url is an IP URL or a group | `validate.rs:1077-1185` |
| DNS `hosts`: valid hostnames, specified addresses, no duplicates | `src/dns/hosts.rs:22-64` |
| remote source download: client_chain and bootstrap_url both required; bootstrap URL literal IP, `system` or a group | `rule_set/mod.rs:237-241`; `validate.rs:504-620` |
| ntp: server host:port with nonzero port, interval_secs 60..=86400, timeout_secs 1..=30 | `types/ntp.rs:26-55` |

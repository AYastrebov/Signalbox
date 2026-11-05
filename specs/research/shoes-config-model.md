# shoes config model inventory (upstream/master @ 79cfce6a)

This describes upstream master. The pinned v0.3.6 differs in places; see [schema/README.md](../../schema/README.md).

Paths are in the shoes repo at `upstream/master`. `groups.rs` = `src/config/types/groups.rs`, `validate.rs` = `src/config/validate.rs`, `certs/mod.rs` = `src/certificates/mod.rs`, `rule_set/mod.rs` = `src/rule_set/mod.rs`.

Conventions used throughout:
- `OneOrSome<T>` accepts a scalar or a non-empty list. `NoneOrSome<T>` also accepts empty or absent.
- Many list fields have singular aliases (`rule`↔`rules`, `alpn_protocol`↔`alpn_protocols`, `client_ca_cert`, `client_fingerprint`, `server_fingerprint`, `override_rule`, `client_chain`↔`client_chains`).
- Most structs are `deny_unknown_fields`, so the form must not emit unknown keys. The server entry has an explicit whitelist at `types/server.rs:204-217`.

## 1. Top-level entry kinds

A file is a YAML **sequence** of entries (`config/mod.rs:51-77`). Entry errors are prefixed `config[i]`. There is no common `type` key. The kind comes from the keys present, checked in this order (`groups.rs:691-800`):

| Order | Discriminating key | Kind (`Config::`) | Notes |
|---|---|---|---|
| reject | `rule_cache_dir` at top level | error | must go inside `global_settings` (`groups.rs:707`) |
| 1 | `global_settings` (legacy `global_limits`) | GlobalSettings | wrapper struct allows only that one key (`groups.rs:712-729`) |
| 2 | `clash_api_address` or `clash_api_path` | ClashApi | |
| 3 | `cache_file_path` | CacheFile | |
| reject | `rule_set` | error | "replaced by rule_source_group" (`groups.rs:759`) |
| 4 | `certificate_source` | CertificateSource | |
| 5 | `pem` | NamedPem | |
| 6 | `client_group` | ClientConfigGroup | |
| 7 | `rule_source_group` | RuleSourceGroup | |
| 8 | `rule_group` | RuleConfigGroup | |
| 9 | `dns_group` | DnsConfigGroup | |
| 10 | `device_name` or `device_fd` | TunServer | |
| 11 | `address` / `addresses` / `path` / `protocol` | Server | |

### Field tables

**global_settings** (`types/global.rs`). At most one across all files (`validate.rs:162-169`).
| field | type | req | default | notes |
|---|---|---|---|---|
| max_connections, max_connections_per_ip, max_streams, max_streams_per_connection, max_udp_destinations, quic_memory_bytes | usize? | no | unlimited | `GlobalLimits`, flattened |
| quic_receive_window, quic_send_window, quic_stream_window, quic_dns_memory_bytes, quic_socket_buffer | usize | no | built-in | |
| reload_grace_secs | u64 | no | built-in | |
| rule_cache_dir | path | no | none (no persistence) | relative to the declaring file (`rule_set/mod.rs:577-586`); must be absolute after anchoring, with no `..` (`rule_set/mod.rs:564`); restart required to change |
| default_dns | DnsConfig | no | – | inherited by servers and TUN entries without `dns` (`validate.rs:314-322`) |
| ntp | NtpConfig | no | – | |

**clash_api** (`types/clash_api.rs:31-75`)
| field | type | req | default | notes |
|---|---|---|---|---|
| clash_api_address | addr-with-port-range, one or more | exactly one of address/path | | |
| clash_api_path | unix path | exactly one of address/path | | |
| secret | string | **yes** | | must be non-empty |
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
| pem | name | yes | unique (`validate.rs:216-221`, `certs/mod.rs:642`) |
| path | string | exactly one of path/data | |
| data | string | exactly one of path/data | |
Paths are read into data before validation (`validate.rs:211-213`). PEM paths resolve against the **CWD**, not the config file (docs: rules.md "Local Rule Sources").

**client_group**: see §4. **rule_group / rule_source_group**: see §5.

**dns_group** (`types/dns.rs:191-200`): `dns_group` name (unique, `validate.rs:223-230`), `fake_ip?`, `dns_servers` (alias `dns_server`), NoneOrSome<DnsServerSpec>. Each spec is a URL string or an object with `client_chain(s)`, `server_name`, `bootstrap_url`, `ip_strategy`, `timeout_secs`, `connect_timeout_secs`, `attempts`, and `native_cache_secs` (system only). Rules: system DNS takes no chains, UDP/H3 DNS needs a direct-only chain, and `bootstrap_url` must be an IP-only URL or a dns_group name (`validate.rs:1060-1150`).

**TUN** (`types/tun.rs:183-220`): `device_name` | `device_fd`, `address(es)`, `mtu` (default 1500/4064 iOS/9000 Android), `auto_route`, `auto_redirect`, `auto_dns?`, `route_address`, `route_exclude_address`, `bootstrap_dns`, `linux{table,rule_priority,capture_mark,bypass_mark,mark_mask}`, `dns_hijack?`, `name?`, `sniff`, `segmentation_offload?`, `resource_limits{…}`, `packet_information?`, plus `rules` and `dns` like a server. Out of scope for phase-1 forms.

## 2. Server entry (`types/server.rs:159-350`)

Allowed keys: `name, address, addresses, path, protocol, transport, tcp_settings, quic_settings, rules|rule, dns, sniff` (`server.rs:204-217`).

| field | type | req | default | constraints |
|---|---|---|---|---|
| address / addresses | `"ip:port"`, `"ip:p1-p2"`, `"[::]:port"`, or a list of these | one of address/addresses/path | – | the two keys are aliases of one `BindLocation::Address`. If both are given, `address` wins (`server.rs:251`) |
| path | unix socket path | ″ | – | TCP transport only (`validate.rs:1332-1338`) |
| protocol | ServerProxyConfig, tagged by `type` | **yes** | – | |
| name | string | no | – | stable dashboard/controller identity |
| sniff | bool | no | false | TLS SNI and HTTP/1 Host hostname sniffing. Nested `override_rules` inherit it |
| transport | `tcp`\|`quic`\|`udp` | no | tcp (udp for wireguard) | `udp` listener is rejected unless the protocol is wireguard (`validate.rs:1270-1275`) |
| tcp_settings | `{no_delay: bool=true}` | no | – | only with transport tcp (`validate.rs:1298-1303`) |
| quic_settings | ServerQuicConfig | **required iff transport quic** | – | `validate.rs:1316-1330` |
| rules | rule-group name string, list of RuleConfig/names, or null | no | `allow-all-direct` equivalent (`direct_allow_rule`) | wireguard requires explicit non-empty rules |
| dns | DnsConfig (`{servers, fake_ip}`) or a dns_group name | no | global `default_dns` | |

**ServerQuicConfig** (`types/transport.rs:70-93`): `certificate_source?` | `cert`+`key`, `alpn_protocols`, `client_ca_certs`, `client_fingerprints`, `num_endpoints` (0 = threads), `key_exchange_groups`.

**Server protocol `type` values** (`server.rs:730-900`). Aliases are in parentheses.
- `http {username?, password?}`
- `socks` (socks5) `{username?, password?, udp_enabled=true}`
- `mixed` (http+socks) `{username?, password?, udp_enabled=true}`
- `shadowsocks` (ss) `{cipher, password, udp_enabled=true}`
- `snell {cipher, password, udp_enabled=true}`
- `vless {user_id, decryption?, vision=false, encryption_limits?, udp_enabled=true, fallback?: host:port}`
- `trojan {password, shadowsocks?}`
- `vmess {cipher, user_id, udp_enabled=true}`
- `anytls {users: [{name?, password}], padding_scheme?, udp_enabled=true, fallback?}`
- `naiveproxy` (naive) `{users: [{name?, username, password}], padding=true, fallback?: URL|abs path, udp_enabled=true}`
- `hysteria2 {password, udp_enabled=true}`
- `tuicv5` (tuic) `{uuid, password, zero_rtt_handshake=false}`
- `websocket` (ws) `{targets: [WebsocketServerConfig]}` where each target has `matching_path?`, `matching_headers?`, `max_early_data`, `early_data_header_name?`, `ping_type`, `protocol`, `override_rules`
- `portforward` (forward) `{targets: [host:port]}`
- `xhttp` (splithttp), `wireguard`, `sudoku_mask`: separate files
- **`tls`** (TLS-by-SNI maps):
  - `tls_targets` (aliases `sni_targets`, `targets`): `{ "<sni>": TlsServerConfig }`
  - `default_tls_target` (alias `default_target`): TlsServerConfig, used as the fallback when no SNI matches
  - `reality_targets: { "<sni>": RealityServerConfig }`
  - `shadowtls_targets: { "<sni>": ShadowTlsServerConfig }`
  - `tls_buffer_size?`

**TlsServerConfig** (`server.rs:409-461`): `certificate_source?`, `cert`, `key`, `key_exchange_groups?`, `alpn_protocols`, `client_ca_certs`, `client_fingerprints`, `vision` (requires inner vless), `protocol` (inner server protocol), `override_rules` (rules replacing the server's rules for this target).

**RealityServerConfig** (`server.rs:355-404`): `private_key`, `short_ids` (alias `short_id`, has a default), `dest` host:port, `max_time_diff?`, `min/max_client_version?` [u8;3], `cipher_suites`, `vision`, `protocol`, `dest_client_chain` (hops), `override_rules`.

**ShadowTlsServerConfig** (`server.rs:465-475`): `password`, `handshake`, `protocol`, `override_rules`. `handshake` is local `{cert, key, alpn_protocols, client_ca_certs, client_fingerprints}` if `cert` or `key` is present, otherwise remote `{address, client_chain}` (default chain = direct) (`server.rs:620-670`).

Fallback in its several forms: `default_tls_target`; vless/anytls `fallback` (host:port); naive `fallback` (URL or absolute dir); REALITY `dest`.

## 3. Clients and chains

**Client entry** (`types/client.rs:304-372`), deny_unknown_fields:
| field | type | req | default | notes |
|---|---|---|---|---|
| protocol | ClientProxyConfig | **yes** | – | |
| address | host:port | no | unspecified (`direct` needs none) | |
| name | string | no | – | identity of an inline member in the controller |
| transport | tcp\|quic\|udp | no | udp for wireguard, quic for native-QUIC protocols (hy2/tuic), else tcp | |
| bind_interface | string | no | – | Linux/Android/Fuchsia |
| tcp_settings | `{no_delay}` | no | | |
| quic_settings | ClientQuicConfig `{verify=true, server_fingerprints, sni_hostname (null suppresses), alpn_protocols, cert?, key?, key_exchange_groups?}` | no | | |

Client protocol `type`s (`client.rs:426-600`): `direct`, `http`, `socks`(socks5), `shadowsocks`(ss), `snell`, `vless`, `trojan`, `reality`, `shadowtls`, `tls` (`{verify=true, server_fingerprints, sni_hostname, alpn_protocols, tls_buffer_size?, cert?, key?, vision, key_exchange_groups?, protocol}`, `client.rs:644-680`), `vmess`, `websocket`(ws), `xhttp`(splithttp), `portforward`(noop), `anytls`, `naiveproxy`(naive), `hysteria2`(hy2), `tuic`(tuicv5), `wireguard`, `sudoku_mask`. Protocols nest through an inner `protocol`.

**Chain syntax** (`types/rules.rs`):
- `ClientChain` (`rules.rs:~70-200`) can be written as:
  - a string, meaning a single hop that references a group;
  - an array of hops, meaning **sequential** hops (an empty array is an error);
  - `{chain: [hops]}`;
  - an inline client mapping, meaning a single hop.
- `ClientChainHop` (`rules.rs:~430-520`) can be written as:
  - a string (group reference);
  - an inline client;
  - `{pool: [refs or inline clients]}`, a round-robin pool at that hop.
- `client_chain` and `client_chains` are exact aliases. **The value's shape decides the meaning.** In a rule, a list of chain-shaped items (`[{chain:[a]},{chain:[b]}]`, or nested lists) means alternatives chosen by round-robin. A bare `[a, b]` means one sequential path.
- Group member (`groups.rs:30-123`): a single client/ref, or `{name?, chain: [...]}`. An unnamed single-hop wrapper collapses to the referenced identity.
- References: a string always means a `client_group` name. `direct` is a built-in group (`validate.rs:112-120`).
- `client_chain` appears in rules, client groups, DNS server specs, `download` of remote sources, the ShadowTLS remote handshake, REALITY `dest_client_chain`, and WireGuard `peer_client_chain`.
- Position limits: direct, WireGuard and XHTTP-H3 clients are allowed only at hop 0 (`composition.rs:63-85`). QUIC `key_exchange_groups` need a non-direct client at hop 0 with transport quic (`client.rs:401-416`).
- Size limits: ≤16,384 nodes, ≤64 nested choices, ≤64 hops (`composition.rs:11-13`).
- Legacy `client_proxy/client_proxies` fields are deprecated. In rules they become a pool. Combining them with `client_chain(s)` is an error (`rules.rs` convert_legacy_proxies; `groups.rs:186-188`; `server.rs:541-546`).

## 4. Groups (`groups.rs:15-263`)

| field | type | req | default | constraint |
|---|---|---|---|---|
| client_group | name | yes | | unique across all files (`validate.rs:177-190`). `direct` is pre-registered, so it cannot be redefined |
| type | `round-robin`\|`selector`\|`url-test` | no | round-robin | other values error (`groups.rs:232`). `fallback` was removed |
| client_chains (alias client_chain) | OneOrSome<member> | yes | | mutually exclusive with legacy client_proxies (`groups.rs:186`) |
| default | member label | no | | **selector only** (`groups.rs:206-208`) |
| url | http(s) URL | **url-test: required** | | must pass the probe destination policy: no loopback, link-local, 198.18/15, unspecified, multicast or credentials (`groups.rs:254-262`, tests 393-420) |
| interval | u64 s | url-test | 300 | 1..=86400 |
| timeout | u64 ms | url-test | 5000 | 1..=60000 and ≤ interval·1000 (`groups.rs:244-253`) |
| tolerance | u16 ms | url-test | 50 | |
| lazy | bool | url-test | true | |
url/interval/timeout/tolerance/lazy on a non-url-test group is an error (`groups.rs:209-217`). Selector and url-test members must be distinct. Selector members that are inline, pool or multi-hop need an explicit `name` (docs groups.md). Round-robin allows duplicates, which act as extra weight. Unknown group references are an error (`validate.rs:711-716`). Cycles are rejected by the topological sort (`validate.rs:800-860`).

## 5. Rules (`types/rules.rs:216-330`)

Rule object (deny_unknown_fields):
| field | type | req | default | notes |
|---|---|---|---|---|
| masks (alias mask) | Mask or [Mask] | **yes**, unless a flat source is used | | |
| no_resolve | bool | no | false | |
| action | `allow`\|`block` | no | allow | anything else is an error |
| override_address | `host[:port]` | no | | allow only |
| client_chain(s) | ClientChain or list of chains | no | direct | allow only. Ignored for block |
| path / url + format, behavior, code, attributes, download, update_interval | flat source | alt to masks | | **cannot be combined with masks** (`rules.rs:~262`) |

Mask forms:
- a legacy string: CIDR, `ip:port`, or a hostname (the hostname covers its apex and descendants). `*.x` and `.x` are rejected.
- a typed predicate with exactly one operator out of `all`, `any`, `not`, or a leaf. Leaves: `domain`, `domain_suffix`, `subdomains`, `domain_pattern`, `domain_keyword`, `domain_regex`, `ip_cidr`, `destination_port`, `destination_port_range "a:b"`, `any_destination: true`.
- a source object `{path|url, …}`.
- `{rule_source_group: name}`.

A list of masks is an OR. A plain string is never a group name or a path.

`rules:` on a server, a policy group, or `override_rules` accepts a **string** or a list of mixed rule objects and **rule_group name strings**. Built-in names: `allow-all-direct`, `block-all` (`validate.rs:122-139`, `rule_set/mod.rs:599`).

- **rule_group** (`groups.rs:458-504`): `{rule_group, rules|rule}`. Must be non-empty. String items are rejected ("moved to rule_source_group"). Policy groups cannot reference other policy groups (docs).
- **rule_source_group** (`groups.rs:506-557`): `{rule_source_group, rules|rule}`. Items are path strings, source objects, or predicates (including nested `rule_source_group` refs). Must be non-empty. Depth and cycles are checked (`rule_set/mod.rs:628`).
- One namespace is shared by policy groups, source groups and built-ins (`rule_set/mod.rs:600-626`). A cross-kind reference is an error (`rule_set/mod.rs:630-640`).
- **Remote sources** (docs remote-sources.md):
  - `url` (https, or explicit http)
  - `update_interval` (default `24h`; range 1s..365d; units s/m/h/d)
  - `format?`, `behavior?`, `code?`, `attributes?`
  - `path?` (requires `rule_cache_dir` and must be a direct child of it; generated if omitted)
  - `download: {client_chain, bootstrap_url}`, **both required**. `bootstrap_url` is `system`, a literal-IP udp/tcp/tls/https URL, or a dns_group. A cold-start bootstrap may use only `direct` or inline TCP chains/pools (`validate.rs:498-610`).
  - Format values: `srs`, `mrs`, `singbox_json`, yaml/txt (need `behavior`), `mihomo_yaml`, `mihomo_text` (behavior `domain|ipcidr|classical`), `geosite_dat`, `geoip_dat` (need `code`). `attributes` is geosite only.
  - Local source paths resolve **relative to the declaring config file** (`rule_set/mod.rs:571-594`).

## 6. Security

- **Server TLS identity** (TLS target or server quic_settings): either `certificate_source: <name>` or both `cert` and `key`.
  - Combining them is an error (`certs/mod.rs:722-726`).
  - Giving only one of cert/key is an error (`certs/mod.rs:736-739`).
  - An unknown source is an error (`certs/mod.rs:731`).
  - `cert`/`key` values are resolved in this order (`certs/mod.rs:712-719`): a named PEM first, then a file path if the value looks like one, otherwise inline PEM text.
- **File source**: `{certificate_source, type: files, cert, key}`. Hot-reloaded. Expired or misordered chains are rejected.
- **ACME** (`certs/mod.rs:67-87, 426-480`):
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
  - Rejected on ShadowTLS (`client.rs:224-238`). Not applicable to REALITY.

## 7. Naming and references

Unique names (each a separate namespace):
- client_group: `validate.rs:177-190`. `direct` is reserved.
- rule_group + rule_source_group: one shared namespace that includes `allow-all-direct` and `block-all` (`rule_set/mod.rs:600-626`; `validate.rs:191-201`).
- pem: `validate.rs:216-221`.
- dns_group: `validate.rs:223-230`.
- certificate_source: `certs/mod.rs:647-657`.
- WireGuard server identity: `validate.rs:256-266`.
- Singletons: one global_settings (`validate.rs:162-169`), one cache_file_path (`validate.rs:149-160`).
- Server `name` and client `name` have no uniqueness check in config validation that I found. They are controller labels; selector member labels do not create a routing namespace.

What references what:
| from | to |
|---|---|
| rule `client_chain` / group members / pool / DNS spec / download / ShadowTLS remote / REALITY `dest_client_chain` | client_group by string |
| server/TUN `rules`, `override_rules` | rule_group by string |
| `masks: {rule_source_group}`; source groups | rule_source_group |
| any `cert` / `key` / `client_ca_certs` | pem by name (or a path, or inline text) |
| TLS target / quic_settings `certificate_source` | certificate_source |
| server/TUN `dns`, `global_settings.default_dns`, `bootstrap_url`, `download.bootstrap_url` | dns_group |

**Cross-file references: yes, any entry may reference names defined in another file.**
- `load_config_files` parses each file and does `all_configs.append(&mut configs)` into one flat `Vec<Config>` (`src/config/mod.rs:89-128`, append at line 125).
- `create_server_configs_with_memory` then builds single global maps over that whole list:
  - client groups, rule groups, pems, dns groups: `validate.rs:107-233`
  - certificate sources: `validate.rs:94` → `certs/mod.rs:630-740`
  - rule group namespace: `validate.rs:102` → `rule_set/mod.rs:596-640`
- None of these maps record which file an entry came from, so references are file-agnostic. Duplicate names in different files are errors.
- The docs say the same: "Multiple files are loaded together, so named groups can be referenced across files" (`docs/.../start/configuration-model.md`).
- Entry order across files doesn't matter for client groups, which are resolved topologically (`validate.rs:693-755`).
- One per-file aspect: relative **rule source** paths and `rule_cache_dir` resolve against their own file's directory (`rule_set/mod.rs:571-594`, called per file at `config/mod.rs:124`). PEM paths resolve against the CWD.

## 8. Validation a form must enforce up front

| rule | cite |
|---|---|
| Server needs address/addresses/path unless wireguard. Wireguard: at most one of these keys, and a single literal UDP socket addr | `server.rs:244-273` |
| Unknown server keys are rejected (whitelist) | `server.rs:204-229` |
| `path` only with transport tcp | `validate.rs:1332-1338` |
| transport udp is rejected for non-wireguard listeners | `validate.rs:1270-1275` |
| tcp_settings only with tcp | `validate.rs:1298-1303` |
| quic_settings required with quic and forbidden otherwise | `validate.rs:1316-1330` |
| QUIC XHTTP ALPN must be `h3` | `validate.rs:1265-1268` |
| WireGuard server: UDP, no tcp/quic settings, non-empty explicit rules | `validate.rs:1188-1218` |
| TLS/QUIC identity: certificate_source XOR (cert AND key) | `certs/mod.rs:720-740` |
| certificate_source name charset/length/unique; files are paths, not inline PEM | `certs/mod.rs:41-64, 647-657` |
| ACME: 1–100 lowercase domains, mailto contacts, non-empty state_dir/ToS, http01 listen 1–16 nonzero ports, distinct state_dir, SNI ⊆ domains | `certs/mod.rs:426-480, 677, 763` |
| NamedPem: exactly one of path/data | `groups.rs:624-637` |
| client group: client_chains XOR legacy client_proxies; one is required | `groups.rs:185-204` |
| `default` only for selector | `groups.rs:206-208` |
| url-test fields only for url-test; url required; interval 1..86400; timeout 1..60000 and ≤ interval·1000; url passes probe policy | `groups.rs:209-262` |
| unknown referenced client group | `validate.rs:711-716` |
| direct/wireguard/xhttp-h3 only at hop 0 | `composition.rs:63-85` |
| QUIC client key_exchange_groups only on a non-direct quic client at hop 0 | `client.rs:401-416` |
| chain array non-empty; ≤64 hops, ≤64 depth, ≤16384 nodes | `rules.rs` visit_seq; `composition.rs:11-13` |
| rule: action ∈ {allow, block}; override_address must parse; flat source XOR masks; legacy client_proxies XOR client_chains | `rules.rs:~255-330` |
| rule_group non-empty and only objects (no strings); rule_source_group non-empty | `groups.rs:478-493, 529-531`; `rule_set/mod.rs:604-613` |
| rule group names unique (shared namespace incl. built-ins); no cross-kind reference | `rule_set/mod.rs:600-640` |
| key_exchange_groups non-empty, no duplicates; hybrid-only excludes vision and zero_rtt | `tls.rs:33-84` |
| ShadowTLS handshake: local if cert/key present, else remote needs address; legacy XOR client_chain | `server.rs:541-546, 620-670` |
| clash_api: exactly one of address/path; secret non-empty; CORS origins valid | `clash_api.rs:51-75` |
| singletons: global_settings, cache_file_path | `validate.rs:149-169` |
| DNS: native_cache_secs only for system; UDP/H3 need direct chains; bootstrap_url is an IP URL or a group | `validate.rs:1060-1150` |
| remote source download: client_chain and bootstrap_url both required; bootstrap URL literal IP or `system` | docs remote-sources.md; `validate.rs:498-525, 575-600` |

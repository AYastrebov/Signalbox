# shoes protocol inventory (upstream/master 79cfce6a)

Sources: `docs/src/content/docs/protocols/*.md`, `src/config/types/{server,client,tls,transport,vless,xhttp,shadowsocks,wireguard,quic_client,common}.rs`, `src/sudoku_mask/mod.rs`, `src/cli.rs`, `src/shadowsocks/shadowsocks_cipher.rs`, `src/vmess/vmess_handler.rs`.

## 0. Shared shapes (read first)

### Enum tagging
- `ServerProxyConfig` and `ClientProxyConfig` are both `#[serde(tag = "type", rename_all = "lowercase")]`, so every protocol is `protocol: { type: <name>, ...fields }`.
- Variant names are lowercased **without separators**: `PortForward` -> `portforward`, `TuicV5` -> `tuicv5`, `ShadowTls` -> `shadowtls`, `SudokuMask` -> explicit `sudoku_mask`.

### Server listener record (`ServerConfig`, hand-written deserializer with an explicit whitelist)
| field | type | req | default | notes |
|---|---|---|---|---|
| name | string | opt | – | display name |
| address / addresses | `host:port`, port ranges `a:1000-1010,2000`, or a list | one of address/addresses/path is required (except WireGuard) | – | WireGuard: one literal `ip:port` only (no hostname or range) |
| path | absolute path | alt | – | Unix socket |
| protocol | ServerProxyConfig | **req** | – | |
| transport | `tcp`\|`quic`\|`udp` | opt | `tcp` (WireGuard: `udp`) | `quic` for hy2/tuic/XHTTP-H3 |
| tcp_settings | `{ no_delay: bool=true }` | opt | – | deny_unknown_fields |
| quic_settings | ServerQuicConfig (below) | opt | – | needed for QUIC listeners |
| rules / rule | rule list | opt | allow-all direct (WireGuard: **required**, nonempty) | |
| dns | DnsConfig | opt | – | |
| sniff | bool | opt | false | |
Unknown top-level keys are rejected.

### Client hop record (`ClientConfig`, deny_unknown_fields)
| field | type | req | default | notes |
|---|---|---|---|---|
| name | string | opt | – | |
| bind_interface | string | opt | – | |
| address | `host:port` | opt | unspecified (fine for `direct`) | required in practice for every proxy |
| protocol | ClientProxyConfig | **req** | – | |
| transport | tcp/quic/udp | opt | wireguard -> `udp`, hysteria2/tuic -> `quic`, else `tcp` | |
| tcp_settings | `{no_delay}` | opt | – | |
| quic_settings | ClientQuicConfig | opt | – | |

### ServerQuicConfig (`quic_settings` on server; no deny_unknown_fields)
cert (string, default ""), key (string, default ""), certificate_source (string?, alternative to cert/key), alpn_protocols / alpn_protocol (string or list), client_ca_certs / client_ca_cert, client_fingerprints / client_fingerprint, key_exchange_groups (list, see TLS), num_endpoints (usize, default 0).

### ClientQuicConfig (`quic_settings` on client)
verify (bool, true), server_fingerprints / server_fingerprint, sni_hostname (string or null), alpn_protocols, key, cert (mTLS), key_exchange_groups (only valid at chain hop 0, non-direct, `transport: quic`).

### TlsKeyExchangeGroups
A nonempty list without duplicates, drawn from `X25519MLKEM768`, `SecP256r1MLKEM768`, `X25519`, `SecP256r1`, `SecP384r1` (case-sensitive). A hybrid-only list cannot be combined with `vision: true` or with `zero_rtt_handshake`.

### Shadowsocks cipher/password (`cipher`, `password`), reused by ss, snell, trojan.shadowsocks
- Legacy: `aes-128-gcm`, `aes-256-gcm`, `chacha20-ietf-poly1305` (alias `chacha20-poly1305`). Password is free text.
- SS2022: the `2022-blake3-` prefix plus one of the above. Password = base64 key of exactly 16 bytes (aes-128) or 32 bytes (aes-256, chacha20).
- Client-only EIH: `password: "k1:k2:userkey"` (AES-GCM 2022 only). Servers reject identity chains.

### H2MuxConfig (client `h2mux:` on vless, vmess, trojan; deny_unknown_fields)
max_connections u32 (default 4), min_streams u32 (4), max_streams u32 (0 = unlimited), padding bool (false). Servers auto-detect h2mux, so there is no server field.

### Rule overrides
`override_rules` / `override_rule` exists on TLS, Reality, ShadowTLS and WebSocket server targets (optional rule list).

---

## 1. Direct
1. `type: direct`. Client only.
2. Client: no fields.
3. Not a wrapper. TCP and UDP (native).
4. No credentials.
5. Client: `{ protocol: { type: direct } }` (docs).
6. Share link: none (general knowledge, not from shoes source).

## 2. Port forward
1. Server `type: portforward` (alias `forward`). Client `type: portforward` (alias `noop`). Both.
2. Server: `targets` / `target`: NetLocation or list, **required**. Client: no fields. The client passes the raw stream through as a chain no-op.
3. Not a wrapper. Typically sits innermost; can sit inside TLS/WS. TCP.
4. No credentials.
5. Server (adapted):
```yaml
- address: 0.0.0.0:8443
  protocol: { type: portforward, targets: ["10.0.0.5:443"] }
```
Client: `protocol: { type: portforward }`.
6. Share link: none.

## 3. HTTP
1. `type: http`. Both server and client.
2. Server:
| field | type | req | default | meaning |
|---|---|---|---|---|
| username | string | opt | – | Basic auth (set both or neither) |
| password | string | opt | – | |
Client:
| field | type | req | default | meaning |
|---|---|---|---|---|
| username, password | string | opt | – | |
| http_version | `h1`\|`h2` | opt | `h1` | h2 needs `alpn_protocols:[h2]` on the enclosing TLS |
| resolve_hostname | bool | opt | false | resolve locally before CONNECT |
3. Not a wrapper. Wrap in TLS for HTTPS proxying (`alpn_protocols: [h2, http/1.1]`). TCP CONNECT only, no UDP. The server also handles H2 prior-knowledge CONNECT.
4. Credentials: arbitrary strings, no generator.
5. Server (adapted): `- address: 0.0.0.0:8080` with `protocol: {type: http, username: u, password: p}`. Client: `address: proxy:8080` with `protocol: {type: http, username: u, password: p}`.
6. Share link: `http://user:pass@host:port` and `https://...` exist informally (no formal standard). Fields map to username, password, address, and TLS. (General knowledge, not from shoes source.)

## 4. SOCKS5
1. `type: socks` (alias `socks5`). Both.
2. Server: username?, password?, udp_enabled (bool, default **true**: UDP ASSOCIATE and UoT). Client: username?, password? only. There is no `udp_enabled` on the client because the outbound implements CONNECT only.
3. Not a wrapper. TCP. The server supports UDP; the client does not, so it cannot be the final UDP hop.
4. No generator.
5. Server: `{type: socks, username: u, password: p}` at `address: 0.0.0.0:1080`. Client: `address: host:1080` with `protocol: {type: socks}`.
6. Share link: `socks://` / `socks5://user:pass@host:port`. v2rayN uses `socks://base64(user:pass)@host:port#name`. (General knowledge.)

## 5. Mixed (HTTP + SOCKS5)
1. `type: mixed` (aliases `http+socks`, `socks+http`). **Server only.**
2. Server: username?, password?, udp_enabled (default true).
3. Not a wrapper. TCP plus SOCKS5 UDP.
4. –
5. `- address: 127.0.0.1:7890` with `protocol: {type: mixed}`.
6. Share link: none (this is a local inbound).

## 6. Shadowsocks
1. `type: shadowsocks` (alias `ss`). Both.
2. Server (deny_unknown_fields):
| field | type | req | default | constraints |
|---|---|---|---|---|
| cipher | string | **req** | – | 6 values, see §0 |
| password | string | **req** | – | SS2022: base64 16/32-byte key; no `:` chains |
| udp_enabled | bool | opt | true | **not in the docs sketch** |
Client: same three fields; password may be an EIH chain (`a:b:user`). Client `udp_enabled` (default true) uses SagerNet UDP-over-TCP, not native SS UDP.
3. Not a wrapper. Can be wrapped by TLS, WS, ShadowTLS or a sudoku mask. TCP; UDP as UoT.
4. `shoes generate-shadowsocks-2022-password <cipher>` (2022 ciphers only).
5. Server (adapted): `{type: shadowsocks, cipher: 2022-blake3-aes-256-gcm, password: "<base64-32B>"}`. Client: the same fields plus `address`.
6. Share link: `ss://base64url(method:password)@host:port#name` (SIP002). For 2022 ciphers, `method:password` is often percent-encoded instead of base64. Maps to cipher, password and address. (General knowledge.)

## 7. Snell (v3)
1. `type: snell`. Both.
2. Server: cipher (req; the docs list aes-128-gcm, aes-256-gcm, chacha20-ietf-poly1305), password (req), udp_enabled (default true). Client: cipher, password, udp_enabled (default true; **not in the docs**). Parsed through `ShadowsocksConfig::from_fields`, so `2022-blake3-*` names technically parse too. Treat them as unsupported in forms.
3. Not a wrapper. TCP plus UDP.
4. No generator.
5. Server: `{type: snell, cipher: aes-256-gcm, password: secret}`. Client: the same plus `address`.
6. Share link: **no standard URI**. Surge uses a conf line (`snell, host, port, psk=…, version=3`). (General knowledge.)

## 8. VLESS
1. `type: vless`. Both.
2. Server:
| field | type | req | default | constraints / meaning |
|---|---|---|---|---|
| user_id | string (UUID) | **req** | – | |
| decryption | string | opt | "" (`none` = off) | native VLESS encryption, from the generator |
| encryption | – | **rejected** on server | | |
| vision | bool | opt | false | protocol-level (native) Vision; **requires decryption** (otherwise a migration error) |
| encryption_limits | `{max_sessions:4096, max_replays:262144, max_replays_per_session:65536}` | opt | – | all >0, deny_unknown_fields |
| udp_enabled | bool | opt | true | XUDP |
| fallback | `host:port` | opt | – | proxy failed auth here; incompatible with decryption |
Client:
| field | type | req | default | meaning |
|---|---|---|---|---|
| user_id | UUID | **req** | | |
| encryption | string | opt | "" | from the generator; `decryption` is rejected on clients |
| vision | bool | opt | false | native Vision (needs encryption); incompatible with h2mux |
| udp_enabled | bool | opt | true | |
| h2mux | H2MuxConfig | opt | – | |
3. Not a wrapper (an inner protocol). Wrapped by TLS, Reality, ShadowTLS, WS, XHTTP or a sudoku mask. Vision on the outer TLS/Reality requires VLESS as the immediate inner protocol. TCP plus UDP (XUDP).
4. `shoes generate-vless-user-id` (UUIDv4) and `shoes generate-vless-encryption [--auth x25519|mlkem768 ...] [--mode native|xorpub|random] [--rtt] [--lifetime]`.
5. Server (docs vision page):
```yaml
protocol:
  type: tls
  tls_targets:
    "example.com":
      cert: cert.pem
      key: key.pem
      vision: true
      alpn_protocols: ["http/1.1"]
      protocol: { type: vless, user_id: "uuid" }
```
Client (adapted): `address: example.com:443` with `protocol: {type: tls, sni_hostname: example.com, vision: true, protocol: {type: vless, user_id: uuid}}`.
6. Share link: `vless://uuid@host:port?encryption=none&security=tls|reality&type=tcp|ws|xhttp&sni=&alpn=&fp=&pbk=&sid=&flow=xtls-rprx-vision&path=&host=&mode=#name`. Mapping: user_id -> userinfo; outer tls.sni_hostname -> sni; reality.public_key -> pbk; reality.short_id -> sid; vision -> flow; ws.matching_path or xhttp.path -> path; the `encryption` param carries the native encryption string. (General knowledge.)

## 9. VMess
1. `type: vmess`. Both.
2. Server: cipher (req; `any`/"" , `aes-128-gcm`, `chacha20-poly1305` (alias chacha20-ietf-poly1305), `none`), user_id (UUID, req), udp_enabled (true), force_aead (deprecated; only `true` accepted). Client: cipher, user_id, udp_enabled (true), h2mux?, `aead`/`force_aead` (deprecated, only `true`).
3. Inner protocol. Wrapped by TLS, WS, XHTTP, ShadowTLS or a mask. TCP plus XUDP.
4. `shoes generate-vless-user-id` (also works for VMess).
5. Server: `{type: vmess, cipher: aes-128-gcm, user_id: <uuid>}`. Client: the same plus `address`. Example `wss_vmess.yaml` uses WS in TLS.
6. Share link: `vmess://base64(JSON{v:2,ps,add,port,id,aid:0,scy:cipher,net:tcp|ws,type,host,path,tls,sni,alpn})`. Maps user_id -> id and cipher -> scy. (General knowledge.)

## 10. Trojan
1. `type: trojan`. Both.
2. Server: password (req), shadowsocks? `{cipher, password}` (optional SS-AEAD layer, shoes extension). Client: password, shadowsocks?, h2mux?.
3. Inner protocol. Normally inside TLS, Reality or WS. TCP. **Trojan outbound UDP is not implemented** (wireguard docs). The server has no udp_enabled field.
4. No generator.
5. Server (adapted): TLS target `protocol: {type: trojan, password: secret}`. Client: `{type: tls, sni_hostname: example.com, protocol: {type: trojan, password: secret}}`.
6. Share link: `trojan://password@host:port?sni=&type=ws&path=&host=&alpn=#name`. The `shadowsocks` sub-layer has no link mapping (trojan-go `ss://` plugin style only). (General knowledge.)

## 11. AnyTLS
1. `type: anytls`. Both.
2. Server:
| field | type | req | default | meaning |
|---|---|---|---|---|
| users / user | list (or single) of `{name?: string, password: string}` (deny_unknown_fields) | **req** | – | |
| padding_scheme / padding | list of strings (`"stop=8"`, `"0=30-30"`) | opt | built-in default | serde has no `default`, but `Option` permits omission |
| udp_enabled | bool | opt | true | UoT |
| fallback | host:port | opt | – | |
Client: password (req), udp_enabled (true), padding_scheme?, idle_session_check_interval_secs (u32, 30; values ≤5 mean 30), idle_session_timeout_secs (u32, 30), min_idle_session (usize, 0), disable_reuse (bool, false).
3. Inner protocol; should sit inside TLS or Reality. TCP plus UoT.
4. No generator.
5. Server (adapted): TLS target `protocol: {type: anytls, users: [{name: a, password: p}]}`. Client: `{type: tls, sni_hostname: h, protocol: {type: anytls, password: p}}`.
6. Share link: `anytls://password@host:port?sni=&insecure=0#name` (used by sing-box/mihomo GUIs; loosely standardized). (General knowledge.)

## 12. NaiveProxy
1. `type: naiveproxy` (alias `naive`). Both.
2. Server: users / user (req, list of `{name?, username, password}`), padding (bool, true), fallback (absolute path string, opt; URLs rejected), udp_enabled (true, UoT). Client: username (req), password (req), padding (true).
3. Inner protocol; must sit inside TLS with `alpn_protocols: ["h2"]` (an immediate-child constraint). TCP plus UoT.
4. No generator.
5. Server (adapted): TLS target with `alpn_protocols: [h2]` and `protocol: {type: naiveproxy, users: [{username: u, password: p}]}`. Client: `{type: tls, alpn_protocols: [h2], protocol: {type: naiveproxy, username: u, password: p}}`.
6. Share link: `naive+https://user:pass@host:port#name` (NekoBox convention). (General knowledge.)

## 13. Hysteria2
1. Server `type: hysteria2`. Client `type: hysteria2` (alias `hy2`). Both.
2. Server: password (req), udp_enabled (true). **No obfs field on the server** (Salamander is client-only per docs and types). The listener needs `transport: quic` plus `quic_settings.cert/key`.
Client (deny_unknown_fields):
| field | type | req | default | constraints |
|---|---|---|---|---|
| password | string | **req** | | must be a valid HTTP header value |
| obfs | `{type: salamander, password: string}` | opt | – | password ≥4 bytes |
| hopping | `{ports: "443,20000-30000", interval_secs? \| (min_interval_secs + max_interval_secs)}` | opt | interval 30 | ≥5 s; ports nonzero inclusive ranges |
| udp_enabled | bool | opt | true | |
`up_mbps`, `down_mbps` and 0-RTT are rejected (unknown fields). TLS settings go in client `quic_settings` (sni_hostname, verify, fingerprints).
3. Not a wrapper. It must be **outermost at hop 0** and cannot sit inside TLS, WS or a mask. QUIC/UDP. Relays TCP and UDP.
4. No generator.
5. Server (adapted):
```yaml
- address: 0.0.0.0:443
  transport: quic
  quic_settings: { cert: cert.pem, key: key.pem, alpn_protocols: [h3] }
  protocol: { type: hysteria2, password: secret }
```
Client (docs):
```yaml
address: proxy.example.com:443
quic_settings: { sni_hostname: proxy.example.com, verify: true }
protocol: { type: hysteria2, password: your-password, udp_enabled: true }
```
6. Share link: `hysteria2://password@host:port/?sni=&insecure=0&obfs=salamander&obfs-password=&mport=20000-30000#name` (`hy2://` alias). (General knowledge.)

## 14. TUIC v5
1. Server `type: tuicv5` (alias `tuic`). Client `type: tuic` (alias `tuicv5`). Both. `tuic` works on both sides.
2. Server: uuid (req), password (req), zero_rtt_handshake (bool, false; incompatible with hybrid-only key_exchange_groups). Needs `transport: quic` plus `quic_settings`.
Client (deny_unknown_fields): uuid (req, 32 or 36-char hex UUID), password (req), udp_relay_mode (`native`\|`quic`, default native), heartbeat_interval_secs (1..=30, default 10), udp_enabled (true). Client 0-RTT is not supported.
3. Not a wrapper. Outermost at hop 0. QUIC. TCP plus UDP.
4. UUID via `shoes generate-vless-user-id`.
5. Server: same as hy2 but `protocol: {type: tuic, uuid: <uuid>, password: p}`. Client: `address: h:443`, `quic_settings: {sni_hostname: h}`, `protocol: {type: tuic, uuid: …, password: …}`.
6. Share link: `tuic://uuid:password@host:port?sni=&alpn=h3&congestion_control=&udp_relay_mode=native#name`. (General knowledge.)

## 15. TLS (server multiplexer and client wrapper)
1. `type: tls`. Both. On the server it is the container for standard TLS, **Reality** and **ShadowTLS** targets.
2. Server `protocol` fields:
| field | type | req | default | meaning |
|---|---|---|---|---|
| tls_targets (aliases sni_targets, targets) | map SNI -> TlsServerTarget | opt | {} | |
| default_tls_target (alias default_target) | TlsServerTarget | opt | – | no SNI or unmatched SNI |
| reality_targets | map SNI -> RealityTarget (§16) | opt | {} | |
| shadowtls_targets | map SNI -> ShadowTlsTarget (§17) | opt | {} | |
| tls_buffer_size | usize | opt | – | docs say min 16384 (not enforced in types) |
TlsServerTarget:
| field | type | req | default | meaning |
|---|---|---|---|---|
| cert | string (path or named PEM) | effectively req | "" | |
| key | string | effectively req | "" | |
| certificate_source | string | opt | – | **undocumented** alternative to cert/key (named certificate source, e.g. ACME) |
| alpn_protocols / alpn_protocol | string or list | opt | – | |
| client_ca_certs / client_ca_cert | list | opt | – | mTLS |
| client_fingerprints / client_fingerprint | list (sha256) | opt | – | mTLS |
| key_exchange_groups | list | opt | default | §0 |
| vision | bool | opt | false | inner protocol must be VLESS (with encryption off) |
| protocol | ServerProxyConfig | **req** | | |
| override_rules / override_rule | rules | opt | | |
Client (deny_unknown_fields):
| field | type | req | default | meaning |
|---|---|---|---|---|
| verify | bool | opt | true | |
| server_fingerprints / server_fingerprint | list | opt | | cert pinning |
| sni_hostname | string or null | opt | from address | null means no SNI |
| alpn_protocols | list | opt | | |
| tls_buffer_size | usize | opt | | |
| cert, key | string | opt | | client mTLS |
| key_exchange_groups | list | opt | | |
| vision | bool | opt | false | inner protocol must be VLESS |
| shadowtls_password | string | deprecated | | converted to `type: shadowtls`; cannot be combined with vision |
| protocol | ClientProxyConfig | **req** | | |
3. Wrapper. It can wrap vless, vmess, trojan, anytls, naiveproxy, http, socks, ss, ws, xhttp, portforward, etc. It can be wrapped by a sudoku mask only (a mask must be outermost). TLS cannot wrap hy2/tuic/wireguard. TCP.
4. Certificates: openssl or ACME (`certificate_source`); there is no shoes generator.
5. Server: see the VLESS example. Client: `{type: tls, sni_hostname: example.com, protocol: {...}}`.
6. Share link: none on its own. TLS maps to `security=tls&sni=&alpn=&fp=&allowInsecure=` params of the inner link. (General knowledge.)

## 16. Reality
1. Server: a `reality_targets` entry inside `type: tls` (there is no standalone server type). Client: `type: reality`.
2. Server RealityTarget (**no deny_unknown_fields**):
| field | type | req | default | constraints |
|---|---|---|---|---|
| private_key | base64url X25519 | **req** | | |
| short_ids / short_id | hex string(s) 0–16 chars | opt | `["0000000000000000"]` | docs imply required |
| dest | host:port | **req** | | camouflage target |
| dest_client_chain | client chain | opt | direct | |
| max_time_diff | u64 ms | opt | 60000 | |
| min_client_version / max_client_version | `[u8,u8,u8]` | opt | – | |
| cipher_suites / cipher_suite | list of `TLS_AES_128_GCM_SHA256`, `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256` | opt | all | |
| mldsa65_seed | unpadded base64url 32 bytes | opt | – | optional signing |
| vision | bool | opt | false | inner protocol must be VLESS |
| protocol | ServerProxyConfig | **req** | | |
| override_rules | rules | opt | | |
Client:
| field | type | req | default | |
|---|---|---|---|---|
| public_key | base64url | **req** | | |
| short_id | hex 0–16 | opt | `"0000000000000000"` | |
| sni_hostname | string | opt (docs: required) | | must match a server `reality_targets` key |
| cipher_suites | list | opt | all | |
| mldsa65_verify | base64url 1952-byte key | opt | | |
| vision | bool | opt | false | |
| protocol | ClientProxyConfig | **req** | | |
3. Wrapper (VLESS, Trojan, AnyTLS, XHTTP, etc.). It can be wrapped by a sudoku mask. TCP. UDP comes from the inner protocol.
4. `shoes generate-reality-keypair` (private/public) and `shoes generate-reality-mldsa65-keypair` (seed/verify). short_id is any hex string.
5. Server (docs vision page):
```yaml
protocol:
  type: tls
  reality_targets:
    "www.google.com":
      private_key: "..."
      short_ids: ["..."]
      dest: "www.google.com:443"
      vision: true
      protocol: { type: vless, user_id: "uuid" }
```
Client (adapted): `{type: reality, public_key: …, short_id: …, sni_hostname: www.google.com, vision: true, protocol: {type: vless, user_id: uuid}}`.
6. Share link: inside `vless://…?security=reality&pbk=<public_key>&sid=<short_id>&sni=&fp=chrome&flow=xtls-rprx-vision&pqv=<mldsa65_verify>`. (General knowledge.)

## 17. ShadowTLS v3
1. Server: a `shadowtls_targets` entry inside `type: tls`. Client: `type: shadowtls`.
2. Server target (deny_unknown_fields): password (req), handshake (req; exactly one form), protocol (req), override_rules.
   - Local handshake (detected by `cert`/`key`): cert (req), key (req), alpn_protocols, client_ca_certs, client_fingerprints.
   - Remote handshake (detected by `address`): address (host:port, req), client_chain (opt, default direct; deprecated `client_proxy`/`client_proxies` cannot be combined with it).
   Client (deny_unknown_fields): password (req), sni_hostname?, protocol (req).
3. Wrapper (typically ss, vless, trojan). TCP.
4. No generator.
5. Server (adapted):
```yaml
protocol:
  type: tls
  shadowtls_targets:
    "www.example.com":
      password: secret
      handshake: { address: "www.example.com:443" }
      protocol: { type: shadowsocks, cipher: aes-256-gcm, password: p }
```
Client: `{type: shadowtls, password: secret, sni_hostname: www.example.com, protocol: {type: shadowsocks, cipher: aes-256-gcm, password: p}}`.
6. Share link: no standard. It is typically expressed as an ss:// `plugin=shadow-tls;…` parameter or as a client-specific config. (General knowledge.)

## 18. Vision (XTLS-Vision)
Not a `type:`. It is a `vision: bool` flag on a TLS target, a Reality target, a TLS client or a Reality client (outer form), or on the VLESS protocol itself when native encryption is on (inner form; the outer flag must then be false). The inner protocol must be VLESS. It cannot be combined with hybrid-only key_exchange_groups, shadowtls_password, or h2mux (native). Share link: `flow=xtls-rprx-vision`.

## 19. H2MUX
Not a `type:`. It is the client `h2mux:` object on vless, vmess and trojan (§0). Servers auto-detect it. Share link: no standard mux param (sing-box `multiplex` is a JSON-only option).

## 20. XUDP
Not a field. It is automatic for VLESS/VMess when `udp_enabled: true`.

## 21. WebSocket
1. `type: websocket` (alias `ws`). Both.
2. Server: `targets` / `target` (req; one or a list) of WebsocketServerTarget (**no deny_unknown_fields**):
| field | type | req | default | meaning |
|---|---|---|---|---|
| matching_path | string | opt | any | |
| matching_headers | map string->string | opt | | |
| max_early_data | usize | opt | 0 (automatic `Sec-WebSocket-Protocol` up to 2048) | |
| early_data_header_name | string | opt | – | with a positive max: empty means path-suffix mode |
| ping_type | `disabled` \| `ping-frame` (aliases ping, pingframe) \| `empty-frame` (aliases empty, emptyframe) | opt | ping-frame | |
| protocol | ServerProxyConfig | **req** | | |
| override_rules | rules | opt | | |
Note: the canonical serialized names are lowercase `pingframe`/`emptyframe`. `ping-frame`/`empty-frame` are aliases. Emit `ping-frame`.
Client: matching_path?, matching_headers? (when early data is on, `Host` is required), max_early_data (0), early_data_header_name?, ping_type, protocol (req).
3. Wrapper. Inner: vless, vmess, trojan, ss, etc. Outer: TLS, Reality, or a mask. TCP.
4. –
5. Server (adapted): `{type: ws, targets: [{matching_path: /ws, protocol: {type: vmess, cipher: any, user_id: uuid}}]}` inside a TLS target. Client (docs):
```yaml
protocol:
  type: websocket
  matching_path: /ws
  matching_headers: { Host: proxy.example.com }
  max_early_data: 2048
  early_data_header_name: Sec-WebSocket-Protocol
  protocol: { type: vless, user_id: "11111111-1111-4111-8111-111111111111" }
```
6. Share link: the `type=ws&path=&host=&ed=` params of a vless/vmess/trojan link. The Xray `?ed=2048` form corresponds to max_early_data plus `early_data_header_name: Sec-WebSocket-Protocol`. (General knowledge.)

## 22. XHTTP / SplitHTTP
1. `type: xhttp` (alias `splithttp`). Both.
2. Server (deny_unknown_fields):
| field | type | default | constraints |
|---|---|---|---|
| path | string | "" | |
| host | string? | – | authority |
| matching_headers | map name -> string \| [string] | {} | |
| mode | `auto`\|`packet-up`\|`stream-up`\|`stream-one` | auto | |
| http_version | `auto`\|`h1`\|`h2`\|`h3` | auto | h3 needs `transport: quic` |
| x_padding_bytes | int or `"min-max"` | 0 = Xray default | |
| sc_max_each_post_bytes | range | 0 = default | |
| sc_max_buffered_posts | usize | 0 = default | |
| sc_stream_up_server_secs | range | 0 = default | -1 disables (where allowed) |
| server_max_header_bytes | usize | 0 -> 8192 | |
| no_sse_header | bool | false | |
| limits | XhttpLimits | see below | |
| protocol | ServerProxyConfig | **req** | |
Client (deny_unknown_fields): path, host, mode, http_version, x_padding_bytes, sc_max_each_post_bytes, sc_min_posts_interval_ms (range), no_grpc_header (false), download_idle_timeout_secs (900, >0), packet_pipeline_depth (30, ≥1), headers (map string->string), limits, pool `{max_connections:3, max_h1_connections:64, idle_timeout_secs:60}`, protocol (req).
XhttpLimits (deny_unknown_fields, all optional): max_sessions, max_pending_sessions, max_buffered_bytes, max_session_buffered_bytes, max_requests, max_requests_per_session (≥2) all default to unlimited (null) and must be >0 when set; max_requests_per_connection (250), h2_stream_window_bytes (4 MiB), h2_connection_window_bytes (8 MiB, ≥65535), setup_timeout_secs (60), packet_timeout_secs (300), response_header_timeout_secs (60), all >0.
3. Wrapper. Inner: VLESS, etc. Outer: TLS, Reality, a mask, or bare TCP or QUIC (H3). H3 must be the first hop. TCP or QUIC.
4. –
5. Server (adapted): TLS target `protocol: {type: xhttp, path: /xh, protocol: {type: vless, user_id: uuid}}`. Client: `{type: tls, sni_hostname: h, protocol: {type: xhttp, path: /xh, protocol: {type: vless, user_id: uuid}}}`.
6. Share link: vless `type=xhttp&path=&host=&mode=auto&extra=<json>`. (General knowledge.)

## 23. Sudoku TCP mask
1. `type: sudoku_mask`. Both.
2. Same fields on both sides (deny_unknown_fields): password (string, default "", exact bytes), ascii (`entropy`\|`prefer_entropy`\|`ascii`\|`prefer_ascii`, default "" = entropy), custom_table / customTable (8 chars: two `x`, two `p`, four `v`, e.g. `xpxvvpvv`), custom_tables / customTables (list, overrides custom_table), padding_min / paddingMin, padding_max / paddingMax (u32 %, clamped to 100), protocol (req).
3. Wrapper. It must be the **outermost** prefix (masks can stack). It wraps TLS, Reality, WS, XHTTP or any TCP proxy. It is rejected anywhere in QUIC/UDP/WireGuard trees. TCP only.
4. No generator.
5. Client (docs):
```yaml
address: proxy.example:443
transport: tcp
protocol:
  type: sudoku_mask
  password: "shared-mask-password"
  ascii: prefer_entropy
  protocol: { type: tls, protocol: { type: vless, user_id: "550e8400-e29b-41d4-a716-446655440000" } }
```
Server (adapted): `protocol: {type: sudoku_mask, password: …, protocol: {type: tls, default_tls_target: {cert, key, protocol: {type: vless, user_id}}}}`.
6. Share link: **none portable**. Xray FinalMask lives in JSON `finalmask` only. (General knowledge.)

## 24. WireGuard
1. `type: wireguard`. Both. Unix only.
2. Server `protocol` (deny_unknown_fields):
| field | type | req | default | constraints |
|---|---|---|---|---|
| private_key | base64 32 B | **req** | | |
| addresses | list of CIDR | **req** nonempty | | ≤1 per address family |
| peers | list of Peer | **req** nonempty | | |
| wireguard_name | string | opt | public key | stable identity |
| mtu | u16 | opt | 1408 | 1280–1420 |
| resource_limits | TUN limits | opt | WG defaults | |
| bind_interface | string | opt | | conflicts with peer_client_chain |
| peer_client_chain | client chain | opt | | then omit the listener address |
Peer (deny_unknown_fields): public_key (req), pre_shared_key?, endpoint? (`host:port`), allowed_ips (req, nonempty), persistent_keepalive (u16 s, default 0).
Listener: `address` must be a single literal `ip:port`. `transport` defaults to udp (tcp/quic rejected). Top-level **`rules` are required and nonempty**.
Client `protocol`: private_key (req), public_key (req, the server's key), pre_shared_key?, addresses (req), allowed_ips (default `["0.0.0.0/0","::/0"]`; explicit `[]` is rejected), persistent_keepalive (0), mtu (1408), resource_limits, peer_client_chain?. The peer endpoint is the hop's `address`. `bind_interface` goes at the hop level.
3. Not a wrapper. UDP. Carries TCP and UDP flows. Only allowed at hop 0. It cannot sit inside TLS or WS. It can be followed by further hops, and can be carried via peer_client_chain.
4. **No shoes generator.** Use `wg genkey`, `wg pubkey` and `wg genpsk`.
5. Server and client: the docs YAML in the wireguard page (`wireguard_name: gateway` … and the `client_group: vpn` example).
6. Share link: no URI standard. Use a `.conf` file (wg-quick INI) or a QR of it. sing-box/v2rayN have an informal `wireguard://privkey@host:port?publickey=&address=&mtu=`. (General knowledge.)

---

## Docs vs types discrepancies / surprises
- **Socks server `udp_enabled`**: the doc comment in server.rs says "When false (default)", but the serde default is `true`. The docs say true. Trust serde: **true**.
- **TUIC type name**: the canonical server tag is `tuicv5` with alias `tuic`. The canonical client tag is `tuic` with alias `tuicv5`. Both spellings work on both sides. Emit `tuic`.
- **Hysteria2 obfs/hopping**: client-only. The server has only password and udp_enabled, so Salamander cannot be used against a shoes server.
- **Shadowsocks server `udp_enabled`** and **Snell client `udp_enabled`** exist in types but are missing from the docs sketches.
- **Reality `short_ids` (server) and `short_id` (client)** both default to `0000000000000000`. The docs present them as required.
- **TLS server `certificate_source`** (and in quic_settings) is undocumented on the protocol pages.
- **`tls_buffer_size` min 16384**: in the docs only, not in the types.
- **No `deny_unknown_fields`** on TlsServerTarget, RealityTarget, WebsocketServerTarget, WebsocketClient or ServerQuicConfig. Typos there may be silently ignored. Forms should not rely on shoes to catch them.
- **ws ping_type**: the canonical lowercase variant is `pingframe`/`emptyframe`. The docs' `ping-frame` is an alias.
- **Snell** parses through `from_fields`, so 2022 cipher names are accepted syntactically. The docs list only the 3 AEAD ciphers.
- **Mixed** has no client variant. **Direct** and **Reality/ShadowTLS** have no server variant (they live inside `tls`).
- **Trojan** outbound UDP and **SOCKS** outbound UDP are unimplemented.
- Native VLESS `vision: true` without `encryption`/`decryption` is a migration error.

## Summary matrix
| protocol | type (aliases) | server | client | UDP relay | wrapper | needs TLS | needs keys (generator) |
|---|---|---|---|---|---|---|---|
| direct | direct | – | ✓ | native | – | – | – |
| portforward | portforward (forward / noop) | ✓ | ✓ (no-op) | – | – | – | – |
| http | http | ✓ | ✓ | ✗ | – | opt | – |
| socks | socks (socks5) | ✓ | ✓ | server only | – | – | – |
| mixed | mixed (http+socks) | ✓ | – | ✓ (socks) | – | – | – |
| shadowsocks | shadowsocks (ss) | ✓ | ✓ | ✓ (client UoT) | – | – | SS2022 key (`generate-shadowsocks-2022-password`) |
| snell | snell | ✓ | ✓ | ✓ | – | – | – |
| vless | vless | ✓ | ✓ | ✓ XUDP | – | typically (TLS/Reality) | UUID (`generate-vless-user-id`), enc (`generate-vless-encryption`) |
| vmess | vmess | ✓ | ✓ | ✓ XUDP | – | opt | UUID (`generate-vless-user-id`) |
| trojan | trojan | ✓ | ✓ | ✗ outbound | – | yes | – |
| anytls | anytls | ✓ | ✓ | ✓ UoT | – | yes | – |
| naiveproxy | naiveproxy (naive) | ✓ | ✓ | ✓ UoT | – | yes (h2 ALPN) | – |
| hysteria2 | hysteria2 (hy2 client) | ✓ (QUIC) | ✓ | ✓ | – | QUIC TLS (cert) | – |
| tuic | tuicv5/tuic | ✓ (QUIC) | ✓ | ✓ | – | QUIC TLS (cert) | UUID |
| tls | tls | ✓ (container) | ✓ | inner | ✓ | is TLS | certs |
| reality | inside tls / reality | ✓ (target) | ✓ | inner | ✓ | is TLS | `generate-reality-keypair`, `generate-reality-mldsa65-keypair` |
| shadowtls | inside tls / shadowtls | ✓ (target) | ✓ | inner | ✓ | is TLS | – |
| websocket | websocket (ws) | ✓ | ✓ | inner | ✓ | opt | – |
| xhttp | xhttp (splithttp) | ✓ | ✓ | inner | ✓ | opt (TLS/Reality/QUIC) | – |
| sudoku_mask | sudoku_mask | ✓ | ✓ | inner (TCP only) | ✓ outermost | – | – |
| wireguard | wireguard | ✓ (UDP) | ✓ | ✓ | – | – | `wg genkey` (none in shoes) |
| vision / h2mux / xudp | flags | – | – | – | modifiers | – | – |

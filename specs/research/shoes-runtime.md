# shoes runtime & operations inventory (v0.3.7)

This describes the pinned **v0.3.7** (`deploy/shoes-pins.env`, spec [28](../28-shoes-0.3.7.md)). It was checked against the v0.3.7 source (`git show v0.3.7:<path>` in a shoes checkout, tag `ee44a397`), and the line citations are at that tag. What changed from v0.3.6 is in [shoes-0.3.7.md](shoes-0.3.7.md); "(new in v0.3.7)" marks the larger additions here. The config model is in [shoes-config-model.md](shoes-config-model.md).

Sources: docs/src/content/docs/{config,dns,operations,routing,start} (in the repo from this tag on), src/cli.rs, src/process.rs, src/config/types/*.rs, Dockerfile, .github/workflows/{build,docker-publish}.yml, examples/shoes-desktop.service, README.md.

## 1. global_settings

The entry is `- global_settings: {…}` (`src/config/types/groups.rs:712-730`). `global_limits` is still read as an alias, with a WARN: "global_limits will be deprecated in the next version; rename it to global_settings". One entry max across all config files, and a `global_settings` plus a `global_limits` count as two ("global_settings may only be specified once across all config files", `src/config/validate.rs:162-168`). `global_settings:` with no value (null) or `{}` means defaults. The limit fields are `deny_unknown_fields`; `rule_cache_dir`, `default_dns` and `ntp` sit beside them (`types/global.rs:3-42`). Error messages name `global_settings.<field>` whichever key the entry uses.

| Field | Type | Default | Constraints | Meaning | Reload |
|---|---|---|---|---|---|
| `max_connections` | usize? | unlimited | >0 | admitted connections, process-wide | hot (applied at activation; lowering doesn't revoke existing) |
| `max_connections_per_ip` | usize? | unlimited | >0 | per peer IP | hot |
| `max_streams` | usize? | unlimited | >0 | logical streams, process-wide | hot |
| `max_streams_per_connection` | usize? | unlimited | 1-65535 | streams per connection | hot |
| `max_udp_destinations` | usize? | unlimited | >0 | admitted UDP destinations | hot |
| `quic_memory_bytes` | usize? | unlimited | >0 | QUIC memory admission budget | hot; a cap-increasing reload may need restart if prep cannot fit under the live cap |
| `quic_receive_window` | usize | 2097152 | 65536-67108864 | QUIC conn receive window | hot (QUIC listeners recreated, sessions drop) |
| `quic_send_window` | usize | 2097152 | 65536-67108864 | | hot (same) |
| `quic_stream_window` | usize | 262144 | 16384-67108864 | | hot (same) |
| `quic_dns_memory_bytes` | usize | 16777216 | 1048576-1073741824 | admission estimate for DoH3 transport | hot |
| `quic_socket_buffer` | usize | 8388608 (1048576 in v0.3.6) | 65536-16777216 | requested SO_RCVBUF/SO_SNDBUF per QUIC listener, outbound QUIC proxy endpoint and DoH3 socket | hot (sockets recreated) |
| `reload_grace_secs` | u64 | 300 | 0-86400 | TCP drain deadline for old-generation connections | hot |
| `rule_cache_dir` (new in v0.3.7) | path? | none (memory only) | relative to declaring file; absolute after anchoring, no `..`, not world-writable | one dir for all remote rule caches | **restart**: "changing rule_cache_dir requires a restart" (`src/process.rs:64-70`), with or without remote sources |
| `default_dns` (new in v0.3.7) | DnsConfig? | none (system resolver) | same object as listener `dns` | inherited by listeners/TUN/WireGuard with omitted/null `dns` | hot (fake-IP pool/state changes need restart) |
| `ntp` (new in v0.3.7) | NtpConfig? | disabled | see §4 | app-local clock correction | hot (changed settings => one sync during activation) |

Sizes are integer bytes (no `2MiB` strings).

## 2. DNS

### Resolver selection
- `dns` on server / WireGuard / TUN; omitted/null => `global_settings.default_dns` if set, else the native system resolver. An explicit `dns`, including `dns: {}`, replaces that default wholesale (`src/config/validate.rs:305-322`). Empty `servers` => system resolver.
- Named groups: `- dns_group: NAME` + `dns_servers: [...]` (+ optional `hosts`, `fake_ip`). `dns.servers` / group `dns_servers` take one or a list; `dns.server` / `dns_server` singular aliases. A plain string is either a group name or a URL.
- URL schemes: `system`, `udp://` (53), `tcp://` (53), `tls://` (853), `https://` (443), `h3://` (443).

| Upstream option | Default | Meaning |
|---|---|---|
| `url` | required | endpoint or `system` |
| `server_name` | URL host | TLS name for tls/https/h3 |
| `bootstrap_url` | system | IP-literal URL, `system`, or group name (no cycles) |
| `client_chain` / `client_chains` | direct | route to the upstream; tcp/tls/https only; udp/h3 direct-only; `system` none |
| `ip_strategy` | `ipv4_then_ipv6` | also `ipv4_only`, `ipv6_only`, `ipv4_and_ipv6`, `ipv6_then_ipv4` |
| `timeout_secs` | 5 | whole lookup; 0 disables |
| `connect_timeout_secs` | 5 | |
| `attempts` | 1 | |
| `native_cache_secs` | 0 | system-only memoization 0-4294967295; rejected on non-system; an explicit `null` is rejected |

`client_chain` uses the routing chain syntax (`types/dns.rs:43-44`): a bare list `[a, b]` is one sequential chain a → b, and `[{chain: [a]}, {chain: [b]}]` is two alternatives. v0.3.6 read `[a, b]` as alternatives; v0.3.7 changed the meaning with no warning.

### Static hosts (new in v0.3.7)
`hosts` on a `dns_group`, an inline `dns` or `default_dns`: a map from hostname to an IP or a list of IPs (`types/dns.rs:193-208`, `src/dns/hosts.rs:22-64`). Answers have TTL 60 and take precedence over system hosts and upstream results; `ip_strategy` doesn't filter them. Group composition inherits hosts, with local entries overriding referenced groups. With no `servers`, misses go to the native resolver (docs `dns/configuration.md`).

### Fake DNS (`dns.fake_ip`: `true`/`false`/object)
| Field | Default | Notes |
|---|---|---|
| `ipv4_range` | `198.18.0.0/15` | base and base+1 reserved, plus broadcast |
| `ipv6_range` | null | |
| `max_entries` | 65536 | LRU of domain mappings; persistent pools ≤ 383473 |
| `bypass_domains` | [] | suffix match |
| `missing_family` | `forward` | or `nodata` |
| `https_records` | `forward` | or `suppress` |
| `state_file` | null | persistent snapshot; parent dir must exist; name must not end `.lock`; locked single writer |

Intercepts TCP/UDP :53 after auth, before rules. Synth TTL 60 s. Shared pool via a named group or `default_dns` (an inline default is one pool owned by `global_settings`); inline `fake_ip` = private context keyed by listener transport+addresses / Unix path / TUN `device_name` / WireGuard identity. Reload keeps mappings; changing ranges, capacity, or state-file ownership needs RESTART ("DNS group '…' changes fake IP pool ownership/range/capacity; explicit restart required", `src/dns/builder.rs:950`). Log on checkpoint issues: `Reload Fake DNS checkpoint failed; continuing reload: {error}`.

### Native/system resolver
Implicit system resolver: 60 s application memoization, 10000-entry LRU per cache, coalesces concurrent misses (≤1024 callers). Explicit `servers: system`: no memoization unless `native_cache_secs` set. Not TTL-aware. Also serves controller probes.

### Per-rule DNS
No per-rule DNS field; DNS is per inbound (server/WireGuard/TUN), per named group, or the global `default_dns`. Rules choose chains, not resolvers.

### tendns
Only an offline CLI generator (`generate-tendns-txt`, §5). "Generation does not enable tendns resolution in Shoes; runtime activation is not available yet." No config field.

## 3. TUN

Fields (`src/config/types/tun.rs:186-312`, `deny_unknown_fields`):
- `device_name`, `address`, `netmask`, `destination` (Linux), `device_fd` (Android/iOS), `mtu` (1500 / 9000 Android / 4064 iOS), `tcp_enabled`/`udp_enabled`/`icmp_enabled` (true), `sniff`, `name`, `rules`, `dns`, `packet_information`, `segmentation_offload`.
- `resource_limits`: `tcp_buffer_size` 32768 (1024-16777216), `tcp_memory_bytes`, `max_tcp_connections`, `max_udp_sessions`, `max_udp_destinations`, `max_udp_destinations_per_session`, `max_udp_queued_bytes` (≥65535). Unlimited unless set.

Managed Linux capture (new in v0.3.7): `auto_route` (false), `auto_redirect` (false, needs auto_route), `addresses` (one CIDR per family; exclusive with manual addr fields), `route_address` ([0.0.0.0/0, ::/0]), `route_exclude_address` ([]), `bootstrap_dns` (1-8 literal socket addrs, required with auto_route), `auto_dns` (true; systemd-resolved per-link), `dns_hijack` (true when managed), `linux.{table 12000, rule_priority 12000, capture_mark 0x20000000, bypass_mark 0x40000000, mark_mask 0x60000000}` (`tun.rs:30-47`). One `auto_route` TUN per process. Managed mode needs `/dev/net/tun`, `nft` with JSON, net-admin privileges and a writable `/run/shoes`; `auto_dns` needs systemd-resolved and `busctl` (without resolved, shoes only warns). Without `auto_route` the interface and its routes are set up outside shoes, as in v0.3.6.

Platforms: Linux creates the device (root or CAP_NET_ADMIN). Android/iOS: `device_fd` only. macOS: created devices (utun) with PI header. Windows: not documented for TUN.

Reload keeps interface/capture identities. Enabling managed TUN needs a restart ("enabling managed TUN requires a restart", `src/desktop/mod.rs:39-45`), and so do network topology changes ("managed TUN topology changes require a restart", `src/desktop/linux/mod.rs:184-190`), rejected before live workers retire. The compared spec holds the capture fields plus `mtu`, `segmentation_offload`, `bootstrap_dns`, `auto_dns`, `dns_hijack` and `icmp_enabled` (`src/desktop/linux/spec.rs:15-27`). Unexpected routing-table changes cause an orderly shutdown; resolver-setting changes don't (docs `config/tun.md`).

`cleanup-tun` (new in v0.3.7; Linux only, must be the sole arg; `src/cli.rs:340-342`): recovers owned state using the journal under `/run/shoes` (removes owned nft table, routes, rules, resolved link settings). Used as systemd `ExecStopPost`. Startup also recovers it. Exit 0 ok / 1 with `shoes: {error}` on stderr.

## 4. QUIC sockets, NTP, resource limits

- QUIC socket buffer: see §1. Best-effort, warns once per direction if OS clamps. Linux: raise `net.core.rmem_max`/`wmem_max` to 8388608 (shoes never edits sysctls). Reload recreates QUIC listeners (sessions disconnect). Old QUIC sockets must release within a 5 s guard or shoes exits with an error.
- NTP (new in v0.3.7; `global_settings.ntp`, `src/config/types/ntp.rs`, deny_unknown_fields): `server` (required, host:port, IPv6 `[a]:p`), `interval_secs` 1800 (60-86400), `timeout_secs` 5 (1-30). Errors are prefixed `global_settings.ntp: `. Unauthenticated SNTP; offset applied in-process (never sets OS clock); one bounded sync before listeners start, nonfatal failure; KoD DENY/RSTR/RATE stop polling. Reload-safe: an unchanged block keeps its state, a changed one syncs once during activation. `check` validates without querying (docs `config/global-settings.md`).
- Resource limits: global admission (§1), TUN `resource_limits` (§3), plus per-protocol (XHTTP, WireGuard) settings elsewhere.

## 5. CLI (src/cli.rs)

```
shoes [OPTIONS] <config.yaml> [config.yaml...]
  -t, --threads NUM     worker threads (default max(2, CPU count)); prints "Using custom thread count (N)"
  -l, --log-file PATH   repeatable; "-" = stderr; default stderr
  -d, --dry-run         validate config + certificates, no listeners
  --no-reload           disable file-watch reloads (SIGHUP still works)
  -V                    prints "shoes X.Y.Z" (one line)
  --version             prints three lines: "shoes X.Y.Z", "target: <triple>", "compiler: rustc …"
COMMANDS
  check <files...>      == --dry-run (first arg rewritten)
  version               == --version
  cleanup-tun           Linux only
  generate-reality-keypair
  generate-reality-mldsa65-keypair
  generate-shadowsocks-2022-password <cipher>
  generate-vless-user-id
  generate-vless-encryption [--auth x25519|mlkem768 (repeatable)] [--mode native|xorpub|random] [--rtt 0rtt|1rtt] [--lifetime 600s|N-Ms|0s]
  generate-tendns-txt --name OWNER --entry LABEL:TYPE:VALUE (repeatable) [--valid-for-secs N]   (key in env TENDNS_KEY)
```
`-V` and `--version` are at `cli.rs:126-135`; v0.3.6 printed one line for both. The hub reads `shoes -V` for `/status`. No config args => prints `No config specified, assuming loading from file config.shoes.yaml`. Usage/invalid arg => usage to stderr, exit 1 (`--help` is an invalid arg). Note: generate-reality-*, generate-vless-user-id match anywhere in argv (`args.iter().any`).

Output shapes (stdout):
```
$ shoes generate-reality-keypair
--------------------------------------------------------------------------------
REALITY private key: <base64url>
REALITY public key: <base64url>
--------------------------------------------------------------------------------

$ shoes generate-reality-mldsa65-keypair
mldsa65_seed: <...>
mldsa65_verify: <...>

$ shoes generate-shadowsocks-2022-password 2022-blake3-aes-256-gcm
--------------------------------------------------------------------------------
Cipher: 2022-blake3-aes-256-gcm
Password: <base64>
--------------------------------------------------------------------------------
(ciphers: 2022-blake3-aes-128-gcm | 2022-blake3-aes-256-gcm | 2022-blake3-chacha20-poly1305, plus the alias 2022-blake3-chacha20-ietf-poly1305; a name without the `2022-blake3-` prefix => stderr "Password generation is only necessary for shadowsocks 2022 ciphers.", exit 1; unknown => stderr "Unknown cipher: X" + list, exit 1)

$ shoes generate-vless-user-id
--------------------------------------------------------------------------------
VLESS/VMESS User ID: <uuid v4>
--------------------------------------------------------------------------------

$ shoes generate-vless-encryption ...
encryption: <client string>
decryption: <server string>
(err: stderr "VLESS encryption generation failed: {error}", exit 1. Options need a value each; defaults mode native, rtt 0rtt, lifetime 600s, auth mlkem768; --mode/--rtt/--lifetime may not repeat; lifetime is N, Ns or N-Ms (each at most 65535, N <= M); `--rtt 0rtt` needs a lifetime above 0 and `--rtt 1rtt` needs `0s`. src/vless/encryption/generator.rs)

$ shoes generate-tendns-txt ...
td1.<...>            (only line; err: "Tendns TXT generation failed: {error:#}")
```
The generators' output is the same as in v0.3.6 (checked with both binaries).

`check` / `--dry-run`: stdout `Starting dry run.` then `Configuration valid` (`process.rs:781`); exit 0. Errors: stderr `shoes: {error}`, exit 1. Errors name file + `config[N]` / `rules[N]`. No network, no watcher, no DNS bootstrap, no rule downloads. So a remote rule source with no cached copy fails the check: "remote rules unavailable in memory; offline checks never download; daemon startup fetches remote sources" without `rule_cache_dir`, or "remote cache unavailable; offline checks never download; daemon startup can fetch missing caches: …" with it (`src/rule_set/mod.rs:660-700`).

Runtime exit codes: 0 on SIGINT/SIGTERM shutdown; 1 on fatal error (`shoes: {error}` on stderr).

## 6. Reload semantics

- Auto reload on changes to config files, rule files, and reload-only PEMs (outbound TLS/QUIC client certs/keys, client-auth CAs, ShadowTLS local cert/key, ACME `ca_cert`), after 5 s of quiet (`RELOAD_DEBOUNCE`, `process.rs:22`).
- SIGHUP (Unix): immediate reload, works even with `--no-reload`. `--no-reload` disables only file watching; live server-cert rotation and ACME renewal continue (they never trigger full reload).
- Remote rule refresh (new in v0.3.7): when a remote source's content changes, shoes re-reads the config files and runs a full reload on its own, `--no-reload` or not (`process.rs:895`, `:1039`; `src/rule_updater/mod.rs:246-290`). A supervisor then sees `Servers ready` or `Reload rejected; …` that no SIGHUP asked for.
- Prepare-then-activate: candidate is fully prepared while old serves; prep failure keeps old. Activation failure => rollback to previous; rollback failure => process exits 1.
- Unchanged TCP listen addrs keep their sockets; old TCP conns drain up to `reload_grace_secs`. TUN, WireGuard, QUIC services are stopped/restarted (sessions dropped).
- Restart-only (each rejected at reload with the message shown):

  | Change | Message | Where |
  |---|---|---|
  | controller listeners, credentials, origins, `cache_file_path` | "controller listeners, credentials, origins, and cache_file_path require a restart" | `src/control/runtime.rs:200` |
  | enabling the controller or `cache_file_path` | "enabling controller or cache_file_path requires a restart" | `process.rs:197` |
  | fake-IP pool ranges / capacity / `state_file` ownership | "DNS group '…' changes fake IP pool ownership/range/capacity; explicit restart required" | `src/dns/builder.rs:950` |
  | `global_settings.rule_cache_dir` (new) | "changing rule_cache_dir requires a restart" | `process.rs:64-70` |
  | enabling managed TUN (new) | "enabling managed TUN requires a restart" | `src/desktop/mod.rs:39-45` |
  | managed-TUN topology (new) | "managed TUN topology changes require a restart" | `src/desktop/linux/mod.rs:184-190` |

  Also: cap increases that can't fit during prep (may), resolver re-application of `auto_dns` after a resolved restart, and a lost or replaced rule-cache lease or `owner.lock` (runtime, "restart required", `src/rule_updater/install.rs:49`, `:61`, `:73`). NTP changes reload. Embedded/FFI has no full reload.
- Linux: if parent dir unreadable, falls back to file watches (atomic replace may be missed; use SIGHUP).

Exact messages (src/process.rs; plain `println!`/`eprintln!`, NOT the logger, so no log prefix/level):
- Startup success and reload success, stdout: `Servers ready` (`:881`, `:1018`)
- Reload rejected during preparation/begin-activation, stderr: `Reload rejected; current servers retained: {error}` (`:952`, `:963`, `:970`)
- Reload activation failed and rollback succeeded, stderr: `Reload rejected; previous servers restored: {error}` (`:1012`)
- Rollback failed (fatal, exit 1), stderr: `shoes: Reload activation failed: {error}; rollback failed: {rollback}; shutdown: {cleanup:?}` (built at `:1009`, printed by `cli.rs`)
- Watch warnings (logger): `Could not refresh config watches: {error}`, `Could not refresh config dependency watches: {error}`; `Reload Fake DNS checkpoint failed; continuing reload: {error}`.

There is no "reload started" line; a sidecar should send SIGHUP, then wait for the next `Servers ready` (success) vs `Reload rejected;` (failure) on the process's stdout/stderr (or journald). Running `shoes check` on the candidate first is the cleaner pre-flight. With remote rule sources in the config, a result can also arrive unasked (above).

## 7. Distribution

- GitHub Releases (cfal/shoes), draft releases on `v*` tags: `shoes-<target>.tar.gz` (binary + `LICENSE` + `THIRD_PARTY_NOTICES.md` + `licenses/`; `LICENSE` is new in v0.3.7, `.github/workflows/build.yml:179-181`). The v0.3.7 build workflow has 9 targets: x86_64/aarch64 linux-gnu, x86_64/aarch64 linux-musl, armv7 gnueabihf/musleabihf, mips linux-musl, x86_64/aarch64 apple-darwin (`build.yml:66-91`; the armv7 and mips targets are new). Plus `SHA256SUMS` and build-provenance attestations. No signed macOS. The release notes ask distributors to keep `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/`.
- `cargo install shoes` (previous published release).
- Official Docker image: `ghcr.io/cfal/shoes`, linux/amd64 + linux/arm64. Tags: `:master` (each master push), `:sha-<full sha>`, `:<release tag>` on GitHub release, `:latest` only for latest stable release. Image: debian:bookworm-slim, binary `/usr/local/bin/shoes`, WORKDIR `/etc/shoes`, `USER 65532:65532`, `ENTRYPOINT ["/usr/local/bin/shoes"]`, `CMD ["/etc/shoes/config.yaml"]` (`Dockerfile:19-31`). Non-root => ports <1024 and TUN need extra caps/user override.
- Service file: `examples/shoes-desktop.service` (manual example for managed TUN, not installed): root, `ExecStart=/usr/local/bin/shoes /etc/shoes/desktop.yaml`, `ExecStopPost=/usr/local/bin/shoes cleanup-tun`, Restart=on-failure, caps NET_ADMIN/NET_RAW/NET_BIND_SERVICE, RuntimeDirectory `/run/shoes`, StateDirectory `/var/lib/shoes`, ProtectSystem=strict. No generic server unit, no packages (deb/rpm/brew).
- Default paths: CLI default config `./config.shoes.yaml`; Docker `/etc/shoes/config.yaml`; TUN journal `/run/shoes`.

## 8. Manual operator tasks a sidecar could automate

- Generating credentials: Reality X25519 keypair, ML-DSA-65 seed/verify, SS2022 passwords, UUIDs, VLESS encryption pairs (parse CLI output above, or reimplement).
- Self-signed/user certs and fingerprints (`openssl x509 ... -fingerprint -sha256` per tips) and PEM edits; ACME is built-in but configured by hand.
- Running `shoes check` before applying edits; triggering SIGHUP; watching for `Servers ready`/`Reload rejected`.
- Creating fake-IP `state_file` parent dirs, permissions, and the `rule_cache_dir` (must not be world-writable; startup creates missing directories).
- Linux sysctls `net.core.rmem_max/wmem_max` for QUIC buffers.
- Installing a systemd unit; restarting shoes for restart-only changes; `cleanup-tun` after a crash of a managed-TUN instance.
- Publishing tendns TXT records (regenerate before expiry, default 86400 s).
- Binary install/upgrade from releases with SHA256SUMS / attestation verification.
- Distributing client share info (public key, short ids, mldsa65_verify, UUIDs) — no built-in share-link generator found in the CLI.

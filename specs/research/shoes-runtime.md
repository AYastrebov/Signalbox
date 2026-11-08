# shoes runtime & operations inventory (v0.3.6, with master-only facts marked)

This describes the pinned **v0.3.6**. Facts that exist only on upstream master (inventoried at `79cfce6a`) are kept and marked "(master only, not in v0.3.6)", because a later milestone may bump the pin. Anything unmarked was checked against the v0.3.6 source (`git -C ~/VibeCode/shoes show v0.3.6:<path>`); the docs under `docs/` do not exist at that tag, so the source is the reference. The config model is in [shoes-config-model.md](shoes-config-model.md).

Sources (on master; at v0.3.6 the docs directory does not exist): docs/src/content/docs/{config,dns,operations,start}, src/cli.rs, src/process.rs, src/config/types/*.rs, Dockerfile, .github/workflows/{build,docker-publish}.yml, examples/shoes-desktop.service, README.md.

## 1. global_limits

At v0.3.6 the entry is `- global_limits: {…}` (`global_settings` is master only, not in v0.3.6). One entry max across all config files. `global_limits:` with no value (null) or `{}` means defaults. The mapping is `deny_unknown_fields`.

(master only, not in v0.3.6) The entry is `global_settings`: the same limits sit directly under it (no inner mapping), `global_limits` is accepted as a legacy alias with a deprecation warning (both count toward the single-entry limit), and it also carries `rule_cache_dir`, `default_dns` and `ntp`. The rows for those three below are master only.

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
| `quic_socket_buffer` | usize | 1048576 (master: 8388608) | 65536-16777216 | requested SO_RCVBUF/SO_SNDBUF per QUIC socket | hot (sockets recreated) |
| `reload_grace_secs` | u64 | 300 | 0-86400 | TCP drain deadline for old-generation connections | hot |
| `rule_cache_dir` (master only, not in v0.3.6) | path? | none (memory only) | relative to declaring file | one dir for all remote rule caches | see routing/remote-sources (restart requirements apply) |
| `default_dns` (master only, not in v0.3.6) | DnsConfig? | none (system resolver) | same object as listener `dns` | inherited by listeners/TUN/WireGuard with omitted/null `dns` | hot (fake-IP pool/state changes need restart) |
| `ntp` (master only, not in v0.3.6) | NtpConfig? | disabled | see §4 | app-local clock correction | hot (changed settings => one sync during activation) |

Sizes are integer bytes (no `2MiB` strings).

## 2. DNS

### Resolver selection
- `dns` on server / WireGuard / TUN; omitted/null => the native system resolver (v0.3.6). Empty `servers` => system resolver. (master only, not in v0.3.6: omitted/null => `global_settings.default_dns`, and an explicit `dns`, including `dns: {}`, replaces that default wholesale.)
- Named groups: `- dns_group: NAME` + `dns_servers: [...]` (+ optional `fake_ip`). `dns.servers` / group `dns_servers` take one or a list; `dns.server` / `dns_server` singular aliases. A plain string is either a group name or a URL.
- URL schemes: `system`, `udp://` (53), `tcp://` (53), `tls://` (853), `https://` (443), `h3://` (443).

| Upstream option | Default | Meaning |
|---|---|---|
| `url` | required | endpoint or `system` |
| `server_name` | URL host | TLS name for tls/https/h3 |
| `bootstrap_url` | system | IP-literal URL, `system`, or group name (no cycles) |
| `client_chain` / `client_chains` | direct | proxy chain(s); tcp/tls/https only; udp/h3 direct-only; `system` none |
| `ip_strategy` | `ipv4_then_ipv6` | also `ipv4_only`, `ipv6_only`, `ipv4_and_ipv6`, `ipv6_then_ipv4` |
| `timeout_secs` | 5 | whole lookup; 0 disables |
| `connect_timeout_secs` | 5 | |
| `attempts` | 1 | |
| `native_cache_secs` | 0 | system-only memoization 0-4294967295; rejected on non-system; an explicit `null` is rejected |

Note: bare list in `client_chain` = sequential hops (breaking change from old "alternatives").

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

Intercepts TCP/UDP :53 after auth, before rules. Synth TTL 60 s. Shared pool via named group (or `default_dns`, master only, not in v0.3.6); inline `fake_ip` = private context keyed by listener transport+addresses / Unix path / TUN `device_name` / WireGuard identity. Reload keeps mappings; changing ranges, capacity, or state-file ownership needs RESTART. Log on checkpoint issues: `Reload Fake DNS checkpoint failed; continuing reload: {error}`.

### Native/system resolver
Implicit system resolver: 60 s application memoization, 10000-entry LRU per cache, coalesces concurrent misses (≤1024 callers). Explicit `servers: system`: no memoization unless `native_cache_secs` set. Not TTL-aware. Also serves controller probes.

### Per-rule DNS
No per-rule DNS field found in docs read; DNS is per inbound (server/WireGuard/TUN) or per named group. Rules choose chains, not resolvers.

### tendns (master only, not in v0.3.6)
Only an offline CLI generator (`generate-tendns-txt`). "Generation does not enable tendns resolution in Shoes; runtime activation is not available yet." No config field.

## 3. TUN

Fields at v0.3.6 (src/config/types/tun.rs, `deny_unknown_fields`):
- `device_name`, `address`, `netmask`, `destination` (Linux), `device_fd` (Android/iOS), `mtu` (1500 / 9000 Android / 4064 iOS), `tcp_enabled`/`udp_enabled`/`icmp_enabled` (true), `sniff`, `name`, `rules`, `dns`, `packet_information`, `segmentation_offload`.
- `resource_limits`: `tcp_buffer_size` 32768 (1024-16777216), `tcp_memory_bytes`, `max_tcp_connections`, `max_udp_sessions`, `max_udp_destinations`, `max_udp_destinations_per_session`, `max_udp_queued_bytes` (≥65535). Unlimited unless set.
- The interface and its routes are set up outside shoes. There is no `dns_hijack` field and no route capture at v0.3.6.

(master only, not in v0.3.6) `dns_hijack`, and managed Linux capture: `auto_route` (false), `auto_redirect` (false, needs auto_route), `addresses` (one CIDR per family; exclusive with manual addr fields), `route_address` ([0.0.0.0/0, ::/0]), `route_exclude_address` ([]), `bootstrap_dns` (required literal socket addrs), `auto_dns` (true; systemd-resolved per-link), `dns_hijack` (true when managed), `linux.{table 12000, rule_priority 12000, capture_mark 0x20000000, bypass_mark 0x40000000, mark_mask 0x60000000}`. Managed mode needs `/dev/net/tun`, `nft` with JSON and net-admin privileges; `auto_dns` needs systemd-resolved and `busctl`.

Platforms: Linux creates the device (root or CAP_NET_ADMIN). Android/iOS: `device_fd` only. macOS: created devices (utun) with PI header. Windows: not documented for TUN.

(master only, not in v0.3.6) Reload keeps interface/capture identities and rejects network topology changes (restart needed); unexpected routing changes cause an orderly shutdown.

(master only, not in v0.3.6) `cleanup-tun` (Linux only, must be the sole arg): recovers owned state using journal under `/run/shoes` (removes owned nft table, routes, rules, resolved link settings). Used as systemd `ExecStopPost`. Exit 0 ok / 1 with `shoes: {error}` on stderr.

## 4. QUIC sockets, NTP, resource limits

- QUIC socket buffer: see §1 (`quic_socket_buffer` exists at v0.3.6); best-effort, warns once per direction if OS clamps. Linux: raise `net.core.rmem_max`/`wmem_max` to 8388608 (shoes never edits sysctls). Reload recreates QUIC listeners (sessions disconnect). Old QUIC sockets must release within a 5 s guard or shoes exits with an error.
- (master only, not in v0.3.6) NTP (`global_settings.ntp`, deny_unknown_fields): `server` (required, host:port, IPv6 `[a]:p`), `interval_secs` 1800 (60-86400), `timeout_secs` 5 (1-30). Unauthenticated SNTP; offset applied in-process (never sets OS clock); one bounded sync before listeners start, nonfatal failure; KoD DENY/RSTR/RATE stop polling. `check` validates without querying.
- Resource limits: global admission (§1), TUN `resource_limits` (§3), plus per-protocol (XHTTP, WireGuard) settings elsewhere.

## 5. CLI (src/cli.rs)

```
shoes [OPTIONS] <config.yaml> [config.yaml...]
  -t, --threads NUM     worker threads (default max(2, CPU count)); prints "Using custom thread count (N)"
  -l, --log-file PATH   repeatable; "-" = stderr; default stderr
  -d, --dry-run         validate config + certificates, no listeners
  --no-reload           disable file-watch reloads (SIGHUP still works)
  -V, --version         prints "shoes X.Y.Z" (from v0.3.7, `--version` prints three lines and `-V` one; see shoes-0.3.7.md §2.3)
COMMANDS
  check <files...>      == --dry-run (first arg rewritten)
  version               == --version
  cleanup-tun           Linux only (master only, not in v0.3.6)
  generate-reality-keypair
  generate-reality-mldsa65-keypair
  generate-shadowsocks-2022-password <cipher>
  generate-vless-user-id
  generate-vless-encryption [--auth x25519|mlkem768 (repeatable)] [--mode native|xorpub|random] [--rtt 0rtt|1rtt] [--lifetime 600s|N-Ms|0s]
  generate-tendns-txt --name OWNER --entry LABEL:TYPE:VALUE (repeatable) [--valid-for-secs N]   (key in env TENDNS_KEY)   (master only, not in v0.3.6)
```
No config args => prints `No config specified, assuming loading from file config.shoes.yaml`. Usage/invalid arg => usage to stderr, exit 1. Note: generate-reality-*, generate-vless-user-id match anywhere in argv (`args.iter().any`).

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
(v0.3.6 ciphers: 2022-blake3-aes-128-gcm | 2022-blake3-aes-256-gcm | 2022-blake3-chacha20-poly1305, plus the alias 2022-blake3-chacha20-ietf-poly1305; a name without the `2022-blake3-` prefix => stderr "Password generation is only necessary for shadowsocks 2022 ciphers.", exit 1; unknown => stderr "Unknown cipher: X" + list, exit 1)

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

`check` / `--dry-run`: stdout `Starting dry run.` then `Configuration valid`; exit 0. Errors: stderr `shoes: {error}`, exit 1. Errors name file + `config[N]` / `rules[N]`. No network, no watcher, no DNS bootstrap.

Runtime exit codes: 0 on SIGINT/SIGTERM shutdown; 1 on fatal error (`shoes: {error}` on stderr).

## 6. Reload semantics

- Auto reload (5 s quiet debounce at v0.3.6) on changes to config files, rule files, and reload-only PEMs (outbound TLS/QUIC client certs/keys, client-auth CAs, ShadowTLS local cert/key, ACME `ca_cert`), 5 s quiet debounce.
- SIGHUP (Unix): immediate reload, works even with `--no-reload`. `--no-reload` disables only file watching; live server-cert rotation and ACME renewal continue (they never trigger full reload).
- Prepare-then-activate: candidate is fully prepared while old serves; prep failure keeps old. Activation failure => rollback to previous; rollback failure => process exits 1.
- Unchanged TCP listen addrs keep their sockets; old TCP conns drain up to `reload_grace_secs`. TUN, WireGuard, QUIC services are stopped/restarted (sessions dropped).
- Restart-only: fake-IP pool ranges / capacity / state_file ownership; cap increases that can't fit during prep (may). (master only, not in v0.3.6: managed-TUN network topology and resolver re-application of `auto_dns` after a resolved restart.) Embedded/FFI has no full reload.
- Linux: if parent dir unreadable, falls back to file watches (atomic replace may be missed; use SIGHUP).

Exact messages (src/process.rs; plain `println!`/`eprintln!`, NOT the logger, so no log prefix/level):
- Startup success and reload success, stdout: `Servers ready`
- Reload rejected during preparation/begin-activation, stderr: `Reload rejected; current servers retained: {error}`
- Reload activation failed and rollback succeeded, stderr: `Reload rejected; previous servers restored: {error}`
- Rollback failed (fatal, exit 1), stderr: `shoes: Reload activation failed: {error}; rollback failed: {rollback}; shutdown: {cleanup:?}`
- Watch warnings (logger): `Could not refresh config watches: {error}`, `Could not refresh config dependency watches: {error}`; `Reload Fake DNS checkpoint failed; continuing reload: {error}`.

There is no "reload started" line; a sidecar should send SIGHUP, then wait for the next `Servers ready` (success) vs `Reload rejected;` (failure) on the process's stdout/stderr (or journald). Running `shoes check` on the candidate first is the cleaner pre-flight.

## 7. Distribution

- GitHub Releases (cfal/shoes), draft releases on `v*` tags: `shoes-<target>.tar.gz` (binary + THIRD_PARTY_NOTICES.md + licenses/). The v0.3.6 build workflow has 6 targets: x86_64/aarch64 linux-gnu, x86_64/aarch64 linux-musl, x86_64/aarch64 apple-darwin (Windows targets are commented out). Plus `SHA256SUMS` and build-provenance attestations. No signed macOS. (master only, not in v0.3.6: the armv7 gnueabihf/musleabihf targets, 8 in all.)
- `cargo install shoes` (previous published release).
- Official Docker image: `ghcr.io/cfal/shoes`, linux/amd64 + linux/arm64. Tags: `:master` (each master push), `:sha-<full sha>`, `:<release tag>` on GitHub release, `:latest` only for latest stable release. Image: debian:bookworm-slim, binary `/usr/local/bin/shoes`, WORKDIR `/etc/shoes`, `USER 65532:65532`, `ENTRYPOINT ["/usr/local/bin/shoes"]`, `CMD ["/etc/shoes/config.yaml"]`. Non-root => ports <1024 and TUN need extra caps/user override.
- Service file: `examples/shoes-desktop.service` (master only, not in v0.3.6; manual example, not installed): root, `ExecStart=/usr/local/bin/shoes /etc/shoes/desktop.yaml`, `ExecStopPost=/usr/local/bin/shoes cleanup-tun`, Restart=on-failure, caps NET_ADMIN/NET_RAW/NET_BIND_SERVICE, RuntimeDirectory `/run/shoes`, StateDirectory `/var/lib/shoes`, ProtectSystem=strict. No generic server unit, no packages (deb/rpm/brew).
- Default paths: CLI default config `./config.shoes.yaml`; Docker `/etc/shoes/config.yaml`; TUN journal `/run/shoes`.

## 8. Manual operator tasks a sidecar could automate

- Generating credentials: Reality X25519 keypair, ML-DSA-65 seed/verify, SS2022 passwords, UUIDs, VLESS encryption pairs (parse CLI output above, or reimplement).
- Self-signed/user certs and fingerprints (`openssl x509 ... -fingerprint -sha256` per tips) and PEM edits; ACME is built-in but configured by hand.
- Running `shoes check` before applying edits; triggering SIGHUP; watching for `Servers ready`/`Reload rejected`.
- Creating fake-IP `state_file` parent dirs, permissions (and `rule_cache_dir`, master only, not in v0.3.6).
- Linux sysctls `net.core.rmem_max/wmem_max` for QUIC buffers.
- Installing a systemd unit; restarting shoes for restart-only changes. (master only, not in v0.3.6: `cleanup-tun` after a crash.)
- (master only, not in v0.3.6) Publishing tendns TXT records (regenerate before expiry, default 86400 s).
- Binary install/upgrade from releases with SHA256SUMS / attestation verification.
- Distributing client share info (public key, short ids, mldsa65_verify, UUIDs) — no built-in share-link generator found in the CLI.

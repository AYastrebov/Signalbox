// The singletons: `global_settings` and `cache_file_path`, one each across every config file
// (src/config/validate.rs:157, :167 at v0.3.7; specs/27-protocol-forms.md, "Stage 4", Global;
// spec 28). Ranges and defaults are the schema's; the facts beside them from shoes v0.3.7.
// `ntp` and `rule_cache_dir` are spec 28 B3's, `default_dns` B4's.
import type { FieldSpec, LimitField } from './types'
import { main, more } from './fields'

const KiB = 1024
const MiB = 1024 * KiB
const GiB = 1024 * MiB

/** A limit: a field, its unit, and the range shoes takes. */
const limit = (field: FieldSpec, unit: LimitField['unit'], min: number, max?: number, dflt?: number): LimitField => ({
  ...field,
  unit,
  min,
  ...(max !== undefined ? { max } : {}),
  ...(dflt !== undefined ? { default: dflt } : {}),
})

/**
 * The limits under `global_settings` (`GlobalLimits`, flattened into `GlobalSettings`,
 * src/config/types/global.rs:3-150 at v0.3.7, `deny_unknown_fields`). The admission caps are
 * unlimited when the key is absent and refuse 0 ("omit it for unlimited", global.rs:83-110); the
 * QUIC sizes are finite, with shoes' defaults. `reload_grace_secs` is how long old TCP
 * connections drain after a reload (global.rs:145-150).
 */
export const GLOBAL_LIMIT_FIELDS: LimitField[] = [
  limit(main('max_connections', { help: true }), 'count', 1),
  limit(main('max_connections_per_ip', { help: true }), 'count', 1),
  limit(main('max_streams', { help: true }), 'count', 1),
  limit(main('max_streams_per_connection', { help: true }), 'count', 1, 65535),
  limit(main('max_udp_destinations', { help: true }), 'count', 1),
  limit(main('reload_grace_secs', { help: true }), 'seconds', 0, 86400, 300),
  limit(more('quic_memory_bytes', { help: true }), 'bytes', 1),
  limit(more('quic_receive_window', { help: true }), 'bytes', 64 * KiB, 64 * MiB, 2 * MiB),
  limit(more('quic_send_window', { help: true }), 'bytes', 64 * KiB, 64 * MiB, 2 * MiB),
  limit(more('quic_stream_window', { help: true }), 'bytes', 16 * KiB, 64 * MiB, 256 * KiB),
  limit(more('quic_dns_memory_bytes', { help: true }), 'bytes', 1 * MiB, 1 * GiB, 16 * MiB),
  // 8 MiB since shoes 0.3.7 (src/config/types/global.rs:76).
  limit(more('quic_socket_buffer', { help: true }), 'bytes', 64 * KiB, 16 * MiB, 8 * MiB),
  // The fork's (src/config/types/global.rs at panel-0.3.8-1): the UDP sockets of WireGuard listeners and exits.
  limit(more('wireguard_socket_buffer', { help: true }), 'bytes', 64 * KiB, 16 * MiB, 4 * MiB),
]

/**
 * `ntp` (NtpConfig, src/config/types/ntp.rs:8-58 at v0.3.7): an NTP server whose clock shoes
 * measures for time-sensitive protocols; it never sets the system clock. `server` is host:port
 * (a unicast address, port not 0); `interval_secs` 60..=86400 (1800), `timeout_secs` 1..=30 (5).
 */
export const NTP_FIELDS: FieldSpec[] = [
  main('server', { label: 'ntpServer', help: true }),
  main('interval_secs', { label: 'ntpInterval', help: true }),
  main('timeout_secs', { label: 'ntpTimeout', help: true }),
]

/**
 * Every key of `global_settings` the form places: the limits, then under More options, before
 * the QUIC sizes, the default DNS (spec 28 B4: a listener's DNS shape, which every listener and
 * TUN without `dns` inherits, validate.rs:305-321), the rule cache directory and the NTP server
 * (B3). `rule_cache_dir` is anchored to the config dir when relative, and must end up absolute
 * with no `..` (rule_set/mod.rs:544-586); a change restarts shoes (impact.rs).
 */
export const GLOBAL_SETTINGS_FIELDS: FieldSpec[] = [
  ...GLOBAL_LIMIT_FIELDS.filter((f) => f.section === 'main'),
  more('default_dns', { help: true }),
  more('rule_cache_dir', { help: true }),
  more('ntp', { help: true, fields: NTP_FIELDS, presence: true }),
  ...GLOBAL_LIMIT_FIELDS.filter((f) => f.section === 'more'),
]

/** The rule cache directory the form offers, under the hub's data dir (the unit can write there). */
export const RULE_CACHE_DIR_NAME = 'rule-cache'

/**
 * The selection cache entry. It holds only selector picks, with an owner-only `<file>.lock`
 * beside it (src/control/store.rs:8-16, :61-67); the name can't end in `.lock`
 * (src/config/types/clash_api.rs:158), and any change needs a restart
 * (src/control/runtime.rs:195-200).
 */
export const CACHE_FIELDS: FieldSpec[] = [main('cache_file_path', { help: true })]

/** The file the cache switch writes in the hub's data dir. */
export const CACHE_FILE_NAME = 'selections.json'

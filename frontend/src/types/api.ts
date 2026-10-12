// Types for the shoes Clash-compatible controller (src/clash_api/ in shoes).
// Field names and casing match what shoes serializes — see
// .claude/skills/shoes-panel/references/clash-api.md for the full reference,
// including where shoes differs from mihomo.

/** Every error body the controller returns. */
export interface ApiError {
  message: string
}

/** GET / */
export interface Hello {
  hello: string
}

/** GET /version */
export interface VersionInfo {
  version: string
  meta: boolean
}

export type LogLevel = 'silent' | 'error' | 'warning' | 'info' | 'debug'

/** GET /configs — most fields are constants on shoes today. */
export interface Configs {
  port: number
  'socks-port': number
  'mixed-port': number
  'redir-port': number
  'tproxy-port': number
  'allow-lan': boolean
  'bind-address': string
  mode: string
  'log-level': LogLevel
  ipv6: boolean
  tun: { enable: boolean }
}

export type LeafType =
  | 'Direct' | 'Http' | 'Socks5' | 'Shadowsocks' | 'Snell' | 'Vless' | 'Trojan'
  | 'Mieru' | 'TLS' | 'ShadowTLS' | 'Vmess' | 'WebSocket' | 'HTTPUpgrade' | 'PortForward'
  | 'AnyTLS' | 'NaiveProxy' | 'WireGuard' | 'AmneziaWG' | 'Hysteria2' | 'Tuic' | 'Unknown'
  // Unmapped protocol names pass through verbatim.
  | (string & {})

/** A single outbound. Leaves carry byte counters; groups carry members. */
export interface LeafProxy {
  name: string
  type: LeafType
  udp: boolean
  alive: boolean
  history: unknown[]
  extra: Record<string, unknown>
  upload: number
  download: number
}

export interface GroupProxy {
  name: string
  type: 'LoadBalance' | 'Selector'
  /** "" for LoadBalance groups. */
  now: string
  all: string[]
  udp: boolean
  alive: boolean
  history: unknown[]
}

export type Proxy = LeafProxy | GroupProxy

export function isGroup(p: Proxy): p is GroupProxy {
  return 'all' in p
}

/** GET /proxies and GET /group (the latter holds groups only, same key). */
export interface ProxiesResponse {
  proxies: Record<string, Proxy>
}

export type RuleType = 'DomainSuffix' | 'IPCIDR' | 'IPCIDR6' | 'Match' | 'RuleSet'

/** GET /rules */
export interface Rule {
  type: RuleType
  /** "" for Match; "<n> masks[, sets: a,b]" for RuleSet. */
  payload: string
  /** Group name, exit outbound, "chain", or "REJECT". */
  proxy: string
  size: number
}

export interface RulesResponse {
  rules: Rule[]
}

/** /traffic frame: bytes since the previous frame (1 s), all inbounds. */
export interface TrafficFrame {
  up: number
  down: number
}

/** /memory frame: process RSS. */
export interface MemoryFrame {
  inuse: number
  oslimit: number
}

/** /logs frame. `payload` is `category[tag]: [ts LEVEL target] message`. */
export interface LogFrame {
  type: Exclude<LogLevel, 'silent'>
  payload: string
}

export type LogCategory = 'inbound' | 'outbound' | 'dns' | 'router' | 'runtime'

/** A LogFrame with its payload parsed into parts. */
export interface LogEntry {
  seq: number
  level: LogFrame['type']
  category: LogCategory | string
  tag: string
  /** ISO local timestamp from the payload, or null if unparseable. */
  time: string | null
  target: string
  message: string
  raw: string
}

export interface ConnectionMetadata {
  network: 'tcp' | 'udp'
  /** Lowercase protocol half of the inbound label: socks5, vless, tun… */
  type: string
  sourceIP: string
  sourcePort: string
  /** "" unless the destination was an IP literal. */
  destinationIP: string
  destinationPort: string
  /** Sniffed host, else requested hostname, else "". */
  host: string
  dnsMode: string
  processPath: string
  specialProxy: string
  /** Full listener label, e.g. "vless@0.0.0.0:443", or "tun". */
  inboundName: string
}

export interface Connection {
  /** Decimal u64, monotonic. */
  id: string
  metadata: ConnectionMetadata
  upload: number
  download: number
  /** RFC 3339 UTC, second precision. */
  start: string
  /** [exitOutbound, group?]; empty until routed. */
  chains: string[]
  rule: RuleType
  rulePayload: string
}

/** GET /connections snapshot and every /connections stream frame. */
export interface ConnectionsResponse {
  downloadTotal: number
  uploadTotal: number
  connections: Connection[]
  memory: number
  /** shoes-only: connections served past max_tracked_connections. */
  untracked: number
}

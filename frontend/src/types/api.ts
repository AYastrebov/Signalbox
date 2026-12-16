// Types for the Clash-compatible controller in upstream shoes
// (https://github.com/cfal/shoes, src/clash_api/ and src/control/).
// Field names and casing match what shoes serializes — see
// .claude/skills/signalbox/references/clash-api.md for the full reference,
// including where shoes differs from mihomo.

/** Every error body the controller returns. */
export interface ApiError {
  message: string
}

/** GET / */
export interface Hello {
  hello: string
}

/** GET /version — `version` is "shoes 0.3.7". */
export interface VersionInfo {
  version: string
  meta: boolean
}

export type LogLevel = 'silent' | 'error' | 'warning' | 'info' | 'debug' | 'trace'

/** GET /configs — read-only; shoes only offers rule mode. */
export interface Configs {
  mode: 'rule'
  'mode-list': string[]
  'log-level': LogLevel
}

/**
 * Leaf protocol as `protocol_type()` names it: "Socks5", "VLESS", "Vmess",
 * otherwise the protocol's own name ("shadowsocks", "hysteria2", "direct"…).
 * Wrappers (TLS, Reality, WebSocket, XHTTP…) report their inner protocol.
 */
export type LeafType = string

/** One URL-test sample. `delay` is ms; 0 means the probe failed. */
export interface DelaySample {
  time: string
  delay: number
}

interface ProxyBase {
  name: string
  udp: boolean
  /** True until a probe fails; false for a dead URL-test incumbent. */
  alive: boolean
  history: DelaySample[]
  /** Per-URL probe history, keyed by probe URL. Absent until probed. */
  extra?: Record<string, { alive: boolean; history: DelaySample[] }>
}

export interface LeafProxy extends ProxyBase {
  type: LeafType
}

/**
 * A whole-path chain, a client group's multi-hop member (shoes 0.3.7,
 * dto.rs:34-41): `all` lists its hops, first hop first. A named member keeps
 * its name; an unnamed one is `chain-<entry>-<member>`, which shifts when
 * entries move. `udp` follows the last hop. Its name never appears in a
 * connection's `chains`: those list the hops instead.
 */
export interface RelayProxy extends ProxyBase {
  type: 'Relay'
  all: string[]
}

export interface RejectProxy extends ProxyBase {
  type: 'Reject'
}

export type GroupType = 'Selector' | 'LoadBalance' | 'URLTest'

export type UrlTestHealth = 'unprobed' | 'healthy' | 'dead' | 'stale'

export interface GroupProxy extends ProxyBase {
  type: GroupType
  all: string[]
  /** Selector: current choice. URLTest: TCP incumbent. Absent for LoadBalance. */
  now?: string
  /** URLTest only. */
  udpNow?: string | null
  testUrl?: string
  health?: UrlTestHealth
}

export type Proxy = LeafProxy | RelayProxy | RejectProxy | GroupProxy

const GROUP_TYPES: readonly string[] = ['Selector', 'LoadBalance', 'URLTest']

export function isGroup(p: Proxy): p is GroupProxy {
  return GROUP_TYPES.includes(p.type)
}

export function isRelay(p: Proxy | undefined): p is RelayProxy {
  return p?.type === 'Relay' && Array.isArray((p as RelayProxy).all)
}

/** GET /proxies and GET /group (the latter holds groups only, as a list). */
export interface ProxiesResponse {
  proxies: Record<string, Proxy>
}

export interface GroupsResponse {
  proxies: GroupProxy[]
}

/** GET /proxies/:name/delay */
export interface DelayResult {
  delay: number
}

/** GET /group/:name/delay — member name → delay (ms), successes only. */
export type GroupDelayResult = Record<string, number>

/** One routing rule, projected per inbound and scope. */
export interface Rule {
  index: number
  /** Always "Shoes": the matcher lives in `payload`. */
  type: 'Shoes' | (string & {})
  /**
   * "<inbound> (<scope>): <criteria>". Since shoes 0.3.7 the criteria are the
   * expression as JSON with address leaves wrapped, `{"masks":"example.com"}`
   * or `{"all":[{"masks":[…]},{"network":["tcp"]}]}`; "match all" when the
   * rule has none.
   */
  payload: string
  /** Target: a group or chain name, "DIRECT" or "REJECT". */
  proxy: string
  size: number
  shoes: {
    inbound: string
    scope: string
    /** Rules inherited from an outer protocol layer. */
    inherited?: boolean
  }
}

export interface RulesResponse {
  rules: Rule[]
}

/** /traffic frame: rates in bytes/s plus lifetime totals. */
export interface TrafficFrame {
  up: number
  down: number
  upTotal: number
  downTotal: number
}

/** /memory frame: process RSS. */
export interface MemoryFrame {
  inuse: number
  oslimit: number
}

/** /logs?format=structured frame. */
export interface LogFrame {
  time: string
  level: Exclude<LogLevel, 'silent'>
  message: string
  fields: unknown[]
}

export interface LogEntry {
  /** Negative for a line from before the stream opened (hub, spec 36). */
  seq: number
  /** Null for what shoes wrote past its logger, like a panic, and for a mark. */
  level: LogFrame['level'] | null
  /** RFC 3339 UTC. */
  time: string
  message: string
  /** Not a line: shoes started here. */
  mark?: 'started'
}

export interface ConnectionMetadata {
  network: 'tcp' | 'udp'
  /** Inbound protocol. */
  type: string
  sourceIP: string
  sourcePort: string
  /** "" unless the destination was an IP literal. */
  destinationIP: string
  destinationPort: string
  /** Requested hostname, else "". */
  host: string
  sniffHost: string
  /** shoes 0.3.7: the sniffed UDP protocol, "stun" or "dtls", else "". */
  sniffProtocol?: '' | 'stun' | 'dtls' | (string & {})
  dnsMode: string
  /** Listener name (`name:` in config) or generated label. */
  inboundName: string
  process: string
  processPath: string
  remoteDestination: string
  /** Pre-fake-DNS destination, when one was restored. */
  shoesOriginalDestination: string
}

/** A setup note, present only with `connection_notes: true`. */
export interface ConnectionNote {
  elapsedUs: number
  phase: string
  text: string
}

/** Whose a connection is (utils/connection-users.ts). */
export interface ConnectionUser {
  id: string
  name: string
}

export interface Connection {
  id: string
  metadata: ConnectionMetadata
  upload: number
  download: number
  /** RFC 3339 UTC. */
  start: string
  /** Selected path, innermost (exit) first. Empty until routed. */
  chains: string[]
  providerChains: string[]
  rule: 'Shoes' | (string & {})
  rulePayload: string
  /** Config generation the connection was opened under; changes on reload. */
  shoesGeneration: number
  notes?: ConnectionNote[]
  /**
   * The panel's own, as `user` is; shoes sends neither. Whose place on a shared listener it came in
   * by: a user's id, or the position of a path (utils/user-listeners.ts).
   */
  seat?: string | number
  user?: ConnectionUser
}

/**
 * A WireGuard listener's client: its bytes since shoes started, in open and closed connections,
 * and when it last shook hands. One that has done neither isn't listed.
 */
export interface PeerTotals {
  /** The listener, as `inboundName` in its connections. */
  inbound: string
  publicKey: string
  upload: number
  download: number
  /** RFC 3339 UTC. */
  lastHandshake?: string
}

/** GET /connections snapshot and every /connections stream frame. */
export interface ConnectionsResponse {
  downloadTotal: number
  uploadTotal: number
  connections: Connection[]
  memory: number
  /** Only the fork's shoes, which the hub runs, has it. */
  shoesPeerTotals?: PeerTotals[]
}

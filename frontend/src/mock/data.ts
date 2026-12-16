import { matches, mockConfig, mockSetup, type MockInbound, type MockRule } from './config'
import { byDoors } from './doors'
import { mockPeerTotals } from './peers'
import type {
  Configs,
  Connection,
  ConnectionsResponse,
  DelaySample,
  GroupProxy,
  LeafProxy,
  LogFrame,
  MemoryFrame,
  Proxy,
  RejectProxy,
  RelayProxy,
  Rule,
  TrafficFrame,
  VersionInfo,
} from '../types/api'

// A simulated upstream shoes instance: named listeners, a selector, a
// url-test group and a load-balance group over four exits, a two-hop chain
// (a Relay node), and a connection table that churns over time. That is its
// setup in direct mode; with the mock hub, the hub's applied entries are
// (config.ts), read again whenever they change. Everything
// mutates in place on `tick()` so snapshots and streams agree with each other.
// Shapes were captured from shoes 0.3.7 (cfal/shoes).

export const mockVersion: VersionInfo = { version: 'shoes 0.3.8', meta: false }

// The mock "process" logs at debug: the Logs view's debug level has lines,
// and trace shows the "shoes is logging at debug" note.
export const mockConfigs: Configs = { mode: 'rule', 'mode-list': ['rule'], 'log-level': 'debug' }

export const PROBE_URL = 'https://www.gstatic.com/generate_204'

const INBOUNDS: MockInbound[] = [
  { name: 'reality', type: 'VLESS', network: 'tcp', weight: 5 },
  { name: 'hy2', type: 'hysteria2', network: 'udp', weight: 3 },
  { name: 'trojan', type: 'trojan', network: 'tcp', weight: 1 },
  { name: 'local-socks', type: 'Socks5', network: 'tcp', weight: 2 },
  { name: 'plain-ss', type: 'Shadowsocks', network: 'tcp', weight: 1 },
]

function leaf(name: string, type: string, udp = true): LeafProxy {
  return { name, type, udp, alive: true, history: [] }
}

const leaves: LeafProxy[] = [
  leaf('DIRECT', 'Direct'),
  leaf('hk-reality', 'VLESS', false),
  leaf('jp-tuic', 'tuic'),
  leaf('eu-hy2', 'hysteria2'),
  leaf('home-wg', 'wireguard'),
  // A listener with no rules leaves through shoes' default rule, whose unnamed direct client the
  // controller calls `client-<entry>-<n>` rather than DIRECT.
  leaf('client-11-1', 'Direct'),
]

const reject: RejectProxy = { name: 'REJECT', type: 'Reject', udp: false, alive: true, history: [] }

// A group's multi-hop member is its own Relay node (shoes 0.3.7): `via-home`
// is the selector member `{name: via-home, chain: [home-wg, hk-reality]}`, and
// `chain-3-3` an unnamed one in the URL-test group, named after its entry and
// position. `udp` follows the last hop.
const relays: RelayProxy[] = [
  { name: 'via-home', type: 'Relay', all: ['home-wg', 'hk-reality'], udp: false, alive: true, history: [] },
  { name: 'chain-3-3', type: 'Relay', all: ['home-wg', 'eu-hy2'], udp: true, alive: true, history: [] },
]

const groups: GroupProxy[] = [
  { name: 'proxy', type: 'Selector', all: ['hk-reality', 'jp-tuic', 'via-home', 'auto'], now: 'hk-reality', udp: false, alive: true, history: [] },
  {
    name: 'auto',
    type: 'URLTest',
    all: ['eu-hy2', 'home-wg', 'chain-3-3'],
    now: 'eu-hy2',
    udpNow: 'eu-hy2',
    testUrl: PROBE_URL,
    health: 'healthy',
    udp: true,
    alive: true,
    history: [],
  },
  { name: 'asia', type: 'LoadBalance', all: ['hk-reality', 'jp-tuic'], udp: true, alive: true, history: [] },
]

const rule = (inbound: string, expression: unknown, proxy: string): MockRule => ({ inbound, expression, criteria: JSON.stringify(expression), proxy })

// A rule's criteria as shoes 0.3.7 prints them: the expression as JSON, address leaves wrapped.
const AI = { masks: ['openai.com', 'chatgpt.com'] }
const VIDEO = { masks: ['netflix.com', 'nflxvideo.net'] }
const ANY = { masks: '0.0.0.0/0' }
const GITHUB_TCP = { all: [{ masks: ['github.com'] }, { network: ['tcp'] }] }

const rules: MockRule[] = [
  rule('reality', AI, 'auto'),
  rule('reality', VIDEO, 'asia'),
  rule('reality', { masks: '10.0.0.0/8' }, 'REJECT'),
  rule('reality', ANY, 'proxy'),
  rule('hy2', AI, 'auto'),
  rule('hy2', ANY, 'proxy'),
  rule('trojan', ANY, 'proxy'),
  rule('local-socks', GITHUB_TCP, 'proxy'),
  rule('local-socks', ANY, 'DIRECT'),
  // A listener with no traffic: the route flow draws it hollow.
  rule('ss-legacy', ANY, 'proxy'),
  // No rules of its own: shoes' default rule, through its unnamed direct client.
  rule('plain-ss', ANY, 'client-11-1'),
]

const payloadOf = (r: MockRule) => `${r.inbound} (${r.scope ?? 'root'}): ${r.criteria}`

export function mockRules(): Rule[] {
  sync()
  return rules.map((r, index) => ({ index, type: 'Shoes', payload: payloadOf(r), proxy: r.proxy, size: -1, shoes: { inbound: r.inbound, scope: r.scope ?? 'root', ...(r.inherited ? { inherited: true } : {}) } }))
}

// What the clients ask for; a listener's rules say where each goes.
const DESTINATIONS: Array<{ host: string; port: string }> = [
  { host: 'chat.openai.com', port: '443' },
  { host: 'api.openai.com', port: '443' },
  { host: 'www.netflix.com', port: '443' },
  { host: 'ipv4-c001.nflxvideo.net', port: '443' },
  { host: 'github.com', port: '443' },
  { host: 'objects.githubusercontent.com', port: '443' },
  { host: 'www.google.com', port: '443' },
  { host: 'time.apple.com', port: '123' },
  { host: '', port: '53' },
  // A UDP flow shoes 0.3.7 sniffs as STUN (sniffProtocol), for the connection drawer's row.
  { host: 'stun.l.google.com', port: '19302' },
]

const CLIENTS = ['203.0.113.24', '198.51.100.7', '192.0.2.181', '100.64.12.9']

let uploadTotal = 912_345_678
let downloadTotal = 8_123_456_789
let rss = 38_874_368
let lastTraffic = { up: 0, down: 0 }
// The config was reloaded once: long-lived connections from before carry
// generation 1 and show as pre-reload.
const generation = 2

/** Table size ceiling. Raise with VITE_MOCK_CONNECTIONS=4000 to load-test the Connections view. */
const MAX_CONNECTIONS = Math.max(8, Number(import.meta.env.VITE_MOCK_CONNECTIONS) || 40)
const MIN_CONNECTIONS = Math.min(8, MAX_CONNECTIONS)

const connections: Connection[] = []
/** Long-lived connections (SSH-like, streaming) that the churn never closes. */
const sticky = new Set<string>()

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)]
}

function pickInbound() {
  const total = INBOUNDS.reduce((n, i) => n + i.weight, 0)
  let r = Math.random() * total
  for (const i of INBOUNDS) {
    r -= i.weight
    if (r <= 0) return i
  }
  return INBOUNDS[0]
}

function groupByName(name: string) {
  return groups.find((g) => g.name === name)
}

function relayByName(name: string) {
  return relays.find((r) => r.name === name)
}

/**
 * Resolve a rule target to a chain, innermost (exit) first, like shoes. A
 * Relay member contributes its hops, last hop first, and not its own name:
 * a selector on `via-home` gives `[hk-reality, home-wg, proxy]`. A rule can
 * hold a chain or alternatives itself: `chain[a -> b]`, `routes[a | b]`.
 */
function resolveChain(target: string): string[] {
  const routes = /^routes\[(.*)\]$/.exec(target)
  if (routes) return resolveChain(pick(routes[1].split(/ \| (?![^[]*\])/)))
  const hops = /^chain\[(.*)\]$/.exec(target)
  if (hops) return hops[1].split(' -> ').reverse().flatMap(resolveChain)
  const pool = /^pool\[(.*)\]$/.exec(target)
  if (pool) return resolveChain(pick(pool[1].split(' | ')))
  const path: string[] = []
  let name = target
  for (let depth = 0; depth < 8; depth++) {
    const relay = relayByName(name)
    if (relay) {
      path.unshift(...[...relay.all].reverse().flatMap(resolveChain))
      break
    }
    path.unshift(name)
    const g = groupByName(name)
    if (!g) break
    name = g.type === 'LoadBalance' ? pick(g.all) : (g.now ?? g.all[0])
  }
  return path
}

function uuid(): string {
  return crypto.randomUUID()
}

function iso(ms: number): string {
  return new Date(ms).toISOString().replace('Z', '+00:00')
}

function setupNotes(c: Connection): Connection['notes'] {
  const exit = c.chains[0] ?? 'direct'
  return [
    { elapsedUs: 0, phase: 'accept', text: `${c.metadata.type} handshake from ${c.metadata.sourceIP}` },
    { elapsedUs: 180 + Math.floor(Math.random() * 400), phase: 'route', text: `matched ${c.rulePayload}` },
    { elapsedUs: 2_000 + Math.floor(Math.random() * 30_000), phase: 'connect', text: `dialed via ${exit}` },
    { elapsedUs: 40_000 + Math.floor(Math.random() * 120_000), phase: 'ready', text: 'relaying' },
  ]
}

/** A new connection, or null when no rule lets it out. */
function openConnection(ageSec = 0): Connection | null {
  if (!INBOUNDS.length) return null
  const inbound = pickInbound()
  const route = pick(DESTINATIONS)
  const network = ['53', '123', '19302'].includes(route.port) ? 'udp' : inbound.network
  // A client ends in one of the innermost layers, and its rules decide.
  const scopes = [...new Set(rules.filter((r) => r.inbound === inbound.name).map((r) => r.scope ?? 'root'))]
  const scope = pick(scopes.filter((s) => !scopes.some((x) => x.startsWith(`${s}/`))))
  const matched = rules.find((r) => r.inbound === inbound.name && (r.scope ?? 'root') === scope && matches(r.expression, { host: route.host, network }))
  if (!matched || matched.proxy === 'REJECT') return null
  const destination = route.port === '53' ? '1.1.1.1' : ''
  const host = route.host
  return {
    id: uuid(),
    start: iso(Date.now() - ageSec * 1000),
    metadata: {
      network,
      type: inbound.type,
      sourceIP: inbound.name === 'local-socks' ? '127.0.0.1' : pick(CLIENTS),
      sourcePort: String(40000 + Math.floor(Math.random() * 25000)),
      destinationIP: destination,
      destinationPort: route.port,
      host,
      sniffHost: '',
      sniffProtocol: route.port === '19302' ? 'stun' : '',
      dnsMode: 'normal',
      inboundName: inbound.name,
      process: '',
      processPath: '',
      remoteDestination: `${host || destination}:${route.port}`,
      shoesOriginalDestination: `${host || destination}:${route.port}`,
    },
    chains: resolveChain(matched.proxy),
    providerChains: [],
    rule: 'Shoes',
    rulePayload: payloadOf(matched),
    upload: Math.floor(Math.random() * 4000),
    download: Math.floor(Math.random() * 40000),
    shoesGeneration: generation,
  }
}

function withNotes(c: Connection): Connection {
  // As with `connection_notes: true` on some setups; the drawer draws a timeline.
  if (Math.random() < 0.35) c.notes = setupNotes(c)
  return c
}

function populate() {
  for (let i = 0; i < Math.max(18, Math.floor(MAX_CONNECTIONS * 0.9)); i++) {
    const c = openConnection(Math.floor(Math.random() * 900))
    if (c) connections.push(withNotes(c))
  }
  // A few long-lived ones, some from before the reload.
  for (let i = 0; i < Math.max(3, Math.floor(MAX_CONNECTIONS * 0.05)); i++) {
    const ageSec = 1800 + Math.floor(Math.random() * 7200)
    const c = openConnection(ageSec)
    if (!c) continue
    if (ageSec > 3600) c.shoesGeneration = generation - 1
    sticky.add(c.id)
    connections.push(withNotes(c))
  }
}
populate()

let synced = ''
const probed = new Set<string>()
/**
 * With the mock hub: its applied entries, when they changed since the last look. What keeps its name
 * keeps its history and its choice, and a connection whose rule or exit is gone closes.
 */
function sync() {
  const entries = mockConfig()
  if (!entries) return
  const key = JSON.stringify(entries)
  if (key === synced) return
  synced = key
  const next = mockSetup(entries)
  const keep = <T extends Proxy>(was: T[], now: T[]) => now.map((p) => ({ ...p, ...(({ history, extra, alive }) => ({ history, alive, ...(extra ? { extra } : {}) }))(was.find((x) => x.name === p.name) ?? p) }))
  const kept = groups.map((g) => ({ ...g }))
  INBOUNDS.splice(0, INBOUNDS.length, ...next.inbounds)
  leaves.splice(0, leaves.length, ...keep(leaves, [leaf('DIRECT', 'Direct'), ...next.leaves]))
  relays.splice(0, relays.length, ...keep(relays, next.relays))
  groups.splice(0, groups.length, ...keep(groups, next.groups))
  for (const g of groups) {
    const now = kept.find((x) => x.name === g.name && x.type === g.type)?.now
    if (now && g.all.includes(now)) g.now = now
  }
  rules.splice(0, rules.length, ...next.rules)
  const payloads = new Set(rules.map(payloadOf))
  const names = new Set([...leaves, ...groups].map((p) => p.name))
  for (let i = connections.length - 1; i >= 0; i--) {
    if (!payloads.has(connections[i].rulePayload) || connections[i].chains.some((n) => !names.has(n))) closeAt(i)
  }
  // A URL test probes its members as it starts.
  for (const g of groups) {
    if (g.type !== 'URLTest' || probed.has(g.name)) continue
    probed.add(g.name)
    probeMockGroup(g.name, g.testUrl ?? '')
  }
  if (connections.length < MIN_CONNECTIONS) populate()
}

/** Advance the simulation by one second. */
export function tick() {
  sync()
  // Churn: close a few, open a few, keep the table between 8 and 40.
  for (let i = connections.length - 1; i >= 0; i--) {
    if (Math.random() < 0.06 && connections.length > MIN_CONNECTIONS && !sticky.has(connections[i].id)) closeAt(i)
  }
  const opens = Math.floor(Math.random() * Math.max(3, MAX_CONNECTIONS * 0.07))
  for (let i = 0; i < opens && connections.length < MAX_CONNECTIONS; i++) {
    const c = openConnection()
    if (c) connections.push(withNotes(c))
  }

  // A video stream now and then makes the chart interesting.
  const burst = Math.random() < 0.15 ? 6 + Math.random() * 10 : 1
  let up = 0
  let down = 0
  for (const c of connections) {
    const du = Math.floor(Math.random() * 3000 * burst)
    const dd = Math.floor(Math.random() * 30000 * burst)
    c.upload += du
    c.download += dd
    up += du
    down += dd
  }
  uploadTotal += up
  downloadTotal += down
  rss = Math.max(30_000_000, rss + Math.floor((Math.random() - 0.48) * 400_000) + connections.length * 2000 - 30_000)
  lastTraffic = { up, down }
}

function closeAt(i: number) {
  sticky.delete(connections[i].id)
  connections.splice(i, 1)
}

export function mockConnections(): ConnectionsResponse {
  sync()
  return {
    uploadTotal,
    downloadTotal,
    memory: rss,
    shoesPeerTotals: mockPeerTotals(),
    connections: byDoors(connections.map((c) => ({ ...c, metadata: { ...c.metadata }, chains: [...c.chains], notes: c.notes && [...c.notes] }))),
  }
}

export function closeMockConnection(id: string) {
  // shoes cancels by id and answers 204 whether or not the id existed.
  const i = connections.findIndex((c) => c.id === id)
  if (i !== -1) closeAt(i)
}

export function closeAllMockConnections() {
  connections.length = 0
  sticky.clear()
}

export function mockTraffic(): TrafficFrame {
  return { ...lastTraffic, upTotal: uploadTotal, downTotal: downloadTotal }
}

/** Before shoes' first 1 s sample, a new socket's first frames are zeros. */
export function mockTrafficInitial(): TrafficFrame {
  return { up: 0, down: 0, upTotal: uploadTotal, downTotal: downloadTotal }
}

export function mockMemory(): MemoryFrame {
  return { inuse: rss, oslimit: 0 }
}

export function mockProxies(): Record<string, Proxy> {
  sync()
  const all: Record<string, Proxy> = {}
  for (const l of leaves) all[l.name] = cloneProxy(l)
  all.REJECT = { ...reject, history: [] }
  for (const g of groups) all[g.name] = cloneProxy(g)
  for (const r of relays) all[r.name] = cloneProxy(r)
  return all
}

export function mockGroups(): GroupProxy[] {
  sync()
  return groups.map((g) => cloneProxy(g))
}

function cloneProxy<T extends Proxy>(p: T): T {
  return JSON.parse(JSON.stringify(p)) as T
}

export function findMockProxy(name: string): Proxy | undefined {
  return mockProxies()[name]
}

/** PUT /proxies/:name. Returns an error message, or null on success. */
export function selectMockProxy(group: string, name: string): { status: number; message: string } | null {
  sync()
  const g = groupByName(group)
  if (!g && !leaves.some((l) => l.name === group) && !relayByName(group) && group !== 'REJECT') return { status: 404, message: 'Not found' }
  if (!g || g.type !== 'Selector') return { status: 400, message: 'Must be a Selector' }
  if (!g.all.includes(name)) return { status: 400, message: 'member does not belong to selector' }
  g.now = name
  return null
}

// ── Delay probes ──

const BASE_DELAY: Record<string, number> = {
  DIRECT: 18,
  'hk-reality': 62,
  'jp-tuic': 84,
  'eu-hy2': 41,
  'home-wg': 120,
}

/** A server of the hub's answers in a time of its own, the same each time. */
const baseDelay = (name: string) => BASE_DELAY[name] ?? 30 + ([...name].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 997, 7) % 160)

function recordSample(p: LeafProxy | GroupProxy | RelayProxy, url: string, delay: number) {
  const sample: DelaySample = { time: iso(Date.now()), delay }
  p.history = [...p.history, sample].slice(-10)
  p.alive = delay > 0
  const extra = (p.extra ??= {})
  const entry = (extra[url] ??= { alive: true, history: [] })
  entry.history = [...entry.history, sample].slice(-10)
  entry.alive = delay > 0
}

/** One leaf probe: a delay in ms, or null on failure. home-wg flakes. */
export type MockProbe = number | 'failed' | 'timeout'

/** What a request through a node takes: a group goes through the member a connection would, a Relay through each hop. */
function measure(name: string): MockProbe {
  const group = groupByName(name)
  if (group) return measure(group.now ?? group.all[Math.floor(Math.random() * group.all.length)])
  const relay = relayByName(name)
  if (relay) {
    let total = 0
    for (const hop of relay.all) {
      const r = measure(hop)
      if (typeof r !== 'number') return r
      total += r
    }
    return total
  }
  if (!leaves.some((x) => x.name === name)) return 'failed'
  if (name === 'home-wg' && Math.random() < 0.3) return 'failed'
  if (name === 'jp-tuic' && Math.random() < 0.15) return 'timeout'
  return Math.round(baseDelay(name) * (0.8 + Math.random() * 0.5))
}

/**
 * One node probe: a delay, or how it went wrong (503 failed, 504 timeout). Like shoes, only the name
 * asked for keeps the sample, never the server a group or a chain went through.
 */
export function probeMockNode(name: string, url: string): MockProbe {
  sync()
  const r = measure(name)
  const node = groupByName(name) ?? relayByName(name) ?? leaves.find((x) => x.name === name)
  if (node) recordSample(node, url, typeof r === 'number' ? r : 0)
  return r
}

export function probeMockGroup(name: string, url: string): Record<string, number> | null {
  const g = groupByName(name)
  if (!g) return null
  const out: Record<string, number> = {}
  for (const member of g.all) {
    const r = probeMockNode(member, url)
    if (typeof r === 'number') out[member] = r
  }
  // A URL-test group moves to its fastest healthy member, as shoes does.
  if (g.type === 'URLTest') {
    const best = Object.entries(out).sort((a, b) => a[1] - b[1])[0]
    g.health = best ? 'healthy' : 'dead'
    g.alive = !!best
    if (best) {
      g.now = best[0]
      g.udpNow = best[0]
    }
  }
  return out
}

// ── Logs ──

const LOG_TEMPLATES: Array<() => { level: LogFrame['level']; message: string }> = [
  () => {
    const c = connections[connections.length - 1]
    return {
      level: 'info',
      message: c
        ? `${c.metadata.sourceIP}:${c.metadata.sourcePort} -> ${c.metadata.host || c.metadata.destinationIP}:${c.metadata.destinationPort} via ${c.chains.join(' < ')}`
        : 'accepted connection',
    }
  },
  () => ({ level: 'debug', message: `resolved ${pick(DESTINATIONS).host || 'example.com'} in ${2 + Math.floor(Math.random() * 40)}ms` }),
  () => ({ level: 'warning', message: 'auto: home-wg probe timed out after 5000ms' }),
  () => ({
    level: 'error',
    message: `${pick(CLIENTS)}:${40000 + Math.floor(Math.random() * 25000)} finished with error: Os { code: 54, kind: ConnectionReset, message: "Connection reset by peer" }`,
  }),
]

export function generateLogFrame(): LogFrame {
  // Weighted: mostly info/debug, occasional warning, rare error.
  const r = Math.random()
  const t = r < 0.5 ? LOG_TEMPLATES[0] : r < 0.85 ? LOG_TEMPLATES[1] : r < 0.95 ? LOG_TEMPLATES[2] : LOG_TEMPLATES[3]
  const e = t()
  return { time: iso(Date.now()), level: e.level, message: e.message, fields: [] }
}

export const LOG_LEVEL_RANK: Record<string, number> = { silent: -1, error: 0, warning: 1, info: 2, debug: 3, trace: 4 }

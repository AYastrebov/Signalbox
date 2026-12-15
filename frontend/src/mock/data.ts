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

// A simulated upstream shoes instance: four named listeners, a selector, a
// url-test group and a load-balance group over four exits, a two-hop chain
// (a Relay node), and a connection table that churns over time. Everything
// mutates in place on `tick()` so snapshots and streams agree with each other.
// Shapes were captured from shoes 0.3.7 (cfal/shoes).

export const mockVersion: VersionInfo = { version: 'shoes 0.3.8', meta: false }

// The mock "process" logs at debug: the Logs view's debug level has lines,
// and trace shows the "shoes is logging at debug" note.
export const mockConfigs: Configs = { mode: 'rule', 'mode-list': ['rule'], 'log-level': 'debug' }

export const PROBE_URL = 'https://www.gstatic.com/generate_204'

const INBOUNDS = [
  { name: 'reality', type: 'VLESS', network: 'tcp' as const, weight: 5 },
  { name: 'hy2', type: 'hysteria2', network: 'udp' as const, weight: 3 },
  { name: 'trojan', type: 'trojan', network: 'tcp' as const, weight: 1 },
  { name: 'local-socks', type: 'Socks5', network: 'tcp' as const, weight: 2 },
  { name: 'plain-ss', type: 'Shadowsocks', network: 'tcp' as const, weight: 1 },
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

function rule(index: number, inbound: string, criteria: string, proxy: string): Rule {
  return {
    index,
    type: 'Shoes',
    payload: `${inbound} (root): ${criteria}`,
    proxy,
    size: -1,
    shoes: { inbound, scope: 'root' },
  }
}

/** A rule's criteria as shoes 0.3.7 prints them: the expression as JSON, address leaves wrapped. */
const masks = (m: string | string[]) => JSON.stringify({ masks: m })
const AI = masks(['openai.com', 'chatgpt.com'])
const VIDEO = masks(['netflix.com', 'nflxvideo.net'])
const ANY = masks('0.0.0.0/0')
const GITHUB_TCP = JSON.stringify({ all: [{ masks: ['github.com'] }, { network: ['tcp'] }] })

export const mockRules: Rule[] = [
  rule(0, 'reality', AI, 'auto'),
  rule(1, 'reality', VIDEO, 'asia'),
  rule(2, 'reality', masks('10.0.0.0/8'), 'REJECT'),
  rule(3, 'reality', ANY, 'proxy'),
  rule(4, 'hy2', AI, 'auto'),
  rule(5, 'hy2', ANY, 'proxy'),
  rule(6, 'trojan', ANY, 'proxy'),
  rule(7, 'local-socks', GITHUB_TCP, 'proxy'),
  rule(8, 'local-socks', ANY, 'DIRECT'),
  // A listener with no traffic: the route flow draws it hollow.
  rule(9, 'ss-legacy', ANY, 'proxy'),
  // No rules of its own: shoes' default rule, through its unnamed direct client.
  rule(10, 'plain-ss', ANY, 'client-11-1'),
]

// Where a connection to a given host ends up. `target` is the rule's proxy;
// the chain is resolved through the groups at open time.
const ROUTES: Array<{ host: string; port: string; target: string; criteria: string }> = [
  { host: 'chat.openai.com', port: '443', target: 'auto', criteria: AI },
  { host: 'api.openai.com', port: '443', target: 'auto', criteria: AI },
  { host: 'www.netflix.com', port: '443', target: 'asia', criteria: VIDEO },
  { host: 'ipv4-c001.nflxvideo.net', port: '443', target: 'asia', criteria: VIDEO },
  { host: 'github.com', port: '443', target: 'proxy', criteria: ANY },
  { host: 'objects.githubusercontent.com', port: '443', target: 'proxy', criteria: ANY },
  { host: 'www.google.com', port: '443', target: 'proxy', criteria: ANY },
  { host: 'time.apple.com', port: '123', target: 'proxy', criteria: ANY },
  { host: '', port: '53', target: 'DIRECT', criteria: ANY },
  // A UDP flow shoes 0.3.7 sniffs as STUN (sniffProtocol), for the connection drawer's row.
  { host: 'stun.l.google.com', port: '19302', target: 'DIRECT', criteria: ANY },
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
 * a selector on `via-home` gives `[hk-reality, home-wg, proxy]`.
 */
function resolveChain(target: string): string[] {
  const path: string[] = []
  let name = target
  for (let depth = 0; depth < 8; depth++) {
    const relay = relayByName(name)
    if (relay) {
      path.unshift(...[...relay.all].reverse())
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

function openConnection(ageSec = 0): Connection {
  const inbound = pickInbound()
  let route = pick(ROUTES)
  // local-socks only proxies github; everything else from it goes direct.
  if (inbound.name === 'local-socks' && route.target !== 'DIRECT') {
    route = route.host.includes('github')
      ? { ...route, criteria: GITHUB_TCP }
      : { ...route, target: 'DIRECT', criteria: ANY }
  }
  // plain-ss has no rules of its own.
  if (inbound.name === 'plain-ss') route = { ...route, target: 'client-11-1', criteria: ANY }
  const destination = route.port === '53' ? '1.1.1.1' : ''
  const host = route.host
  return {
    id: uuid(),
    start: iso(Date.now() - ageSec * 1000),
    metadata: {
      network: ['53', '123', '19302'].includes(route.port) ? 'udp' : inbound.network,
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
    chains: resolveChain(route.target),
    providerChains: [],
    rule: 'Shoes',
    rulePayload: `${inbound.name} (root): ${route.criteria}`,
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

for (let i = 0; i < Math.max(18, Math.floor(MAX_CONNECTIONS * 0.9)); i++) {
  const c = withNotes(openConnection(Math.floor(Math.random() * 900)))
  connections.push(c)
}
// A few long-lived ones, some from before the reload.
for (let i = 0; i < Math.max(3, Math.floor(MAX_CONNECTIONS * 0.05)); i++) {
  const ageSec = 1800 + Math.floor(Math.random() * 7200)
  const c = withNotes(openConnection(ageSec))
  if (ageSec > 3600) c.shoesGeneration = generation - 1
  sticky.add(c.id)
  connections.push(c)
}

/** Advance the simulation by one second. */
export function tick() {
  // Churn: close a few, open a few, keep the table between 8 and 40.
  for (let i = connections.length - 1; i >= 0; i--) {
    if (Math.random() < 0.06 && connections.length > MIN_CONNECTIONS && !sticky.has(connections[i].id)) closeAt(i)
  }
  const opens = Math.floor(Math.random() * Math.max(3, MAX_CONNECTIONS * 0.07))
  for (let i = 0; i < opens && connections.length < MAX_CONNECTIONS; i++) connections.push(withNotes(openConnection()))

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
  const all: Record<string, Proxy> = {}
  for (const l of leaves) all[l.name] = cloneProxy(l)
  all.REJECT = { ...reject, history: [] }
  for (const g of groups) all[g.name] = cloneProxy(g)
  for (const r of relays) all[r.name] = cloneProxy(r)
  return all
}

export function mockGroups(): GroupProxy[] {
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

/** One node probe: a delay, or how it went wrong (503 failed, 504 timeout). */
export function probeMockLeaf(name: string, url: string): MockProbe {
  const relay = relayByName(name)
  // shoes 0.3.7 probes a Relay's whole path: here, each hop in turn.
  if (relay) {
    let total = 0
    for (const hop of relay.all) {
      const r = probeMockLeaf(hop, url)
      if (typeof r !== 'number') {
        recordSample(relay, url, 0)
        return r
      }
      total += r
    }
    recordSample(relay, url, total)
    return total
  }
  const l = leaves.find((x) => x.name === name)
  if (!l || BASE_DELAY[name] === undefined) return 'failed'
  const failed = name === 'home-wg' && Math.random() < 0.3
  const timedOut = !failed && name === 'jp-tuic' && Math.random() < 0.15
  const delay = failed || timedOut ? 0 : Math.round(BASE_DELAY[name] * (0.8 + Math.random() * 0.5))
  recordSample(l, url, delay)
  return failed ? 'failed' : timedOut ? 'timeout' : delay
}

export function probeMockGroup(name: string, url: string): Record<string, number> | null {
  const g = groupByName(name)
  if (!g) return null
  const out: Record<string, number> = {}
  for (const member of g.all) {
    const sub = groupByName(member)
    const r = sub ? (Object.values(probeMockGroup(member, url) ?? {})[0] ?? 'failed') : probeMockLeaf(member, url)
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
  () => ({ level: 'debug', message: `resolved ${pick(ROUTES).host || 'example.com'} in ${2 + Math.floor(Math.random() * 40)}ms` }),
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

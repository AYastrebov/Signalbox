import type {
  Configs,
  Connection,
  ConnectionsResponse,
  LeafProxy,
  GroupProxy,
  Proxy,
  LogFrame,
  MemoryFrame,
  Rule,
  TrafficFrame,
  VersionInfo,
} from '../types/api'

// A simulated shoes instance: four listeners, six exits, two load-balance
// groups, and a connection table that churns over time. Everything mutates in
// place on `tick()` so snapshots and streams agree with each other.

export const mockVersion: VersionInfo = { version: '0.5.2', meta: true }

export const mockConfigs: Configs = {
  port: 0,
  'socks-port': 1080,
  'mixed-port': 0,
  'redir-port': 0,
  'tproxy-port': 0,
  'allow-lan': true,
  'bind-address': '*',
  mode: 'rule',
  'log-level': 'info',
  ipv6: true,
  tun: { enable: false },
}

const INBOUNDS = [
  { label: 'vless@0.0.0.0:443', type: 'vless', network: 'tcp' as const, weight: 5 },
  { label: 'hysteria2@[::]:443', type: 'hysteria2', network: 'udp' as const, weight: 3 },
  { label: 'trojan@0.0.0.0:8443', type: 'trojan', network: 'tcp' as const, weight: 1 },
  { label: 'socks5@127.0.0.1:1080', type: 'socks5', network: 'tcp' as const, weight: 2 },
]

function leaf(name: string, type: string, udp = true): LeafProxy {
  return { name, type, udp, alive: true, history: [], extra: {}, upload: 0, download: 0 }
}

const leaves: LeafProxy[] = [
  leaf('direct', 'Direct'),
  leaf('hk-reality', 'Vless'),
  leaf('jp-tuic', 'Tuic'),
  leaf('eu-hy2', 'Hysteria2'),
  leaf('home-wg', 'WireGuard'),
  leaf('ru-awg', 'AmneziaWG'),
]

const groups: GroupProxy[] = [
  { name: 'asia', type: 'LoadBalance', now: '', all: ['hk-reality', 'jp-tuic'], udp: true, history: [], alive: true },
  { name: 'eu', type: 'LoadBalance', now: '', all: ['eu-hy2', 'home-wg'], udp: true, history: [], alive: true },
]

export const mockRules: Rule[] = [
  { type: 'DomainSuffix', payload: 'openai.com', proxy: 'eu', size: -1 },
  { type: 'DomainSuffix', payload: 'netflix.com', proxy: 'asia', size: -1 },
  { type: 'RuleSet', payload: '3 masks, sets: geosite-ru', proxy: 'ru-awg', size: -1 },
  { type: 'IPCIDR', payload: '10.0.0.0/8', proxy: 'REJECT', size: -1 },
  { type: 'IPCIDR6', payload: 'fc00::/7', proxy: 'REJECT', size: -1 },
  { type: 'DomainSuffix', payload: 'github.com', proxy: 'hk-reality', size: -1 },
  { type: 'Match', payload: '', proxy: 'direct', size: -1 },
]

// Where a connection to a given host ends up: [exit, group?] and the rule.
const ROUTES: Array<{ host: string; port: string; chains: string[]; rule: Rule['type']; payload: string }> = [
  { host: 'chat.openai.com', port: '443', chains: ['eu-hy2', 'eu'], rule: 'DomainSuffix', payload: 'openai.com' },
  { host: 'api.openai.com', port: '443', chains: ['home-wg', 'eu'], rule: 'DomainSuffix', payload: 'openai.com' },
  { host: 'www.netflix.com', port: '443', chains: ['hk-reality', 'asia'], rule: 'DomainSuffix', payload: 'netflix.com' },
  { host: 'ipv4-c001.nflxvideo.net', port: '443', chains: ['jp-tuic', 'asia'], rule: 'DomainSuffix', payload: 'netflix.com' },
  { host: 'yandex.ru', port: '443', chains: ['ru-awg'], rule: 'RuleSet', payload: '3 masks, sets: geosite-ru' },
  { host: 'gosuslugi.ru', port: '443', chains: ['ru-awg'], rule: 'RuleSet', payload: '3 masks, sets: geosite-ru' },
  { host: 'github.com', port: '443', chains: ['hk-reality'], rule: 'DomainSuffix', payload: 'github.com' },
  { host: 'objects.githubusercontent.com', port: '443', chains: ['hk-reality'], rule: 'DomainSuffix', payload: 'github.com' },
  { host: 'www.google.com', port: '443', chains: ['direct'], rule: 'Match', payload: '' },
  { host: 'time.apple.com', port: '123', chains: ['direct'], rule: 'Match', payload: '' },
  { host: '', port: '53', chains: ['direct'], rule: 'Match', payload: '' },
]

const CLIENTS = ['203.0.113.24', '198.51.100.7', '192.0.2.181', '100.64.12.9', '127.0.0.1']

let nextId = 48200
let uploadTotal = 912_345_678
let downloadTotal = 8_123_456_789
let rss = 18_874_368
let lastTraffic: TrafficFrame = { up: 0, down: 0 }
const startedAt = Date.now()

const connections: Connection[] = []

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

function isoSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

function openConnection(ageSec = 0): Connection {
  const inbound = pickInbound()
  const route = pick(ROUTES)
  const ip = /^\d/.test(route.host) ? route.host : ''
  return {
    id: String(nextId++),
    metadata: {
      network: route.port === '53' || route.port === '123' ? 'udp' : inbound.network,
      type: inbound.type,
      sourceIP: inbound.label.startsWith('socks5@127') ? '127.0.0.1' : pick(CLIENTS),
      sourcePort: String(40000 + Math.floor(Math.random() * 25000)),
      destinationIP: route.port === '53' ? '1.1.1.1' : ip,
      destinationPort: route.port,
      host: route.host,
      dnsMode: 'normal',
      processPath: '',
      specialProxy: '',
      inboundName: inbound.label,
    },
    upload: Math.floor(Math.random() * 4000),
    download: Math.floor(Math.random() * 40000),
    start: isoSeconds(Date.now() - ageSec * 1000),
    chains: route.chains,
    rule: route.rule,
    rulePayload: route.payload,
  }
}

for (let i = 0; i < 18; i++) connections.push(openConnection(Math.floor(Math.random() * 900)))

// Seed some lifetime counters so the outbounds view isn't all zeros.
for (const l of leaves) {
  l.upload = Math.floor(Math.random() * 400_000_000)
  l.download = l.upload * (4 + Math.random() * 8)
}

/** Advance the simulation by one second. */
export function tick() {
  // Churn: close a few, open a few, keep the table between 8 and 40.
  for (let i = connections.length - 1; i >= 0; i--) {
    if (Math.random() < 0.06 && connections.length > 8) connections.splice(i, 1)
  }
  const opens = Math.floor(Math.random() * 3)
  for (let i = 0; i < opens && connections.length < 40; i++) connections.push(openConnection())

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
    const exit = leaves.find((l) => l.name === c.chains[0])
    if (exit) {
      exit.upload += du
      exit.download += dd
    }
  }
  uploadTotal += up
  downloadTotal += down
  rss = Math.max(12_000_000, rss + Math.floor((Math.random() - 0.48) * 400_000) + connections.length * 2000 - 30_000)
  lastTraffic = { up, down }
}

export function mockConnections(): ConnectionsResponse {
  return {
    downloadTotal,
    uploadTotal,
    connections: connections.map((c) => ({ ...c, metadata: { ...c.metadata }, chains: [...c.chains] })),
    memory: rss,
    untracked: 0,
  }
}

export function closeMockConnection(id: string): boolean {
  const i = connections.findIndex((c) => c.id === id)
  if (i === -1) return false
  connections.splice(i, 1)
  return true
}

export function closeAllMockConnections() {
  connections.length = 0
}

export function mockTraffic(): TrafficFrame {
  return { ...lastTraffic }
}

export function mockMemory(): MemoryFrame {
  return { inuse: rss, oslimit: 0 }
}

export function mockProxies(): Record<string, Proxy> {
  const all: Record<string, Proxy> = {}
  for (const l of leaves) all[l.name] = { ...l }
  for (const g of groups) all[g.name] = { ...g, all: [...g.all] }
  const names = leaves.map((l) => l.name).sort()
  all.GLOBAL = { name: 'GLOBAL', type: 'Selector', now: names[0] ?? '', all: names, udp: true, history: [], alive: true }
  return all
}

export function mockGroups(): Record<string, Proxy> {
  const all = mockProxies()
  return Object.fromEntries(Object.entries(all).filter(([, p]) => 'all' in p))
}

export function mockUptimeSeconds(): number {
  return Math.floor((Date.now() - startedAt) / 1000) + 3 * 86400 + 4 * 3600
}

// ── Logs ──

const LOG_TEMPLATES: Array<() => { level: LogFrame['type']; category: string; tag: string; target: string; msg: string }> = [
  () => {
    const c = connections[connections.length - 1]
    return {
      level: 'info',
      category: 'inbound',
      tag: '',
      target: 'shoes::tcp::tcp_server',
      msg: c ? `accepted ${c.metadata.sourceIP}:${c.metadata.sourcePort} on ${c.metadata.inboundName}` : 'accepted',
    }
  },
  () => {
    const r = pick(ROUTES)
    return {
      level: 'debug',
      category: 'router',
      tag: '',
      target: 'shoes::client_proxy_selector',
      msg: `${r.host || '1.1.1.1'}:${r.port} matched ${r.rule}(${r.payload || '*'}) -> ${r.chains.join(' via ')}`,
    }
  },
  () => ({
    level: 'debug',
    category: 'dns',
    tag: '',
    target: 'shoes::dns',
    msg: `resolved ${pick(ROUTES).host || 'example.com'} in ${2 + Math.floor(Math.random() * 40)}ms`,
  }),
  () => ({
    level: 'warning',
    category: 'outbound',
    tag: '',
    target: 'shoes::tcp::tcp_handler',
    msg: `eu-hy2: handshake timed out after 10s, retrying via home-wg`,
  }),
  () => ({
    level: 'error',
    category: 'inbound',
    tag: '',
    target: 'shoes::vless::vless_server_handler',
    msg: `${pick(CLIENTS)}: unknown user id, closing`,
  }),
]

function localIso(d = new Date()): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

const LEVEL_TAG: Record<LogFrame['type'], string> = { error: 'ERROR', warning: 'WARN', info: 'INFO', debug: 'DEBUG' }

function frame(level: LogFrame['type'], category: string, tag: string, target: string, msg: string, at?: Date): LogFrame {
  return { type: level, payload: `${category}[${tag}]: [${localIso(at)} ${LEVEL_TAG[level]} ${target}] ${msg}` }
}

export function generateLogFrame(): LogFrame {
  // Weighted: mostly info/debug, occasional warning, rare error.
  const r = Math.random()
  const t = r < 0.45 ? LOG_TEMPLATES[0] : r < 0.75 ? LOG_TEMPLATES[1] : r < 0.92 ? LOG_TEMPLATES[2] : r < 0.98 ? LOG_TEMPLATES[3] : LOG_TEMPLATES[4]
  const e = t()
  return frame(e.level, e.category, e.tag, e.target, e.msg)
}

export function mockLogBacklog(): LogFrame[] {
  const now = Date.now()
  const lines: LogFrame[] = [
    frame('info', 'runtime', 'shoes::main', 'shoes::main', 'shoes 0.5.2 starting with 4 threads', new Date(now - 90_000)),
    frame('info', 'runtime', 'shoes::main', 'shoes::main', 'loaded 2 config files (main.yaml, panel.shoes.yaml)', new Date(now - 89_500)),
    frame('info', 'runtime', 'shoes::clash_api', 'shoes::clash_api', 'controller listening on 127.0.0.1:9090', new Date(now - 89_000)),
  ]
  for (let i = 0; i < 40; i++) {
    const f = generateLogFrame()
    // Backdate: swap the timestamp inside `category[tag]: [<ts> LEVEL …]`.
    const ts = localIso(new Date(now - 60_000 + i * 1400))
    lines.push({ ...f, payload: f.payload.replace(/^(\w+\[[^\]]*\]: \[)\S+ /, `$1${ts} `) })
  }
  return lines
}

export const LOG_LEVEL_RANK: Record<string, number> = { error: 0, warning: 1, info: 2, debug: 3, trace: 3 }

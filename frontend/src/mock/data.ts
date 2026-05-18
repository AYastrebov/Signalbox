import type {
  ServerInfo,
  PeerInfo,
  PeerDetail,
  TunnelInfo,
  StatsSnapshot,
  SystemStats,
  VersionInfo,
  ServiceInfo,
  LogLine,
  LogLevel,
} from '../types/api'

const now = new Date()
const recentHandshake = new Date(now.getTime() - 45_000).toISOString()
const oldHandshake = new Date(now.getTime() - 7200_000).toISOString()

export const mockServerInfo: ServerInfo = {
  mode: 'server',
  tunnels: ['wg0'],
  uptime: '259200.50s',
  version: {
    amneziawg_tools: 'v1.0.20260223',
    amneziawg_go: 'v0.2.18',
  },
  server_url: 'vpn.example.com',
  server_port: '51820',
  internal_subnet: '10.13.13.0',
  public_key: 'sB5vMfT3GQx1K+0YFwMvJiGPfVhU0eLsM9JKbwNXY1c=',
  awg_params: {
    version: '2.0',
    jc: '5',
    jmin: '50',
    jmax: '200',
    s1: '86',
    s2: '12',
    h1: '90666522-140666522',
    h2: '536870912-586870912',
    h3: '1073741824-1123741824',
    h4: '1610612736-1660612736',
  },
}

export const mockVersionInfo: VersionInfo = {
  amneziawg_tools: 'v1.0.20260223',
  amneziawg_go: 'v0.2.18',
}

export const mockServices: ServiceInfo[] = [
  { name: 'svc-amneziawg', status: 'up', uptime_seconds: 3601 },
  { name: 'svc-coredns', status: 'up', uptime_seconds: 3600 },
  { name: 'svc-awg-api', status: 'up', uptime_seconds: 3600 },
]

export const mockPeers: PeerInfo[] = [
  {
    id: 'peer1',
    name: '1',
    public_key: 'aF3xR9tK7Wp5mN2vLqYh8bZcUdXw4jEi6sGo0HlCfDk=',
    address: '10.13.13.2',
    has_config: true,
    has_qr: true,
  },
  {
    id: 'peer2',
    name: '2',
    public_key: 'kP7qW2eR5tY8uI1oA3sD6fG9hJ0lZ4xC7vB2nM5wQk=',
    address: '10.13.13.3',
    has_config: true,
    has_qr: true,
  },
  {
    id: 'peer_laptop',
    name: 'laptop',
    public_key: 'mN3bV6cX9zA2sD5fG8hJ1kL4pO7iU0yT3rE6wQ9uPk=',
    address: '10.13.13.4',
    has_config: true,
    has_qr: true,
  },
  {
    id: 'peer_phone',
    name: 'phone',
    public_key: 'wE4rT7yU0iO3pA6sD9fG2hJ5kL8zX1cV4bN7mQ0lPk=',
    address: '10.13.13.5',
    has_config: true,
    has_qr: true,
  },
  {
    id: 'peer_tablet',
    name: 'tablet',
    public_key: 'qA8sD1fG4hJ7kL0zX3cV6bN9mQ2wE5rT8yU1iO4pPk=',
    address: '10.13.13.6',
    has_config: true,
    has_qr: false,
  },
]

export const mockTunnels: TunnelInfo[] = [
  {
    name: 'wg0',
    interface: {
      public_key: 'sB5vMfT3GQx1K+0YFwMvJiGPfVhU0eLsM9JKbwNXY1c=',
      listen_port: 51820,
    },
    peers: [
      {
        public_key: 'aF3xR9tK7Wp5mN2vLqYh8bZcUdXw4jEi6sGo0HlCfDk=',
        endpoint: '203.0.113.10:48721',
        allowed_ips: '10.13.13.2/32',
        latest_handshake: recentHandshake,
        transfer_rx: 156_237_824,
        transfer_tx: 1_847_293_952,
      },
      {
        public_key: 'kP7qW2eR5tY8uI1oA3sD6fG9hJ0lZ4xC7vB2nM5wQk=',
        endpoint: '198.51.100.25:51820',
        allowed_ips: '10.13.13.3/32',
        latest_handshake: recentHandshake,
        transfer_rx: 42_891_264,
        transfer_tx: 398_721_024,
      },
      {
        public_key: 'mN3bV6cX9zA2sD5fG8hJ1kL4pO7iU0yT3rE6wQ9uPk=',
        endpoint: '192.0.2.100:39182',
        allowed_ips: '10.13.13.4/32',
        latest_handshake: oldHandshake,
        transfer_rx: 8_192_000,
        transfer_tx: 24_576_000,
      },
      {
        public_key: 'wE4rT7yU0iO3pA6sD9fG2hJ5kL8zX1cV4bN7mQ0lPk=',
        endpoint: '100.64.0.1:12345',
        allowed_ips: '10.13.13.5/32',
        latest_handshake: recentHandshake,
        transfer_rx: 512_000,
        transfer_tx: 2_048_000,
      },
      {
        public_key: 'qA8sD1fG4hJ7kL0zX3cV6bN9mQ2wE5rT8yU1iO4pPk=',
        endpoint: '',
        allowed_ips: '10.13.13.6/32',
        latest_handshake: undefined,
        transfer_rx: 0,
        transfer_tx: 0,
      },
    ],
  },
]

const mockPeerConfig = `[Interface]
PrivateKey = MOCK_PRIVATE_KEY_BASE64
Address = 10.13.13.2
DNS = 10.13.13.1

Jc = 5
Jmin = 50
Jmax = 200
S1 = 86
S2 = 12
H1 = 90666522-140666522
H2 = 536870912-586870912
H3 = 1073741824-1123741824
H4 = 1610612736-1660612736

[Peer]
PublicKey = sB5vMfT3GQx1K+0YFwMvJiGPfVhU0eLsM9JKbwNXY1c=
PresharedKey = MOCK_PRESHARED_KEY_BASE64
Endpoint = vpn.example.com:51820
AllowedIPs = 0.0.0.0/0, ::/0
`

export function mockPeerDetail(id: string): PeerDetail | null {
  const peer = mockPeers.find((p) => p.id === id)
  if (!peer) return null

  const tunnelPeer = mockTunnels[0]?.peers.find((p) => p.public_key === peer.public_key)

  return {
    ...peer,
    config: mockPeerConfig.replace('10.13.13.2', peer.address || '10.13.13.2'),
    stats: tunnelPeer || undefined,
  }
}

let rxDrift = 0
let txDrift = 0

// Load average drifts slowly between 0.2 and 1.8 on a 4-core mock host
let loadBase = 0.42
let loadDir = 1

function mockSystemStats(): SystemStats {
  loadBase += loadDir * (Math.random() * 0.08)
  if (loadBase > 1.6) loadDir = -1
  if (loadBase < 0.2) loadDir = 1
  loadBase = Math.max(0.05, Math.min(2.4, loadBase))

  const cores = 4
  const totalMem = 2_147_483_648
  const usedMem = Math.floor(totalMem * (0.42 + Math.random() * 0.08))
  const memPct = Math.round((usedMem / totalMem) * 1000) / 10
  const totalDisk = 21_474_836_480
  const usedDisk = Math.floor(totalDisk * 0.37)
  const diskPct = Math.round((usedDisk / totalDisk) * 1000) / 10
  const load1 = Math.round(loadBase * 100) / 100
  const load5 = Math.round((loadBase * 0.85) * 100) / 100
  const load15 = Math.round((loadBase * 0.72) * 100) / 100

  return {
    cpu: { load_1m: load1, load_5m: load5, load_15m: load15, cores },
    memory: { total_bytes: totalMem, used_bytes: usedMem, used_percent: memPct },
    disk: { path: '/config', total_bytes: totalDisk, used_bytes: usedDisk, used_percent: diskPct },
    uptime_seconds: 3601.5,
  }
}

export function mockStatsSnapshot(): StatsSnapshot {
  rxDrift += Math.floor(Math.random() * 50_000)
  txDrift += Math.floor(Math.random() * 120_000)

  const tunnels = mockTunnels.map((t) => ({
    ...t,
    peers: t.peers.map((p) => ({
      ...p,
      transfer_rx: p.transfer_rx + rxDrift,
      transfer_tx: p.transfer_tx + txDrift,
    })),
  }))

  return {
    data: tunnels,
    system: mockSystemStats(),
    timestamp: new Date().toISOString(),
  }
}

export { mockSystemStats }

// --- Mock logs ---

const LOG_SOURCES = ['awg', 'api', 'coredns', 's6'] as const
const LOG_TEMPLATES: Array<{ level: LogLevel; source: string; msg: (i: number) => string }> = [
  { level: 'info', source: 'awg', msg: (i) => `peer peer${(i % 5) + 1} handshake completed (endpoint 203.0.113.${10 + (i % 200)}:${48000 + (i % 1000)})` },
  { level: 'info', source: 'awg', msg: (i) => `peer peer${(i % 5) + 1} appeared` },
  { level: 'warn', source: 'coredns', msg: () => 'upstream 1.1.1.1 timed out, retrying with 8.8.8.8' },
  { level: 'debug', source: 'api', msg: (i) => `GET /api/v1/peers (200) duration=${15 + (i % 50)}ms` },
  { level: 'error', source: 'awg', msg: () => 'failed to read /proc/net/awg, falling back to userspace' },
  { level: 'info', source: 's6', msg: () => 'service svc-coredns started (uptime 0s)' },
]

const seededLines: LogLine[] = (() => {
  const out: LogLine[] = []
  const base = Date.now()
  for (let i = 0; i < 200; i++) {
    const tpl = LOG_TEMPLATES[i % LOG_TEMPLATES.length]
    out.push({
      id: ulidLike(base - (200 - i) * 1500, i),
      t: new Date(base - (200 - i) * 1500).toISOString(),
      level: tpl.level,
      source: tpl.source,
      msg: tpl.msg(i),
    })
  }
  return out
})()

function ulidLike(ms: number, seq: number): string {
  return `${ms.toString(36).toUpperCase().padStart(10, '0')}${seq.toString(36).toUpperCase().padStart(6, '0')}`
}

export function mockLogPage(opts: {
  limit: number
  before?: string
  level?: LogLevel[]
  source?: string[]
}): { lines: LogLine[]; next: string } {
  let pool = seededLines.slice().reverse() // newest-first
  if (opts.level?.length) pool = pool.filter((l) => opts.level!.includes(l.level))
  if (opts.source?.length) pool = pool.filter((l) => opts.source!.includes(l.source))
  if (opts.before) pool = pool.filter((l) => l.id < opts.before!)
  const page = pool.slice(0, opts.limit)
  const next = page.length === opts.limit ? page[page.length - 1].id : ''
  return { lines: page, next }
}

let liveLogSeq = seededLines.length
export function generateLiveLogLine(): LogLine {
  const tpl = LOG_TEMPLATES[liveLogSeq % LOG_TEMPLATES.length]
  const t = Date.now()
  const line: LogLine = {
    id: ulidLike(t, liveLogSeq),
    t: new Date(t).toISOString(),
    level: tpl.level,
    source: tpl.source,
    msg: tpl.msg(liveLogSeq),
  }
  liveLogSeq++
  return line
}

export { LOG_SOURCES }

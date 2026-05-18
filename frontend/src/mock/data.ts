import type { ServerInfo, PeerInfo, PeerDetail, TunnelInfo, StatsSnapshot, SystemStats } from '../types/api'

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

// CPU drifts slowly between 8% and 65%
let cpuBase = 23
let cpuDir = 1

function mockSystemStats(): SystemStats {
  cpuBase += cpuDir * (Math.random() * 4 - 1)
  if (cpuBase > 62) cpuDir = -1
  if (cpuBase < 10) cpuDir = 1
  cpuBase = Math.max(3, Math.min(85, cpuBase))

  const totalMem = 2_147_483_648 // 2 GB
  const usedMem = Math.floor(totalMem * (0.42 + Math.random() * 0.08))
  const totalSwap = 1_073_741_824 // 1 GB
  const usedSwap = Math.floor(totalSwap * (0.05 + Math.random() * 0.03))
  const totalDisk = 21_474_836_480 // 20 GB
  const usedDisk = Math.floor(totalDisk * 0.37)

  return {
    cpu: { usage: Math.round(cpuBase * 10) / 10, cores: 2 },
    memory: { used: usedMem, total: totalMem },
    swap: { used: usedSwap, total: totalSwap },
    disk: { used: usedDisk, total: totalDisk, path: '/' },
    load: [
      Math.round((0.4 + Math.random() * 0.5) * 100) / 100,
      Math.round((0.35 + Math.random() * 0.3) * 100) / 100,
      Math.round((0.3 + Math.random() * 0.2) * 100) / 100,
    ],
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

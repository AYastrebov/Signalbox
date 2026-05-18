export interface ServerInfo {
  mode: 'server' | 'client'
  tunnels: string[]
  uptime: string
  version: Record<string, string>
  server_url?: string
  server_port?: string
  internal_subnet?: string
  public_key?: string
  awg_params?: Record<string, string>
}

export interface PeerInfo {
  id: string
  name: string
  public_key: string
  address?: string
  has_config: boolean
  has_qr: boolean
}

export interface PeerStat {
  public_key: string
  endpoint?: string
  allowed_ips?: string
  latest_handshake?: string
  transfer_rx: number
  transfer_tx: number
}

export interface PeerDetail extends PeerInfo {
  config?: string
  stats?: PeerStat
}

export interface IfaceInfo {
  public_key: string
  listen_port: number
}

export interface TunnelInfo {
  name: string
  interface: IfaceInfo
  peers: PeerStat[]
}

export interface ApiResponse<T> {
  data: T
}

export interface ApiError {
  error: {
    code: string
    message: string
  }
}

export interface SystemStats {
  cpu: {
    usage: number
    cores: number
  }
  memory: {
    used: number
    total: number
  }
  swap: {
    used: number
    total: number
  }
  disk: {
    used: number
    total: number
    path: string
  }
  load: [number, number, number]
}

export interface StatsSnapshot {
  data: TunnelInfo[]
  system?: SystemStats
  timestamp: string
  error?: string
}

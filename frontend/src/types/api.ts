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
    load_1m: number
    load_5m: number
    load_15m: number
    cores: number
  }
  memory: {
    total_bytes: number
    used_bytes: number
    used_percent: number
  }
  disk: {
    path: string
    total_bytes: number
    used_bytes: number
    used_percent: number
  }
  uptime_seconds: number
}

export interface VersionInfo {
  amneziawg_tools: string
  amneziawg_go: string
}

export type ServiceStatus = 'up' | 'down' | 'unknown'

export interface ServiceInfo {
  name: string
  status: ServiceStatus
  uptime_seconds: number
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogLine {
  id: string
  t: string
  level: LogLevel
  source: string
  msg: string
}

export interface LogsPage {
  lines: LogLine[]
  next: string
}

export interface LogsQuery {
  limit?: number
  before?: string
  level?: LogLevel[]
  source?: string[]
}

export interface StatsSnapshot {
  data: TunnelInfo[]
  system?: SystemStats
  timestamp: string
  error?: string
}

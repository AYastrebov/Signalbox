import type {
  ServerInfo,
  PeerInfo,
  PeerDetail,
  TunnelInfo,
  StatsSnapshot,
  SystemStats,
  VersionInfo,
  ServiceInfo,
  LogLevel,
  LogsPage,
} from '../types/api'
import {
  mockServerInfo,
  mockPeers,
  mockPeerDetail,
  mockTunnels,
  mockStatsSnapshot,
  mockSystemStats,
  mockVersionInfo,
  mockServices,
  mockLogPage,
  generateLiveLogLine,
} from './data'

const MOCK_DELAY = 300

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function jsonResponse<T>(data: T, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function errorResponse(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

type Match = { params: RegExpMatchArray; query: URLSearchParams; method: string }

const routes: Array<{
  method: string | string[]
  pattern: RegExp
  handler: (m: Match) => Response
}> = [
  {
    method: 'GET',
    pattern: /^\/health$/,
    handler: () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }),
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/server$/,
    handler: () => jsonResponse<ServerInfo>(mockServerInfo),
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/system$/,
    handler: () => jsonResponse<SystemStats>(mockSystemStats()),
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/version$/,
    handler: () => jsonResponse<VersionInfo>(mockVersionInfo),
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/services$/,
    handler: () => jsonResponse<ServiceInfo[]>(mockServices),
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/tunnels$/,
    handler: () => jsonResponse<TunnelInfo[]>(mockTunnels),
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/tunnels\/([^/]+)$/,
    handler: ({ params }) => {
      const tunnel = mockTunnels.find((t) => t.name === params[1])
      if (!tunnel) return errorResponse(404, 'NOT_FOUND', `Tunnel ${params[1]} not found`)
      return jsonResponse<TunnelInfo>(tunnel)
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/peers$/,
    handler: () => jsonResponse<PeerInfo[]>(mockPeers),
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/peers\/([^/]+)\/config$/,
    handler: ({ params, query }) => {
      const detail = mockPeerDetail(resolvePeerId(params[1]))
      if (!detail) return errorResponse(404, 'NOT_FOUND', `Peer ${params[1]} not found`)
      const headers: Record<string, string> = { 'Content-Type': 'text/plain; charset=utf-8' }
      if (query.get('inline') !== '1') {
        headers['Content-Disposition'] = `attachment; filename="${detail.id}.conf"`
      }
      return new Response(detail.config || '', { status: 200, headers })
    },
  },
  {
    method: ['GET', 'HEAD'],
    pattern: /^\/api\/v1\/peers\/([^/]+)\/qr$/,
    handler: ({ params, method }) => {
      const detail = mockPeerDetail(resolvePeerId(params[1]))
      if (!detail?.has_qr) return errorResponse(404, 'NOT_FOUND', `QR for ${params[1]} not found`)
      if (method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      const svg = generateMockQR(detail.id)
      return new Response(svg, {
        status: 200,
        headers: { 'Content-Type': 'image/svg+xml' },
      })
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/peers\/([^/]+)$/,
    handler: ({ params }) => {
      const detail = mockPeerDetail(resolvePeerId(params[1]))
      if (!detail) return errorResponse(404, 'NOT_FOUND', `Peer ${params[1]} not found`)
      return jsonResponse<PeerDetail>(detail)
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/logs$/,
    handler: ({ query }) => {
      const limit = Math.min(parseInt(query.get('limit') || '200', 10) || 200, 1000)
      const before = query.get('before') || undefined
      const level = (query.get('level')?.split(',').filter(Boolean) as LogLevel[]) || undefined
      const source = query.get('source')?.split(',').filter(Boolean) || undefined
      const page = mockLogPage({ limit, before, level, source })
      return jsonResponse<LogsPage>(page)
    },
  },
]

function resolvePeerId(input: string): string {
  if (input.startsWith('peer')) return input
  if (/^\d+$/.test(input)) return `peer${input}`
  return `peer_${input}`
}

function generateMockQR(peerId: string): string {
  const seed = peerId.split('').reduce((a, c) => a + c.charCodeAt(0), 0)
  const size = 21
  const scale = 10
  let rects = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hash = (seed * (x + 1) * (y + 1) + x * 7 + y * 13) % 100
      if (hash < 45 || (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7)) {
        rects += `<rect x="${x * scale}" y="${y * scale}" width="${scale}" height="${scale}" fill="#00d4aa"/>`
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size * scale} ${size * scale}" width="${size * scale}" height="${size * scale}"><rect width="100%" height="100%" fill="#0a0e17"/>${rects}</svg>`
}

export async function mockFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const parsed = new URL(url, 'http://localhost')
  const method = (init?.method || 'GET').toUpperCase()

  await delay(MOCK_DELAY)

  for (const route of routes) {
    const methods = Array.isArray(route.method) ? route.method : [route.method]
    if (!methods.includes(method)) continue
    const params = parsed.pathname.match(route.pattern)
    if (params) {
      return route.handler({ params, query: parsed.searchParams, method })
    }
  }

  return errorResponse(404, 'NOT_FOUND', 'Route not found')
}

export class MockWebSocket {
  private interval: ReturnType<typeof setInterval> | null = null
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  readyState = 0
  private kind: 'stats' | 'logs'
  private filters: { level?: LogLevel[]; source?: string[] }

  constructor(url: string) {
    const parsed = new URL(url, 'http://localhost')
    this.kind = parsed.pathname.endsWith('/ws/logs') ? 'logs' : 'stats'
    this.filters = {
      level: (parsed.searchParams.get('level')?.split(',').filter(Boolean) as LogLevel[]) || undefined,
      source: parsed.searchParams.get('source')?.split(',').filter(Boolean) || undefined,
    }

    setTimeout(() => {
      this.readyState = 1
      this.onopen?.()
      if (this.kind === 'stats') {
        this.interval = setInterval(() => {
          const snapshot: StatsSnapshot = mockStatsSnapshot()
          this.onmessage?.({ data: JSON.stringify(snapshot) })
        }, 2000)
      } else {
        this.interval = setInterval(() => {
          const line = generateLiveLogLine()
          if (this.filters.level?.length && !this.filters.level.includes(line.level)) return
          if (this.filters.source?.length && !this.filters.source.includes(line.source)) return
          this.onmessage?.({ data: JSON.stringify(line) })
        }, 1500)
      }
    }, 100)
  }

  close() {
    if (this.interval) clearInterval(this.interval)
    this.readyState = 3
    this.onclose?.()
  }

  send(_data: string) {}
}

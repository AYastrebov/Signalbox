import type { ServerInfo, PeerInfo, PeerDetail, TunnelInfo, StatsSnapshot } from '../types/api'
import { mockServerInfo, mockPeers, mockPeerDetail, mockTunnels, mockStatsSnapshot } from './data'
import type { SystemStats } from '../types/api'

const MOCK_DELAY = 300

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function jsonResponse<T>(data: T): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function errorResponse(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const routes: Array<{
  pattern: RegExp
  handler: (match: RegExpMatchArray) => Response
}> = [
  {
    pattern: /^\/health$/,
    handler: () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }),
  },
  {
    pattern: /^\/api\/v1\/server$/,
    handler: () => jsonResponse<ServerInfo>(mockServerInfo),
  },
  {
    pattern: /^\/api\/v1\/system$/,
    handler: () => {
      const snap = mockStatsSnapshot()
      return jsonResponse<SystemStats>(snap.system!)
    },
  },
  {
    pattern: /^\/api\/v1\/tunnels$/,
    handler: () => jsonResponse<TunnelInfo[]>(mockTunnels),
  },
  {
    pattern: /^\/api\/v1\/peers$/,
    handler: () => jsonResponse<PeerInfo[]>(mockPeers),
  },
  {
    pattern: /^\/api\/v1\/peers\/([^/]+)\/config$/,
    handler: (match) => {
      const detail = mockPeerDetail(resolvePeerId(match[1]))
      if (!detail) return errorResponse(404, 'NOT_FOUND', `Peer ${match[1]} not found`)
      return new Response(detail.config || '', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${detail.id}.conf"`,
        },
      })
    },
  },
  {
    pattern: /^\/api\/v1\/peers\/([^/]+)\/qr$/,
    handler: (match) => {
      const detail = mockPeerDetail(resolvePeerId(match[1]))
      if (!detail?.has_qr) return errorResponse(404, 'NOT_FOUND', `QR for ${match[1]} not found`)
      // Generate a simple SVG QR placeholder
      const svg = generateMockQR(detail.id)
      return new Response(svg, {
        status: 200,
        headers: { 'Content-Type': 'image/svg+xml' },
      })
    },
  },
  {
    pattern: /^\/api\/v1\/peers\/([^/]+)$/,
    handler: (match) => {
      const detail = mockPeerDetail(resolvePeerId(match[1]))
      if (!detail) return errorResponse(404, 'NOT_FOUND', `Peer ${match[1]} not found`)
      return jsonResponse<PeerDetail>(detail)
    },
  },
]

function resolvePeerId(input: string): string {
  if (input.startsWith('peer')) return input
  if (/^\d+$/.test(input)) return `peer${input}`
  return `peer_${input}`
}

function generateMockQR(peerId: string): string {
  // Generate a deterministic mock QR pattern
  const seed = peerId.split('').reduce((a, c) => a + c.charCodeAt(0), 0)
  const size = 21
  const scale = 10
  let rects = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hash = ((seed * (x + 1) * (y + 1) + x * 7 + y * 13) % 100)
      if (hash < 45 || (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7)) {
        rects += `<rect x="${x * scale}" y="${y * scale}" width="${scale}" height="${scale}" fill="#00d4aa"/>`
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size * scale} ${size * scale}" width="${size * scale}" height="${size * scale}"><rect width="100%" height="100%" fill="#0a0e17"/>${rects}</svg>`
}

export async function mockFetch(input: RequestInfo | URL, _init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const pathname = new URL(url, 'http://localhost').pathname

  await delay(MOCK_DELAY)

  for (const route of routes) {
    const match = pathname.match(route.pattern)
    if (match) return route.handler(match)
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

  constructor(_url: string) {
    setTimeout(() => {
      this.readyState = 1
      this.onopen?.()
      this.interval = setInterval(() => {
        const snapshot: StatsSnapshot = mockStatsSnapshot()
        this.onmessage?.({ data: JSON.stringify(snapshot) })
      }, 2000)
    }, 100)
  }

  close() {
    if (this.interval) clearInterval(this.interval)
    this.readyState = 3
    this.onclose?.()
  }

  send(_data: string) {}
}

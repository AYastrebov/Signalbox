// In-browser stand-in for the shoes controller. Routes, status codes and
// error bodies follow src/clash_api/mod.rs in shoes, so the real and mock
// paths through useApi/useStream are the same code.
import {
  mockVersion,
  mockConfigs,
  mockProxies,
  mockGroups,
  mockRules,
  mockConnections,
  closeMockConnection,
  closeAllMockConnections,
  mockTraffic,
  mockMemory,
  mockUptimeSeconds,
  generateLogFrame,
  mockLogBacklog,
  LOG_LEVEL_RANK,
  tick,
} from './data'

const MOCK_DELAY = 200

// One simulation clock for everything, started on first use.
let clock: ReturnType<typeof setInterval> | null = null
function ensureClock() {
  if (!clock) clock = setInterval(tick, 1000)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

function error(status: number, message: string): Response {
  return json({ message }, status)
}

function metricsText(): string {
  const c = mockConnections()
  const lines = [
    '# HELP shoes_build_info Build metadata.',
    '# TYPE shoes_build_info gauge',
    `shoes_build_info{version="${mockVersion.version}"} 1`,
    '# TYPE shoes_connections_active gauge',
    `shoes_connections_active ${c.connections.length}`,
    '# TYPE shoes_bytes_total counter',
    `shoes_bytes_total{direction="up"} ${c.uploadTotal}`,
    `shoes_bytes_total{direction="down"} ${c.downloadTotal}`,
    '# TYPE shoes_inbound_connections_active gauge',
  ]
  const byInbound = new Map<string, number>()
  for (const conn of c.connections) {
    byInbound.set(conn.metadata.inboundName, (byInbound.get(conn.metadata.inboundName) ?? 0) + 1)
  }
  for (const [label, n] of byInbound) lines.push(`shoes_inbound_connections_active{inbound="${label}"} ${n}`)
  lines.push(`# mock uptime ${mockUptimeSeconds()}s`)
  return lines.join('\n') + '\n'
}

export async function mockFetch(input: string, init: RequestInit = {}): Promise<Response> {
  ensureClock()
  await delay(MOCK_DELAY)

  const url = new URL(input, 'http://mock')
  const method = (init.method || 'GET').toUpperCase()
  const segs = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)

  if (method === 'GET') {
    if (segs.length === 0) return json({ hello: 'shoes' })
    if (segs[0] === 'version' && segs.length === 1) return json(mockVersion)
    if (segs[0] === 'configs' && segs.length === 1) return json(mockConfigs)
    if (segs[0] === 'proxies' && segs.length === 1) return json({ proxies: mockProxies() })
    if (segs[0] === 'group' && segs.length === 1) return json({ proxies: mockGroups() })
    if ((segs[0] === 'proxies' || segs[0] === 'group') && segs.length === 2) {
      const p = mockProxies()[segs[1]]
      return p ? json(p) : error(404, 'proxy not found')
    }
    if (segs[0] === 'rules' && segs.length === 1) return json({ rules: mockRules })
    if (segs[0] === 'connections' && segs.length === 1) return json(mockConnections())
    if (segs[0] === 'metrics' && segs.length === 1) {
      return new Response(metricsText(), { headers: { 'Content-Type': 'text/plain; version=0.0.4' } })
    }
  }

  if (method === 'DELETE' && segs[0] === 'connections') {
    if (segs.length === 1) {
      closeAllMockConnections()
      return new Response(null, { status: 204 })
    }
    if (segs.length === 2) {
      return closeMockConnection(segs[1]) ? new Response(null, { status: 204 }) : error(404, 'connection not found')
    }
  }

  if (method === 'PATCH' && segs[0] === 'configs' && segs.length === 1) return new Response(null, { status: 204 })

  const known = ['version', 'traffic', 'memory', 'logs', 'configs', 'proxies', 'group', 'rules', 'connections', 'metrics']
  if (segs.length === 0 || known.includes(segs[0])) return error(405, 'Method Not Allowed')
  return error(404, 'Not Found')
}

type StreamKind = 'traffic' | 'memory' | 'connections' | 'logs'

/**
 * Mirrors a controller WebSocket: one JSON object per text frame, first
 * periodic frame immediately, then on the interval.
 */
export class MockWebSocket {
  private timers: Array<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>> = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  readyState = 0

  constructor(url: string) {
    ensureClock()
    const parsed = new URL(url.replace(/^mock:\/\//, 'http://mock'))
    const kind = parsed.pathname.replace(/^\//, '') as StreamKind
    const send = (data: unknown) => this.onmessage?.({ data: JSON.stringify(data) })

    this.timers.push(
      setTimeout(() => {
        this.readyState = 1
        this.onopen?.()

        if (kind === 'logs') {
          const max = LOG_LEVEL_RANK[parsed.searchParams.get('level') || 'info'] ?? 2
          const keep = (f: { type: string }) => LOG_LEVEL_RANK[f.type] <= max
          for (const f of mockLogBacklog()) if (keep(f)) send(f)
          this.timers.push(
            setInterval(() => {
              const f = generateLogFrame()
              if (keep(f)) send(f)
            }, 900),
          )
          return
        }

        const produce = { traffic: mockTraffic, memory: mockMemory, connections: mockConnections }[kind]
        if (!produce) {
          this.close()
          return
        }
        const interval = kind === 'connections' ? Number(parsed.searchParams.get('interval')) || 1000 : 1000
        // shoes' first /traffic frame is always zeros.
        send(kind === 'traffic' ? { up: 0, down: 0 } : produce())
        this.timers.push(setInterval(() => send(produce()), interval))
      }, 80),
    )
  }

  close() {
    for (const t of this.timers) clearInterval(t as ReturnType<typeof setInterval>)
    this.timers = []
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.()
  }

  send(_data: string) {}
}

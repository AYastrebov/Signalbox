// In-browser stand-in for the shoes controller. Routes, status codes and
// error bodies follow src/clash_api/router.rs in upstream shoes, so the real
// and mock paths through useApi/useStream are the same code.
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
  mockTrafficInitial,
  mockMemory,
  findMockProxy,
  selectMockProxy,
  probeMockNode,
  probeMockGroup,
  generateLogFrame,
  LOG_LEVEL_RANK,
  tick,
} from './data'
import { rulesByDoors } from './doors'
import { isGroup } from '../types/api'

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

const noContent = () => new Response(null, { status: 204 })

/** Mihomo controls shoes answers with an explicit 501, never fake success. */
function unsupported(method: string, segs: string[]): boolean {
  const [a, b] = segs
  return (
    ((method === 'PATCH' || method === 'PUT') && a === 'configs' && segs.length === 1) ||
    (method === 'POST' && (a === 'restart' || a === 'upgrade')) ||
    (method === 'PATCH' && a === 'rules' && b === 'disable') ||
    (method === 'POST' && a === 'cache')
  )
}

export async function mockFetch(input: string, init: RequestInit = {}): Promise<Response> {
  ensureClock()
  await delay(MOCK_DELAY)

  const url = new URL(input, 'http://mock')
  const method = (init.method || 'GET').toUpperCase()
  const segs = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const [a, b, c] = segs

  if (method === 'GET') {
    if (segs.length === 0) return json({ hello: 'shoes' })
    if (a === 'version' && segs.length === 1) return json(mockVersion)
    if (a === 'configs' && segs.length === 1) return json(mockConfigs)
    if (a === 'proxies' && segs.length === 1) return json({ proxies: mockProxies() })
    if (a === 'group' && segs.length === 1) return json({ proxies: mockGroups() })
    if ((a === 'proxies' || a === 'group') && segs.length === 2) {
      const p = findMockProxy(b)
      if (!p || (a === 'group' && !isGroup(p))) return error(404, 'Not found')
      return json(p)
    }
    if ((a === 'proxies' || a === 'group') && c === 'delay' && segs.length === 3) {
      const testUrl = url.searchParams.get('url')
      if (!testUrl) return error(400, 'invalid probe parameters')
      if (!findMockProxy(b)) return error(404, 'Not found')
      if (a === 'group') {
        const result = probeMockGroup(b, testUrl)
        return result ? json(result) : error(404, 'Not found')
      }
      const d = probeMockNode(b, testUrl)
      if (d === 'timeout') return error(504, 'Timeout')
      if (d === 'failed') return error(503, 'delay test failed or unavailable')
      return json({ delay: d })
    }
    if (a === 'rules' && segs.length === 1) return json({ rules: rulesByDoors(mockRules()) })
    if (a === 'providers' && (b === 'proxies' || b === 'rules') && segs.length === 2) return json({ providers: {} })
    if (a === 'connections' && segs.length === 1) return json(mockConnections())
  }

  if (method === 'PUT' && a === 'proxies' && segs.length === 2) {
    let body: { name?: unknown } | null = null
    try {
      body = JSON.parse(String(init.body ?? ''))
    } catch {
      body = null
    }
    if (!body || typeof body.name !== 'string') return error(400, 'invalid selection body')
    const failure = selectMockProxy(b, body.name)
    return failure ? error(failure.status, failure.message) : noContent()
  }

  if (method === 'DELETE' && a === 'connections') {
    if (segs.length === 1) {
      closeAllMockConnections()
      return noContent()
    }
    if (segs.length === 2) {
      closeMockConnection(b)
      return noContent()
    }
  }

  if (unsupported(method, segs)) return error(501, 'operation is not supported by Shoes')
  // shoes answers wrong methods and unknown paths alike.
  return error(404, 'Not found')
}

type StreamKind = 'traffic' | 'memory' | 'connections' | 'logs'

/**
 * Mirrors a controller WebSocket: one JSON object per text frame, first
 * periodic frame immediately, then on the interval. Logs have no backlog.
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
          // Like shoes: the subscription's level, capped by what the process logs.
          // Read for each line: the hub can change it under an open stream (spec 36).
          const asked = LOG_LEVEL_RANK[parsed.searchParams.get('level') || 'info'] ?? 2
          const max = () => Math.min(asked, LOG_LEVEL_RANK[mockConfigs['log-level']])
          // VITE_MOCK_LOG_RATE=50 load-tests follow-tail: that many frames a
          // second (before the level filter), sent in 100 ms batches.
          const rate = Math.min(1000, Number(import.meta.env.VITE_MOCK_LOG_RATE) || 0)
          const batch = rate > 0 ? Math.max(1, Math.round(rate / 10)) : 1
          this.timers.push(
            setInterval(
              () => {
                for (let i = 0; i < batch; i++) {
                  const f = generateLogFrame()
                  if (LOG_LEVEL_RANK[f.level] <= max()) send(f)
                }
              },
              rate > 0 ? 100 : 900,
            ),
          )
          return
        }

        const produce = { traffic: mockTraffic, memory: mockMemory, connections: mockConnections }[kind]
        if (!produce) {
          this.close()
          return
        }
        const interval = Number(parsed.searchParams.get('interval')) || 1000
        // A fresh subscription's first traffic frame carries totals but no rate,
        // and its first memory frame is 0, before shoes' sampler catches up.
        send(kind === 'traffic' ? mockTrafficInitial() : kind === 'memory' ? { inuse: 0, oslimit: 0 } : produce())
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

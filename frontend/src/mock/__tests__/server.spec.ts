import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockFetch } from '../server'

// Status codes and bodies captured from shoes 0.3.7 (cfal/shoes).

async function call(path: string, init?: RequestInit) {
  const p = mockFetch(path, init)
  await vi.advanceTimersByTimeAsync(250) // MOCK_DELAY; the sim clock keeps ticking
  const res = await p
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('mock controller', () => {
  it('reports the upstream version string', async () => {
    expect((await call('/version')).body).toEqual({ version: 'shoes 0.3.8', meta: false })
  })

  it('switches a selector and rejects non-selectors and non-members', async () => {
    const put = (group: string, name: string) =>
      call(`/proxies/${group}`, { method: 'PUT', body: JSON.stringify({ name }) })
    expect((await put('proxy', 'jp-tuic')).status).toBe(204)
    expect((await call('/proxies/proxy')).body.now).toBe('jp-tuic')
    expect(await put('auto', 'home-wg')).toEqual({ status: 400, body: { message: 'Must be a Selector' } })
    expect(await put('proxy', 'nope')).toEqual({
      status: 400,
      body: { message: 'member does not belong to selector' },
    })
    expect((await put('missing', 'x')).status).toBe(404)
  })

  it('lists groups as an array under `proxies`', async () => {
    const { body } = await call('/group')
    expect(Array.isArray(body.proxies)).toBe(true)
    expect(body.proxies.map((g: { type: string }) => g.type).sort()).toEqual(['LoadBalance', 'Selector', 'URLTest'])
  })

  it('records delay samples on the probed node', async () => {
    const url = encodeURIComponent('https://www.gstatic.com/generate_204')
    const { status, body } = await call(`/proxies/DIRECT/delay?url=${url}&timeout=5000`)
    expect(status).toBe(200)
    expect(body.delay).toBeGreaterThan(0)
    const direct = (await call('/proxies/DIRECT')).body
    expect(direct.history.at(-1).delay).toBe(body.delay)
    expect(direct.extra['https://www.gstatic.com/generate_204'].alive).toBe(true)
  })

  // shoes 0.3.7: dto.rs maps Selector, LoadBalance and URLTest only (no Fallback), and a group's
  // multi-hop member is its own Relay node, captured as
  // {"name":"via-hops","type":"Relay","all":["h1","h2"],"udp":false,"alive":true,"history":[]}.
  it('lists Relay nodes for multi-hop members, and no Fallback', async () => {
    const { proxies } = (await call('/proxies')).body
    const types = new Set(Object.values(proxies).map((p) => (p as { type: string }).type))
    expect(types.has('Fallback')).toBe(false)
    expect(proxies['via-home']).toEqual({ name: 'via-home', type: 'Relay', all: ['home-wg', 'hk-reality'], udp: false, alive: true, history: [] })
    expect(proxies['chain-3-3']).toMatchObject({ type: 'Relay', all: ['home-wg', 'eu-hy2'], udp: true })
    expect(proxies.proxy.all).toContain('via-home')
    expect(proxies.auto.all).toContain('chain-3-3')
    // Not a group: /group leaves it out, and a PUT is refused as for any non-selector.
    expect((await call('/group')).body.proxies.map((g: { name: string }) => g.name)).not.toContain('via-home')
    expect(await call('/proxies/via-home', { method: 'PUT', body: JSON.stringify({ name: 'home-wg' }) })).toEqual({
      status: 400,
      body: { message: 'Must be a Selector' },
    })
  })

  it('probes a group by name through its choice, and keeps the sample on the group alone', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5) // no flaky server
    const samples = async (name: string) => (await call(`/proxies/${name}`)).body.history.length
    const now = (await call('/proxies/proxy')).body.now
    const before = await samples(now)
    const url = encodeURIComponent('https://www.gstatic.com/generate_204')
    const { status, body } = await call(`/proxies/proxy/delay?url=${url}&timeout=5000`)
    expect(status).toBe(200)
    expect((await call('/proxies/proxy')).body.history.at(-1).delay).toBe(body.delay)
    expect(await samples(now)).toBe(before)
  })

  it('probes a Relay over its whole path and records the sample on it', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5) // no flaky hop
    try {
      const url = encodeURIComponent('https://www.gstatic.com/generate_204')
      const { status, body } = await call(`/proxies/via-home/delay?url=${url}&timeout=5000`)
      expect(status).toBe(200)
      expect((await call('/proxies/via-home')).body.history.at(-1).delay).toBe(body.delay)
    } finally {
      vi.mocked(Math.random).mockRestore()
    }
  })

  it('names the hops of a Relay in a connection\'s chains, never the Relay', async () => {
    await call('/proxies/proxy', { method: 'PUT', body: JSON.stringify({ name: 'via-home' }) })
    await vi.advanceTimersByTimeAsync(30_000)
    const { connections } = (await call('/connections')).body as { connections: { chains: string[]; metadata: Record<string, string> }[] }
    for (const c of connections) {
      expect(c.chains).not.toContain('via-home')
      expect(c.chains).not.toContain('chain-3-3')
      // shoes 0.3.7 adds metadata.sniffProtocol: "", "stun" or "dtls". The mock's STUN flow
      // (UDP to port 19302) is sniffed as STUN, for the connection drawer's row.
      expect(c.metadata.sniffProtocol).toBe(c.metadata.destinationPort === '19302' ? 'stun' : '')
    }
    await call('/proxies/proxy', { method: 'PUT', body: JSON.stringify({ name: 'hk-reality' }) })
  })

  // shoes 0.3.7 prints a rule's expression as JSON with address leaves wrapped, captured as
  // "inbound-9 (root): {\"masks\":[\"example.net\",\"10.0.0.0/8\"]}" and
  // "inbound-9 (root): {\"all\":[{\"masks\":[\"127.0.0.4/32\"]},{\"network\":[\"tcp\"]}]}".
  it('prints rule payloads as JSON with masks wrapped', async () => {
    const { rules } = (await call('/rules')).body as { rules: { index: number; payload: string; proxy: string }[] }
    expect(rules.find((r) => r.index === 2)?.payload).toBe('reality (root): {"masks":"10.0.0.0/8"}')
    expect(rules.find((r) => r.index === 0)?.payload).toBe('reality (root): {"masks":["openai.com","chatgpt.com"]}')
    expect(rules.find((r) => r.index === 7)?.payload).toBe('local-socks (root): {"all":[{"masks":["github.com"]},{"network":["tcp"]}]}')
    for (const r of rules) {
      const criteria = r.payload.slice(r.payload.indexOf('): ') + 3)
      expect(() => JSON.parse(criteria)).not.toThrow()
    }
  })

  it('answers unknown paths and wrong methods with 404, Mihomo-only controls with 501', async () => {
    expect(await call('/metrics')).toEqual({ status: 404, body: { message: 'Not found' } })
    expect((await call('/proxies', { method: 'POST' })).status).toBe(404)
    expect((await call('/configs', { method: 'PATCH', body: '{}' })).status).toBe(501)
  })

  it('accepts DELETE for unknown connection ids', async () => {
    expect((await call('/connections/not-a-real-id', { method: 'DELETE' })).status).toBe(204)
  })
})

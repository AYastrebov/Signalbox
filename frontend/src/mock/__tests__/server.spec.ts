import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockFetch } from '../server'

// Status codes and bodies captured from shoes 0.3.6 (cfal/shoes).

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
    expect((await call('/version')).body).toEqual({ version: 'shoes 0.3.6', meta: false })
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

  it('answers unknown paths and wrong methods with 404, Mihomo-only controls with 501', async () => {
    expect(await call('/metrics')).toEqual({ status: 404, body: { message: 'Not found' } })
    expect((await call('/proxies', { method: 'POST' })).status).toBe(404)
    expect((await call('/configs', { method: 'PATCH', body: '{}' })).status).toBe(501)
  })

  it('accepts DELETE for unknown connection ids', async () => {
    expect((await call('/connections/not-a-real-id', { method: 'DELETE' })).status).toBe(204)
  })
})

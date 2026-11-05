import { beforeEach, describe, expect, it, vi } from 'vitest'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { ApiRequestError } from '../../lib/api-error'
import { useHubEntries } from '../useHubEntries'

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status })

const server = (name: string, port = 8000) => ({
  address: `0.0.0.0:${port}`,
  protocol: { type: 'socks' },
  name,
})
const callsTo = (path: string, method: string) =>
  hub.fetch.mock.calls.filter(([p, i]) => p === path && (i?.method ?? 'GET') === method)

beforeEach(async () => {
  resetMockHub()
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

describe('useHubEntries', () => {
  it('load fills the view; a failure sets error', async () => {
    const e = useHubEntries()
    await e.load()
    expect(e.view.value?.live).toBeNull()
    expect(e.view.value?.rows.length).toBe(2)
    expect(e.error.value).toBeNull()
    hub.fetch.mockResolvedValueOnce(json(500, { message: 'boom' }))
    await e.load()
    expect(e.error.value).toBeInstanceOf(ApiRequestError)
    expect(e.error.value?.message).toBe('boom')
    expect(e.loading.value).toBe(false)
  })

  it('add sends If-Match from view.live and reloads after the write', async () => {
    const e = useHubEntries()
    await e.load()
    const res = await e.add(server('edge'), { note: 'n' })
    expect(res.status).toBe(200)
    expect(callsTo('/entries', 'POST')[0][1].headers['If-Match']).toBe('"0"')
    expect(e.view.value?.live).toBe(1)
    expect(e.view.value?.rows.some((r) => r.source === 'panel' && r.name === 'edge')).toBe(true)
    await e.replace(1, server('edge', 9))
    expect(callsTo('/entries/1', 'PUT')[0][1].headers['If-Match']).toBe('"1"')
  })

  it('surfaces 412, 422 and 404', async () => {
    const e = useHubEntries()
    await e.load()
    await e.add(server('edge'))
    // A second client moves the live revision.
    const other = await mockHubFetch('/entries', { method: 'POST', headers: { 'If-Match': '"1"' }, body: JSON.stringify({ entry: server('z', 3) }) })
    expect(other.status).toBe(200)
    const stale = await e.add(server('late', 5))
    expect(stale.status).toBe(412)
    expect(stale.live).toBe(2)
    await e.load()
    const dup = await e.add(server('edge', 6))
    expect(dup.status).toBe(422)
    expect(dup.problems?.[0].message).toContain('panel entry 1')
    await expect(e.replace(99, server('q'))).rejects.toMatchObject({ status: 404 })
  })

  it('remove, move, adopt and toYaml reload and report', async () => {
    const e = useHubEntries()
    await e.load()
    await e.add(server('a', 1))
    await e.add(server('b', 2))
    expect((await e.move(2, 0)).status).toBe(200)
    expect(e.view.value?.rows.filter((r) => r.source === 'panel').map((r) => r.id)).toEqual([2, 1])
    expect((await e.toYaml(1)).status).toBe(200)
    expect(e.view.value?.rows.some((r) => r.source === 'custom' && r.name === 'a')).toBe(true)
    expect((await e.adopt(1)).status).toBe(200)
    expect(e.view.value?.rows.some((r) => r.source === 'custom' && r.name === 'a')).toBe(false)
    expect((await e.remove(2)).status).toBe(200)
  })

  it('check returns the problems and does not reload', async () => {
    const e = useHubEntries()
    await e.load()
    const before = callsTo('/entries', 'GET').length
    expect((await e.check(server('fresh'))).ok).toBe(true)
    expect((await e.check({ protocol: { type: 'sock' } })).ok).toBe(false)
    expect(callsTo('/entries', 'GET').length).toBe(before)
    await expect(e.check({ client_group: 'g' })).rejects.toMatchObject({ status: 422 })
  })

  it('generate returns the body or throws the hub message', async () => {
    const e = useHubEntries()
    expect((await e.generate('uuid')).uuid).toMatch(/^[0-9a-f-]{36}$/)
    await expect(e.generate('ss2022-password', { cipher: 'bad' })).rejects.toBeInstanceOf(ApiRequestError)
  })
})

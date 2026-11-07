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

  it('reloads after a 412 so a retry carries the new If-Match', async () => {
    const e = useHubEntries()
    await e.load()
    await e.add(server('edge'))
    // A second client moves the live revision.
    const other = await mockHubFetch('/entries', { method: 'POST', headers: { 'If-Match': '"1"' }, body: JSON.stringify({ entry: server('z', 3) }) })
    expect(other.status).toBe(200)
    const stale = await e.add(server('late', 5))
    expect(stale.status).toBe(412)
    expect(stale.live).toBe(2)
    expect(e.view.value?.live).toBe(2)
    const retry = await e.add(server('late', 5))
    expect(retry.status).toBe(200)
    expect(callsTo('/entries', 'POST').at(-1)![1].headers['If-Match']).toBe('"2"')
  })

  it('surfaces 422 and 404 and reloads after them', async () => {
    const e = useHubEntries()
    await e.load()
    await e.add(server('edge'))
    const before = callsTo('/entries', 'GET').length
    const dup = await e.add(server('edge', 6))
    expect(dup.status).toBe(422)
    expect(dup.problems?.[0].message).toContain("the panel's listener `edge`")
    expect(callsTo('/entries', 'GET').length).toBe(before + 1)
    await expect(e.replace(99, server('q'))).rejects.toMatchObject({ status: 404 })
    expect(callsTo('/entries', 'GET').length).toBe(before + 2)
  })

  it('serialises writes: the second waits for the first and its reload', async () => {
    const e = useHubEntries()
    await e.load()
    const [a, b] = await Promise.all([e.add(server('a', 1)), e.add(server('b', 2))])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    const posts = callsTo('/entries', 'POST').map(([, i]) => i.headers['If-Match'])
    expect(posts).toEqual(['"0"', '"1"'])
    expect(e.view.value?.live).toBe(2)
  })

  it('keeps the newest load and loading until it ends', async () => {
    const e = useHubEntries()
    const gates: Array<(r: Response) => void> = []
    hub.fetch.mockImplementation(() => new Promise<Response>((resolve) => gates.push(resolve)))
    const first = e.load()
    const second = e.load()
    const view = (live: number) => json(200, { live, rows: [] })
    gates[1](view(2))
    await second
    expect(e.view.value?.live).toBe(2)
    expect(e.loading.value).toBe(false)
    // The older answer arrives late and is dropped.
    gates[0](view(1))
    await first
    expect(e.view.value?.live).toBe(2)

    gates.length = 0
    const older = e.load()
    const newer = e.load()
    gates[0](view(3))
    await older
    expect(e.loading.value).toBe(true)
    gates[1](view(4))
    await newer
    expect(e.loading.value).toBe(false)
    expect(e.view.value?.live).toBe(4)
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

  it('passes a review message to every write that takes one', async () => {
    const e = useHubEntries()
    await e.load()
    await e.add(server('a', 1), { message: 'first' })
    await e.add(server('b', 2))
    await e.move(2, 0, 'reorder')
    await e.toYaml(1, 'to yaml')
    await e.adopt(1, 'adopt a')
    await e.remove(2, 'bye')
    expect(JSON.parse(callsTo('/entries/2/move', 'POST')[0][1].body)).toEqual({ position: 0, message: 'reorder' })
    expect(JSON.parse(callsTo('/entries/1/to-yaml', 'POST')[0][1].body)).toEqual({ message: 'to yaml' })
    expect(JSON.parse(callsTo('/entries/adopt', 'POST')[0][1].body)).toEqual({ index: 1, message: 'adopt a' })
    expect(JSON.parse(callsTo('/entries/2', 'DELETE')[0][1].body)).toEqual({ message: 'bye' })
    const revs = (await (await hub.fetch('/config/revisions')).json()) as { message: string }[]
    expect(revs.map((r) => r.message)).toEqual(['bye', 'adopt a', 'to yaml', 'reorder', 'Add listener b', 'first'])
  })

  it('check returns the problems and does not reload', async () => {
    const e = useHubEntries()
    await e.load()
    const before = callsTo('/entries', 'GET').length
    expect((await e.check(server('fresh'))).ok).toBe(true)
    expect((await e.check({ protocol: { type: 'sock' } })).ok).toBe(false)
    expect(callsTo('/entries', 'GET').length).toBe(before)
    await expect(e.check({ clash_api_address: '127.0.0.1:9090' })).rejects.toMatchObject({ status: 422 })
  })

  it('generate returns the body or throws the hub message', async () => {
    const e = useHubEntries()
    expect((await e.generate('uuid')).uuid).toMatch(/^[0-9a-f-]{36}$/)
    await expect(e.generate('ss2022-password', { cipher: 'bad' })).rejects.toBeInstanceOf(ApiRequestError)
  })

  it("generate('acme-terms') returns the terms URL, or throws the fetch failure", async () => {
    const e = useHubEntries()
    const { terms_of_service } = await e.generate('acme-terms', { directory_url: 'https://acme-v02.api.letsencrypt.org/directory' })
    expect(terms_of_service).toMatch(/^https:\/\/letsencrypt\.org\//)
    await expect(e.generate('acme-terms', { directory_url: 'https://unreachable.example' })).rejects.toMatchObject({ status: 502 })
  })
})

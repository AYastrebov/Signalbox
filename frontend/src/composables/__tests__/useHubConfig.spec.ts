import { beforeEach, describe, expect, it, vi } from 'vitest'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { ApiRequestError } from '../../lib/api-error'
import { healthAsks } from '../../lib/hub-health'
import { useHubConfig } from '../useHubConfig'

const json = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers })

beforeEach(async () => {
  resetMockHub()
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

describe('useHubConfig', () => {
  it('load fills view and etag; failure sets error', async () => {
    const c = useHubConfig()
    await c.load()
    expect(c.view.value?.live).toBeNull()
    expect(c.etag.value).toBe('"0"')
    expect(c.error.value).toBeNull()
    expect(c.loading.value).toBe(false)

    hub.fetch.mockResolvedValueOnce(json(500, { message: 'boom' }))
    await c.load()
    expect(c.error.value).toBe('boom')
  })

  it('apply sends If-Match and reloads the view and etag after a 200', async () => {
    const c = useHubConfig()
    await c.load()
    const res = await c.apply('- a: 1\n', 'first')
    expect(res.status).toBe(200)
    expect(res.result?.outcome).toBe('applied')
    expect(hub.fetch.mock.calls.find(([p, i]) => p === '/config' && i?.method === 'PUT')![1].headers['If-Match']).toBe('"0"')
    expect(c.etag.value).toBe('"1"')
    expect(c.view.value?.live?.id).toBe(1)
    expect(c.view.value?.custom_yaml).toBe('- a: 1\n')
  })

  it('reloads after 202 and 409 too, but not after 422', async () => {
    const c = useHubConfig()
    await c.load()
    expect((await c.apply('# mock: silent\n')).status).toBe(202)
    expect(c.etag.value).toBe('"1"')
    const bad = await c.apply('type: sock\n')
    expect(bad.status).toBe(409)
    expect(bad.result?.outcome).toBe('check_failed')

    const loads = () => hub.fetch.mock.calls.filter(([p, i]) => p === '/config' && !i?.method).length
    const before = loads()
    const invalid = await c.apply('# mock: invalid\n')
    expect(invalid.status).toBe(422)
    expect(invalid.problems?.[0].source).toBe('yaml')
    expect(loads()).toBe(before)
  })

  it('a 412 returns the live id and leaves the view alone', async () => {
    const c = useHubConfig()
    await c.load()
    // Someone else applies behind our back.
    await mockHubFetch('/config', { method: 'PUT', headers: { 'If-Match': '"0"' }, body: JSON.stringify({ custom_yaml: '- b: 1\n' }) })
    const res = await c.apply('- a: 1\n')
    expect(res.status).toBe(412)
    expect(res.live).toBe(1)
    expect(res.message).toContain('revision 1')
    expect(c.etag.value).toBe('"0"')
  })

  it('noteDrift changes the flag alone: the ETag stays the edit\'s own', async () => {
    const c = useHubConfig()
    c.noteDrift(true)
    expect(c.view.value).toBeNull()
    await c.load()
    const before = c.view.value!
    c.noteDrift(true)
    expect(c.view.value).toEqual({ ...before, drift: true })
    expect(c.etag.value).toBe('"0"')
  })

  it('asks for a fresh reading of the server after a write that ran, or that drift refused', async () => {
    const c = useHubConfig()
    await c.load()
    const asks = healthAsks.value
    await c.apply('# mock: invalid\n')
    expect(healthAsks.value).toBe(asks)
    await c.apply('# mock: drift\n')
    expect(healthAsks.value).toBe(asks + 1)
    expect((await c.apply('a: 1\n')).status).toBe(423)
    expect(healthAsks.value).toBe(asks + 2)
  })

  it('a 423 reports the drift message', async () => {
    const c = useHubConfig()
    await c.load()
    await c.apply('# mock: drift\n')
    const res = await c.apply('a: 2\n')
    expect(res.status).toBe(423)
    expect(res.message).toMatch(/outside the panel/)
  })

  it('statuses outside the apply set throw ApiRequestError with the body message', async () => {
    const c = useHubConfig()
    hub.fetch.mockResolvedValueOnce(json(428, { message: 'If-Match required' }))
    const err = await c.apply('x').catch((e) => e)
    expect(err).toBeInstanceOf(ApiRequestError)
    expect(err.status).toBe(428)
    expect(err.message).toBe('If-Match required')
  })

  it('a newer check aborts the previous one', async () => {
    const c = useHubConfig()
    const signals: AbortSignal[] = []
    const resolvers: Array<() => void> = []
    hub.fetch.mockImplementation((_p: string, i?: RequestInit) => {
      signals.push(i!.signal!)
      return new Promise<Response>((resolve) => {
        resolvers.push(() => resolve(json(200, { ok: true, problems: [], impact: null })))
      })
    })
    const first = c.check('a')
    const second = c.check('b')
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)
    resolvers.forEach((r) => r())
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await expect(second).resolves.toMatchObject({ ok: true })
  })

  it('check turns a 422 into a failed result', async () => {
    const c = useHubConfig()
    const res = await c.check('# mock: invalid\n')
    expect(res.ok).toBe(false)
    expect(res.problems[0].source).toBe('yaml')
  })

  it('revisions, revision, restore and resolveDrift', async () => {
    const c = useHubConfig()
    await c.load()
    await c.apply('- a: 1\n')
    await c.apply('- a: 2\n')
    expect((await c.revisions()).map((r) => r.id)).toEqual([2, 1])
    expect((await c.revisions(2)).map((r) => r.id)).toEqual([1])
    expect((await c.revision(1)).custom_yaml).toBe('- a: 1\n')
    const restored = await c.restore(1)
    expect(restored.status).toBe(200)
    expect(c.view.value?.custom_yaml).toBe('- a: 1\n')
    const none = await c.resolveDrift('import')
    expect(none).toMatchObject({ status: 409, message: 'No drift' })
  })

  it('reload sends If-Match and makes no revision', async () => {
    const c = useHubConfig()
    await c.load()
    await c.apply('- a: 1\n')
    const res = await c.reload()
    expect(res.status).toBe(200)
    expect(res.result).toMatchObject({ outcome: 'applied', revision: { id: 1 } })
    expect(await c.revisions()).toHaveLength(1)
    const call = hub.fetch.mock.calls.find(([p]) => p === '/config/reload')!
    expect(new Headers(call[1]?.headers).get('If-Match')).toBe('"1"')
  })

  it('schema is fetched once', async () => {
    vi.resetModules()
    const { useHubConfig: fresh } = await import('../useHubConfig')
    hub.fetch.mockClear()
    const a = await fresh().schema()
    const b = await fresh().schema()
    expect(b).toBe(a)
    expect(hub.fetch.mock.calls.filter(([p]) => p === '/config/schema')).toHaveLength(1)
  })
})

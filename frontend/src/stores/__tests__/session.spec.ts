import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode: 'hub' }) }))

import { useSessionStore } from '../session'
import { useEntryDraft } from '../../composables/useEntryDraft'

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status })
}

describe('session store', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubEnv('VITE_MOCK', 'false')
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    setActivePinia(createPinia())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('refresh reads /auth/session: a username when signed in, null when not', async () => {
    const s = useSessionStore()
    fetchMock.mockResolvedValueOnce(json(200, { username: 'admin' }))
    expect(await s.refresh()).toBe(true)
    expect(s.username).toBe('admin')
    expect(s.checked).toBe(true)
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3000/api/v1/auth/session')

    fetchMock.mockResolvedValueOnce(json(200, { username: null }))
    expect(await s.refresh()).toBe(false)
    expect(s.username).toBeNull()
    expect(s.checked).toBe(true)
  })

  it('being signed out is a 200, so a load logs nothing; any other failure still rejects', async () => {
    // A 401 here would sit in the browser's console as a network error on every signed-out load.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const s = useSessionStore()
      fetchMock.mockResolvedValueOnce(json(200, { username: null }))
      expect(await s.refresh()).toBe(false)
      expect(error).not.toHaveBeenCalled()
      expect(warn).not.toHaveBeenCalled()

      fetchMock.mockResolvedValueOnce(json(500, { message: 'boom' }))
      await expect(s.refresh()).rejects.toThrow('boom')
    } finally {
      error.mockRestore()
      warn.mockRestore()
    }
  })

  it('loads features from /status after refresh and login, and clears them on logout', async () => {
    const s = useSessionStore()
    const status = { admin_version: '1', mode: 'hub', shoes: {}, features: ['config-apply'] }
    fetchMock.mockResolvedValueOnce(json(200, { username: 'admin' }))
    fetchMock.mockResolvedValueOnce(json(200, status))
    await s.refresh()
    expect(s.features).toEqual(['config-apply'])
    expect(fetchMock.mock.calls[1][0]).toBe('http://localhost:3000/api/v1/status')

    fetchMock.mockResolvedValueOnce(json(204))
    await s.logout()
    expect(s.features).toEqual([])

    fetchMock.mockResolvedValueOnce(json(200, { username: 'admin' }))
    fetchMock.mockResolvedValueOnce(json(200, status))
    await s.login('admin', 'pw')
    expect(s.features).toEqual(['config-apply'])
  })

  it('an unreadable /status leaves features empty without failing the sign-in', async () => {
    const s = useSessionStore()
    fetchMock.mockResolvedValueOnce(json(200, { username: 'admin' }))
    fetchMock.mockResolvedValueOnce(json(500, { message: 'no' }))
    expect(await s.refresh()).toBe(true)
    expect(s.features).toEqual([])
  })

  it('concurrent refreshes share one /auth/session request, and the next one asks again', async () => {
    const s = useSessionStore()
    const meCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/auth/session'))
    let answer!: (r: Response) => void
    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith('/auth/session') ? new Promise<Response>((r) => (answer = r)) : Promise.resolve(json(500)),
    )
    const all = Promise.all([s.refresh(), s.refresh(), s.refresh()])
    answer(json(200, { username: null }))
    expect(await all).toEqual([false, false, false])
    expect(meCalls()).toHaveLength(1)

    const again = s.refresh()
    answer(json(200, { username: null }))
    expect(await again).toBe(false)
    expect(meCalls()).toHaveLength(2)
  })

  it('a failed refresh does not stick: the next call asks again', async () => {
    const s = useSessionStore()
    fetchMock.mockRejectedValueOnce(new TypeError('network'))
    await expect(s.refresh()).rejects.toThrow()
    fetchMock.mockResolvedValueOnce(json(200, { username: null }))
    expect(await s.refresh()).toBe(false)
  })

  it('refresh rejects on network failure and keeps state', async () => {
    const s = useSessionStore()
    s.username = 'admin'
    fetchMock.mockRejectedValueOnce(new TypeError('network'))
    await expect(s.refresh()).rejects.toThrow()
    expect(s.username).toBe('admin')
  })

  it('says how long to wait after too many attempts', async () => {
    const s = useSessionStore()
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'Retry-After': '899' } }))
    await expect(s.login('admin', 'x')).rejects.toMatchObject({ message: 'Too many attempts. Try again in 15 minutes.', status: 429 })
  })

  it('login surfaces the server message on 429', async () => {
    const s = useSessionStore()
    fetchMock.mockResolvedValueOnce(json(429, { message: 'Too many attempts, try again later' }))
    await expect(s.login('admin', 'x')).rejects.toMatchObject({
      message: 'Too many attempts, try again later',
      status: 429,
    })
    expect(s.username).toBeNull()
  })

  it('login posts JSON and sets username', async () => {
    const s = useSessionStore()
    fetchMock.mockResolvedValueOnce(json(204))
    await s.login('admin', 'pw')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://localhost:3000/api/v1/auth/login')
    expect(init.method).toBe('POST')
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual({ username: 'admin', password: 'pw' })
    expect(s.username).toBe('admin')
  })

  it('logout clears username; changePassword posts current/new', async () => {
    const s = useSessionStore()
    s.username = 'admin'
    fetchMock.mockResolvedValueOnce(json(204))
    await s.changePassword('old', 'newnewnewnew')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ current: 'old', new: 'newnewnewnew' })
    fetchMock.mockResolvedValueOnce(json(204))
    await s.logout()
    expect(fetchMock.mock.calls[1][0]).toContain('/auth/logout')
    expect(s.username).toBeNull()
  })

  it('sign-out clears every entry draft (they hold secrets in plain text), even when the hub fails', async () => {
    const s = useSessionStore()
    s.username = 'admin'
    useEntryDraft('new').save({ protocol: { type: 'trojan', password: 'secret' } })
    useEntryDraft('3:7').save({ name: 'edge' })
    localStorage.setItem('unrelated', 'keep')
    fetchMock.mockResolvedValueOnce(json(204))
    await s.logout()
    expect(useEntryDraft('new').load()).toBeNull()
    expect(useEntryDraft('3:7').load()).toBeNull()
    expect(localStorage.getItem('unrelated')).toBe('keep')

    useEntryDraft('new').save({ name: 'again' })
    fetchMock.mockResolvedValueOnce(json(500, { message: 'down' }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await s.logout()).toBe(false)
    warn.mockRestore()
    expect(useEntryDraft('new').load()).toBeNull()
    localStorage.removeItem('unrelated')
  })

  it('a failed sign-out still clears this tab\'s session and never rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const s = useSessionStore()
      s.username = 'admin'
      s.features = ['config-apply']
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      expect(await s.logout()).toBe(false)
      expect(s.username).toBeNull()
      expect(s.features).toEqual([])

      s.username = 'admin'
      fetchMock.mockResolvedValueOnce(json(204))
      expect(await s.logout()).toBe(true)
      expect(s.username).toBeNull()
    } finally {
      warn.mockRestore()
    }
  })
})

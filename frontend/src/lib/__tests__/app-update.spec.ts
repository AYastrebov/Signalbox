import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mode = vi.hoisted(() => ({ value: 'hub' as 'hub' | 'direct' }))
vi.mock('../runtime-config', () => ({ getRuntimeConfig: () => ({ mode: mode.value }), getRuntimeApiUrl: () => '' }))

import {
  chunkFailed,
  dismissReload,
  forgetLoadFailure,
  installPreloadErrorHandler,
  isChunkLoadError,
  loadFailed,
  noteHubStatus,
  offerReload,
  pendingReloadTarget,
  resetAppUpdate,
  serverAnswers,
  updateOffered,
} from '../app-update'
import { forgetHubHealth, hubUnreachable } from '../hub-health'

const fetchMock = vi.fn()
const status = (admin_version: string) => new Response(JSON.stringify({ admin_version, features: [] }), { status: 200 })

beforeEach(() => {
  mode.value = 'hub'
  resetAppUpdate()
  forgetHubHealth()
  vi.stubEnv('VITE_MOCK', 'false')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('vite:preloadError', () => {
  it('offers the reload and prevents the default, so Vite does not rethrow', async () => {
    noteHubStatus({ admin_version: '1' })
    fetchMock.mockResolvedValue(status('2'))
    const remove = installPreloadErrorHandler()
    try {
      const event = new Event('vite:preloadError', { cancelable: true })
      window.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      await vi.waitFor(() => expect(updateOffered.value).toBe(true))
      expect(pendingReloadTarget()).toBeNull()
    } finally {
      remove()
    }
  })

  it('stops listening once removed', () => {
    installPreloadErrorHandler()()
    const event = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(updateOffered.value).toBe(false)
  })
})

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: https://hub/x/assets/ListenersView-abc.js',
    'error loading dynamically imported module: https://hub/x/assets/a.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /x/assets/a.css',
    "Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of 'text/html'. Strict MIME type checking is enforced for module scripts per HTML spec. 'text/html' is not a valid JavaScript MIME type.",
    "Couldn't load the strings of en/users",
    'Couldn\'t resolve component "default" at "/listeners"',
  ])('knows %s', (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true)
  })

  it('leaves other errors alone', () => {
    expect(isChunkLoadError(new Error('boom'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
  })
})

describe('offerReload', () => {
  it('remembers the target until reset, and Later hides the banner', () => {
    offerReload('/listeners?x=1')
    expect(pendingReloadTarget()).toBe('/listeners?x=1')
    offerReload()
    expect(pendingReloadTarget()).toBe('/listeners?x=1')
    dismissReload()
    expect(updateOffered.value).toBe(false)
  })
})

describe('noteHubStatus', () => {
  it('takes the first reply as the baseline without offering anything', () => {
    expect(noteHubStatus({ admin_version: '0.3.4', instance_id: 'a' })).toBe('first')
    expect(noteHubStatus({ admin_version: '0.3.4', instance_id: 'a' })).toBe('same')
    expect(updateOffered.value).toBe(false)
  })

  it('a restart of the same version shows nothing', () => {
    noteHubStatus({ admin_version: '0.3.4', instance_id: 'a' })
    expect(noteHubStatus({ admin_version: '0.3.4', instance_id: 'b' })).toBe('restart')
    expect(noteHubStatus({ admin_version: '0.3.4', instance_id: 'b' })).toBe('same')
    expect(updateOffered.value).toBe(false)
  })

  it('a new version offers the reload once; after Later the same version does not bring it back', () => {
    noteHubStatus({ admin_version: '0.3.4', instance_id: 'a' })
    expect(noteHubStatus({ admin_version: '0.3.5', instance_id: 'b' })).toBe('upgrade')
    expect(updateOffered.value).toBe(true)
    dismissReload()
    expect(noteHubStatus({ admin_version: '0.3.5', instance_id: 'b' })).toBe('upgrade')
    expect(updateOffered.value).toBe(false)
    expect(noteHubStatus({ admin_version: '0.3.6', instance_id: 'c' })).toBe('upgrade')
    expect(updateOffered.value).toBe(true)
  })

  it('ignores a reply without a version (an older hub)', () => {
    expect(noteHubStatus({})).toBe('same')
    expect(noteHubStatus({ admin_version: '0.3.4' })).toBe('first')
  })
})

describe('a chunk that did not load', () => {
  it("says so, and offers no update, when the hub doesn't answer", async () => {
    noteHubStatus({ admin_version: '1' })
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await chunkFailed('/users')
    expect(updateOffered.value).toBe(false)
    expect(loadFailed.value).toBe(true)
    expect(hubUnreachable.value).toBe(true)
    expect(pendingReloadTarget()).toBe('/users')
    expect(await serverAnswers()).toBe(false)
    fetchMock.mockImplementation(async () => status('1'))
    expect(await serverAnswers()).toBe(true)
  })

  it('says the same when the hub answers with the version this tab has', async () => {
    noteHubStatus({ admin_version: '1' })
    fetchMock.mockResolvedValue(status('1'))
    await chunkFailed()
    expect([updateOffered.value, loadFailed.value]).toEqual([false, true])
  })

  it('offers the update for another version, once Later was pressed for it too', async () => {
    noteHubStatus({ admin_version: '1' })
    noteHubStatus({ admin_version: '2' })
    dismissReload()
    fetchMock.mockResolvedValue(status('2'))
    await chunkFailed('/users')
    expect([updateOffered.value, loadFailed.value]).toEqual([true, false])
  })

  it('gives a server that never answers five seconds', async () => {
    vi.useFakeTimers()
    fetchMock.mockReturnValue(new Promise(() => {}))
    void chunkFailed('/users')
    await vi.advanceTimersByTimeAsync(4_900)
    expect(loadFailed.value).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(loadFailed.value).toBe(true)
  })

  it("asks the panel's own server in direct mode", async () => {
    mode.value = 'direct'
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await chunkFailed()
    expect([updateOffered.value, loadFailed.value]).toEqual([false, true])
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }))
    await chunkFailed()
    expect([updateOffered.value, loadFailed.value]).toEqual([true, false])
    expect(fetchMock.mock.calls[0]).toEqual(['/', { method: 'HEAD', cache: 'no-store' }])
  })

  it('is forgotten, with its page, once another page opens', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await chunkFailed('/users')
    forgetLoadFailure()
    expect(loadFailed.value).toBe(false)
    expect(pendingReloadTarget()).toBeNull()
  })
})

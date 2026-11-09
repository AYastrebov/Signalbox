import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const mode = vi.hoisted(() => ({ value: 'hub' as 'hub' | 'direct' }))
vi.mock('../../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode: mode.value }), getRuntimeApiUrl: () => '' }))
const expiry = vi.hoisted(() => ({ confirmSignedOut: vi.fn() }))
vi.mock('../../../lib/session-expiry', () => expiry)
const router = vi.hoisted(() => ({ resolve: vi.fn((to: string) => ({ href: `/panel${to}` })) }))
vi.mock('vue-router', () => ({ useRouter: () => router }))

import UpdateBanner from '../UpdateBanner.vue'
import { offerReload, resetAppUpdate } from '../../../lib/app-update'
import { UPDATE_POLL_MS } from '../../../composables/useHubUpdateWatch'
import { useSessionStore } from '../../../stores/session'

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status })
}
const status = (admin_version: string, instance_id = 'a') => json(200, { admin_version, instance_id, mode: 'hub', features: [] })

const fetchMock = vi.fn()
let visibility: DocumentVisibilityState = 'visible'
function setVisibility(v: DocumentVisibilityState) {
  visibility = v
  document.dispatchEvent(new Event('visibilitychange'))
}

function signedIn() {
  const session = useSessionStore()
  session.username = 'admin'
  return session
}

beforeEach(() => {
  mode.value = 'hub'
  resetAppUpdate()
  setActivePinia(createPinia())
  vi.stubEnv('VITE_MOCK', 'false')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  expiry.confirmSignedOut.mockReset()
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  vi.useFakeTimers()
})
// Each mount runs a poll: unmount it before the next test's fake clock starts.
enableAutoUnmount(afterEach)
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function tick() {
  await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS)
  await flushPromises()
}

describe('UpdateBanner', () => {
  it('keeps an empty polite live region until a reload is offered', async () => {
    const w = mount(UpdateBanner)
    const region = w.get('[role="status"]')
    expect(region.attributes('aria-live')).toBe('polite')
    expect(w.find('[data-test="update-banner"]').exists()).toBe(false)
    offerReload()
    await flushPromises()
    expect(region.text()).toContain('shoes-admin was updated. Reload to use the new version')
    expect(w.get('[data-test="update-reload"]').element.tagName).toBe('BUTTON')
  })

  it('Reload opens the page a failed navigation was heading to, else reloads in place', async () => {
    const location = { reload: vi.fn(), assign: vi.fn() }
    vi.stubGlobal('location', location)
    const w = mount(UpdateBanner)
    offerReload()
    await flushPromises()
    await w.get('[data-test="update-reload"]').trigger('click')
    expect(location.reload).toHaveBeenCalledOnce()
    offerReload('/listeners?edit=1')
    await w.get('[data-test="update-reload"]').trigger('click')
    expect(location.assign).toHaveBeenCalledWith('/panel/listeners?edit=1')
  })

  it('Later hides it', async () => {
    const w = mount(UpdateBanner)
    offerReload()
    await flushPromises()
    await w.get('[data-test="update-later"]').trigger('click')
    expect(w.find('[data-test="update-banner"]').exists()).toBe(false)
  })

  it('says the panel was updated in direct mode, and never polls', async () => {
    mode.value = 'direct'
    signedIn()
    const w = mount(UpdateBanner)
    offerReload()
    await flushPromises()
    expect(w.text()).toContain('The panel was updated.')
    await tick()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('the hub status poll', () => {
  it('shows the banner on a version change, not on the first read or a restart', async () => {
    signedIn()
    const w = mount(UpdateBanner)
    fetchMock.mockResolvedValueOnce(status('0.3.4', 'a'))
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/v1\/status$/)
    expect(w.find('[data-test="update-banner"]').exists()).toBe(false)
    fetchMock.mockResolvedValueOnce(status('0.3.4', 'b'))
    await tick()
    expect(w.find('[data-test="update-banner"]').exists()).toBe(false)
    fetchMock.mockResolvedValueOnce(status('0.3.5', 'c'))
    await tick()
    expect(w.find('[data-test="update-banner"]').exists()).toBe(true)
  })

  it('compares against the sign-in read', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { username: 'admin' })).mockResolvedValueOnce(status('0.3.4'))
    await useSessionStore().login('admin', 'admin')
    const w = mount(UpdateBanner)
    fetchMock.mockResolvedValueOnce(status('0.3.5'))
    await tick()
    expect(w.find('[data-test="update-banner"]').exists()).toBe(true)
  })

  it('pauses while hidden and checks at once when the tab comes back', async () => {
    signedIn()
    mount(UpdateBanner)
    fetchMock.mockResolvedValue(status('0.3.4'))
    setVisibility('hidden')
    await tick()
    await tick()
    expect(fetchMock).not.toHaveBeenCalled()
    setVisibility('visible')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('stops on sign-out and starts again on sign-in', async () => {
    const session = signedIn()
    mount(UpdateBanner)
    fetchMock.mockResolvedValue(status('0.3.4'))
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    session.username = null
    await tick()
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    session.username = 'admin'
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a 401 goes through the session-expiry check; other failures wait for the next tick', async () => {
    signedIn()
    const w = mount(UpdateBanner)
    fetchMock.mockResolvedValueOnce(json(502, { message: 'restarting' }))
    await tick()
    expect(expiry.confirmSignedOut).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce(json(401, { message: 'Not signed in' }))
    await tick()
    expect(expiry.confirmSignedOut).toHaveBeenCalledOnce()
    expect(w.find('[data-test="update-banner"]').exists()).toBe(false)
  })

  it('stops when the shell unmounts', async () => {
    signedIn()
    const w = mount(UpdateBanner)
    w.unmount()
    await tick()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

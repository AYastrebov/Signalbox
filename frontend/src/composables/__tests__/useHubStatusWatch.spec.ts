import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, shallowRef } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { StreamHealth } from '../useStream'

vi.mock('../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode: 'hub' }), getRuntimeApiUrl: () => '' }))
const expiry = vi.hoisted(() => ({ confirmSignedOut: vi.fn() }))
vi.mock('../../lib/session-expiry', () => expiry)
const health = shallowRef<StreamHealth>('idle')
vi.mock('../useStream', () => ({ useStreamHealth: () => ({ health }) }))

import { DOWN_POLL_MS, STATUS_POLL_MS, useHubStatusWatch } from '../useHubStatusWatch'
import { resetAppUpdate, updateOffered } from '../../lib/app-update'
import { askHubHealth, fileDrifted, forgetHubHealth, hubUnreachable, shoesTrouble } from '../../lib/hub-health'
import { useSessionStore } from '../../stores/session'

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status })
}
const status = (admin_version: string, instance_id = 'a', more: object = {}) => json(200, { admin_version, instance_id, mode: 'hub', features: [], ...more })
const down = () => status('1', 'a', { shoes: { state: 'exited', restarts: 2, last_error: 'no' } })
const well = () => status('1', 'a', { shoes: { state: 'ready', restarts: 0, last_error: null } })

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

const mountShell = () => mount(defineComponent({ setup: () => (useHubStatusWatch(), () => null) }))

beforeEach(() => {
  resetAppUpdate()
  forgetHubHealth()
  health.value = 'idle'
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

async function tick(ms = STATUS_POLL_MS) {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPromises()
}

describe('the hub status poll', () => {
  it('offers the reload on a version change, not on the first read or a restart', async () => {
    signedIn()
    mountShell()
    fetchMock.mockResolvedValueOnce(status('0.3.4', 'a'))
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/v1\/status$/)
    expect(updateOffered.value).toBe(false)
    fetchMock.mockResolvedValueOnce(status('0.3.4', 'b'))
    await tick()
    expect(updateOffered.value).toBe(false)
    fetchMock.mockResolvedValueOnce(status('0.3.5', 'c'))
    await tick()
    expect(updateOffered.value).toBe(true)
  })

  it('compares against the sign-in read', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { username: 'admin' })).mockResolvedValueOnce(status('0.3.4'))
    await useSessionStore().login('admin', 'admin')
    mountShell()
    fetchMock.mockResolvedValueOnce(status('0.3.5'))
    await tick()
    expect(updateOffered.value).toBe(true)
  })

  it('pauses while hidden and checks at once when the tab comes back', async () => {
    signedIn()
    mountShell()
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
    mountShell()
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
    mountShell()
    fetchMock.mockResolvedValueOnce(json(502, { message: 'restarting' }))
    await tick()
    expect(expiry.confirmSignedOut).not.toHaveBeenCalled()
    expect(hubUnreachable.value).toBe(true)
    fetchMock.mockResolvedValueOnce(json(401, { message: 'Not signed in' }))
    await tick()
    expect(expiry.confirmSignedOut).toHaveBeenCalledOnce()
    expect(hubUnreachable.value).toBe(false)
    expect(updateOffered.value).toBe(false)
  })

  it('stops when the shell unmounts', async () => {
    signedIn()
    const w = mountShell()
    w.unmount()
    await tick()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("the server's health", () => {
  it('asks more often while shoes is down, and eases off once it is back', async () => {
    signedIn()
    mountShell()
    fetchMock.mockImplementation(async () => down())
    await tick()
    expect(shoesTrouble.value).toBe('down')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fetchMock.mockImplementation(async () => well())
    await tick(DOWN_POLL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(shoesTrouble.value).toBeNull()
    await tick(DOWN_POLL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("asks at once when the controller's streams drop, and when they return", async () => {
    signedIn()
    mountShell()
    fetchMock.mockImplementation(async () => down())
    health.value = 'connecting'
    await nextTick()
    health.value = 'live'
    await flushPromises()
    expect(fetchMock).not.toHaveBeenCalled()
    health.value = 'reconnecting'
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(shoesTrouble.value).toBe('down')
    health.value = 'live'
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('asks again when told to during a read, since that answer may be from before', async () => {
    signedIn()
    mountShell()
    let answer = (_: Response) => {}
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (answer = r)))
    askHubHealth()
    await flushPromises()
    askHubHealth()
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fetchMock.mockResolvedValueOnce(well())
    answer(status('1', 'a', { config: { drift: true } }))
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fileDrifted.value).toBe(false)
  })

  it('claims nothing once the hub stops answering, or after sign-out', async () => {
    const session = signedIn()
    mountShell()
    fetchMock.mockImplementation(async () => down())
    await tick()
    expect(shoesTrouble.value).toBe('down')
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await tick(DOWN_POLL_MS)
    expect(shoesTrouble.value).toBeNull()
    expect(hubUnreachable.value).toBe(true)
    // Asked as often as while shoes is down.
    await tick(DOWN_POLL_MS)
    expect(hubUnreachable.value).toBe(false)
    expect(shoesTrouble.value).toBe('down')
    session.username = null
    await flushPromises()
    expect(shoesTrouble.value).toBeNull()
  })
})

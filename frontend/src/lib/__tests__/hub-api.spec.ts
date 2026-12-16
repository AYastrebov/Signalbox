import { afterEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ mockHubFetch: vi.fn() }))
vi.mock('../../mock/hub', () => mock)

import { hubFetch } from '../hub-api'
import { isUnreachableError } from '../api-error'
import { forgetHubHealth, hubUnreachable } from '../hub-health'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  mock.mockHubFetch.mockReset()
})

describe('hubFetch', () => {
  it('goes to the mock hub only when VITE_MOCK and VITE_MOCK_HUB are both true, read per request', async () => {
    const real = vi.fn().mockResolvedValue(new Response('{}'))
    vi.stubGlobal('fetch', real)
    mock.mockHubFetch.mockResolvedValue(new Response('{"mock":true}'))

    vi.stubEnv('VITE_MOCK', 'true')
    vi.stubEnv('VITE_MOCK_HUB', 'true')
    await hubFetch('/status')
    expect(mock.mockHubFetch).toHaveBeenCalledWith('/status', undefined)
    expect(real).not.toHaveBeenCalled()

    vi.stubEnv('VITE_MOCK_HUB', 'false')
    await hubFetch('/status')
    expect(mock.mockHubFetch).toHaveBeenCalledTimes(1)
    expect(real).toHaveBeenCalledTimes(1)

    vi.stubEnv('VITE_MOCK_HUB', 'true')
    vi.stubEnv('VITE_MOCK', 'false')
    await hubFetch('/status')
    expect(mock.mockHubFetch).toHaveBeenCalledTimes(1)
    expect(real).toHaveBeenCalledTimes(2)
  })

  it("says the hub didn't answer in its own words, and lets an abort through", async () => {
    vi.stubEnv('VITE_MOCK', 'false')
    forgetHubHealth()
    const fetchMock = vi.fn().mockRejectedValueOnce(new DOMException('stopped', 'AbortError')).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(hubFetch('/entries')).rejects.toMatchObject({ name: 'AbortError' })
    expect(hubUnreachable.value).toBe(false)
    const error = await hubFetch('/entries').catch((e: unknown) => e)
    expect((error as Error).message).toBe("the hub didn't answer")
    expect(isUnreachableError(error)).toBe(true)
    expect(hubUnreachable.value).toBe(true)
  })
})

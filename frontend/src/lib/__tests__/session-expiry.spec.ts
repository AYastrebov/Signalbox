import { beforeEach, describe, expect, it, vi } from 'vitest'

const router = vi.hoisted(() => ({ currentRoute: { value: { name: 'listeners', fullPath: '/listeners' } }, push: vi.fn() }))
vi.mock('../../router', () => ({ default: router }))
const session = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('../../stores/session', () => ({ useSessionStore: () => session }))

import { useEntryDraft } from '../../composables/useEntryDraft'
import { confirmSignedOut } from '../session-expiry'

beforeEach(() => {
  localStorage.clear()
  router.push.mockReset()
  session.refresh.mockReset()
})

describe('confirmSignedOut', () => {
  it('keeps the entry drafts across an expiry: a long form typed past it survives signing back in', async () => {
    useEntryDraft('new', 'admin').save({ entry: { password: 'secret' } })
    session.refresh.mockResolvedValue(false)
    expect(await confirmSignedOut()).toBe(true)
    expect(useEntryDraft('new', 'admin').load()).toEqual({ entry: { password: 'secret' } })
    expect(router.push).toHaveBeenCalledWith({ name: 'login', query: { redirect: '/listeners' } })
  })

  it('keeps them while still signed in, or when the hub cannot say', async () => {
    useEntryDraft('new', 'admin').save({ entry: { name: 'kept' } })
    session.refresh.mockResolvedValue(true)
    expect(await confirmSignedOut()).toBe(false)
    session.refresh.mockRejectedValue(new Error('restarting'))
    expect(await confirmSignedOut()).toBe(false)
    expect(useEntryDraft('new', 'admin').load()).not.toBeNull()
  })
})

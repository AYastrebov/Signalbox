import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearEntryDrafts, entryDraftKeys, useEntryDraft } from '../useEntryDraft'

beforeEach(() => localStorage.clear())
afterEach(() => vi.useRealTimers())

describe('useEntryDraft', () => {
  it('scopes drafts per signed-in user', () => {
    useEntryDraft('3', 'alice').save({ entry: { password: 'a' } })
    expect(useEntryDraft('3', 'bob').load()).toBeNull()
    expect(useEntryDraft('3', 'alice').load()).toEqual({ entry: { password: 'a' } })
    expect(entryDraftKeys('alice')).toEqual(['3'])
    expect(entryDraftKeys('bob')).toEqual([])
  })

  it('clearEntryDrafts removes every user’s drafts and nothing else', () => {
    useEntryDraft('new', 'alice').save({})
    useEntryDraft('new', 'a:b').save({})
    localStorage.setItem('other', '1')
    clearEntryDrafts()
    expect(entryDraftKeys('alice')).toEqual([])
    expect(entryDraftKeys('a:b')).toEqual([])
    expect(localStorage.getItem('other')).toBe('1')
  })

  it('drops a draft older than 24 hours when it is read', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'))
    useEntryDraft('new', 'alice').save({ entry: { password: 'a' } })
    vi.setSystemTime(new Date('2026-11-01T23:59:59Z'))
    expect(useEntryDraft('new', 'alice').load()).toEqual({ entry: { password: 'a' } })
    vi.setSystemTime(new Date('2026-11-02T00:00:01Z'))
    expect(useEntryDraft('new', 'alice').load()).toBeNull()
    expect(entryDraftKeys('alice')).toEqual([])
  })

  it('treats a draft without a timestamp as too old', () => {
    useEntryDraft('new', 'alice').save({ entry: {} })
    const key = Object.keys(localStorage).find((k) => k.startsWith('panel.entryDraft'))!
    localStorage.setItem(key, JSON.stringify({ entry: { password: 'old format' } }))
    expect(useEntryDraft('new', 'alice').load()).toBeNull()
  })
})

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

  it('keeps each page in its own namespace, and reads an unprefixed key as a Listeners one, moving it once', () => {
    useEntryDraft('exits:new', 'alice').save({ entry: { client_group: 'nl' } })
    expect(useEntryDraft('listeners:new', 'alice').load()).toBeNull()
    expect(entryDraftKeys('alice', 'exits')).toEqual(['new'])
    expect(entryDraftKeys('alice', 'listeners')).toEqual([])
    // A draft stored before the namespaces, under the bare row id.
    const exitKey = Object.keys(localStorage).find((k) => k.endsWith(':exits:new'))!
    const old = exitKey.replace(/exits:new$/, '3')
    localStorage.setItem(old, JSON.stringify({ savedAt: Date.now(), draft: { entry: { password: 'a' } } }))
    expect(entryDraftKeys('alice')).toEqual(['3'])
    expect(useEntryDraft('listeners:3', 'alice').load()).toEqual({ entry: { password: 'a' } })
    expect(localStorage.getItem(old)).toBeNull()
    expect(localStorage.getItem(old.replace(/3$/, 'listeners:3'))).not.toBeNull()
    expect(entryDraftKeys('alice')).toEqual(['3'])
  })
})

import { beforeEach, describe, expect, it } from 'vitest'
import { clearEntryDrafts, entryDraftKeys, useEntryDraft } from '../useEntryDraft'

beforeEach(() => localStorage.clear())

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
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDraft, loadDraft, saveDraft } from '../config-draft'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('config draft', () => {
  it('round-trips per live revision', () => {
    saveDraft(3, 'three')
    saveDraft(4, 'four')
    saveDraft(null, 'none')
    expect(loadDraft(3)).toBe('three')
    expect(loadDraft(4)).toBe('four')
    expect(loadDraft(null)).toBe('none')
    expect(loadDraft(5)).toBeNull()
  })

  it('keys by base path and live id, null meaning 0', () => {
    saveDraft(null, 'x')
    expect(localStorage.getItem('panel.configDraft.v1:/:0')).toBe('x')
    saveDraft(7, 'y')
    expect(localStorage.getItem('panel.configDraft.v1:/:7')).toBe('y')
  })

  it('clear removes only that revision', () => {
    saveDraft(1, 'a')
    saveDraft(2, 'b')
    clearDraft(1)
    expect(loadDraft(1)).toBeNull()
    expect(loadDraft(2)).toBe('b')
  })

  it('swallows a throwing localStorage', () => {
    const boom = () => {
      throw new Error('blocked')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(boom)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(boom)
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(boom)
    expect(() => saveDraft(1, 'a')).not.toThrow()
    expect(loadDraft(1)).toBeNull()
    expect(() => clearDraft(1)).not.toThrow()
  })
})

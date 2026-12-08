import { describe, expect, it } from 'vitest'
import { expiryDay, fromDateInput, toDateInput } from '../expiry'

describe('a user’s last day of access', () => {
  it('lasts until the day ends, here', () => {
    const at = fromDateInput('2027-03-31')!
    expect(new Date(at * 1000)).toEqual(new Date(2027, 3, 1))
    expect(toDateInput(at)).toBe('2027-03-31')
    expect(expiryDay(at, 'en')).toBe('Mar 31, 2027')
    expect(new Date(fromDateInput('2026-12-31')! * 1000)).toEqual(new Date(2027, 0, 1))
  })

  it('can be none', () => {
    expect(fromDateInput('')).toBeNull()
    expect(toDateInput(null)).toBe('')
  })

  it('is the day of a moment set elsewhere', () => {
    expect(toDateInput(new Date(2027, 2, 31, 14, 30).getTime() / 1000)).toBe('2027-03-31')
  })
})

import { describe, expect, it } from 'vitest'
import { daysLeft, expiryDay, fromDateInput, toDateInput } from '../expiry'

describe('a user’s last day of access', () => {
  it('lasts until the day ends, here', () => {
    const at = fromDateInput('2027-03-31')!
    expect(new Date(at * 1000)).toEqual(new Date(2027, 3, 1))
    expect(toDateInput(at)).toBe('2027-03-31')
    expect(expiryDay(at, 'en')).toBe('Mar 31, 2027')
    expect(new Date(fromDateInput('2026-12-31')! * 1000)).toEqual(new Date(2027, 0, 1))
  })

  it('is counted in days here, whatever the hour', () => {
    const at = fromDateInput('2027-03-31')!
    expect(daysLeft(at, new Date(2027, 2, 31, 23, 59).getTime())).toBe(0)
    expect(daysLeft(at, new Date(2027, 2, 30, 0, 1).getTime())).toBe(1)
    // Over a change of the clocks, where there is one.
    expect(daysLeft(at, new Date(2027, 2, 1, 23).getTime())).toBe(30)
    expect(daysLeft(at, new Date(2027, 3, 1, 0, 1).getTime())).toBe(-1)
  })

  it('can be none', () => {
    expect(fromDateInput('')).toBeNull()
    expect(toDateInput(null)).toBe('')
  })

  it('is the day of a moment set elsewhere', () => {
    expect(toDateInput(new Date(2027, 2, 31, 14, 30).getTime() / 1000)).toBe('2027-03-31')
  })
})

import { describe, expect, it } from 'vitest'
import { fromQuotaInput, toQuotaInput } from '../quota'

describe('quota sizes', () => {
  it('are typed in GiB or GB', () => {
    expect(fromQuotaInput('1.5', 'binary')).toBe(1.5 * 2 ** 30)
    expect(fromQuotaInput('1.5', 'decimal')).toBe(1.5e9)
    expect(fromQuotaInput('', 'binary')).toBeNull()
    expect(fromQuotaInput('x', 'binary')).toBeNull()
  })

  it('are shown as they were typed', () => {
    expect(toQuotaInput(undefined, 'binary')).toBe('')
    for (const units of ['binary', 'decimal'] as const) for (const typed of ['50', '0.1', '0.25', '1024']) expect(toQuotaInput(fromQuotaInput(typed, units)!, units)).toBe(typed)
    expect(toQuotaInput(1e9, 'binary')).toBe('0.931323')
  })
})

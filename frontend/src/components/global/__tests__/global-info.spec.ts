import { describe, expect, it } from 'vitest'
import { limitText } from '../global-info'
import { GLOBAL_LIMIT_FIELDS } from '../../../forms/registry/global'

const seconds = GLOBAL_LIMIT_FIELDS.find((f) => f.unit === 'seconds')!

describe('limitText', () => {
  it('says a time in the largest unit it is a whole number of', () => {
    expect([86_400, 604_800, 7_200, 300, 90, 45, 0].map((n) => limitText(seconds, n))).toEqual(['1d', '7d', '2h', '5m', '90s', '45s', '0s'])
  })
})

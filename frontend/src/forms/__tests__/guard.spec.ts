import { describe, expect, it } from 'vitest'
import { splitGuard, withGuard } from '../guard'

describe('the guard at the head of a listener\'s rules', () => {
  it('reads back what it wrote, whatever the routing after it', () => {
    for (const guard of ['local', 'private'] as const) {
      for (const rest of [['streaming'], [{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'nl' }], ['block-all']]) {
        expect(splitGuard(withGuard(guard, rest))).toEqual({ guard, rest })
      }
    }
    expect(withGuard('none', ['streaming'])).toEqual(['streaming'])
    expect(withGuard('none', undefined)).toBeUndefined()
  })

  it('writes out direct routing, which a list of only a block rule would refuse', () => {
    expect(splitGuard(withGuard('local', undefined))).toEqual({ guard: 'local', rest: ['allow-all-direct'] })
    expect(splitGuard(withGuard('local', 'streaming'))).toEqual({ guard: 'local', rest: ['streaming'] })
  })

  it('blocks loopback, every spelling of it', () => {
    const [rule] = withGuard('local', undefined) as [{ masks: string[]; action: string }]
    expect(rule.action).toBe('block')
    expect(rule.masks).toEqual(expect.arrayContaining(['127.0.0.0/8', '0.0.0.0/8', '::1/128', '::/128']))
    expect(rule.masks).not.toContain('10.0.0.0/8')
  })

  it("leaves the operator's own rules alone", () => {
    const own = [{ masks: ['127.0.0.0/8'], action: 'block' }, 'allow-all-direct']
    expect(splitGuard(own)).toEqual({ guard: 'none', rest: own })
    const alone = (withGuard('local', undefined) as unknown[]).slice(0, 1)
    expect(splitGuard(alone)).toEqual({ guard: 'none', rest: alone })
    const more = withGuard('local', ['g']) as Record<string, unknown>[]
    const edited = [{ ...more[0], network: 'tcp' }, 'g']
    expect(splitGuard(edited).guard).toBe('none')
  })
})

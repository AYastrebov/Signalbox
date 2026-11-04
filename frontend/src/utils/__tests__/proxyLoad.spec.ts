import { describe, expect, it } from 'vitest'
import { loadByProxy, memberLoad, loadByRule } from '../proxyLoad'
import type { Rate } from '../rates'
import { conn } from './fixtures'

const a = conn({ id: 'a', chains: ['hk-reality', 'asia', 'proxy'], rulePayload: 'reality (root): match all' })
const b = conn({ id: 'b', chains: ['jp-tuic', 'asia', 'proxy'], rulePayload: 'reality (root): match all' })
const c = conn({ id: 'c', chains: ['DIRECT'], rulePayload: 'local-socks (root): match all' })
const rates = new Map<string, Rate>([
  ['a', { downRate: 100, upRate: 10 }],
  ['b', { downRate: 50, upRate: null }],
  ['c', { downRate: null, upRate: null }],
])

describe('proxy load', () => {
  it('counts every name in a chain', () => {
    const l = loadByProxy([a, b, c], rates)
    expect(l.get('proxy')).toEqual({ count: 2, rate: 160 })
    expect(l.get('asia')).toEqual({ count: 2, rate: 160 })
    expect(l.get('hk-reality')).toEqual({ count: 1, rate: 110 })
    expect(l.get('DIRECT')).toEqual({ count: 1, rate: 0 })
  })

  it('splits a group by the member it picked', () => {
    expect([...memberLoad([a, b, c], rates, 'proxy')]).toEqual([['asia', { count: 2, rate: 160 }]])
    expect(Object.fromEntries(memberLoad([a, b, c], rates, 'asia'))).toEqual({
      'hk-reality': { count: 1, rate: 110 },
      'jp-tuic': { count: 1, rate: 50 },
    })
    // A leaf at the front of a chain has no members.
    expect(memberLoad([c], rates, 'DIRECT').size).toBe(0)
  })

  it('groups hits by full rule payload', () => {
    const l = loadByRule([a, b, c], rates)
    expect(l.get('reality (root): match all')).toEqual({ count: 2, rate: 160 })
    expect(l.get('local-socks (root): match all')).toEqual({ count: 1, rate: 0 })
  })
})

import { describe, expect, it } from 'vitest'
import type { GroupProxy, Proxy, Rule } from '../../types/api'
import { defaultDirects, directRoutes, exitLabel, rulesThroughDirect, throughDirect } from '../direct-routes'
import { conn } from './fixtures'

const leaf = (name: string, type = 'Direct'): Proxy => ({ name, type, udp: true, alive: true, history: [] })
const group = (name: string, all: string[]): GroupProxy => ({ name, type: 'Selector', all, now: all[0], udp: true, alive: true, history: [] })
const rule = (index: number, inbound: string, proxy: string): Rule => ({
  index,
  type: 'Shoes',
  payload: `${inbound} (root): match all`,
  proxy,
  size: 0,
  shoes: { inbound, scope: 'root' },
})

describe('defaultDirects', () => {
  it('takes the direct leaves shoes named for a listener, never a named, grouped or non-direct one', () => {
    const proxies = Object.fromEntries(
      [leaf('client-5-1'), leaf('client-6-1'), leaf('client-7-1', 'VLESS'), leaf('home-direct'), leaf('client-9-2'), group('pick', ['client-9-2']), leaf('DIRECT')].map((p) => [p.name, p]),
    )
    expect([...defaultDirects(proxies)]).toEqual(['client-5-1', 'client-6-1'])
  })
})

describe('directRoutes', () => {
  it('lists the listeners that go straight out, in rule order, and whose default each leaf is', () => {
    const rules = [rule(3, 'amneziawg', 'REJECT'), rule(4, 'amneziawg', 'DIRECT'), rule(0, 'shadowsocks', 'client-5-1'), rule(1, 'vless', 'client-6-1'), rule(2, 'vless', 'client-6-1'), rule(5, 'edge', 'nl')]
    const r = directRoutes(rules, new Set(['client-5-1', 'client-6-1']))
    expect(r.listeners).toEqual(['shadowsocks', 'vless', 'amneziawg'])
    expect(r.owners.get('client-6-1')).toEqual(['vless'])
    expect(r.owners.has('DIRECT')).toBe(false)
  })
})

describe('a default route as DIRECT', () => {
  const defaults = new Set(['client-5-1'])

  it('in connections, leaving every other one the same object', () => {
    const [own, other] = [conn({ chains: ['client-5-1'] }), conn({ chains: ['client-7-1', 'pick'] })]
    const out = throughDirect([own, other], defaults)
    expect(out[0]).toEqual({ ...own, chains: ['DIRECT'] })
    expect(out[1]).toBe(other)
    expect(own.chains).toEqual(['client-5-1'])
  })

  it('in rules', () => {
    expect(rulesThroughDirect([rule(0, 'ss', 'client-5-1'), rule(1, 'ss', 'nl')], defaults).map((r) => r.proxy)).toEqual(['DIRECT', 'nl'])
  })

  it("names shoes' built-in exits in words, and any other as it is", () => {
    expect(['DIRECT', 'REJECT', 'nl'].map(exitLabel)).toEqual(['This server', 'Blocked', 'nl'])
  })
})

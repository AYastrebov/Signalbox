import { describe, expect, it } from 'vitest'
import type { Proxy, Rule } from '../../types/api'
import { matchesRule, ruleCriteria, sectionsByListener, targetKind } from '../rules'
import { delayState } from '../delay'

const rule = (index: number, inbound: string, criteria: string, proxy: string, scope = 'root'): Rule => ({
  index,
  type: 'Shoes',
  payload: `${inbound} (${scope}): ${criteria}`,
  proxy,
  size: -1,
  shoes: { inbound, scope },
})

describe('rules', () => {
  const rules = [rule(2, 'hy2', 'match all', 'proxy'), rule(0, 'reality', '["openai.com"]', 'auto'), rule(1, 'reality', '"10.0.0.0/8"', 'REJECT')]

  it('groups by listener in config order', () => {
    expect(sectionsByListener(rules).map((s) => [s.inbound, s.rules.map((r) => r.index)])).toEqual([
      ['reality', [0, 1]],
      ['hy2', [2]],
    ])
  })

  it('strips the payload prefix, scope included', () => {
    expect(ruleCriteria(rule(0, 'tls', '["a.com"]', 'x', 'sni:example'))).toBe('["a.com"]')
  })

  it('classifies targets', () => {
    const proxies = {
      auto: { name: 'auto', type: 'URLTest', all: [], udp: true, alive: true, history: [] },
      hk: { name: 'hk', type: 'VLESS', udp: true, alive: true, history: [] },
    } as Record<string, Proxy>
    expect(['auto', 'hk', 'DIRECT', 'REJECT'].map((t) => targetKind(t, proxies))).toEqual(['group', 'exit', 'direct', 'reject'])
  })

  it('searches criteria and target', () => {
    expect(rules.filter((r) => matchesRule(r, 'OPENAI')).map((r) => r.index)).toEqual([0])
    expect(rules.filter((r) => matchesRule(r, 'reject')).map((r) => r.index)).toEqual([1])
  })
})

describe('delayState', () => {
  const p = (delays: number[]): Proxy => ({
    name: 'x',
    type: 'VLESS',
    udp: true,
    alive: true,
    history: delays.map((delay) => ({ time: '', delay })),
  })
  it('prefers a manual result, else the last sample', () => {
    expect(delayState(p([]))).toEqual({ kind: 'unprobed' })
    expect(delayState(p([80]))).toEqual({ kind: 'ok', delay: 80, band: 'fast' })
    expect(delayState(p([80, 0]))).toEqual({ kind: 'timeout' })
    expect(delayState(p([80]), { kind: 'failed', message: 'x' })).toEqual({ kind: 'failed' })
    expect(delayState(p([]), { kind: 'ok', delay: 900 })).toEqual({ kind: 'ok', delay: 900, band: 'slow' })
  })
})

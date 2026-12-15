import { describe, expect, it } from 'vitest'
import type { Proxy, Rule } from '../../types/api'
import { matchesRule, payloadLabel, ruleCriteria, sectionsByListener, targetKind } from '../rules'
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
    expect(ruleCriteria(rule(0, 'tls', '["a.com"]', 'x', 'sni:example'))).toBe('a.com')
  })

  it('names a payload by its listener and criteria, as a filter shows it', () => {
    expect(payloadLabel('hy2 (root/tls/a.com): {"masks":["a.com","b.com"]}')).toBe('hy2: a.com, b.com')
    expect(payloadLabel('odd payload')).toBe('odd payload')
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
    // By shoes' name for a target and by the page's.
    expect(rules.filter((r) => matchesRule(r, 'reject')).map((r) => r.index)).toEqual([1])
    expect(rules.filter((r) => matchesRule(r, 'blocked')).map((r) => r.index)).toEqual([1])
    expect(rules.filter((r) => matchesRule(r, 'everything')).map((r) => r.index)).toEqual([2])
  })
})

describe('delayState', () => {
  const p = (delays: number[]): Proxy => ({
    name: 'x',
    type: 'VLESS',
    udp: true,
    alive: true,
    history: delays.map((delay, i) => ({ time: `t${i}`, delay })),
  })
  it('prefers a manual result, else the last sample', () => {
    expect(delayState(p([]))).toEqual({ kind: 'unprobed' })
    expect(delayState(p([80]))).toEqual({ kind: 'ok', delay: 80, band: 'fast' })
    expect(delayState(p([80, 0]))).toEqual({ kind: 'timeout' })
    expect(delayState(p([80]), { result: { kind: 'failed', message: 'x' }, seen: 't0' })).toEqual({ kind: 'failed' })
    expect(delayState(p([]), { result: { kind: 'ok', delay: 900 }, seen: '' })).toEqual({ kind: 'ok', delay: 900, band: 'slow' })
  })

  it('lets newer history win over an older manual result', () => {
    // Manual test succeeded at sample t0; an automatic probe then failed (t1).
    expect(delayState(p([50, 0]), { result: { kind: 'ok', delay: 50 }, seen: 't0' })).toEqual({ kind: 'timeout' })
  })
})

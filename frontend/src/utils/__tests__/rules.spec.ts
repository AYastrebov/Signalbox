import { describe, expect, it } from 'vitest'
import type { Proxy, Rule } from '../../types/api'
import { criteriaLabel, matchesRule, ruleCriteria, sectionsByListener, targetKind } from '../rules'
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

  // Captured from shoes 0.3.7's /rules.
  it("unwraps shoes 0.3.7's masks-only criteria and keeps any other expression as printed", () => {
    expect(ruleCriteria(rule(0, 'inbound-9', '{"masks":["example.net","10.0.0.0/8"]}', 'REJECT'))).toBe('["example.net","10.0.0.0/8"]')
    expect(ruleCriteria(rule(1, 'inbound-9', '{"masks":"127.0.0.2/32"}', 'picker'))).toBe('"127.0.0.2/32"')
    const compound = '{"all":[{"masks":["127.0.0.4/32"]},{"network":["tcp"]}]}'
    expect(ruleCriteria(rule(2, 'inbound-9', compound, 'fastest'))).toBe(compound)
    expect(criteriaLabel('{"masks":{"rule_source_group":"ads"}}')).toBe('{"masks":{"rule_source_group":"ads"}}')
    expect(criteriaLabel('{"masks": broken')).toBe('{"masks": broken')
    expect(criteriaLabel('match all')).toBe('match all')
    expect(matchesRule(rule(3, 'r', '{"masks":["github.com"]}', 'proxy'), 'github')).toBe(true)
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

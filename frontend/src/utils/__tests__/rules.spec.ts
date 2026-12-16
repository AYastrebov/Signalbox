import { describe, expect, it } from 'vitest'
import type { Proxy, Rule } from '../../types/api'
import { liveListeners, payloadLabel, ruleCriteria, scopeLabel, targetKind, targetLabel } from '../rules'
import { UNNAMED } from '../rule-origin'
import { setLocale } from '../../i18n'
import live from './rules-live.json'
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
    expect(liveListeners(rules).map((l) => [l.inbound, l.parts.map((p) => p.rules.map((r) => r.rule.index))])).toEqual([
      ['reality', [[0, 1]]],
      ['hy2', [[2]]],
    ])
  })

  it('folds the copies shoes lists for the layers below into the rule they copy', () => {
    // The fixture's listener with three rules, six layers and two targets with rules of their own.
    const layers = liveListeners(live.rules as Rule[]).find((l) => l.inbound === 'layers')!
    expect(layers.parts.map((p) => [p.scope, p.rules.length])).toEqual([
      ['root', 3],
      ['root/tls/a.example.com/websocket/1', 2],
      ['root/tls/own.example.com', 4],
    ])
    const video = '{"domain_suffix":["video.example"]}'
    expect(layers.parts[0].rules[1].payloads).toEqual(['root', 'root/tls/a.example.com', 'root/tls/a.example.com/websocket/0', 'root/tls/default'].map((s) => `layers (${s}): ${video}`))
    expect(layers.parts[2].rules[2].payloads).toEqual([`layers (root/tls/own.example.com): ${video}`])
  })

  it('gives the traffic of a condition that stands twice to the first', () => {
    const twice = liveListeners([rule(0, 'a', '"x"', 'hk'), rule(1, 'a', '"x"', 'eu')])[0].parts[0].rules
    expect(twice.map((r) => r.payloads.length)).toEqual([1, 0])
  })

  it('names a target by what reaches it', async () => {
    expect(['root', 'wireguard', 'root/tls/a.com', 'root/reality/a.com', 'root/tls/default', 'root/tls/a.com/websocket/1', 'root/websocket/0/xhttp'].map((s) => scopeLabel(s))).toEqual(['', '', 'a.com', 'a.com', 'any other name', 'a.com, WebSocket target 2', 'WebSocket target 1'])
    expect(scopeLabel('root/tls/a.com/websocket/1', '/b')).toBe('a.com/b')
  })

  it('strips the payload prefix, scope included', () => {
    expect(ruleCriteria(rule(0, 'tls', '["a.com"]', 'x', 'sni:example'))).toBe('a.com')
  })

  it('names a payload by its listener and criteria, as a filter shows it', () => {
    expect(payloadLabel('hy2 (root/tls/a.com): {"masks":["a.com","b.com"]}')).toBe('hy2: a.com, b.com')
    expect(payloadLabel('odd payload')).toBe('odd payload')
  })

  it('classifies targets', () => {
    expect(['hk', 'DIRECT', 'REJECT', 'chain[a -> b]', UNNAMED].map(targetKind)).toEqual(['exit', 'direct', 'reject', 'path', 'path'])
  })

  it('says a target in words', async () => {
    const said = () => ['hk', 'DIRECT', 'REJECT', 'chain[hk -> eu]', 'routes[hk | chain[eu -> hk]]', 'chain[pool[hk | eu] -> DIRECT]', UNNAMED].map((x) => targetLabel(x))
    expect(said()).toEqual(['hk', 'This server', 'Blocked', 'hk → eu', 'hk or eu → hk', '(hk or eu) → This server', 'a server without a name'])
    await setLocale('ru')
    expect(said().slice(4)).toEqual(['hk или eu → hk', '(hk или eu) → Этот сервер', 'сервер без имени'])
    await setLocale('en')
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

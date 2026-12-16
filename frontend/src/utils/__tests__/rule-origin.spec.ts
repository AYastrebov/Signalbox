import { describe, expect, it } from 'vitest'
import type { Proxy, Rule } from '../../types/api'
import { defaultDirects, rulesThroughDirect } from '../direct-routes'
import { groupRules, layersOf, rulesAt, ruleExpression, ruleTarget, traceRules, UNNAMED, writeOut, type Origin } from '../rule-origin'
import { liveListeners } from '../rules'
// What shoes panel-0.3.8-5 answered for these entries (keys masked after), GET /rules and /proxies.
import live from './rules-live.json'

type Obj = Record<string, unknown>
const entries = live.entries as Obj[]
const rules = rulesThroughDirect(live.rules as Rule[], defaultDirects(live.proxies as unknown as Record<string, Proxy>))
const groups = new Map(entries.flatMap((e) => (typeof e.rule_group === 'string' ? [[e.rule_group, e] as const] : [])))
const listeners = entries.filter((e) => 'protocol' in e)
const running = new Map(liveListeners(rules).map((l) => [l.inbound, l]))
const of = (name: string) => running.get(name)!
const named = (o: Origin | null) => o && `${o.group} ${o.n}`

/** Each part of a listener with every rule's group. */
function traced(name: string, entry = listeners.find((e) => (e.name ?? 'inbound-12') === name)!) {
  const layers = layersOf(entry)
  return Object.fromEntries(of(name).parts.map((p) => [p.scope, traceRules(p.rules.map((r) => r.rule.proxy), writeOut(rulesAt(layers, p.scope), groups))?.map(named) ?? null]))
}
const MAIN = ['main 1', 'main 2', 'main 3']

describe('tracing what real shoes runs to the config', () => {
  it('names a group alone, after rules of its own, and shoes’ built-in ones', () => {
    expect(traced('alone')).toEqual({ root: MAIN })
    expect(traced('mixed')).toEqual({ root: [null, ...MAIN, 'extra 1', 'allow-all-direct 1'] })
    expect(traced('shut')).toEqual({ root: ['block-all 1'] })
    expect(traced('free')).toEqual({ root: ['allow-all-direct 1'] })
    expect(traced('wg')).toEqual({ wireguard: [null, ...MAIN] })
  })

  it('names them under TLS, WebSocket and ShadowTLS, and in the targets with rules of their own', () => {
    expect(traced('layers')).toEqual({
      root: MAIN,
      'root/tls/a.example.com/websocket/1': ['extra 1', 'block-all 1'],
      'root/tls/own.example.com': [null, ...MAIN],
    })
    expect(traced('hidden')).toEqual({ root: ['extra 1'] })
  })

  it('reads every kind of way out as the controller names it', () => {
    expect(traced('inbound-12')).toEqual({ root: [null, 'inline 1', null, null, null, null, null] })
    expect(traced('open')).toEqual({ root: [null] })
  })

  it('writes every condition as shoes prints it', () => {
    for (const entry of listeners) {
      const l = of((entry.name as string) ?? 'inbound-12')
      const layers = layersOf(entry)
      for (const p of l.parts) {
        const written = writeOut(rulesAt(layers, p.scope), groups)!
        expect(p.rules.map((r) => r.rule.payload)).toEqual(written.map((w) => `${l.inbound} (${p.scope}): ${w.criteria}`))
      }
    }
  })

  // Each pair is a rule's masks and what shoes (panel-0.3.8-5) printed for them.
  it.each<[unknown, string]>([
    [['a.com'], '{"masks":["a.com"]}'],
    [{ masks: 'a.com' }, '{"masks":"a.com"}'],
    [{ network: 'tcp' }, '{"network":["tcp"]}'],
    [[{ network: 'tcp' }], '{"any":[{"network":["tcp"]}]}'],
    [['a.com', { network: 'tcp' }], '{"any":[{"masks":"a.com"},{"network":["tcp"]}]}'],
    [{ all: [{ domain_suffix: ['example.com'] }, '10.0.0.0/8'] }, '{"all":[{"domain_suffix":["example.com"]},{"masks":"10.0.0.0/8"}]}'],
    [{ not: ['c.example', 'd.example'] }, '{"not":{"masks":["c.example","d.example"]}}'],
    [{ not: [{ network: 'tcp' }, 'b.com'] }, '{"not":{"any":[{"network":["tcp"]},{"masks":"b.com"}]}}'],
  ])('writes %j in the one form shoes prints', (masks, printed) => {
    expect(ruleExpression({ masks, action: 'block' })).toBe(printed)
  })

  it('knows every layer shoes has', () => {
    const scopes = live.rules.filter((r) => r.shoes.inbound === 'layers').map((r) => r.shoes.scope)
    expect(new Set(layersOf(listeners.find((e) => e.name === 'layers')!).map((l) => l.scope))).toEqual(new Set(scopes))
  })
})

describe('when the two disagree', () => {
  const entry = (rules: unknown) => ({ name: 'alone', address: '127.0.0.1:1', protocol: { type: 'socks' }, rules })
  it('names nothing: another length, another target, a group nobody has', () => {
    expect(traced('alone', entry(['main', 'extra']))).toEqual({ root: null })
    expect(traced('alone', entry(['extra', 'extra', 'extra']))).toEqual({ root: null })
    expect(traced('alone', entry('gone'))).toEqual({ root: null })
    expect(traced('alone', entry(undefined))).toEqual({ root: null })
  })
})

it('reads targets in the old spelling, and servers without a name', () => {
  expect(ruleTarget({ masks: 'a', action: 'allow', client_proxies: ['hk', 'eu'] })).toBe('routes[hk | eu]')
  expect(ruleTarget({ masks: 'a', client_chain: { protocol: { type: 'direct' } } })).toBe('DIRECT')
  expect(ruleTarget({ masks: 'a', client_chain: ['hk', { address: 'a:1', protocol: { type: 'socks' } }] })).toBe(`chain[hk -> ${UNNAMED}]`)
  // Only a name the controller makes up stands for one.
  const rule = writeOut([{ masks: 'a', client_chain: { address: 'a:1', protocol: { type: 'socks' } } }], groups)
  expect(traceRules(['client-5-2'], rule)).toEqual([null])
  expect(traceRules(['hk'], rule)).toBeNull()
})

it('counts a group’s rules from 1, a lone rule under its alias too', () => {
  expect(groupRules('x', { rule_group: 'x', rule: { masks: 'a', action: 'block' } })).toEqual([{ criteria: '{"masks":"a"}', target: 'REJECT', origin: { group: 'x', n: 1 } }])
})

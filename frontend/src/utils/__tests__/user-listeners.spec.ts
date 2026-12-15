import { describe, expect, it } from 'vitest'
import type { Rule } from '../../types/api'
import { copiedListener, rulesOnce, seatedName, underListeners } from '../user-listeners'
import { conn } from './fixtures'

const ANNA = 'hy.0123456789abcdef.12345678'
/** A listener with a path each: its tag is the start of its mark. */
const PATHS = 'cdn.0123456789abcdef.01234567'
const BORIS = 'hy.fedcba9876543210.89abcdef'

it('reads the listener out of a copy’s name', () => {
  expect(copiedListener(ANNA)).toBe('hy')
  expect(copiedListener(`a.b.${ANNA}`)).toBe('a.b.hy')
  expect(copiedListener('hy')).toBeNull()
  expect(copiedListener('hy.example.com')).toBeNull()
  expect(copiedListener('hy.0123456789ABCDEF.01234567')).toBeNull()
})

it('puts connections under their listener', () => {
  const plain = conn({ id: '1', metadata: { inboundName: 'a' } })
  const theirs = conn({ id: '2', rulePayload: `${ANNA} (server): match all`, metadata: { inboundName: ANNA, type: 'hysteria2' } })
  const none = [plain]
  expect(underListeners(none)).toBe(none)
  const [a, b] = underListeners([plain, theirs])
  expect(a).toBe(plain)
  expect(b.metadata).toMatchObject({ inboundName: 'hy', type: 'hysteria2' })
  expect(b.rulePayload).toBe('hy (server): match all')
  expect(theirs.metadata.inboundName).toBe(ANNA)
})

describe('rulesOnce', () => {
  const rule = (index: number, inbound: string, what: string): Rule => ({ index, type: 'Shoes', payload: `${inbound} (server): ${what}`, proxy: 'DIRECT', size: -1, shoes: { inbound, scope: 'server' } })
  it('keeps one copy’s rules, in place', () => {
    const rules = [rule(0, 'a', 'x'), rule(1, ANNA, 'x'), rule(2, ANNA, 'x'), rule(3, BORIS, 'x'), rule(4, BORIS, 'x'), rule(5, 'b', 'x')]
    expect(rulesOnce(rules).map((r) => [r.index, r.shoes.inbound, r.payload])).toEqual([
      [0, 'a', 'a (server): x'],
      [1, 'hy', 'hy (server): x'],
      [2, 'hy', 'hy (server): x'],
      [5, 'b', 'b (server): x'],
    ])
  })
  it('keeps one user’s rules of a listener with a path each, as if it ran itself', () => {
    const at = (index: number, scope: string, what: string): Rule => ({ index, type: 'Shoes', payload: `${PATHS} (${scope}): ${what}`, proxy: 'DIRECT', size: -1, shoes: { inbound: PATHS, scope } })
    const rules = [at(0, 'root', 'x'), at(1, 'root/tls/a/websocket/0', 'block'), at(2, 'root/tls/a/websocket/10', 'y'), at(3, 'root/tls/a/websocket/10', 'z'), at(4, 'root/tls/a/websocket/9', 'y')]
    expect(rulesOnce(rules).map((r) => [r.index, r.shoes, r.payload])).toEqual([
      [2, { inbound: 'cdn', scope: 'root/tls/a/websocket/0' }, 'cdn (root/tls/a/websocket/0): y'],
      [3, { inbound: 'cdn', scope: 'root/tls/a/websocket/0' }, 'cdn (root/tls/a/websocket/0): z'],
    ])
  })
})

it('counts the connections of every path toward the same rule', () => {
  const on = (inboundName: string) => conn({ id: '1', rulePayload: `${inboundName} (root/websocket/7): x`, metadata: { inboundName } })
  expect(underListeners([on(PATHS)])[0].rulePayload).toBe('cdn (root/websocket/0): x')
  // The targets of a copy are the listener's own.
  expect(underListeners([on(ANNA)])[0].rulePayload).toBe('hy (root/websocket/7): x')
})

it('keeps whose place a connection came in by', () => {
  const seat = (inboundName: string, payload: string) => underListeners([conn({ rulePayload: `${inboundName} ${payload}`, metadata: { inboundName } })])[0].seat
  expect(seat(ANNA, '(root/websocket/7): x')).toBe('0123456789abcdef')
  expect(seat(PATHS, '(root/tls/a/websocket/7): x')).toBe(7)
  expect(seat(PATHS, '(root): x')).toBeUndefined()
  expect(seat('hy', '(root/websocket/7): x')).toBeUndefined()
})

it('calls a listener without a name as the hub does', () => {
  expect(seatedName({ id: 3 })).toBe('listener-3')
  expect(seatedName({ id: 3, name: 'cdn' })).toBe('cdn')
})

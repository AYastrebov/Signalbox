import { describe, expect, it } from 'vitest'
import { freeUserPorts, isQuic, readPorts, sharedBy } from '../user-sharing'

const at = (protocol: object, more = {}) => ({ address: '0.0.0.0:443', protocol, ...more })
const target = (protocol: object) => ({ protocol })

describe('sharedBy', () => {
  it('makes users clients of a WireGuard listener, and gives them copies of the rest', () => {
    expect(sharedBy(at({ type: 'wireguard' }))).toBe('clients')
    for (const type of ['vless', 'ss', 'hy2', 'tuic', 'socks', 'http', 'anytls']) expect(sharedBy(at({ type }))).toBe('copies')
  })
  it('looks inside the layers, at every way in', () => {
    const vless = target({ type: 'vless' })
    expect(sharedBy(at({ type: 'tls', reality_targets: { a: vless } }))).toBe('copies')
    expect(sharedBy(at({ type: 'tls', tls_targets: { a: vless }, default_tls_target: target({ type: 'ws', targets: [vless] }) }))).toBe('copies')
    expect(sharedBy(at({ type: 'tls', tls_targets: { a: vless }, default_tls_target: target({ type: 'forward' }) }))).toBeNull()
    expect(sharedBy(at({ type: 'tls', tls_targets: { a: vless }, shadowtls_targets: { b: vless } }))).toBeNull()
    expect(sharedBy(at({ type: 'tls' }))).toBeNull()
  })
  it('leaves out what isn’t a listener on one address', () => {
    expect(sharedBy(null)).toBeNull()
    expect(sharedBy({ client_group: 'x' })).toBeNull()
    expect(sharedBy({ path: '/run/s.sock', protocol: { type: 'socks' } })).toBeNull()
    expect(sharedBy(at({ type: 'mixed' }))).toBeNull()
  })
})

it('knows QUIC', () => {
  expect(isQuic(at({ type: 'hysteria2' }))).toBe(true)
  expect(isQuic(at({ type: 'vless' }, { transport: 'quic' }))).toBe(true)
  expect(isQuic(at({ type: 'vless' }))).toBe(false)
  expect(isQuic(null)).toBe(false)
})

it('suggests ports nothing else has', () => {
  expect(freeUserPorts([])).toEqual({ first: 20000, last: 20099 })
  expect(freeUserPorts([[443, 443], [20099, 20150]])).toEqual({ first: 20200, last: 20299 })
})

it('reads a range the hub takes', () => {
  expect(readPorts('20000', ' 20009 ')).toEqual({ first: 20000, last: 20009 })
  expect(readPorts(443, 443)).toEqual({ first: 443, last: 443 })
  for (const [a, b] of [['2', '1'], ['0', '5'], ['', '5'], ['1', '1001'], ['65530', '65536'], ['1.5', '3']]) expect(readPorts(a, b), `${a}-${b}`).toBeNull()
})

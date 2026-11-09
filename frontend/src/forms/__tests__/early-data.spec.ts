import { describe, expect, it } from 'vitest'
import { earlyDataCeiling, earlyDataRules, encodedLength } from '../early-data'
import type { FieldProblem } from '../rules'

type E = Record<string, unknown>
const k = (key: string) => `forms.problem.earlyData.${key}`
const run = (o: E, server: boolean) => {
  const out: FieldProblem[] = []
  earlyDataRules(o, 'protocol', server, out)
  return out.map((p) => `${p.path}:${p.messageKey}`)
}
const host = { Host: 'cdn.example.com' }
const client = (extra: E = {}) => run({ matching_path: '/ws', matching_headers: host, max_early_data: 2048, ...extra }, false)
const target = (extra: E = {}) => run({ matching_path: '/ws', max_early_data: 2048, ...extra }, true)

// The cases of validation_rejects_ambiguous_unsafe_or_unrepresentable_options
// (src/websocket/early_data.rs at v0.3.7), and the 2048-byte ceiling arithmetic.
describe('earlyDataRules', () => {
  it('checks nothing while early data is off, but a header needs a size', () => {
    expect(run({}, false)).toEqual([])
    expect(run({ early_data_header_name: '' }, false)).toEqual([])
    expect(run({ matching_path: 'no-slash' }, true)).toEqual([])
    expect(run({ early_data_header_name: 'X-Early' }, false)).toEqual([`protocol.early_data_header_name:${k('headerNeedsMax')}`])
  })

  it('accepts a header or path carrier on both sides', () => {
    for (const header of [undefined, '', 'X-Early', 'Sec-WebSocket-Protocol']) {
      expect(client({ early_data_header_name: header }), String(header)).toEqual([])
      expect(target({ early_data_header_name: header }), String(header)).toEqual([])
    }
  })

  it('a server target in path mode needs its path; a client needs a Host', () => {
    expect(run({ max_early_data: 32 }, true)).toEqual([`protocol.matching_path:${k('pathModeNeedsPath')}`])
    expect(run({ max_early_data: 32, early_data_header_name: 'X-Early' }, true)).toEqual([])
    expect(run({ matching_path: '/ws', max_early_data: 32 }, false)).toEqual([`protocol.matching_headers:${k('clientHost')}`])
    expect(client({ matching_headers: { host: 'h.example:443' } })).toEqual([])
    expect(client({ matching_headers: { Host: 'user@h.example' } })).toEqual([`protocol.matching_headers:${k('host')}`])
  })

  it('refuses a path shoes cannot carry', () => {
    for (const path of ['', 'ws', '/ws#x', '/ws\r\nX: y', '/ws space', '/wś']) expect(client({ matching_path: path }), path).toEqual([`protocol.matching_path:${k('path')}`])
    expect(client({ matching_path: '/ws?ed=32' })).toEqual([`protocol.matching_path:${k('pathQuery')}`])
    expect(client({ matching_path: '/ws?ed=32', early_data_header_name: 'X-Early' })).toEqual([])
  })

  it('refuses a bad or reserved header, and one that clashes with a matching header', () => {
    expect(client({ early_data_header_name: 'X Early' })).toEqual([`protocol.early_data_header_name:${k('headerName')}`])
    for (const h of ['Host', 'Upgrade', 'sec-websocket-key']) expect(client({ early_data_header_name: h }), h).toEqual([`protocol.early_data_header_name:${k('headerReserved')}`])
    expect(client({ early_data_header_name: 'X-Early', matching_headers: { ...host, 'x-early': 'a' } })).toEqual([`protocol.early_data_header_name:${k('headerConflict')}`])
    expect(client({ matching_headers: { ...host, Upgrade: 'websocket' } })).toEqual([`protocol.matching_headers:${k('handshakeHeader')}`])
    expect(target({ matching_headers: { Upgrade: 'websocket' } })).toEqual([])
  })

  it('keeps the data within one HTTP line', () => {
    expect(encodedLength(2048)).toBe(2731)
    expect(earlyDataCeiling('/ws', 'sec-websocket-protocol')).toBe(3053)
    expect(client({ max_early_data: 3053, early_data_header_name: 'Sec-WebSocket-Protocol' })).toEqual([])
    expect(client({ max_early_data: 3054, early_data_header_name: 'Sec-WebSocket-Protocol' })).toEqual([`protocol.max_early_data:${k('tooLarge')}`])
    for (const max of [4096, Number.MAX_SAFE_INTEGER]) expect(client({ max_early_data: max }), String(max)).toEqual([`protocol.max_early_data:${k('tooLarge')}`])
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`x-h${i}`, 'v']))
    expect(client({ matching_headers: { ...host, ...many } })).toEqual([`protocol.matching_headers:${k('headersTooLarge')}`])
  })
})

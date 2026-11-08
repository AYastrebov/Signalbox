import { describe, expect, it } from 'vitest'
import { destinationLabel, sourceLabel, routeParts, ruleLabel, searchText } from '../connections'
import { conn } from './fixtures'

describe('connection labels', () => {
  it('prefers the host, then the destination IP, bracketing IPv6', () => {
    expect(destinationLabel(conn())).toBe('chat.openai.com:443')
    expect(destinationLabel(conn({ metadata: { host: '', destinationIP: '1.1.1.1', destinationPort: '53' } }))).toBe('1.1.1.1:53')
    expect(destinationLabel(conn({ metadata: { host: '', destinationIP: '2606:4700::1111', destinationPort: '53' } }))).toBe(
      '[2606:4700::1111]:53',
    )
  })

  it('formats the source', () => {
    expect(sourceLabel(conn())).toBe('203.0.113.24:50123')
    expect(sourceLabel(conn({ metadata: { sourceIP: '::1', sourcePort: '9' } }))).toBe('[::1]:9')
  })

  it('reverses chains into rule → groups → exit', () => {
    expect(routeParts(conn({ chains: ['eu-hy2', 'eu', 'proxy'] }))).toEqual({
      rule: '["openai.com"]',
      groups: ['proxy', 'eu'],
      exit: 'eu-hy2',
    })
    expect(routeParts(conn({ chains: ['DIRECT'] })).groups).toEqual([])
  })

  it('strips the "<inbound> (scope): " prefix from rulePayload', () => {
    expect(ruleLabel(conn({ rulePayload: 'local-socks (root): "0.0.0.0/0"' }))).toBe('"0.0.0.0/0"')
    expect(ruleLabel(conn({ rulePayload: 'odd payload' }))).toBe('odd payload')
    // shoes 0.3.7 wraps masks: shown unwrapped, as on the Rules page.
    expect(ruleLabel(conn({ rulePayload: 'inbound-9 (root): {"masks":"127.0.0.2/32"}' }))).toBe('"127.0.0.2/32"')
    expect(ruleLabel(conn({ rulePayload: '', rule: 'Match' }))).toBe('Match')
  })

  it('searches host, IPs, id and listener, lower-cased', () => {
    const text = searchText(conn({ id: 'ABC-123', metadata: { host: 'Example.COM', inboundName: 'Reality' } }))
    for (const needle of ['example.com', '203.0.113.24', 'abc-123', 'reality']) expect(text).toContain(needle)
  })
})

import { describe, expect, it } from 'vitest'
import { collectNames, nameReferenceAt } from '../config-names'

describe('collectNames', () => {
  it('collects the names entries define, from every text, once each, sorted', () => {
    const custom = `
- address: 0.0.0.0:443
  protocol:
    type: vless
    name: edge
- client_group: exits
  client_proxies: [direct]
- rule_group: lan
  rules: []
- rule_source_group: lists
  rules: [ads.srs]
- pem: my-cert
  path: /etc/cert.pem
- dns_group: resolvers
- certificate_source: acme
- address: 0.0.0.0:8443
  protocol:
    type: vless
    name: edge
`
    const main = '- address: 127.0.0.1:9090\n  type: controller\n  name: ctl\n'
    expect(collectNames(custom, main)).toEqual(['acme', 'ctl', 'edge', 'exits', 'lan', 'lists', 'my-cert', 'resolvers'])
  })

  it('skips text that does not parse and values that are not strings', () => {
    expect(collectNames('- name: [unclosed', '- name: 42\n- name: ok\n')).toEqual(['ok'])
  })
})

describe('nameReferenceAt', () => {
  const at = (text: string) => {
    const lines = text.split('\n')
    return nameReferenceAt(lines, lines.length - 1, lines[lines.length - 1].length)
  }

  it('matches a value after a referencing key on the same line', () => {
    expect(at('  client_chain: ex')).toEqual({ key: 'client_chain', typed: 'ex' })
    expect(at('    rule_source_group: ')).toEqual({ key: 'rule_source_group', typed: '' })
    expect(at('  dns: re')).toEqual({ key: 'dns', typed: 're' })
    expect(at('- pem: my')).toEqual({ key: 'pem', typed: 'my' })
  })

  it('matches a list item under a referencing key', () => {
    expect(at('  rules:\n    - lan\n    - w')).toEqual({ key: 'rules', typed: 'w' })
    expect(at('  client_chain:\n  - ')).toEqual({ key: 'client_chain', typed: '' })
  })

  it('does not match other keys or list items under them', () => {
    expect(at('  address: 0.0')).toBeNull()
    expect(at('  client_proxies:\n    - di')).toBeNull()
    expect(at('  name: ')).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { validateEntry } from '../validate'

const good = { name: 'edge', address: '0.0.0.0:443', protocol: { type: 'trojan', password: 'p' } }

describe('validateEntry', () => {
  it('validates a client group against $defs/clientGroupEntry', () => {
    const problems = validateEntry({ client_group: 'a' }, 'client_group')
    expect(problems.some((p) => p.path === 'client_proxies' && p.messageKey === 'forms.problem.required')).toBe(true)
  })
  it('reports a missing rules on a rule group at path rules', () => {
    const problems = validateEntry({ rule_group: 'web' }, 'rule_group')
    expect(problems.some((p) => p.path === 'rules' && p.messageKey === 'forms.problem.required')).toBe(true)
    expect(validateEntry({ rule_group: 'web', rules: [{ masks: '0.0.0.0/0', action: 'allow' }] }, 'rule_group')).toEqual([])
  })
  it('validates each stage 4 kind against its own def', () => {
    expect(validateEntry({ dns_group: 'd', dns_servers: ['1.1.1.1'] }, 'dns_group')).toEqual([])
    expect(validateEntry({ certificate_source: 'c', type: 'files', cert: 'a', key: 'b' }, 'certificate_source')).toEqual([])
    expect(validateEntry({ pem: 'p', path: 'p.pem' }, 'pem')).toEqual([])
    expect(validateEntry({ global_limits: { max_connections: 10 } }, 'global_limits')).toEqual([])
    expect(validateEntry({ cache_file_path: 'cache.json' }, 'cache_file')).toEqual([])
    expect(validateEntry({ cache_file_path: 'cache.json', bogus: 1 }, 'cache_file').some((p) => p.path === 'bogus')).toBe(true)
    expect(validateEntry({ global_limits: { max_connections: 0 } }, 'global_limits').some((p) => p.path === 'global_limits.max_connections')).toBe(true)
  })
  it('accepts a good server entry', () => {
    expect(validateEntry(good)).toEqual([])
  })
  it('reports an unknown server key at its path', () => {
    const problems = validateEntry({ ...good, bogus: 1 })
    expect(problems.some((p) => p.path === 'bogus')).toBe(true)
    expect(problems.some((p) => p.messageKey === 'forms.problem.schema.unknownKey' && p.params?.key === 'bogus')).toBe(true)
  })
  it('reports a wrong enum at its path', () => {
    const problems = validateEntry({ ...good, transport: 'carrier-pigeon' })
    const hit = problems.find((p) => p.path === 'transport')
    expect(hit?.messageKey).toBe('forms.problem.schema.enum')
  })
  it('reports a missing required key under a nested path', () => {
    const problems = validateEntry({ address: 'a:1', protocol: { type: 'tls', reality_targets: { 'x.example.com': { dest: 'a:1', protocol: { type: 'trojan', password: 'p' } } } } })
    expect(problems.some((p) => p.path === 'protocol.reality_targets.x.example.com.private_key' && p.messageKey === 'forms.problem.required')).toBe(true)
  })

  describe('anyOf noise', () => {
    it('a shape mismatch gives one problem listing the accepted types', () => {
      const rules = validateEntry({ ...good, rules: 7 }).filter((p) => p.path === 'rules')
      expect(rules).toHaveLength(1)
      expect(rules[0].messageKey).toBe('forms.problem.schema.anyOfTypes')
      const address = validateEntry({ ...good, address: 5 }).filter((p) => p.path === 'address')
      expect(address).toHaveLength(1)
      expect(address[0].params?.types).toMatch(/string/)
      expect(address[0].params?.types).toMatch(/array/)
    })
    it('an error deeper than the anyOf wins over the wrapper', () => {
      const problems = validateEntry({ ...good, quic_settings: { num_endpoints: 'x' } })
      expect(problems.filter((p) => p.path === 'quic_settings')).toEqual([])
      expect(problems.some((p) => p.path === 'quic_settings.num_endpoints' && p.messageKey === 'forms.problem.schema.type')).toBe(true)
    })
    it('a valid value of an anyOf field raises nothing', () => {
      expect(validateEntry({ ...good, address: ['0.0.0.0:1'], quic_settings: null })).toEqual([])
    })
  })

  describe('oneOf noise', () => {
    it("reports only the branch the type picks, not the other type's keys", () => {
      const acme = { certificate_source: 'le', type: 'acme', domains: ['a.example.com'], directory_url: 'https://ca.example/dir', challenge: { type: 'tls_alpn01' } }
      // Files' required cert and key, and ACME's keys as unknown to Files, are another branch's.
      expect(validateEntry(acme, 'certificate_source').map((p) => [p.path, p.messageKey])).toEqual([['state_dir', 'forms.problem.required']])
      const http = { ...acme, state_dir: '/s', challenge: { type: 'http01' } }
      expect(validateEntry(http, 'certificate_source').map((p) => [p.path, p.messageKey])).toEqual([['challenge.listen', 'forms.problem.required']])
      expect(validateEntry({ certificate_source: 'c', type: 'files', cert: 'a' }, 'certificate_source').map((p) => [p.path, p.messageKey])).toEqual([['key', 'forms.problem.required']])
    })
  })

  it('checks a TUN entry against $defs/tunEntry', () => {
    expect(validateEntry({ device_name: 'tun0', address: '10.0.0.1' }, 'tun')).toEqual([])
    expect(validateEntry({ device_name: 'tun0', bogus: 1 }, 'tun').some((p) => p.path === 'bogus')).toBe(true)
    // A TUN isn't a server entry.
    expect(validateEntry({ device_name: 'tun0', address: '10.0.0.1' }).length).toBeGreaterThan(0)
  })
})

import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en/forms.json'
import ru from '../../i18n/locales/ru/forms.json'
import type { FieldProblem } from '../rules'
import { validateEntry } from '../validate'

/** A problem's text, as the forms show it: the message with its named params filled in. */
function say(p: FieldProblem, locale: 'en' | 'ru' = 'en'): string {
  const text = p.messageKey.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], { en, ru }[locale])
  if (typeof text !== 'string') return p.messageKey
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (p.params && k in p.params ? String(p.params[k]) : m))
}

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
    expect(validateEntry({ global_settings: { max_connections: 10 } }, 'global_settings')).toEqual([])
    expect(validateEntry({ cache_file_path: 'cache.json' }, 'cache_file')).toEqual([])
    expect(validateEntry({ cache_file_path: 'cache.json', bogus: 1 }, 'cache_file').some((p) => p.path === 'bogus')).toBe(true)
    expect(validateEntry({ global_settings: { max_connections: 0 } }, 'global_settings').some((p) => p.path === 'global_settings.max_connections')).toBe(true)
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
      expect(rules[0].messageKey).toBe('forms.problem.schema.types.arrayObjectString')
      const address = validateEntry({ ...good, address: 5 }).filter((p) => p.path === 'address')
      expect(address).toHaveLength(1)
      expect(say(address[0])).toBe('Enter text or a list.')
      expect(say(address[0], 'ru')).toBe('Введите текст или список.')
    })
    it('an error deeper than the anyOf wins over the wrapper', () => {
      const problems = validateEntry({ ...good, quic_settings: { num_endpoints: 'x' } })
      expect(problems.filter((p) => p.path === 'quic_settings')).toEqual([])
      expect(problems.some((p) => p.path === 'quic_settings.num_endpoints' && p.messageKey === 'forms.problem.schema.type.integer')).toBe(true)
    })
    it('a missing or unknown key under a nullable mapping sits on the key, not on the mapping', () => {
      const problems = validateEntry({ ...good, protocol: { type: 'trojan', password: 'p', shadowsocks: {} } })
      expect(problems.filter((p) => p.path === 'protocol.shadowsocks')).toEqual([])
      expect(problems.map((p) => p.path)).toEqual(expect.arrayContaining(['protocol.shadowsocks.cipher', 'protocol.shadowsocks.password']))
      const unknown = validateEntry({ ...good, tcp_settings: { keepalive: 1 } })
      expect(unknown.map((p) => p.path)).toEqual(['tcp_settings.keepalive'])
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

  describe("the panel's words, not ajv's", () => {
    // JSON type names, as ajv lists them ("integer,null"), and unfilled placeholders.
    const RAW = /\b(integer|string|boolean|array|object|null)\b|of type|\{|\}/

    it('a limit that is not a number reads as the panel message, in both languages (#70)', () => {
      const ps = validateEntry({ global_settings: { max_connections: 'abc' } }, 'global_settings').filter((p) => p.path === 'global_settings.max_connections')
      expect(ps).toHaveLength(1)
      expect(say(ps[0])).toBe('Enter a whole number.')
      expect(say(ps[0], 'ru')).toBe('Введите целое число.')
    })

    it("another form's type error reads the same way", () => {
      const ps = validateEntry({ ...good, quic_settings: { num_endpoints: 'x' } }).filter((p) => p.path === 'quic_settings.num_endpoints')
      expect(ps.map((p) => say(p))).toEqual(['Enter a whole number.'])
      const name = validateEntry({ ...good, name: 7 }).filter((p) => p.path === 'name')
      expect(name.map((p) => say(p))).toEqual(['Enter text.'])
    })

    it('a range names its bound', () => {
      const ps = validateEntry({ global_settings: { max_streams_per_connection: 70000 } }, 'global_settings').filter((p) => p.path === 'global_settings.max_streams_per_connection')
      expect(ps.map((p) => say(p))).toEqual(['Use 65535 or less.'])
    })

    it('no message leaks a JSON type name or an unfilled placeholder', () => {
      const bad: [unknown, Parameters<typeof validateEntry>[1]][] = [
        [{ global_settings: { max_connections: 'abc', reload_grace_secs: true, quic_receive_window: 1.5 } }, 'global_settings'],
        [{ global_settings: 'x' }, 'global_settings'],
        [{ ...good, address: 5, rules: 7, transport: 3, quic_settings: { num_endpoints: 'x' }, name: [] }, 'server'],
        [{ ...good, protocol: { type: 'trojan', password: 5 } }, 'server'],
        [{ cache_file_path: '' }, 'cache_file'],
        [{ cache_file_path: 5 }, 'cache_file'],
        [{ dns_group: 'd', dns_servers: 5 }, 'dns_group'],
        [{ client_group: 'a', client_proxies: 5 }, 'client_group'],
        [{ rule_group: 'r', rules: [{ masks: 5, action: 'allow' }] }, 'rule_group'],
        [{ certificate_source: 'c', type: 'files', cert: 5, key: [] }, 'certificate_source'],
        [{ pem: 'p', path: 5 }, 'pem'],
        [{ device_name: 5 }, 'tun'],
      ]
      let count = 0
      for (const [entry, kind] of bad) {
        for (const p of validateEntry(entry, kind)) {
          for (const locale of ['en', 'ru'] as const) {
            const text = say(p, locale)
            count++
            expect(text, `${kind} ${p.path} ${p.messageKey}`).not.toBe(p.messageKey)
            expect(text, `${kind} ${p.path} ${p.messageKey}`).not.toMatch(RAW)
          }
        }
      }
      expect(count).toBeGreaterThan(20)
    })
  })
})

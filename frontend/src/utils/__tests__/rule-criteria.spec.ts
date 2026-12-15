import { afterEach, describe, expect, it } from 'vitest'
import { setLocale } from '../../i18n'
import { criteriaLabel } from '../rule-criteria'

const label = (v: unknown) => criteriaLabel(JSON.stringify(v))

describe('criteriaLabel', () => {
  afterEach(() => setLocale('en'))

  it('says everything for each way shoes writes it', () => {
    for (const c of ['match all', '"0.0.0.0/0"', '{"masks":"0.0.0.0/0"}', '{"masks":["a.com","0.0.0.0/0"]}', '{"any_destination":true}']) {
      expect(criteriaLabel(c)).toBe('Everything')
    }
  })

  it('lists address masks, bare (before shoes 0.3.7) or wrapped', () => {
    expect(criteriaLabel('["a.com","10.0.0.0/8"]')).toBe('a.com, 10.0.0.0/8')
    expect(label({ masks: ['a.com', '10.0.0.0/8'] })).toBe('a.com, 10.0.0.0/8')
    expect(label({ masks: '0.0.0.0/0:443' })).toBe('port 443')
  })

  // Every key of shoes' Expression (rules/mod.rs at v0.3.8).
  it.each([
    [{ domain: ['a.com'] }, 'exactly a.com'],
    [{ domain_suffix: ['a.com', 'b.com'] }, 'a.com, b.com'],
    [{ subdomains: ['a.com'] }, 'subdomains of a.com'],
    [{ domain_pattern: ['*.a.com'] }, 'domains like *.a.com'],
    [{ domain_keyword: ['ads'] }, 'domains with ads'],
    [{ domain_regex: ['^ads'] }, 'domains matching ^ads'],
    [{ ip_cidr: ['10.0.0.0/8'] }, '10.0.0.0/8'],
    [{ destination_port: [80, 443] }, 'port 80, 443'],
    [{ destination_port_range: ['1000:2000'] }, 'port 1000–2000'],
    [{ network: ['tcp', 'udp'] }, 'TCP, UDP'],
    [{ protocol: ['stun'] }, 'STUN'],
    [{ rule_source_group: 'ads' }, 'rule-set group ads'],
    [{ path: 'rules/ads.srs', format: 'srs' }, 'rule-set file rules/ads.srs'],
    // Its URL is stripped: it may hold credentials (control/catalog.rs).
    [{ path: '', format: 'srs' }, 'downloaded rule set'],
    [{ not: { network: ['udp'] } }, 'not UDP'],
    [{ all: [{ masks: ['github.com'] }, { network: ['tcp'] }] }, 'github.com and TCP'],
    [{ any: [{ domain: ['a.com'] }, { destination_port: [22] }] }, 'exactly a.com or port 22'],
  ])('puts %j in words', (expression, words) => {
    expect(label(expression)).toBe(words)
  })

  it('brackets a part that holds several', () => {
    expect(label({ all: [{ masks: ['a.com', 'b.com'] }, { any: [{ network: ['tcp'] }, { destination_port: [53] }] }] })).toBe(
      '(a.com, b.com) and (TCP or port 53)',
    )
    expect(label({ not: { masks: ['a.com', 'b.com'] } })).toBe('not (a.com, b.com)')
    expect(label({ all: [{ any: [{ domain: ['a.com'] }] }] })).toBe('exactly a.com')
  })

  it('keeps what it does not know whole as shoes printed it', () => {
    for (const c of [
      '{"masks":["a.com","b.c...', // cut at 4096 bytes
      '{"all":[{"masks":["a.com"]},{"geo":["de"]}]}',
      '{"masks":{"rule_source_group":"ads"}}',
      '{"constructor":["a"]}',
      '{"all":[]}',
      'null',
    ]) {
      expect(criteriaLabel(c)).toBe(c)
    }
  })

  it('follows the locale', async () => {
    expect(label({ all: [{ masks: 'a.com' }, { network: ['tcp'] }] })).toBe('a.com and TCP')
    await setLocale('ru')
    expect(label({ all: [{ masks: 'a.com' }, { network: ['tcp'] }] })).toBe('a.com и TCP')
    expect(criteriaLabel('match all')).toBe('Всё')
  })
})

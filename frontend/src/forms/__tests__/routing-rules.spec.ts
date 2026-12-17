import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import en from '../../i18n/locales/en/forms.json'
import ru from '../../i18n/locales/ru/forms.json'
import { dnsGroupRules, dnsGroupWarnings, listenerRuleGroupRules, parseDnsUrl, ruleGroupRules, ruleGroupWarnings, ruleSourceGroupRules, ruleSourceRules, type RoutingContext } from '../routing-rules'
import type { FieldProblem } from '../rules'

type E = Record<string, unknown>
const show = (ps: FieldProblem[]) => ps.map((p) => `${p.path}:${p.messageKey}`)
const r = (key: string) => `forms.problem.rule.${key}`
const d = (key: string) => `forms.problem.dns.${key}`

const ctx = (extra: Partial<RoutingContext> = {}): RoutingContext => ({
  ruleGroups: new Map<string, E>([
    ['geo', { rule_source_group: 'geo', rules: ['geosite.srs'] }],
    ['policy', { rule_group: 'policy', rules: [{ masks: '0.0.0.0/0' }] }],
  ]),
  dnsGroups: new Map(),
  clientGroups: new Map<string, E>([
    ['nl', { client_group: 'nl', client_proxies: [{ name: 'nl-1', address: '192.0.2.1:443', protocol: { type: 'socks' } }] }],
    ['wg', { client_group: 'wg', client_proxies: [{ name: 'wg-1', address: '192.0.2.2:51820', protocol: { type: 'wireguard', private_key: 'k', public_key: 'p', addresses: ['10.0.0.2/32'] } }] }],
  ]),
  tuns: new Map(),
  ...extra,
})

const group = (rules: unknown, name = 'g'): E => ({ rule_group: name, rules })
const rule = (masks: unknown, extra: E = {}): E => ({ masks, ...extra })
const ruleKeys = (entry: E, c = ctx()) => show(ruleGroupRules(entry, c))

describe('ruleGroupRules', () => {
  it('a sound policy group passes', () => {
    expect(ruleKeys(group([rule({ domain_suffix: ['example.com'] }, { action: 'allow', client_chain: 'nl' }), rule('0.0.0.0/0', { action: 'block' })]))).toEqual([])
    // A single item, not in a list, is a group of one (groups.rs:451-455).
    expect(ruleKeys(group(rule('example.com')))).toEqual([])
  })

  it('"duplicate or empty rule group name": empty, or one of the built-ins (rule_set/mod.rs:166-180)', () => {
    expect(ruleKeys({ rule_group: '', rules: [rule('a.example')] })).toContain('rule_group:forms.problem.required')
    expect(ruleKeys(group([rule('a.example')], 'allow-all-direct'))).toContain(`rule_group:${r('nameBuiltIn')}`)
    expect(ruleKeys(group([rule('a.example')], 'block-all'))).toContain(`rule_group:${r('nameBuiltIn')}`)
    expect(ruleKeys(group([rule('a.example')], 'allow-all'))).toEqual([])
  })

  it('"rule group cannot be empty" (groups.rs:456-458)', () => {
    expect(ruleKeys(group([]))).toEqual([`rules:${r('groupEmpty')}`])
    expect(ruleKeys({ rule_group: 'g', rule: [] })).toEqual([`rule:${r('groupEmpty')}`])
    expect(ruleKeys({ rule_group: 'g' })).toEqual([`rules:${r('groupEmpty')}`])
  })

  it('"action-free file sources moved to rule_source_group; rule_group requires policy objects" (groups.rs:490-494)', () => {
    expect(ruleKeys(group([rule('a.example'), 'geosite.srs']))).toEqual([`rules.1:${r('bareString')}`])
    expect(ruleKeys(group('geosite.srs'))).toEqual([`rules:${r('bareString')}`])
  })

  it('a {path} item is a flat source policy, allow by default, with the source checks (types/rules.rs:300-322)', () => {
    expect(ruleKeys(group([{ path: 'x.srs' }, rule('a.example')]))).toEqual([])
    expect(ruleKeys(group([{ path: 'x.srs', action: 'block' }]))).toEqual([])
    expect(ruleKeys(group([{ path: 'x.dat', action: 'block' }]))).toEqual([`rules.0.format:${r('sourceDetect')}`])
  })

  it('"masks cannot be empty" and "all/any requires at least one predicate" (rules/config.rs:20-22, :62-65)', () => {
    expect(ruleKeys(group([{ action: 'block' }]))).toEqual([`rules.0.masks:${r('matchEmpty')}`])
    expect(ruleKeys(group([rule([])]))).toEqual([`rules.0.masks:${r('matchEmpty')}`])
    expect(ruleKeys(group([{ mask: { not: { all: [] } } }]))).toEqual([`rules.0.mask.not.all:${r('matchEmpty')}`])
    expect(ruleKeys(group([{ mask: { not: { all: ['a.example'] } } }]))).toEqual([])
  })

  it('"legacy wildcard mask … use subdomains or domain_pattern" (rules/compile.rs:283-293)', () => {
    expect(ruleKeys(group([rule('*.example.com')]))).toEqual([`rules.0.masks:${r('legacyWildcard')}`])
    expect(ruleKeys(group([rule(['a.example', '.example.org'])]))).toEqual([`rules.0.masks.1:${r('legacyWildcard')}`])
    expect(ruleKeys(group([rule({ domain_pattern: ['*.example.com'] })]))).toEqual([])
    expect(ruleKeys(group([rule(['example.com', '10.0.0.0/8', '192.0.2.1:443'])]))).toEqual([])
  })

  it('"rule strings must be ASCII and at most 64 KiB" (rules/compile.rs:61-68)', () => {
    expect(ruleKeys(group([rule({ domain: ['пример.рф'] })]))).toEqual([`rules.0.masks.domain.0:${r('ruleString')}`])
    expect(ruleKeys(group([rule({ domain_regex: ['a'.repeat(64 * 1024 + 1)] })]))).toEqual([`rules.0.masks.domain_regex.0:${r('ruleString')}`])
    expect(ruleKeys(group([rule({ domain: ['xn--e1afmkfd.xn--p1ai'] })]))).toEqual([])
  })

  it('"typed destination ports must be 1-65535" and "port range must be within 1-65535 and ascending" (rules/compile.rs:118-148)', () => {
    expect(ruleKeys(group([rule({ destination_port: [0, 443] })]))).toEqual([`rules.0.masks.destination_port.0:${r('port')}`])
    expect(ruleKeys(group([rule({ destination_port_range: ['2000:1000', '0:10', '10', 'a:b'] })]))).toEqual([
      `rules.0.masks.destination_port_range.0:${r('portRange')}`,
      `rules.0.masks.destination_port_range.1:${r('portRange')}`,
      `rules.0.masks.destination_port_range.2:${r('portRange')}`,
      `rules.0.masks.destination_port_range.3:${r('portRange')}`,
    ])
    expect(ruleKeys(group([rule({ destination_port_range: ['1000:2000', '443:443'] })]))).toEqual([])
  })

  it('"any_destination must be true" (rules/compile.rs:79-82)', () => {
    expect(ruleKeys(group([rule({ any_destination: false })]))).toEqual([`rules.0.masks.any_destination:${r('anyDestination')}`])
    expect(ruleKeys(group([rule({ any_destination: true })]))).toEqual([])
  })

  it('network and protocol: an empty list never matches in shoes, so the form asks for a pick (rules/config.rs:168-174)', () => {
    expect(ruleKeys(group([rule({ network: [] })]))).toEqual([`rules.0.masks.network:${r('choicesEmpty')}`])
    expect(ruleKeys(group([rule({ any: [{ protocol: [] }] })]))).toEqual([`rules.0.masks.any.0.protocol:${r('choicesEmpty')}`])
    expect(ruleKeys(group([rule({ network: 'udp' })]))).toEqual([])
    expect(ruleKeys(group([rule([{ network: ['tcp', 'udp'] }, { protocol: 'stun' }])]))).toEqual([])
  })

  it('a {rule_source_group} mask names a rule-set group: "unknown rule source group" and "contains policies with actions; use it in rules, not masks" (rules/compile.rs:192-210)', () => {
    expect(ruleKeys(group([rule({ rule_source_group: 'nope' })]))).toEqual([`rules.0.masks.rule_source_group:${r('unknownSourceGroup')}`])
    expect(ruleKeys(group([rule({ rule_source_group: 'policy' })]))).toEqual([`rules.0.masks.rule_source_group:${r('groupNotSource')}`])
    expect(ruleKeys(group([rule({ rule_source_group: 'block-all' })]))).toEqual([`rules.0.masks.rule_source_group:${r('groupNotSource')}`])
    // The edited group itself is a policy group under any name.
    expect(ruleKeys(group([rule({ rule_source_group: 'g' })]))).toEqual([`rules.0.masks.rule_source_group:${r('groupNotSource')}`])
    expect(ruleKeys(group([rule([{ rule_source_group: 'geo' }, 'a.example'])]))).toEqual([])
    expect(ruleKeys(group([rule({ not: { rule_source_group: 'nope' } })]))).toEqual([`rules.0.masks.not.rule_source_group:${r('unknownSourceGroup')}`])
  })

  it('"rule_group predicate was renamed; use {rule_source_group: name}" (rules/config.rs:121-123)', () => {
    expect(ruleKeys(group([rule({ rule_group: 'geo' })]))).toEqual([`rules.0.masks.rule_group:${r('groupPredicateRenamed')}`])
    expect(ruleKeys(group([rule([{ rule_group: 'geo' }, 'a.example'])]))).toEqual([`rules.0.masks.0.rule_group:${r('groupPredicateRenamed')}`])
  })

  it('a rule-set file in a mask gets the source checks', () => {
    expect(ruleKeys(group([rule({ path: 'x.dat' })]))).toEqual([`rules.0.masks.format:${r('sourceDetect')}`])
  })

  it('"invalid override_address … expected format like \'host:port\' or \'host\'" (types/rules.rs:264-273), allow only', () => {
    expect(ruleKeys(group([rule('a.example', { override_address: 'h.example:http' })]))).toEqual([`rules.0.override_address:${r('overrideAddress')}`])
    expect(ruleKeys(group([rule('a.example', { override_address: '' })]))).toEqual([`rules.0.override_address:${r('overrideAddress')}`])
    expect(ruleKeys(group([rule('a.example', { override_address: '192.0.2.9:8443' })]))).toEqual([])
    expect(ruleKeys(group([rule('a.example', { override_address: '[2001:db8::1]:443' })]))).toEqual([])
    expect(ruleKeys(group([rule('a.example', { override_address: 'h.example' })]))).toEqual([])
    // shoes doesn't parse it under block (rules.rs:261-263).
    expect(ruleKeys(group([rule('a.example', { action: 'block', override_address: 'h.example:http' })]))).toEqual([])
  })

  it('"cannot specify both \'client_proxies\' and \'client_chains\'" (types/rules.rs:276-286)', () => {
    expect(ruleKeys(group([rule('a.example', { client_proxies: 'nl', client_chain: 'nl' })]))).toEqual([`rules.0.client_proxies:${r('proxiesAndChains')}`])
    expect(ruleKeys(group([rule('a.example', { client_proxies: 'nl' })]))).toEqual([])
  })

  it('a rule through a chain checks its hops, under client_chains and its alias client_chain (rules.rs:242-247)', () => {
    expect(ruleKeys(group([rule('a.example', { client_chain: 'nope' })]))).toEqual(['rules.0.client_chain:forms.problem.exit.unknownGroup'])
    expect(ruleKeys(group([rule('a.example', { client_chains: ['nl', 'wg'] })]))).toEqual(['rules.0.client_chains.1:forms.problem.exit.wireguardHop0'])
    expect(ruleKeys(group([rule('a.example', { client_chain: ['wg', 'nl'] })]))).toEqual([])
    // Block drops the chain (rules.rs:261-263).
    expect(ruleKeys(group([rule('a.example', { action: 'block', client_chain: 'nope' })]))).toEqual([])
  })
})

describe('ruleSourceGroupRules', () => {
  const sg = (rules: unknown, name = 's'): E => ({ rule_source_group: name, rules })
  const keys = (entry: E, c = ctx()) => show(ruleSourceGroupRules(entry, c))

  it('a sound rule-set group passes: paths, {path} sources and expressions over them (groups.rs:507-542)', () => {
    expect(keys(sg(['geosite.srs', { path: 'geo.dat', format: 'geosite_dat', code: 'cn' }]))).toEqual([])
    expect(keys(sg('ads.srs'))).toEqual([])
    expect(keys({ rule_source_group: 's', rule: [{ domain: ['a.example'] }, { rule_source_group: 'geo' }] })).toEqual([])
  })

  it('"duplicate or empty rule group name": empty, or one of the built-ins (rule_set/mod.rs:597-626)', () => {
    expect(keys({ rule_source_group: '', rules: ['a.srs'] })).toContain('rule_source_group:forms.problem.required')
    expect(keys(sg(['a.srs'], 'block-all'))).toEqual([`rule_source_group:${r('nameBuiltIn')}`])
  })

  it('"rule source group cannot be empty" (groups.rs:529-531)', () => {
    expect(keys(sg([]))).toEqual([`rules:${r('sourceGroupEmpty')}`])
    expect(keys({ rule_source_group: 's' })).toEqual([`rules:${r('sourceGroupEmpty')}`])
  })

  it('each file gets the source checks, each expression the mask checks', () => {
    expect(keys(sg(['geosite.dat', { path: 'list.yaml' }]))).toEqual([`rules.0:${r('sourceDetect')}`, `rules.1.behavior:${r('sourceBehaviorRequired')}`])
    expect(keys(sg([{ destination_port: [0] }]))).toEqual([`rules.0.destination_port.0:${r('port')}`])
  })

  it('names another rule-set group, never a policy group, an unknown one or itself ("cyclic rule source group", rules/config.rs:24-30)', () => {
    expect(keys(sg([{ rule_source_group: 'policy' }]))).toEqual([`rules.0.rule_source_group:${r('groupNotSource')}`])
    expect(keys(sg([{ rule_source_group: 'nope' }]))).toEqual([`rules.0.rule_source_group:${r('unknownSourceGroup')}`])
    expect(keys(sg([{ rule_source_group: 's' }]))).toEqual([`rules.0.rule_source_group:${r('sourceGroupCycle')}`])
    const loop = ctx({ ruleGroups: new Map<string, E>([['b', { rule_source_group: 'b', rules: [{ any: [{ rule_source_group: 'a' }] }] }]]) })
    expect(keys(sg([{ rule_source_group: 'b' }], 'a'), loop)).toEqual([`rules.0.rule_source_group:${r('sourceGroupCycle')}`])
  })
})

describe('ruleGroupWarnings', () => {
  it('"block rule with no_resolve IP predicates can fall through" (types/rules.rs:50-56)', () => {
    expect(show(ruleGroupWarnings(group([rule({ ip_cidr: ['10.0.0.0/8'] }, { action: 'block', no_resolve: true })])))).toEqual([`rules.0.no_resolve:${r('blockNoResolve')}`])
    expect(show(ruleGroupWarnings(group([rule(['example.com', '10.0.0.0/8'], { action: 'block', no_resolve: true })])))).toEqual([`rules.0.no_resolve:${r('blockNoResolve')}`])
    expect(ruleGroupWarnings(group([rule({ ip_cidr: ['10.0.0.0/8'] }, { action: 'block' })]))).toEqual([])
    expect(ruleGroupWarnings(group([rule({ ip_cidr: ['10.0.0.0/8'] }, { no_resolve: true })]))).toEqual([])
    expect(ruleGroupWarnings(group([rule('example.com', { action: 'block', no_resolve: true })]))).toEqual([])
  })
})

describe('ruleSourceRules', () => {
  const src = (s: unknown) => show(ruleSourceRules(s, 'rules.0'))

  describe('a remote source (spec 28 B11)', () => {
    const download = { client_chain: 'direct', bootstrap_url: 'system' }
    const remote = (extra: Record<string, unknown> = {}) => ({ url: 'https://example.net/a.srs', download, ...extra })

    it('takes an http or https URL and both download keys', () => {
      expect(src(remote())).toEqual([])
      expect(src(remote({ url: 'http://127.0.0.1:8000/list.txt', behavior: 'domain', update_interval: '7d' }))).toEqual([])
      expect(src(remote({ url: '' }))).toEqual(['rules.0.url:forms.problem.required'])
    })

    it('"invalid rule source URL", "rule source requires HTTP(S) without credentials or fragment" (rule_set/mod.rs:223-236)', () => {
      for (const url of ['not a url', 'ftp://example.net/a.srs', 'https://user@example.net/a.srs', 'https://u:p@example.net/a.srs', 'https://example.net/a.srs#x', 'https://example.net/a.srs#'])
        expect(src(remote({ url })), url).toEqual([`rules.0.url:${r('sourceUrl')}`])
    })

    it('"update_interval requires 1s to 365d, using s, m, h or d" (rule_set/mod.rs:192-210)', () => {
      for (const ok of ['1s', '30m', '24h', '365d']) expect(src(remote({ update_interval: ok })), ok).toEqual([])
      for (const bad of ['0s', '366d', '1w', '12', 'h', '1.5h', 12]) expect(src(remote({ update_interval: bad })), String(bad)).toEqual([`rules.0.update_interval:${r('sourceInterval')}`])
    })

    it('"remote rules require explicit download.client_chain and download.bootstrap_url" (rule_set/mod.rs:237-241)', () => {
      expect(src({ url: 'https://example.net/a.srs' })).toEqual(['rules.0.download.client_chain:forms.problem.required', 'rules.0.download.bootstrap_url:forms.problem.required'])
      expect(src(remote({ download: { client_chain: 'direct', bootstrap_url: '' } }))).toEqual(['rules.0.download.bootstrap_url:forms.problem.required'])
    })

    it('the resolver is system, a DNS URL with an IP, or a DNS group', () => {
      for (const ok of ['system', 'https://1.1.1.1/dns-query', 'udp://9.9.9.9', 'lan']) expect(src(remote({ download: { client_chain: 'direct', bootstrap_url: ok } })), ok).toEqual([])
      for (const bad of ['https://dns.example/dns-query', 'gopher://1.1.1.1'])
        expect(src(remote({ download: { client_chain: 'direct', bootstrap_url: bad } })), bad).toEqual([`rules.0.download.bootstrap_url:${r('sourceBootstrap')}`])
    })

    it('reads the format from the URL path, without its query', () => {
      expect(src(remote({ url: 'https://example.net/geosite.dat?x=1' }))).toEqual([`rules.0.format:${r('sourceDetect')}`])
      expect(src(remote({ url: 'https://example.net/list.yaml?x=.srs' }))).toEqual([`rules.0.behavior:${r('sourceBehaviorRequired')}`])
      expect(src(remote({ url: 'https://example.net/a.srs', behavior: 'domain' }))).toEqual([`rules.0.behavior:${r('sourceBehavior')}`])
      // No extension: shoes reads the file's signature.
      expect(src(remote({ url: 'https://example.net/rules' }))).toEqual([])
    })

    it('needs a rule cache folder, where the page knows there is none', () => {
      const ctx = (ruleCacheDir: string | null | undefined) => ({ ruleGroups: new Map(), dnsGroups: new Map(), clientGroups: new Map(), tuns: new Map(), ruleCacheDir }) as RoutingContext
      expect(show(ruleSourceRules(remote(), 'rules.0', ctx(null)))).toEqual([`rules.0.url:${r('sourceNeedsCache')}`])
      expect(show(ruleSourceRules(remote(), 'rules.0', ctx('rule-cache')))).toEqual([])
      expect(show(ruleSourceRules(remote(), 'rules.0', ctx(undefined)))).toEqual([])
    })
  })

  it('"cannot detect rule source format; specify format explicitly (DAT requires geosite_dat or geoip_dat)" (rule_set/mod.rs:93-117)', () => {
    expect(src('geosite.dat')).toEqual([`rules.0:${r('sourceDetect')}`])
    expect(src({ path: 'geoip.DAT' })).toEqual([`rules.0.format:${r('sourceDetect')}`])
    expect(src({ path: 'geoip.dat', format: 'geoip_dat', code: 'cn' })).toEqual([])
    expect(src('rules.srs')).toEqual([])
    expect(src({ path: 'list.yml', behavior: 'domain' })).toEqual([])
  })

  it('a source needs a path', () => {
    expect(src({ path: '' })).toEqual([`rules.0.path:forms.problem.required`])
  })

  it('"behavior is only valid for Mihomo formats" (rule_set/mod.rs:256-263)', () => {
    expect(src({ path: 'a.srs', behavior: 'domain' })).toEqual([`rules.0.behavior:${r('sourceBehavior')}`])
    expect(src({ path: 'a.json', format: 'srs', behavior: 'domain' })).toEqual([`rules.0.behavior:${r('sourceBehavior')}`])
    expect(src({ path: 'a.mrs', behavior: 'ipcidr' })).toEqual([])
  })

  it('"Mihomo YAML/text requires behavior" (rule_set/mod.rs:295-300)', () => {
    expect(src('list.txt')).toEqual([`rules.0:${r('sourceBehaviorRequired')}`])
    expect(src({ path: 'list.yaml' })).toEqual([`rules.0.behavior:${r('sourceBehaviorRequired')}`])
    expect(src({ path: 'list.txt', behavior: 'classical' })).toEqual([])
  })

  it('"unsupported MRS behavior (classical is not supported)" (rule_set/mrs.rs:47-56)', () => {
    expect(src({ path: 'a.mrs', behavior: 'classical' })).toEqual([`rules.0.behavior:${r('sourceMrsClassical')}`])
  })

  it('"code and attributes are only valid for DAT formats" (rule_set/mod.rs:264-271)', () => {
    expect(src({ path: 'a.srs', code: 'cn' })).toEqual([`rules.0.code:${r('sourceDatOnly')}`])
    expect(src({ path: 'a.srs', attributes: ['ads'] })).toEqual([`rules.0.attributes:${r('sourceDatOnly')}`])
    expect(src({ path: 'a.srs', attributes: [] })).toEqual([])
  })

  it('"DAT sources require an explicit code" (rule_set/mod.rs:303-310)', () => {
    expect(src({ path: 'g.dat', format: 'geosite_dat' })).toEqual([`rules.0.code:${r('sourceCode')}`])
  })

  it('"GeoIP has no attribute filters" (rule_set/geodata.rs:106-108)', () => {
    expect(src({ path: 'g.dat', format: 'geoip_dat', code: 'cn', attributes: ['x'] })).toEqual([`rules.0.attributes:${r('sourceGeoipAttributes')}`])
    expect(src({ path: 'g.dat', format: 'geosite_dat', code: 'cn', attributes: ['ads'] })).toEqual([])
  })
})

describe('parseDnsUrl', () => {
  it('reads protocol, host, port and path with shoes defaults (dns/parsed.rs:176-250)', () => {
    expect(parseDnsUrl('system')).toEqual({ scheme: 'system', host: '', ip: false })
    expect(parseDnsUrl('udp://8.8.8.8')).toMatchObject({ scheme: 'udp', host: '8.8.8.8', port: 53, ip: true })
    expect(parseDnsUrl('tls://dns.example')).toMatchObject({ scheme: 'tls', host: 'dns.example', port: 853, ip: false })
    expect(parseDnsUrl('https://[2606:4700::1111]/dns-query')).toMatchObject({ scheme: 'https', host: '2606:4700::1111', port: 443, path: '/dns-query', ip: true })
    expect(parseDnsUrl('h3://1.1.1.1:8443/q')).toMatchObject({ scheme: 'h3', port: 8443, path: '/q' })
    expect(parseDnsUrl('quic://1.1.1.1')).toBeNull()
    expect(parseDnsUrl('udp://')).toBeNull()
    expect(parseDnsUrl('8.8.8.8')).toBeNull()
  })

  it('a URL with no host is refused, though WHATWG reads the path as one', () => {
    // The form's blank server: shoes' url crate would take `dns-query` for the host.
    expect(parseDnsUrl('https:///dns-query')).toBeNull()
    expect(parseDnsUrl('tls://?x')).toBeNull()
  })
})

describe('dnsGroupRules', () => {
  const dns = (servers: unknown, extra: E = {}): E => ({ dns_group: 'g', dns_servers: servers, ...extra })
  const keys = (entry: E, c = ctx()) => show(dnsGroupRules(entry, c))
  const withGroups = (...groups: E[]) => ctx({ dnsGroups: new Map(groups.map((g) => [g.dns_group as string, g])) })

  it('a sound group passes: a URL, a server object, system and composition', () => {
    const c = withGroups({ dns_group: 'cf', dns_servers: 'https://1.1.1.1/dns-query' })
    expect(keys(dns(['https://1.1.1.1/dns-query', { url: 'tls://dns.example', bootstrap_url: 'udp://9.9.9.9', client_chain: 'nl' }, 'system', 'cf']), c)).toEqual([])
  })

  it('"no DNS servers configured" (dns/builder.rs:857-858)', () => {
    expect(keys(dns([]))).toEqual([`dns_servers:${d('serversEmpty')}`])
    expect(keys({ dns_group: 'g', dns_server: null })).toEqual([`dns_server:${d('serversEmpty')}`])
  })

  describe('static hosts (dns/hosts.rs:22-64, builder.rs:888-900 at v0.3.7)', () => {
    it('a map of hostname to one IP or a list passes, a trailing dot and IPv6 included', () => {
      expect(keys(dns('system', { hosts: { 'nas.lan': '192.168.1.10', 'tv.home.arpa.': ['192.168.1.20', 'fd00::20'] } }))).toEqual([])
    })

    it('"invalid hosts hostname": labels of letters, digits and hyphens, never an IP', () => {
      expect(keys(dns('system', { hosts: { 'bad_name.lan': '10.0.0.1', '-x.lan': '10.0.0.2', '10.0.0.3': '10.0.0.3', '': '10.0.0.4' } }))).toEqual([
        `hosts.bad_name.lan:${d('hostsName')}`,
        `hosts.-x.lan:${d('hostsName')}`,
        `hosts.10.0.0.3:${d('hostsName')}`,
        `hosts:${d('hostsName')}`,
      ])
    })

    it('"duplicate hosts hostname" after canonicalising (case, a trailing dot)', () => {
      expect(keys(dns('system', { hosts: { 'NAS.lan': '10.0.0.1', 'nas.lan.': '10.0.0.2' } }))).toEqual([`hosts.nas.lan.:${d('hostsDuplicate')}`])
    })

    it('"unspecified hosts address", an address that isn\'t one, and an empty list', () => {
      expect(keys(dns('system', { hosts: { 'a.lan': '0.0.0.0', 'b.lan': ['::', '::ffff:0.0.0.0'], 'c.lan': 'nope', 'd.lan': [], 'e.lan': [''] } }))).toEqual([
        `hosts.a.lan:${d('hostsUnspecified')}`,
        `hosts.b.lan.0:${d('hostsUnspecified')}`,
        `hosts.b.lan.1:${d('hostsUnspecified')}`,
        `hosts.c.lan:${d('hostsIp')}`,
        'hosts.d.lan:forms.problem.required',
        'hosts.e.lan.0:forms.problem.required',
      ])
    })

    it('"static hosts address overlaps an active fake IP range": any group\'s pool, this one\'s included', () => {
      expect(keys(dns('system', { fake_ip: true, hosts: { 'a.lan': '198.18.0.5' } }))).toEqual([`hosts.a.lan:${d('hostsReserved')}`])
      const c = withGroups({ dns_group: 'fake', dns_servers: 'system', fake_ip: { ipv4_range: '10.99.0.0/16', ipv6_range: 'fd99::/64' } })
      expect(keys(dns('system', { hosts: { 'a.lan': ['10.99.1.1', 'fd99::1', '10.98.0.1'] } }), c)).toEqual([
        `hosts.a.lan.0:${d('hostsReserved')}`,
        `hosts.a.lan.1:${d('hostsReserved')}`,
      ])
      expect(keys(dns('system', { hosts: { 'a.lan': '198.18.0.5' } }))).toEqual([])
    })

    it('TUN addresses count with a fake IP pool, or while a TUN routes or hijacks DNS (config/fake_dns.rs:170-210)', () => {
      const tun = (extra: E = {}) => ctx({ tuns: new Map([['tun0', { device_name: 'tun0', address: '10.233.0.1', destination: '10.233.0.2', netmask: '255.255.255.0', ...extra }]]) })
      const hosts = dns('system', { hosts: { 'a.lan': ['10.233.0.1', '::ffff:10.233.0.2', '10.233.0.3'] } })
      expect(keys(hosts, tun())).toEqual([])
      const hit = [`hosts.a.lan.0:${d('hostsReserved')}`, `hosts.a.lan.1:${d('hostsReserved')}`]
      expect(keys(hosts, tun({ dns_hijack: true }))).toEqual(hit)
      expect(keys({ ...hosts, fake_ip: { ipv4_range: '10.98.0.0/15' } }, tun())).toEqual(hit)
    })
  })

  it('a name is required', () => {
    expect(keys({ dns_group: '', dns_servers: 'system' })).toEqual(['dns_group:forms.problem.required'])
  })

  it('a server URL must parse with a known scheme and a host (dns/parsed.rs:180-250, validate.rs:850-852)', () => {
    expect(keys(dns(['quic://1.1.1.1']))).toEqual([`dns_servers.0:${d('url')}`])
    expect(keys(dns([{ url: 'udp://' }]))).toEqual([`dns_servers.0.url:${d('url')}`])
  })

  it('"DNS group \'<g>\' references unknown group \'<r>\'" (validate.rs:643-667)', () => {
    expect(keys(dns(['nope']))).toEqual([`dns_servers.0:${d('unknownGroup')}`])
  })

  it('"Circular dependency detected in DNS groups (composition)" (validate.rs:669-677)', () => {
    const c = withGroups({ dns_group: 'a', dns_servers: ['g'] }, { dns_group: 'b', dns_servers: ['a'] })
    expect(keys(dns(['b']), c)).toEqual([`dns_servers.0:${d('cycle')}`])
    expect(keys(dns(['g']), c)).toEqual([`dns_servers.0:${d('cycle')}`])
  })

  it('"DNS composition referencing a fake IP group requires an explicit fake_ip policy" (validate.rs:295-313)', () => {
    const c = withGroups({ dns_group: 'fake', fake_ip: true, dns_servers: 'udp://1.1.1.1' })
    expect(keys(dns(['fake']), c)).toEqual([`dns_servers.0:${d('composeFakeIp')}`])
    expect(keys(dns(['fake'], { fake_ip: false }), c)).toEqual([])
    const off = withGroups({ dns_group: 'fake', fake_ip: false, dns_servers: 'udp://1.1.1.1' })
    expect(keys(dns(['fake']), off)).toEqual([])
  })

  it('"bootstrap_url … contains hostname - must use IP address or dns_group name" (validate.rs:918-937)', () => {
    expect(keys(dns([{ url: 'tls://dns.example', bootstrap_url: 'udp://dns.google' }]))).toEqual([`dns_servers.0.bootstrap_url:${d('bootstrap')}`])
    expect(keys(dns([{ url: 'tls://dns.example', bootstrap_url: 'nope' }]))).toEqual([`dns_servers.0.bootstrap_url:${d('bootstrap')}`])
    const c = withGroups({ dns_group: 'boot', dns_servers: 'udp://9.9.9.9' })
    expect(keys(dns([{ url: 'tls://dns.example', bootstrap_url: 'boot' }]), c)).toEqual([])
  })

  it('"DNS bootstrap cannot depend on a WireGuard-routed group" (validate.rs:410-433)', () => {
    const c = withGroups({ dns_group: 'tunnel', dns_servers: [{ url: 'tcp://10.0.0.1', client_chain: 'wg' }] })
    expect(keys(dns([{ url: 'tls://dns.example', bootstrap_url: 'tunnel' }]), c)).toEqual([`dns_servers.0.bootstrap_url:${d('bootstrapWireguard')}`])
  })

  it('"WireGuard DNS requires a literal upstream IP and no bootstrap_url" (validate.rs:910-916)', () => {
    expect(keys(dns([{ url: 'tcp://dns.example', client_chain: 'wg' }]))).toEqual([`dns_servers.0.url:${d('wireguardLiteral')}`])
    expect(keys(dns([{ url: 'tcp://10.0.0.1', client_chain: 'wg' }]))).toEqual([])
  })

  it('"client_chain is not supported for system DNS resolver" (validate.rs:886-892)', () => {
    expect(keys(dns([{ url: 'system', client_chain: 'direct' }]))).toEqual([`dns_servers.0.client_chain:${d('systemChain')}`])
  })

  it('"UDP DNS only supports direct client_chain" and the same for H3 (validate.rs:894-909, :974-993)', () => {
    expect(keys(dns([{ url: 'udp://1.1.1.1', client_chain: 'nl' }]))).toEqual([`dns_servers.0.client_chain:${d('directOnly')}`])
    expect(keys(dns([{ url: 'h3://1.1.1.1/dns-query', client_chain: ['direct', 'nl'] }]))).toEqual([`dns_servers.0.client_chain:${d('directOnly')}`])
    expect(keys(dns([{ url: 'udp://1.1.1.1', client_chain: 'direct' }]))).toEqual([])
    expect(keys(dns([{ url: 'udp://1.1.1.1', client_chain: { protocol: { type: 'direct' }, bind_interface: 'eth1' } }]))).toEqual([])
    expect(keys(dns([{ url: 'tcp://1.1.1.1', client_chain: 'nl' }]))).toEqual([])
  })

  it('a server route through a chain checks its hops', () => {
    expect(keys(dns([{ url: 'tcp://1.1.1.1', client_chain: 'nope' }]))).toEqual(['dns_servers.0.client_chain:forms.problem.exit.unknownGroup'])
  })

  it('reads a list of hops as one chain and checks its hops by position (shoes 0.3.7, types/dns.rs:43-44)', () => {
    // "Direct connectors can only be used at hop 0, not hop 1", and WireGuard the same.
    expect(keys(dns([{ url: 'tcp://1.1.1.1', client_chain: ['nl', 'direct'] }]))).toEqual(['dns_servers.0.client_chain.1:forms.problem.exit.directHop0'])
    expect(keys(dns([{ url: 'tls://1.1.1.1', client_chain: ['nl', 'wg'] }]))).toEqual(['dns_servers.0.client_chain.1:forms.problem.exit.wireguardHop0'])
    expect(keys(dns([{ url: 'tls://1.1.1.1', client_chain: ['direct', 'nl'] }]))).toEqual([])
    // The alias reads the same, and the problems sit under it.
    expect(keys(dns([{ url: 'tcp://1.1.1.1', client_chains: ['nl', 'direct'] }]))).toEqual(['dns_servers.0.client_chains.1:forms.problem.exit.directHop0'])
  })

  it('reads a list of {chain} wrappers as alternatives, each a chain of its own (dns/builder.rs:1083-1091)', () => {
    // Each alternative is its own hop 0: direct is fine there.
    expect(keys(dns([{ url: 'tcp://1.1.1.1', client_chain: [{ chain: ['nl'] }, { chain: ['direct'] }] }]))).toEqual([])
    expect(keys(dns([{ url: 'tls://1.1.1.1', client_chain: [{ chain: ['nl'] }, { chain: ['wg'] }] }]))).toEqual([])
    // A multi-hop alternative is checked by position, and an unknown exit on its hop.
    expect(keys(dns([{ url: 'tcp://1.1.1.1', client_chain: [{ chain: ['nl', 'direct'] }, { chain: ['nope'] }] }]))).toEqual([
      'dns_servers.0.client_chain.0.chain.1:forms.problem.exit.directHop0',
      'dns_servers.0.client_chain.1.chain.0:forms.problem.exit.unknownGroup',
    ])
    // A pool inside one alternative.
    expect(keys(dns([{ url: 'tls://1.1.1.1', client_chain: { chain: [{ pool: ['nl', 'nope'] }] } }]))).toEqual(['dns_servers.0.client_chain.chain.0.pool.1:forms.problem.exit.unknownGroup'])
  })

  it('UDP and H3 refuse alternatives unless every one is direct (validate.rs:1122-1140)', () => {
    expect(keys(dns([{ url: 'udp://1.1.1.1', client_chain: [{ chain: ['nl'] }, { chain: ['direct'] }] }]))).toEqual([`dns_servers.0.client_chain:${d('directOnly')}`])
    expect(keys(dns([{ url: 'h3://1.1.1.1/dns-query', client_chains: [{ chain: ['nl'] }] }]))).toEqual([`dns_servers.0.client_chains:${d('directOnly')}`])
    expect(keys(dns([{ url: 'udp://1.1.1.1', client_chain: [{ chain: ['direct'] }, { chain: [{ protocol: { type: 'direct' }, bind_interface: 'eth1' }] }] }]))).toEqual([])
  })

  it('WireGuard in any alternative needs a literal upstream IP (validate.rs:1143-1149)', () => {
    expect(keys(dns([{ url: 'tcp://dns.example', client_chain: [{ chain: ['nl'] }, { chain: ['wg'] }] }]))).toEqual([`dns_servers.0.url:${d('wireguardLiteral')}`])
  })

  it('"native_cache_secs is only supported for system DNS resolver" and no explicit null (validate.rs:862-867, dns.rs:26-31)', () => {
    expect(keys(dns([{ url: 'udp://1.1.1.1', native_cache_secs: 30 }]))).toEqual([`dns_servers.0.native_cache_secs:${d('nativeCacheSystem')}`])
    expect(keys(dns([{ url: 'system', native_cache_secs: null }]))).toEqual([`dns_servers.0.native_cache_secs:${d('nativeCacheNull')}`])
    expect(keys(dns([{ url: 'system', native_cache_secs: 30 }]))).toEqual([])
  })

  describe('fake IP', () => {
    const fake = (fake_ip: unknown, servers: unknown = 'https://1.1.1.1/dns-query') => dns(servers, { fake_ip })

    it('defaults and a sound custom pool pass', () => {
      expect(keys(fake(true))).toEqual([])
      expect(keys(fake({}))).toEqual([])
      expect(keys(fake({ ipv4_range: '198.18.0.0/16', ipv6_range: 'fc00::/18', max_entries: 1000, state_file: 'fake.json' }))).toEqual([])
    })

    it('"fake IP range must have the specified family and no host bits" (dns/fake_ip/pool.rs:27-37)', () => {
      expect(keys(fake({ ipv4_range: '198.18.0.1/15' }))).toEqual([`fake_ip.ipv4_range:${d('fakeIpRange')}`])
      expect(keys(fake({ ipv4_range: 'fc00::/18' }))).toEqual([`fake_ip.ipv4_range:${d('fakeIpRange')}`])
      expect(keys(fake({ ipv6_range: '198.18.0.0/15' }))).toEqual([`fake_ip.ipv6_range:${d('fakeIpRange')}`])
      expect(keys(fake({ ipv4_range: 'nope' }))).toEqual([`fake_ip.ipv4_range:${d('fakeIpRange')}`])
    })

    it('"fake IPv6 range must not overlap IPv4-mapped addresses" (pool.rs:38-45)', () => {
      expect(keys(fake({ ipv6_range: '::/0', max_entries: 10 }))).toEqual([`fake_ip.ipv6_range:${d('fakeIpMapped')}`])
      expect(keys(fake({ ipv6_range: '::ffff:0:0/112', max_entries: 10 }))).toEqual([`fake_ip.ipv6_range:${d('fakeIpMapped')}`])
    })

    it('"fake IP range has no allocatable addresses" (pool.rs:54-63)', () => {
      expect(keys(fake({ ipv4_range: '198.18.0.0/31', max_entries: 1 }))).toEqual([`fake_ip.ipv4_range:${d('fakeIpSmall')}`])
    })

    it('"fake IP requires at least one address family" (pool.rs:183-187)', () => {
      expect(keys(fake({ ipv4_range: null }))).toEqual([`fake_ip:${d('fakeIpFamily')}`])
    })

    it('"fake IP max_entries must be positive and fit the address ranges" (pool.rs:166-175)', () => {
      expect(keys(fake({ ipv4_range: '198.18.0.0/24' }))).toEqual([`fake_ip.max_entries:${d('fakeIpMaxEntries')}`])
      expect(keys(fake({ max_entries: 0 }))).toEqual([`fake_ip.max_entries:${d('fakeIpMaxEntries')}`])
      // A /24 keeps 253 addresses: the network, base+1 and the broadcast are left out.
      expect(keys(fake({ ipv4_range: '198.18.0.0/24', max_entries: 253 }))).toEqual([])
      expect(keys(fake({ ipv4_range: '198.18.0.0/24', max_entries: 254 }))).toEqual([`fake_ip.max_entries:${d('fakeIpMaxEntries')}`])
    })

    it('"persistent fake IP max_entries must not exceed" the snapshot cap (pool.rs:152-158)', () => {
      expect(keys(fake({ max_entries: 400000, state_file: 's.json', ipv4_range: '10.0.0.0/8' }))).toEqual([`fake_ip.max_entries:${d('fakeIpPersistMax')}`])
    })

    it('state_file: "must not be empty" and "suffix .lock is reserved" (responder.rs:132-151, pool.rs:139-151)', () => {
      expect(keys(fake({ state_file: '' }))).toEqual(['fake_ip.state_file:forms.problem.required'])
      expect(keys(fake({ state_file: 'fake.LOCK' }))).toEqual(['fake_ip.state_file:forms.problem.lockSuffix'])
    })

    it('"multiple fake DNS contexts own the same state_file" (validate.rs:284-295)', () => {
      const c = withGroups({ dns_group: 'other', fake_ip: { state_file: 'fake.json' }, dns_servers: 'udp://1.1.1.1' })
      expect(keys(fake({ state_file: 'fake.json' }), c)).toEqual([`fake_ip.state_file:${d('stateFileShared')}`])
    })

    it('compares state files resolved: ./x and x, a trailing slash, against the config dir', () => {
      const shared = [`fake_ip.state_file:${d('stateFileShared')}`]
      const other = (state_file: string) => ({ dns_group: 'other', fake_ip: { state_file }, dns_servers: 'udp://1.1.1.1' })
      const at = (file: string, configDir?: string) => ({ ...withGroups(other(file)), configDir })
      expect(keys(fake({ state_file: './fake.json' }), at('fake.json'))).toEqual(shared)
      expect(keys(fake({ state_file: 'state/fake.json' }), at('state//./fake.json/'))).toEqual(shared)
      expect(keys(fake({ state_file: 'fake.json' }), at('/etc/signalbox/fake.json', '/etc/signalbox/'))).toEqual(shared)
      expect(keys(fake({ state_file: '../signalbox/fake.json' }), at('fake.json', '/etc/signalbox'))).toEqual(shared)
      expect(keys(fake({ state_file: 'fake.json' }), at('/var/lib/fake.json', '/etc/signalbox'))).toEqual([])
      expect(keys(fake({ state_file: 'a/fake.json' }), at('fake.json'))).toEqual([])
    })

    it('"TUN interface/gateway overlaps an active or retained fake IP pool" (config/fake_dns.rs:13-45), TUNs from every source', () => {
      const c = ctx({ tuns: new Map<string, E>([['tun0', { name: 'tun0', device_name: 'tun0', address: '198.18.0.5', destination: '198.18.0.1' }]]) })
      expect(keys(fake(true), c)).toEqual([`fake_ip:${d('tunOverlap')}`])
      // base+1 is reserved, so a TUN may sit there.
      const ok = ctx({ tuns: new Map<string, E>([['tun0', { device_name: 'tun0', address: '198.18.0.1' }]]) })
      expect(keys(fake(true), ok)).toEqual([])
    })

    it('"DNS/bootstrap endpoint overlaps a synthetic endpoint" (dns/builder.rs:705-725)', () => {
      expect(keys(fake(true, ['udp://198.18.0.9']))).toEqual([`dns_servers.0:${d('serverInRange')}`])
      expect(keys(fake(true, [{ url: 'tls://dns.example', bootstrap_url: 'udp://198.19.0.9' }]))).toEqual([`dns_servers.0.bootstrap_url:${d('serverInRange')}`])
    })
  })
})

describe('dnsGroupWarnings', () => {
  it('a hostname server without a bootstrap only warns (dns.rs:39 asks for IPs; no check enforces it)', () => {
    expect(show(dnsGroupWarnings({ dns_group: 'g', dns_servers: ['tls://dns.example'] }))).toEqual([`dns_servers.0:${d('hostnameNoBootstrap')}`])
    expect(dnsGroupWarnings({ dns_group: 'g', dns_servers: [{ url: 'tls://dns.example', bootstrap_url: 'udp://9.9.9.9' }, 'udp://1.1.1.1', 'system'] })).toEqual([])
  })

  it('a blank server is a missing host, not a hostname to bootstrap', () => {
    expect(dnsGroupWarnings({ dns_group: 'g', dns_servers: ['https:///dns-query'] })).toEqual([])
    expect(show(dnsGroupRules({ dns_group: 'g', dns_servers: ['https:///dns-query'] }, ctx()))).toEqual([`dns_servers.0:${d('url')}`])
  })
})

describe('routing problem messages', () => {
  it('every key the routing rules emit has English and Russian text', () => {
    // A variable keeps Vite from rewriting the URL into an asset path.
    const file = '../routing-rules.ts'
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    const ids = [...src.matchAll(/msg\('((?:rule|dns)\.[A-Za-z0-9]+|[A-Za-z0-9]+)'\)/g)].map((m) => m[1])
    expect(ids.length).toBeGreaterThan(40)
    for (const [code, messages] of [['en', en], ['ru', ru]] as const) {
      for (const id of ids) {
        const value = id.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], messages.forms.problem)
        expect(value, `${code}: forms.problem.${id}`).toBeTruthy()
      }
    }
  })
})

describe('listenerRuleGroupRules (rule_set/mod.rs:184-195)', () => {
  const groups = ctx().ruleGroups
  it('takes a policy group and the built-ins, one name or in a list', () => {
    expect(listenerRuleGroupRules({ rules: 'policy' }, groups)).toEqual([])
    expect(listenerRuleGroupRules({ rules: ['block-all', 'allow-all-direct', { masks: '0.0.0.0/0' }] }, groups)).toEqual([])
    expect(listenerRuleGroupRules({}, groups)).toEqual([])
  })
  it('flags an unknown group: "unknown rule group: <name>"', () => {
    expect(show(listenerRuleGroupRules({ rules: 'nope' }, groups))).toEqual([`rules:${r('unknownGroup')}`])
    expect(show(listenerRuleGroupRules({ rule: ['policy', 'nope'] }, groups))).toEqual([`rule.1:${r('unknownGroup')}`])
  })
  it("flags a rule-set group: \"'<name>' is a rule source group; reference it with masks: {rule_source_group: <name>} and an action\" (rule_set/mod.rs:629-636)", () => {
    expect(show(listenerRuleGroupRules({ rules: ['geo'] }, groups))).toEqual([`rules.0:${r('groupIsSource')}`])
    expect(show(listenerRuleGroupRules({ rules: 'geo' }, groups))).toEqual([`rules:${r('groupIsSource')}`])
  })
})

// spec 28 B10: the conditions write all, any, not and {masks} leaves.
describe('nested conditions in a rule', () => {
  const ctx = { ruleGroups: new Map(), dnsGroups: new Map(), clientGroups: new Map(), tuns: new Map() } as RoutingContext
  const rule = (masks: unknown) => show(ruleGroupRules({ rule_group: 'g', rules: [{ masks, action: 'block' }] }, ctx))

  it('checks a {masks} leaf as masks', () => {
    expect(rule({ all: [{ masks: ['a.example', ''] }, { network: 'tcp' }] })).toEqual(['rules.0.masks.all.0.masks.1:forms.problem.required'])
    expect(rule({ masks: '*.example' })).toEqual(['rules.0.masks.masks:forms.problem.rule.legacyWildcard'])
    expect(rule({ not: { all: ['a.example', { masks: ['b.example', 'c.example'] }] } })).toEqual([])
  })

  it('"all/any requires at least one predicate" (rules/config.rs:136-139), standing for the schema’s leftovers across the Match', () => {
    const problems = ruleGroupRules({ rule_group: 'g', rules: [{ masks: [{ not: { all: [] } }, 'a.example'], action: 'block' }] }, ctx)
    expect(problems).toEqual([{ path: 'rules.0.masks.0.not.all', messageKey: 'forms.problem.rule.matchEmpty', covers: 'rules.0.masks' }])
    expect(rule({ not: [] })).toEqual(['rules.0.masks.not:forms.problem.rule.matchEmpty'])
  })
})

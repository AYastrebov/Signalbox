import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import shoes from '../../../../schema/shoes-config.panel-0.3.8-3.json'
import { certificateSources, pemNames } from '../../components/certificates/certificate-info'
import { clientGroups, oneServerExit } from '../../components/exits/exit-info'
import { routeProblems, routeThroughChain, routeThroughExit } from '../../components/forms/RouteChoice.vue'
import { namesInUse, rowKey } from '../../components/listeners/listener-info'
import { dnsGroups, ruleGroups } from '../../components/routing/routing-info'
import { sortKeys, type Schema } from '../../lib/schema-walk'
import type { EntryRow } from '../../types/hub'
import { acmeRules, certSourceRules, pemRules } from '../certificate-rules'
import { DNS_PRESETS } from '../dns-presets'
import { wrapHop } from '../group-members'
import { asWritten, ENTRY_DEFS, type EntryKind } from '../entry-kinds'
import { nameRules } from '../exit-rules'
import { writeMasks, type Condition } from '../masks'
import { cacheFileRules, globalSettingsRules } from '../global-rules'
import { dnsGroupRules, listenerRuleGroupRules, newRemoteSource, ruleGroupRules, ruleSourceGroupRules } from '../routing-rules'
import { fieldRules, tunRules, type FieldProblem } from '../rules'
import { validateEntry } from '../validate'

// Stage 4's entries (rule groups, DNS groups, certificate sources, PEMs, limits, the cache) as
// the forms write them. The sidecar's e2e (`stage4_passes_shoes_check`,
// `stage4_refusals_match_shoes`) runs the pinned `shoes check` on them, in a directory that
// holds `files/` (the rule-set files beside the fixtures, made by `files/make-files.mjs`) and a
// throwaway `test.crt`/`test.key`, so every relative path here resolves against shoes' config
// dir. A PEM `data` of TEST_CERT_PEM is replaced with that certificate's text.
// Run `UPDATE_STAGE4_FIXTURES=1 npx vitest run src/forms/__tests__/stage4-fixtures.spec.ts` after a change.

const schema = shoes as unknown as Schema
type Obj = Record<string, any>

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../../sidecar/tests/fixtures')
const ACCEPTED_DIR = join(ROOT, 'stage4')
const REFUSED_DIR = join(ROOT, 'stage4-refused')

/** Stands in for the throwaway certificate's PEM text; the e2e fills it in. */
const TEST_CERT_PEM = 'TEST_CERT_PEM'
const CERT = 'test.crt'
const KEY = 'test.key'

const REALITY_PUBLIC_KEY = 'LxYAM_MeghcaVsB7mJFVPSFDKuXurwaRyOt8B0fTLCw'
const KEY_32 = btoa('0123456789abcdef0123456789abcdef')
const OTHER_KEY_32 = btoa('fedcba9876543210fedcba9876543210')
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const SNI = 'www.example.com'

const realityExit = (name: string, host: number) =>
  oneServerExit(name, {
    address: `203.0.113.${host}:443`,
    protocol: { type: 'reality', public_key: REALITY_PUBLIC_KEY, short_id: '0123456789abcdef', sni_hostname: SNI, vision: true, protocol: { type: 'vless', user_id: uuid(host) } },
  })
const nl = realityExit('nl', 7)
const de = realityExit('de', 8)
const wg = oneServerExit('wg', { address: '203.0.113.19:51820', protocol: { type: 'wireguard', private_key: KEY_32, public_key: OTHER_KEY_32, addresses: ['10.8.0.2/32'] } })

/** A SOCKS listener on the first preset port. */
const listener = (extra: Obj = {}, port = 20000): Obj => ({ address: `127.0.0.1:${port}`, protocol: { type: 'socks' }, ...extra })
/** A TLS listener serving `sni` from a certificate source, with VLESS inside. */
const tlsListener = (source: string, sni: string, port = 20443): Obj => ({
  address: `127.0.0.1:${port}`,
  protocol: { type: 'tls', tls_targets: { [sni]: { certificate_source: source, protocol: { type: 'vless', user_id: uuid(1) } } } },
})

// The rule cards' actions: Through an exit and Through a chain write `action: allow` with the
// chain RouteChoice writes (stage 3).
const throughExit = (name: string) => routeThroughExit(name)[0].client_chain
const throughChain = (hops: unknown[]) => routeThroughChain(hops as never)[0].client_chain
// A DNS server's One of these exits, as DnsServerCard writes it: each exit its own `{chain: [x]}`.
const throughOneOf = (names: string[]) => names.map(wrapHop)

const srs = { path: 'files/ads.srs' }
const geosite = { path: 'files/geosite.dat', format: 'geosite_dat', code: 'ads', attributes: ['tracker'] }
const lists = { rule_source_group: 'lists', rules: [srs, geosite] }

const dns = (name: string, servers: unknown[], extra: Obj = {}): Obj => ({ dns_group: name, ...extra, dns_servers: servers })
const acme = (name: string, extra: Obj = {}): Obj => ({
  certificate_source: name,
  type: 'acme',
  domains: ['example.com'],
  directory_url: 'https://acme-staging-v02.api.letsencrypt.org/directory',
  contacts: ['mailto:admin@example.com'],
  challenge: { type: 'http01', listen: ['0.0.0.0:18080'] },
  state_dir: `acme/${name}`,
  ...extra,
})
const files = (name: string, extra: Obj = {}): Obj => ({ certificate_source: name, type: 'files', cert: CERT, key: KEY, ...extra })

/** Conditions as the rule card holds them (forms/masks.ts). */
const cond = (type: string, ...values: Array<string | number>): Condition => ({ type, values })
const all = (...children: Condition[]): Condition => ({ type: 'all', values: [], children })
const any = (...children: Condition[]): Condition => ({ type: 'any', values: [], children })
const not = (...children: Condition[]): Condition => ({ type: 'not', values: [], children })

const ACCEPTED: Record<string, Obj[]> = {
  'policy-through-exit': [
    nl,
    { rule_group: 'via-nl', rules: [{ masks: { domain_suffix: ['example.org'] }, action: 'allow', client_chain: throughExit('nl') }, { masks: '0.0.0.0/0', action: 'allow' }] },
    listener({ rules: 'via-nl' }),
  ],
  'policy-through-chain': [
    nl,
    de,
    {
      rule_group: 'via-chain',
      rules: [
        { masks: [{ domain: ['a.example.org'] }, { ip_cidr: ['192.0.2.0/24'] }], action: 'allow', client_chain: throughChain(['nl', 'de']), override_address: 'b.example.org:443' },
        { masks: { destination_port_range: ['6881:6889'] }, action: 'block' },
        { masks: { any_destination: true }, action: 'allow' },
      ],
    },
    listener({ rules: 'via-chain' }),
  ],
  // spec 28 B1: the traffic conditions, one value or a list, under masks or 0.3.7's conditions key.
  'traffic-conditions': [
    nl,
    {
      rule_group: 'calls',
      rules: [
        { masks: [{ network: 'udp' }, { protocol: ['stun', 'dtls'] }], action: 'allow', client_chain: throughExit('nl') },
        { conditions: { network: ['tcp', 'udp'] }, action: 'allow' },
      ],
    },
    listener({ rules: 'calls' }),
  ],
  // spec 28 B10: conditions inside conditions, as the nested editor writes them (writeMasks):
  // all with a {masks} leaf and a not inside it; any and all inside a list; not over two masks.
  'nested-conditions': [
    {
      rule_group: 'nested',
      rules: [
        {
          masks: writeMasks(
            [all(cond('domain_suffix', 'example.com'), cond('legacy', 'a.example', 'b.example'), cond('legacy', '10.0.0.0/8'), not(cond('destination_port', 80)))],
            undefined,
          ),
          action: 'block',
        },
        {
          masks: writeMasks(
            [cond('legacy', 'x.example'), any(cond('network', 'tcp'), all(cond('ip_cidr', '192.0.2.0/24'), cond('destination_port_range', '1000:2000'))), not(cond('legacy', 'c.example', 'd.example'))],
            undefined,
          ),
          action: 'allow',
        },
      ],
    },
    listener({ rules: 'nested' }),
  ],
  'rule-set-files': [
    lists,
    { rule_group: 'ads', rules: [{ masks: { rule_source_group: 'lists' }, action: 'block' }, { masks: '0.0.0.0/0', action: 'allow' }] },
    listener({ rules: 'ads' }),
  ],
  'dns-system': [dns('sys', [{ url: 'system', native_cache_secs: 30 }]), listener({ dns: { servers: 'sys' } })],
  // spec 28 B2: static hosts, one address or a list, a trailing dot, IPv6; a composing group
  // inherits them, and a fake IP group's own hosts sit outside its pool.
  'dns-hosts': [
    dns('lan', ['udp://9.9.9.9'], { hosts: { 'nas.lan': '192.168.1.10', 'tv.home.arpa.': ['192.168.1.20', 'fd00::20'] } }),
    dns('all', ['lan', 'udp://1.1.1.1'], { hosts: { 'nas.lan': '192.168.1.11' } }),
    dns('fake', ['udp://9.9.9.9'], { fake_ip: true, hosts: { 'router.lan': '192.168.1.1' } }),
    listener({ dns: { servers: 'all' } }),
  ],
  'dns-udp': [dns('plain', ['udp://9.9.9.9'])],
  'dns-tcp': [nl, dns('tcp', [{ url: 'tcp://1.1.1.1', client_chain: throughExit('nl'), timeout_secs: 3, attempts: 2 }])],
  'dns-tls': [nl, de, dns('dot', [{ url: 'tls://1.1.1.1', server_name: 'one.one.one.one', client_chain: throughChain(['nl', 'de']) }])],
  // One of these exits (spec 28): alternatives shoes joins into one round-robin group, each its own hop 0.
  'dns-alternatives': [
    nl,
    de,
    dns('alts', [
      { url: 'tls://1.1.1.1', server_name: 'one.one.one.one', client_chain: throughOneOf(['nl', 'de']) },
      { url: 'tcp://9.9.9.9', client_chain: throughOneOf(['nl', 'direct']) },
    ]),
  ],
  'dns-https': [dns('doh', [{ url: 'https://1.1.1.1/dns-query', ip_strategy: 'ipv4_only', connect_timeout_secs: 3 }])],
  'dns-h3': [dns('doh3', [{ url: 'h3://1.1.1.1/dns-query', server_name: 'cloudflare-dns.com' }])],
  'dns-composition': [dns('cf', ['https://1.1.1.1/dns-query']), dns('quad9', ['https://9.9.9.9/dns-query']), dns('both', ['cf', 'quad9'])],
  'dns-bootstrap': [
    dns('boot', ['udp://8.8.8.8']),
    dns('named', [
      { url: 'https://dns.google/dns-query', bootstrap_url: 'boot' },
      { url: 'tls://dns.quad9.net', bootstrap_url: 'udp://9.9.9.9' },
    ]),
  ],
  'dns-fake-ip': [
    dns('fake', ['https://1.1.1.1/dns-query'], {
      fake_ip: {
        ipv4_range: '198.18.0.0/16',
        ipv6_range: 'fd00:198:18::/112',
        max_entries: 4096,
        bypass_domains: ['ntp.example.org'],
        missing_family: 'nodata',
        https_records: 'suppress',
        state_file: 'fake-ip.json',
      },
    }),
  ],
  ...Object.fromEntries(DNS_PRESETS.map((p) => [`dns-preset-${p.id}`, [p.build([])]])),
  'cert-files': [files('local'), tlsListener('local', 'localhost')],
  'cert-acme-http01': [acme('le'), tlsListener('le', 'example.com')],
  'cert-acme-tls-alpn01': [
    acme('alpn', { challenge: { type: 'tls_alpn01' }, directory_url: 'https://acme-v02.api.letsencrypt.org/directory', terms_of_service: 'https://letsencrypt.org/documents/LE-SA-v1.5-February-24-2025.pdf' }),
    tlsListener('alpn', 'example.com'),
  ],
  'pem-path': [
    { pem: 'local-cert', path: CERT },
    { pem: 'local-key', path: KEY },
    { address: '127.0.0.1:20443', protocol: { type: 'tls', tls_targets: { localhost: { cert: 'local-cert', key: 'local-key', protocol: { type: 'vless', user_id: uuid(1) } } } } },
  ],
  'pem-data': [{ pem: 'ca', data: TEST_CERT_PEM }],
  'global-limits': [
    {
      global_settings: {
        max_connections: 4096,
        max_connections_per_ip: 64,
        max_streams: 8192,
        max_streams_per_connection: 256,
        max_udp_destinations: 1024,
        reload_grace_secs: 60,
        quic_memory_bytes: 64 * 1024 * 1024,
        quic_receive_window: 4 * 1024 * 1024,
        quic_send_window: 4 * 1024 * 1024,
        quic_stream_window: 512 * 1024,
        quic_dns_memory_bytes: 32 * 1024 * 1024,
        quic_socket_buffer: 2 * 1024 * 1024,
      },
    },
  ],
  // An entry written `global_limits` (shoes 0.3.7's alias, groups.rs:712-730) as the Global page
  // saves it: renamed `global_settings`, its values kept.
  'global-settings': [asWritten({ global_limits: { max_connections: 512, reload_grace_secs: 30 } })],
  // spec 28 B3: the NTP server and the rule cache folder (relative: anchored to the config dir).
  'global-ntp-rule-cache': [{ global_settings: { rule_cache_dir: 'rule-cache', ntp: { server: '127.0.0.1:123', interval_secs: 600, timeout_secs: 3 } } }],
  // spec 28 B4: a global default DNS that a listener without dns inherits, and one that opts out.
  'global-default-dns': [
    dns('lan', ['udp://192.168.1.1']),
    { global_settings: { default_dns: { servers: 'lan' } } },
    listener(),
    listener({ dns: { servers: 'system' } }, 20001),
  ],
  'selection-cache': [{ cache_file_path: 'selections.json' }],
}

interface Refusal {
  entries: Obj[]
  /** A substring of shoes' error. */
  expect: string
  /**
   * Who flags it before shoes does: the problems the panel's own rules give for the same reason,
   * `{hub}` for the hub's name check (a substring of its message), or `'disk'` for what only the
   * files on the hub's machine show (the panel's rules report nothing).
   */
  panel: string[] | { hub: string } | 'disk'
}

const p = (...keys: string[]) => keys.map((k) => `forms.problem.${k}`)
/** REFUSED entries the schema alone flags in the form (an enum shoes decodes). */
const SCHEMA_ONLY = ['network-unknown', 'protocol-unknown', 'ntp-interval-short']
const tun = (address: string): Obj => ({ device_name: 'tun0', address, netmask: '255.255.255.0' })

/** A remote rule-set source as the form's Add download writes it, with a URL and a refresh interval. */
const remoteSource = (extra: Obj = {}): Obj => ({ ...newRemoteSource(), url: 'https://example.net/lists/ads.srs', update_interval: '12h', ...extra })

const REFUSED: Record<string, Refusal> = {
  // Rule groups and rule-set groups (rule_set/mod.rs, rules/compile.rs, rules/config.rs,
  // types/groups.rs at v0.3.7).
  'rule-group-bare-string': {
    entries: [{ rule_group: 'bare', rules: [srs.path, { masks: '0.0.0.0/0', action: 'allow' }] }],
    expect: 'action-free file sources moved to rule_source_group; rule_group requires policy objects',
    panel: p('rule.bareString'),
  },
  'source-group-as-listener-rules': {
    entries: [lists, listener({ rules: 'lists' })],
    expect: "'lists' is a rule source group; reference it with masks: {rule_source_group: lists} and an action",
    panel: p('rule.groupIsSource'),
  },
  'source-group-shares-name': {
    entries: [{ rule_group: 'lists', rules: [{ masks: '0.0.0.0/0', action: 'allow' }] }, lists],
    expect: 'duplicate or empty rule group name: lists',
    panel: { hub: '`lists` is already defined by the panel' },
  },
  'source-group-cycle': {
    entries: [
      { rule_source_group: 'a', rules: [srs, { rule_source_group: 'b' }] },
      { rule_source_group: 'b', rules: [{ rule_source_group: 'a' }] },
    ],
    expect: 'cyclic rule source group',
    panel: p('rule.sourceGroupCycle'),
  },
  'policy-group-as-mask': {
    entries: [
      { rule_group: 'policy', rules: [{ masks: '0.0.0.0/0', action: 'allow' }] },
      { rule_group: 'outer', rules: [{ masks: { rule_source_group: 'policy' }, action: 'block' }] },
    ],
    expect: "rule group 'policy' contains policies with actions; use it in rules, not masks",
    panel: p('rule.groupNotSource'),
  },
  // spec 28 B11: a remote source as the form writes it. `shoes check` never downloads, so the
  // one shoes would accept is refused for its missing cache alone (the hub's stub check and the
  // download at apply are `remote_rule_source_with_real_shoes`); the rest parsed.
  'remote-source-uncached': {
    entries: [{ global_settings: { rule_cache_dir: 'rule-cache' } }, { rule_source_group: 'remote', rules: [remoteSource()] }, listener({ rules: [{ masks: { rule_source_group: 'remote' }, action: 'block' }] })],
    expect: 'remote cache unavailable; offline checks never download',
    panel: 'disk',
  },
  'remote-source-credentials': {
    entries: [{ rule_source_group: 'remote', rules: [remoteSource({ url: 'https://user:secret@example.net/a.srs' })] }],
    expect: 'rule source requires HTTP(S) without credentials or fragment',
    panel: p('rule.sourceUrl'),
  },
  'remote-source-interval': {
    entries: [{ rule_source_group: 'remote', rules: [remoteSource({ update_interval: '0s' })] }],
    expect: 'update_interval requires 1s to 365d, using s, m, h or d',
    panel: p('rule.sourceInterval'),
  },
  // spec 28 B10: an all or a not the editor was emptied of.
  'all-empty': {
    entries: [{ rule_group: 'r', rules: [{ masks: writeMasks([all()], undefined), action: 'allow' }] }],
    expect: 'all/any requires at least one predicate',
    panel: p('rule.matchEmpty'),
  },
  'not-empty': {
    entries: [{ rule_group: 'r', rules: [{ masks: writeMasks([cond('legacy', 'a.example'), not()], undefined), action: 'allow' }] }],
    expect: 'rule expression list cannot be empty',
    panel: p('rule.matchEmpty'),
  },
  'network-unknown': {
    entries: [{ rule_group: 'r', rules: [{ masks: { network: 'quic' }, action: 'allow' }] }],
    expect: 'unknown variant `quic`',
    // The schema's enum flags it; the field rules have nothing to add (see SCHEMA_ONLY).
    panel: [],
  },
  'protocol-unknown': {
    entries: [{ rule_group: 'r', rules: [{ masks: { protocol: ['stun', 'webrtc'] }, action: 'allow' }] }],
    expect: 'unknown variant `webrtc`',
    panel: [],
  },
  'hosts-invalid-name': {
    entries: [dns('lan', ['udp://9.9.9.9'], { hosts: { 'bad_name.lan': '10.0.0.1' } })],
    expect: 'invalid hosts hostname: bad_name.lan',
    panel: p('dns.hostsName'),
  },
  'hosts-duplicate': {
    entries: [dns('lan', ['udp://9.9.9.9'], { hosts: { 'NAS.lan': '10.0.0.1', 'nas.lan.': '10.0.0.2' } })],
    expect: 'duplicate hosts hostname: nas.lan.',
    panel: p('dns.hostsDuplicate'),
  },
  'hosts-unspecified': {
    entries: [dns('lan', ['udp://9.9.9.9'], { hosts: { 'nas.lan': '0.0.0.0' } })],
    expect: 'unspecified hosts address for nas.lan: 0.0.0.0',
    panel: p('dns.hostsUnspecified'),
  },
  'hosts-in-fake-pool': {
    entries: [dns('fake', ['udp://9.9.9.9'], { fake_ip: true, hosts: { 'nas.lan': '198.18.0.5' } })],
    expect: 'static hosts address overlaps an active fake IP range or TUN endpoint: 198.18.0.5',
    panel: p('dns.hostsReserved'),
  },
  'unknown-rule-group': {
    entries: [listener({ rules: 'nope' })],
    expect: 'unknown rule group: nope',
    panel: p('rule.unknownGroup'),
  },
  'unknown-rule-group-mask': {
    entries: [{ rule_group: 'outer', rules: [{ masks: { rule_source_group: 'nope' }, action: 'block' }] }],
    expect: 'unknown rule source group: nope',
    panel: p('rule.unknownSourceGroup'),
  },
  'rule-group-built-in-name': {
    entries: [{ rule_group: 'block-all', rules: [{ masks: '0.0.0.0/0', action: 'block' }] }],
    expect: 'duplicate or empty rule group name: block-all',
    panel: p('rule.nameBuiltIn'),
  },
  'rule-group-duplicate': {
    entries: [
      { rule_group: 'twice', rules: [{ masks: '0.0.0.0/0', action: 'allow' }] },
      { rule_group: 'twice', rules: [{ masks: '0.0.0.0/0', action: 'block' }] },
    ],
    expect: 'duplicate or empty rule group name: twice',
    panel: { hub: 'rule group `twice` is already defined' },
  },
  'masks-empty': {
    entries: [{ rule_group: 'g', rules: [{ masks: [], action: 'allow' }] }],
    expect: 'rule expression list cannot be empty',
    panel: p('rule.matchEmpty'),
  },
  'legacy-wildcard': {
    entries: [{ rule_group: 'g', rules: [{ masks: '*.example.com', action: 'block' }] }],
    expect: 'use subdomains or domain_pattern',
    panel: p('rule.legacyWildcard'),
  },
  'rule-string-ascii': {
    entries: [{ rule_group: 'g', rules: [{ masks: { domain_suffix: ['пример.рф'] }, action: 'block' }] }],
    expect: 'rule strings must be ASCII',
    panel: p('rule.ruleString'),
  },
  'port-zero': {
    entries: [{ rule_group: 'g', rules: [{ masks: { destination_port: [0] }, action: 'block' }] }],
    expect: 'typed destination ports must be 1-65535',
    panel: p('rule.port'),
  },
  'port-range-descending': {
    entries: [{ rule_group: 'g', rules: [{ masks: { destination_port_range: ['200:100'] }, action: 'block' }] }],
    expect: 'port range must be within 1-65535 and ascending',
    panel: p('rule.portRange'),
  },
  'override-address': {
    entries: [{ rule_group: 'g', rules: [{ masks: '0.0.0.0/0', action: 'allow', override_address: 'a:b:c' }] }],
    expect: 'invalid override_address',
    panel: p('rule.overrideAddress'),
  },
  // Rule-set files, in a rule-set group (rule_set/mod.rs:93-117, :256-310, geodata.rs:106).
  'source-dat-undetected': {
    entries: [{ rule_source_group: 'g', rules: [{ path: 'files/geosite.dat', code: 'ads' }] }],
    expect: 'cannot detect rule source format',
    panel: p('rule.sourceDetect'),
  },
  'source-behavior-not-mihomo': {
    entries: [{ rule_source_group: 'g', rules: [{ path: 'files/ads.srs', behavior: 'domain' }] }],
    expect: 'behavior is only valid for Mihomo formats',
    panel: p('rule.sourceBehavior'),
  },
  'source-mihomo-behavior-required': {
    entries: [{ rule_source_group: 'g', rules: [{ path: 'files/ads.srs', format: 'mihomo_text' }] }],
    expect: 'Mihomo YAML/text requires behavior',
    panel: p('rule.sourceBehaviorRequired'),
  },
  'source-code-not-dat': {
    entries: [{ rule_source_group: 'g', rules: [{ path: 'files/ads.srs', code: 'ads' }] }],
    expect: 'code and attributes are only valid for DAT formats',
    panel: p('rule.sourceDatOnly'),
  },
  'source-dat-code-required': {
    entries: [{ rule_source_group: 'g', rules: [{ path: 'files/geosite.dat', format: 'geosite_dat' }] }],
    expect: 'DAT sources require an explicit code',
    panel: p('rule.sourceCode'),
  },
  'source-geoip-attributes': {
    entries: [{ rule_source_group: 'g', rules: [{ path: 'files/geosite.dat', format: 'geoip_dat', code: 'ads', attributes: ['tracker'] }] }],
    expect: 'GeoIP has no attribute filters',
    panel: p('rule.sourceGeoipAttributes'),
  },
  'source-missing-file': {
    entries: [{ rule_source_group: 'g', rules: [{ path: 'files/missing.srs' }] }],
    expect: 'No such file or directory',
    panel: 'disk',
  },
  // DNS groups (config/validate.rs, types/dns.rs, dns/fake_ip/).
  'dns-unknown-group': {
    entries: [dns('outer', ['nope'])],
    expect: "references unknown group 'nope'",
    panel: p('dns.unknownGroup'),
  },
  'dns-cycle': {
    entries: [dns('a', ['b']), dns('b', ['a'])],
    expect: 'Circular dependency detected in DNS groups',
    panel: p('dns.cycle'),
  },
  'dns-bad-url': {
    entries: [dns('q', ['quic://1.1.1.1'])],
    expect: 'unsupported DNS scheme: quic',
    panel: p('dns.url'),
  },
  'dns-bootstrap-hostname': {
    entries: [dns('named', [{ url: 'https://dns.google/dns-query', bootstrap_url: 'udp://dns.quad9.net' }])],
    expect: 'must use IP address or dns_group name',
    panel: p('dns.bootstrap'),
  },
  'dns-bootstrap-wireguard': {
    entries: [wg, dns('tunnel', [{ url: 'tcp://10.8.0.1', client_chain: throughExit('wg') }]), dns('named', [{ url: 'https://dns.google/dns-query', bootstrap_url: 'tunnel' }])],
    expect: 'DNS bootstrap cannot depend on a WireGuard-routed group',
    panel: p('dns.bootstrapWireguard'),
  },
  'dns-system-chain': {
    entries: [nl, dns('sys', [{ url: 'system', client_chain: throughExit('nl') }])],
    expect: 'client_chain is not supported for system DNS resolver',
    panel: p('dns.systemChain'),
  },
  'dns-chain-direct-hop1': {
    entries: [nl, dns('chained', [{ url: 'tcp://1.1.1.1', client_chain: throughChain(['nl', 'direct']) }])],
    expect: 'Direct connectors can only be used at hop 0, not hop 1',
    panel: p('exit.directHop0'),
  },
  'dns-udp-chain': {
    entries: [nl, dns('plain', [{ url: 'udp://9.9.9.9', client_chain: throughExit('nl') }])],
    expect: 'UDP DNS only supports direct client_chain',
    panel: p('dns.directOnly'),
  },
  'dns-h3-chain': {
    entries: [nl, dns('doh3', [{ url: 'h3://1.1.1.1/dns-query', client_chain: throughExit('nl') }])],
    expect: 'H3 DNS only supports direct client_chain',
    panel: p('dns.directOnly'),
  },
  'dns-native-cache-not-system': {
    entries: [dns('doh', [{ url: 'https://1.1.1.1/dns-query', native_cache_secs: 30 }])],
    expect: 'native_cache_secs is only supported for system DNS resolver',
    panel: p('dns.nativeCacheSystem'),
  },
  'dns-native-cache-null': {
    entries: [dns('sys', [{ url: 'system', native_cache_secs: null }])],
    expect: 'invalid DNS config group',
    panel: p('dns.nativeCacheNull'),
  },
  'fake-ip-host-bits': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: { ipv4_range: '198.18.0.1/15' } })],
    expect: 'fake IP range must have the specified family and no host bits',
    panel: p('dns.fakeIpRange'),
  },
  'fake-ip-mapped-v6': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: { ipv4_range: null, ipv6_range: '::ffff:0:0/112' } })],
    expect: 'fake IPv6 range must not overlap IPv4-mapped addresses',
    panel: p('dns.fakeIpMapped'),
  },
  'fake-ip-no-family': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: { ipv4_range: null } })],
    expect: 'at least one address family',
    panel: p('dns.fakeIpFamily'),
  },
  'fake-ip-max-entries': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: { ipv4_range: '198.18.0.0/24', max_entries: 1000 } })],
    expect: 'max_entries must be positive and fit the address ranges',
    panel: p('dns.fakeIpMaxEntries'),
  },
  'fake-ip-state-lock': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: { state_file: 'fake-ip.lock' } })],
    expect: 'fake DNS state_file suffix .lock is reserved for ownership locks',
    panel: p('lockSuffix'),
  },
  'fake-ip-state-empty': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: { state_file: '' } })],
    expect: 'fake DNS state_file must not be empty',
    panel: p('required'),
  },
  'fake-ip-tun-overlap': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: true }), { ...tun('198.18.0.10'), dns: { servers: 'fake' } }],
    expect: 'TUN interface/gateway overlaps an active or retained fake IP pool: 198.18.0.10',
    panel: p('dns.tunOverlap'),
  },
  'fake-ip-server-in-range': {
    entries: [dns('fake', ['udp://198.18.0.53'], { fake_ip: true }), listener({ dns: { servers: 'fake' } })],
    expect: 'DNS/bootstrap endpoint overlaps an active fake IP range or TUN endpoint: 198.18.0.53',
    panel: p('dns.serverInRange'),
  },
  'fake-ip-compose-without-policy': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: true }), dns('outer', ['fake'])],
    expect: 'DNS composition referencing a fake IP group requires an explicit fake_ip policy',
    panel: p('dns.composeFakeIp'),
  },
  // Certificate sources (certificates/mod.rs, acme.rs).
  'cert-name-chars': {
    entries: [files('local/x')],
    expect: 'invalid or duplicate certificate_source name',
    panel: p('cert.name'),
  },
  'cert-name-duplicate': {
    entries: [files('local'), files('local')],
    expect: 'invalid or duplicate certificate_source name',
    panel: { hub: 'certificate source `local` is already defined' },
  },
  'cert-files-inline': {
    entries: [files('local', { cert: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n' })],
    expect: 'requires a file path, not inline material',
    panel: p('cert.inline'),
  },
  'cert-files-pem-name': {
    entries: [{ pem: 'local-cert', path: CERT }, files('local', { cert: 'local-cert' })],
    expect: "certificate file 'local-cert': No such file or directory",
    panel: p('cert.pemName'),
  },
  'cert-files-missing': {
    entries: [files('local', { cert: 'missing.crt' })],
    expect: "certificate file 'missing.crt': No such file or directory",
    panel: 'disk',
  },
  'acme-domain-wildcard': {
    entries: [acme('le', { domains: ['*.example.com'] })],
    expect: 'ACME domains must be unique lowercase ASCII DNS names; wildcards and IPs are not supported',
    panel: p('cert.domain'),
  },
  'acme-domain-uppercase': {
    entries: [acme('le', { domains: ['Example.com'] })],
    expect: 'ACME domains must be unique lowercase ASCII DNS names',
    panel: p('cert.domain'),
  },
  'acme-directory-http': {
    entries: [acme('le', { directory_url: 'http://acme.example.com/directory' })],
    expect: 'ACME requires HTTPS (HTTP is allowed only for a numeric loopback test CA)',
    panel: p('cert.directory'),
  },
  'acme-contact-not-mailto': {
    entries: [acme('le', { contacts: ['admin@example.com'] })],
    expect: 'ACME contacts must be mailto: URLs',
    panel: p('cert.contact'),
  },
  'acme-listen-port-zero': {
    entries: [acme('le', { challenge: { type: 'http01', listen: ['0.0.0.0:0'] } })],
    expect: 'HTTP-01 requires explicit listen addresses with nonzero ports',
    panel: p('cert.listen'),
  },
  'acme-state-dir-shared': {
    entries: [acme('a'), acme('b', { state_dir: 'acme/a', challenge: { type: 'http01', listen: ['0.0.0.0:18081'] } })],
    expect: 'ACME sources must have distinct state_dir paths',
    panel: p('cert.stateDirShared'),
  },
  'acme-listen-overlap': {
    entries: [acme('a'), acme('b', { challenge: { type: 'http01', listen: ['127.0.0.1:18080'] } })],
    expect: 'HTTP-01 listen addresses overlap',
    panel: p('cert.listenOverlap'),
  },
  'acme-listen-listener': {
    entries: [acme('le'), listener({}, 18080)],
    expect: 'conflicts with a TCP listener',
    panel: p('cert.listenListener'),
  },
  'acme-sni-outside-domains': {
    entries: [acme('le'), tlsListener('le', 'other.example.com')],
    expect: 'not in certificate_source ACME domains',
    panel: p('cert.sniUsed', 'cert.sniOutside'),
  },
  'acme-tls-alpn-uncovered': {
    entries: [acme('alpn', { challenge: { type: 'tls_alpn01' } })],
    expect: 'TLS-ALPN-01 requires an outer TCP TLS target covering every ACME domain',
    panel: p('cert.alpnCoverage'),
  },
  'identity-both': {
    entries: [files('local'), { address: '127.0.0.1:20443', protocol: { type: 'tls', tls_targets: { localhost: { certificate_source: 'local', cert: CERT, key: KEY, protocol: { type: 'vless', user_id: uuid(1) } } } } }],
    expect: 'certificate_source cannot be combined with cert/key',
    panel: p('identityBoth'),
  },
  'identity-partial': {
    entries: [{ address: '127.0.0.1:20443', protocol: { type: 'tls', tls_targets: { localhost: { cert: CERT, protocol: { type: 'vless', user_id: uuid(1) } } } } }],
    expect: 'TLS/QUIC requires both cert and key, or certificate_source',
    panel: p('identityPartial'),
  },
  // Stage 5: Vision only with VLESS inside (validate.rs:1929-1948, pem.rs:301-321 at v0.3.7); the
  // form shows the switch only there, and an adopted one elsewhere stays, flagged.
  'vision-trojan': {
    entries: [{ address: '127.0.0.1:20443', protocol: { type: 'tls', tls_targets: { localhost: { cert: CERT, key: KEY, vision: true, protocol: { type: 'trojan', password: 'trojan-secret' } } } } }],
    expect: 'requires VLESS as the inner protocol',
    panel: p('visionNeedsVless'),
  },
  'identity-unknown-source': {
    entries: [tlsListener('nope', 'localhost')],
    expect: 'unknown certificate_source reference: nope',
    panel: p('cert.unknownSource'),
  },
  // PEMs (types/groups.rs:537-577, certificates/mod.rs:566-567).
  'pem-path-and-data': {
    entries: [{ pem: 'both', path: CERT, data: TEST_CERT_PEM }],
    expect: "NamedPem cannot have both 'path' and 'data' fields",
    panel: p('cert.pemOne'),
  },
  'pem-duplicate': {
    entries: [
      { pem: 'ca', path: CERT },
      { pem: 'ca', data: TEST_CERT_PEM },
    ],
    expect: 'named pem already exists',
    panel: { hub: 'pem `ca` is already defined' },
  },
  // Global (types/global.rs, validate.rs:157-167 at v0.3.7, control/).
  'limits-zero': {
    entries: [{ global_settings: { max_connections: 0 } }],
    expect: 'omit it for unlimited',
    panel: p('global.unlimited'),
  },
  'limits-window-small': {
    entries: [{ global_settings: { quic_receive_window: 1024 } }],
    expect: 'global_settings.quic_receive_window must be in 65536..=67108864',
    panel: p('global.range'),
  },
  'limits-grace-long': {
    entries: [{ global_settings: { reload_grace_secs: 86401 } }],
    expect: 'global_settings.reload_grace_secs must be at most 86400',
    panel: p('global.range'),
  },
  // spec 28 B3 (types/ntp.rs, config/fake_dns.rs, rule_set/mod.rs at v0.3.7).
  'ntp-no-port': {
    entries: [{ global_settings: { ntp: { server: 'time.example' } } }],
    expect: 'invalid net location',
    panel: p('global.ntpServer'),
  },
  'ntp-port-zero': {
    entries: [{ global_settings: { ntp: { server: 'time.example:0' } } }],
    expect: 'global_settings.ntp: server port must be nonzero',
    panel: p('global.ntpPort'),
  },
  'ntp-multicast': {
    entries: [{ global_settings: { ntp: { server: '224.0.1.1:123' } } }],
    expect: 'global_settings.ntp: server must be a unicast address',
    panel: p('global.ntpUnicast'),
  },
  'ntp-in-fake-pool': {
    entries: [dns('fake', ['udp://9.9.9.9'], { fake_ip: true }), { global_settings: { ntp: { server: '198.18.0.9:123' } } }],
    expect: 'NTP server overlaps an active fake IP range or TUN endpoint: 198.18.0.9',
    panel: p('global.ntpReserved'),
  },
  'ntp-interval-short': {
    entries: [{ global_settings: { ntp: { server: 'time.example:123', interval_secs: 30 } } }],
    expect: 'global_settings.ntp: interval_secs must be in 60..=86400',
    panel: [],
  },
  'rule-cache-dir-traversal': {
    entries: [{ global_settings: { rule_cache_dir: '/var/lib/../cache' } }],
    expect: 'rule_cache_dir must be an absolute directory without parent traversal',
    panel: p('global.ruleCacheDir'),
  },
  'default-dns-unknown-group': {
    entries: [{ global_settings: { default_dns: { servers: 'nope' } } }],
    expect: "unknown dns_group in global_settings.default_dns: 'nope'",
    panel: p('dns.unknownGroup'),
  },
  'limits-twice': {
    entries: [{ global_settings: { max_connections: 10 } }, { global_settings: { max_connections: 20 } }],
    expect: 'may only be specified once across all config files',
    panel: { hub: 'global_settings is already defined' },
  },
  // One across both spellings (groups.rs:712-730 at v0.3.7); the hub counts them as one singleton.
  'global-settings-and-limits': {
    entries: [{ global_settings: { max_connections: 10 } }, { global_limits: { max_connections: 20 } }],
    expect: 'global_settings may only be specified once across all config files',
    panel: { hub: 'global_settings is already defined' },
  },
  'cache-twice': {
    entries: [{ cache_file_path: 'a.json' }, { cache_file_path: 'b.json' }],
    expect: 'may only be specified once across all config files',
    panel: { hub: 'cache_file_path is already defined' },
  },
  'cache-lock-suffix': {
    entries: [{ cache_file_path: 'selections.lock' }],
    expect: 'cache_file_path must name a nonempty file; the .lock suffix is reserved',
    panel: p('lockSuffix'),
  },
  'cache-fake-ip-state': {
    entries: [dns('fake', ['https://1.1.1.1/dns-query'], { fake_ip: { state_file: 'state.json' } }), { cache_file_path: 'state.json' }],
    expect: 'controller/cache/fake-IP paths or ownership locks overlap',
    panel: p('global.cacheOverlap'),
  },
  // store.rs:47-59 canonicalizes the parent, which `shoes check` does too.
  'cache-missing-dir': {
    entries: [{ cache_file_path: 'state/selections.json' }],
    expect: 'No such file or directory',
    panel: 'disk',
  },
}

/** An entry's kind, in shoes' order (managed.rs `entry_kind`). */
function kindOf(e: Obj): EntryKind {
  if ('global_settings' in e || 'global_limits' in e) return 'global_settings'
  if ('cache_file_path' in e) return 'cache_file'
  for (const k of ['certificate_source', 'pem', 'client_group', 'rule_source_group', 'rule_group', 'dns_group'] as const) if (k in e) return k
  return 'device_name' in e ? 'tun' : 'server'
}

/** Each entry as a panel row, so the pages' own helpers read them. */
const rowsOf = (entries: Obj[]): EntryRow[] => entries.map((entry, i) => ({ source: 'panel', id: i + 1, index: i, kind: kindOf(entry), enabled: true, note: '', entry }) as EntryRow)

/** The problems that came from the schema, as opposed to the field rules. */
const schemaKeys = new WeakSet<FieldProblem>()

/** The problems the form shows for each entry, opened against the others, as EntryForm puts them together. */
function panelProblems(entries: Obj[]): FieldProblem[] {
  const rows = rowsOf(entries)
  return rows.flatMap((row) => {
    const e = row.entry as Obj
    const others = rows.filter((r) => r !== row)
    const kind = row.kind as EntryKind
    const routing = {
      ruleGroups: ruleGroups(others),
      dnsGroups: dnsGroups(others),
      clientGroups: clientGroups(others),
      tuns: new Map(others.filter((r) => r.kind === 'tun').map((r) => [rowKey(r), r.entry as Obj])),
    }
    const certs = { sources: certificateSources(others), servers: others.filter((r) => r.kind === 'server').map((r) => r.entry as Obj), pems: pemNames(others) }
    const schemaProblems = validateEntry(e, kind)
    schemaProblems.forEach((x) => schemaKeys.add(x))
    switch (kind) {
      case 'rule_group':
        return [...ruleGroupRules(e, routing), ...schemaProblems]
      case 'rule_source_group':
        return [...ruleSourceGroupRules(e, routing), ...schemaProblems]
      case 'dns_group':
        return [...dnsGroupRules(e, routing), ...schemaProblems]
      case 'certificate_source':
        return [...certSourceRules(e, certs), ...acmeRules(e, certs), ...schemaProblems]
      case 'pem':
        return [...pemRules(e), ...schemaProblems]
      case 'global_settings':
        return [...globalSettingsRules(e, { dnsGroups: routing.dnsGroups, tuns: routing.tuns }), ...schemaProblems]
      case 'cache_file':
        return [...cacheFileRules(e, { dnsGroups: routing.dnsGroups }), ...schemaProblems]
      case 'client_group':
        return schemaProblems
      default: {
        const route = [...routeProblems(e.rules, routing.clientGroups, 'rules'), ...listenerRuleGroupRules(e, routing.ruleGroups)]
        const own = kind === 'tun' ? tunRules(e) : fieldRules(e, { sources: certs.sources })
        return [...own, ...route, ...schemaProblems, ...nameRules(e, false, namesInUse(rows, rowKey(row)))]
      }
    }
  })
}

const sorted = (entries: Obj[]) => entries.map((e) => sortKeys(e, { $ref: `#/$defs/${ENTRY_DEFS[kindOf(e)]}` }, schema))

describe('stage 4 fixtures', () => {
  it('has an accepted fixture per kind, protocol, challenge and preset', () => {
    expect(Object.keys(ACCEPTED)).toHaveLength(30)
  })

  it('writes an entry read as global_limits under global_settings', () => {
    expect(ACCEPTED['global-settings']).toEqual([{ global_settings: { max_connections: 512, reload_grace_secs: 30 } }])
  })

  for (const [id, entries] of Object.entries(ACCEPTED)) {
    it(`${id}: the schema and the panel's rules accept it`, () => {
      expect(panelProblems(entries)).toEqual([])
    })
  }

  // Refusals only the schema flags: it must flag them, or `panel: []` would pass on nothing.
  for (const id of SCHEMA_ONLY) {
    it(`${id}: the schema flags it`, () => {
      expect(panelProblems(REFUSED[id].entries).filter((x) => schemaKeys.has(x))).not.toEqual([])
    })
  }

  for (const [id, refusal] of Object.entries(REFUSED)) {
    it(`${id}: the panel flags it for shoes' reason, and only that`, () => {
      const problems = panelProblems(refusal.entries)
      // The schema may refuse the same value too (a minimum, a pattern); the field rules name the reason.
      const keys = [...new Set(problems.filter((x) => !schemaKeys.has(x)).map((x) => x.messageKey))].sort()
      if (Array.isArray(refusal.panel)) expect(keys).toEqual([...refusal.panel].sort())
      // The hub's name check and the disk catch the rest; the form sees nothing wrong.
      else expect(problems).toEqual([])
    })
  }

  it('writes the fixtures the sidecar checks with shoes', () => {
    const out = new Map<string, string>()
    for (const [id, entries] of Object.entries(ACCEPTED)) out.set(join(ACCEPTED_DIR, `${id}.json`), `${JSON.stringify(sorted(entries), null, 2)}\n`)
    for (const [id, r] of Object.entries(REFUSED)) {
      const hub = !Array.isArray(r.panel) && typeof r.panel === 'object' ? { hub: r.panel.hub } : {}
      out.set(join(REFUSED_DIR, `${id}.json`), `${JSON.stringify({ entries: sorted(r.entries), expect: r.expect, ...hub }, null, 2)}\n`)
    }
    const update = !!process.env.UPDATE_STAGE4_FIXTURES
    const stale: string[] = []
    for (const dir of [ACCEPTED_DIR, REFUSED_DIR]) {
      if (update && !existsSync(dir)) mkdirSync(dir, { recursive: true })
      // `files/` holds the rule-set files and the script that makes them.
      for (const name of existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')) : []) {
        const file = join(dir, name)
        if (out.has(file)) continue
        if (update) rmSync(file)
        else stale.push(file)
      }
    }
    for (const [file, text] of out) {
      if (existsSync(file) && readFileSync(file, 'utf8') === text) continue
      if (update) writeFileSync(file, text)
      else stale.push(file)
    }
    expect(stale).toEqual([])
  })
})

// Stage 4's routing kinds: rule groups (policies), rule-set groups (rule-set files) and DNS
// groups (specs/27-protocol-forms.md, "Stage 4", Routing; specs/28-shoes-0.3.7.md, "Panel").
// Field names come from the schema; the facts beside them from shoes v0.3.7, cited by path
// under src/.
import { alias, main, more } from './fields'
import type { ConditionType, DnsProtocol, FieldSpec, RuleSourceFormat } from './types'

/**
 * A `rule_group` entry (src/config/types/groups.rs:458-463 at v0.3.7). `rules` holds policies
 * only: a bare string is refused and a `{path}` item is a flat source policy (groups.rs:465-503,
 * types/rules.rs:300-322). The form renders rule cards, or the items as YAML when one isn't a rule.
 */
export const RULE_GROUP_FIELDS: FieldSpec[] = [
  main('rule_group', { label: 'ruleGroupName', help: true }),
  main('rules', { label: 'ruleGroupRules', help: true }),
  alias('rule', 'rules', 'ruleGroupRules'),
]

/**
 * A `rule_source_group` entry, a rule-set group (groups.rs:507-542 at v0.3.7): `rules` holds
 * rule-set files, paths or `{path}` sources, or expressions over them, any of which matches. Its
 * name shares one namespace with the rule groups (rule_set/mod.rs:603-626). The form renders
 * source cards, or the items as YAML when one isn't a local file.
 */
export const RULE_SOURCE_GROUP_FIELDS: FieldSpec[] = [
  main('rule_source_group', { label: 'sourceGroupName', help: true }),
  main('rules', { label: 'sourceGroupRules', help: true }),
  alias('rule', 'rules', 'sourceGroupRules'),
]

/**
 * One rule (src/config/types/rules.rs:263-344). Match is `masks` (or `mask`, or 0.3.7's
 * canonical `conditions`, read and written back under the key the rule has), the action is `action` with
 * `client_chains`; shoes ignores the chain and `override_address` on a block rule
 * (rules.rs:336). `client_proxies` is the deprecated spelling of a one-hop chain, kept for
 * adopted entries.
 */
export const RULE_FIELDS: FieldSpec[] = [
  main('masks', { label: 'ruleMatch', help: true }),
  alias('mask', 'masks', 'ruleMatch'),
  alias('conditions', 'masks', 'ruleMatch'),
  main('action', { label: 'ruleAction', help: true }),
  main('client_chains', { label: 'ruleChains', help: true }),
  alias('client_chain', 'client_chains', 'ruleChains'),
  more('override_address', { help: true }),
  more('no_resolve', { help: true }),
  more('client_proxies', { label: 'ruleProxies', help: true }),
  alias('client_proxy', 'client_proxies', 'ruleProxies'),
]

/**
 * The Match conditions, in the order the picker offers them (the spec's Match table). Each
 * predicate key but `all`, `any` and `not` is one; `{path, …}` is a rule-set file and a
 * bare string shoes' legacy address mask (src/rules/config.rs:70-135, rules/compile.rs:329-375).
 * `network` and `protocol` are shoes 0.3.7's traffic conditions (spec 28 B1): one value or a
 * list, each `tcp`/`udp` and `stun`/`dtls` (rules/config.rs:118-119, :168-174, rules/mod.rs:23-36).
 * The `{masks}` leaf comes with the nested conditions (B10).
 */
export const CONDITION_TYPES: ConditionType[] = [
  { key: 'domain_suffix', labelKey: 'forms.condition.domainSuffix', value: 'names' },
  { key: 'domain', labelKey: 'forms.condition.domain', value: 'names' },
  { key: 'subdomains', labelKey: 'forms.condition.subdomains', value: 'names' },
  { key: 'domain_pattern', labelKey: 'forms.condition.domainPattern', value: 'names' },
  { key: 'domain_keyword', labelKey: 'forms.condition.domainKeyword', value: 'names' },
  { key: 'domain_regex', labelKey: 'forms.condition.domainRegex', value: 'names' },
  { key: 'ip_cidr', labelKey: 'forms.condition.ipCidr', value: 'cidrs' },
  { key: 'destination_port', labelKey: 'forms.condition.destinationPort', value: 'ports' },
  // "start:end", ascending, within 1-65535 (rules/compile.rs:168-184).
  { key: 'destination_port_range', labelKey: 'forms.condition.destinationPortRange', value: 'ranges' },
  { key: 'network', labelKey: 'forms.condition.network', value: 'choices', choices: ['tcp', 'udp'], helpKey: 'forms.condition.networkHelp' },
  // Matching on it makes the listener peek at the first UDP datagram (spec 28 research §1.3).
  { key: 'protocol', labelKey: 'forms.condition.protocol', value: 'choices', choices: ['stun', 'dtls'], helpKey: 'forms.condition.protocolHelp' },
  // A rule-set group only; a policy group as a mask is refused (rules/compile.rs:192-210 at v0.3.7).
  { key: 'rule_source_group', labelKey: 'forms.condition.ruleSourceGroup', value: 'group' },
  { key: 'path', labelKey: 'forms.condition.path', value: 'source' },
  { key: 'any_destination', labelKey: 'forms.condition.anyDestination', value: 'none' },
  { key: 'legacy', labelKey: 'forms.condition.legacy', value: 'legacy' },
  // Conditions that hold conditions (spec 28 B10; rules/config.rs:129-131 at v0.3.7).
  { key: 'all', labelKey: 'forms.condition.all', value: 'composite', helpKey: 'forms.condition.allHelp' },
  { key: 'any', labelKey: 'forms.condition.any', value: 'composite', helpKey: 'forms.condition.anyHelp' },
  { key: 'not', labelKey: 'forms.condition.not', value: 'composite', helpKey: 'forms.condition.notHelp' },
]


/**
 * A rule-set file source (`RuleSource`, src/rule_set/mod.rs:43-61). `behavior`, `code` and
 * `attributes` show only for the formats that take them (`RULE_SOURCE_FORMATS`).
 */
export const RULE_SOURCE_FIELDS: FieldSpec[] = [
  main('path', { label: 'sourcePath', help: true }),
  main('format', { label: 'sourceFormat', help: true }),
  main('behavior', { label: 'sourceBehavior', help: true }),
  main('code', { label: 'sourceCode', help: true }),
  more('attributes', { widget: 'string-list', label: 'sourceAttributes', help: true }),
]

/** A remote source's `download` (`Download`, src/rule_set/mod.rs:66-69 at v0.3.7): both keys are required. */
export const RULE_DOWNLOAD_FIELDS: FieldSpec[] = [
  main('bootstrap_url', { label: 'sourceBootstrapUrl', help: true }),
  main('client_chain', { label: 'sourceClientChain', help: true }),
]

/**
 * A remote rule-set source (spec 28 B11; mod.rs:192-247): shoes downloads `url`, keeps it in
 * `global_settings.rule_cache_dir` and refreshes it every `update_interval`. The format keys
 * are the file's, detected from the URL's path. Its cache `path` is shoes' to name.
 */
export const REMOTE_SOURCE_FIELDS: FieldSpec[] = [
  main('url', { label: 'sourceUrl', help: true }),
  main('format', { label: 'sourceFormat', help: true }),
  main('behavior', { label: 'sourceBehavior', help: true }),
  main('code', { label: 'sourceCode', help: true }),
  main('update_interval', { label: 'sourceUpdateInterval', help: true }),
  more('attributes', { widget: 'string-list', label: 'sourceAttributes', help: true }),
  more('download', { label: 'sourceDownload', help: true, fields: RULE_DOWNLOAD_FIELDS }),
]

/**
 * The rule-set formats, in the order the picker offers them after Detect (no key). Detection
 * reads the magic bytes, then the extension; a `.dat` never detects (src/rule_set/mod.rs:170-190,
 * :250-259). `behavior` is for the Mihomo formats and required for YAML and text; MRS has no
 * classical one (mod.rs:798-852, rule_set/mrs.rs:50-58). `code` is required for DAT, and
 * `attributes` is for geosite only (mod.rs:806-863, rule_set/geodata.rs:106).
 */
export const RULE_SOURCE_FORMATS: RuleSourceFormat[] = [
  { format: 'srs', labelKey: 'forms.ruleFormat.srs', extensions: ['srs'], behavior: 'none', code: false, attributes: false },
  {
    format: 'mrs',
    labelKey: 'forms.ruleFormat.mrs',
    extensions: ['mrs'],
    behavior: 'optional',
    behaviors: ['domain', 'ipcidr'],
    code: false,
    attributes: false,
  },
  { format: 'singbox_json', labelKey: 'forms.ruleFormat.singboxJson', extensions: ['json'], behavior: 'none', code: false, attributes: false },
  {
    format: 'mihomo_yaml',
    labelKey: 'forms.ruleFormat.mihomoYaml',
    extensions: ['yaml', 'yml'],
    behavior: 'required',
    behaviors: ['domain', 'ipcidr', 'classical'],
    code: false,
    attributes: false,
  },
  {
    format: 'mihomo_text',
    labelKey: 'forms.ruleFormat.mihomoText',
    extensions: ['txt'],
    behavior: 'required',
    behaviors: ['domain', 'ipcidr', 'classical'],
    code: false,
    attributes: false,
  },
  { format: 'geosite_dat', labelKey: 'forms.ruleFormat.geositeDat', extensions: [], behavior: 'none', code: true, attributes: true },
  { format: 'geoip_dat', labelKey: 'forms.ruleFormat.geoipDat', extensions: [], behavior: 'none', code: true, attributes: false },
]

/** The label of the format select's first option, Detect (no `format` key). */
export const RULE_FORMAT_DETECT_KEY = 'forms.ruleFormat.detect'

/**
 * A `dns_group` entry (src/config/types/dns.rs:188-199 at v0.3.7). An item in `dns_servers` is a URL, a
 * server object, or another group's name (dns.rs:80-92).
 */
export const DNS_GROUP_FIELDS: FieldSpec[] = [
  main('dns_group', { label: 'dnsGroupName', help: true }),
  main('dns_servers', { label: 'dnsServers', help: true }),
  alias('dns_server', 'dns_servers'),
  main('fake_ip', { help: true }),
  // spec 28 B2: names the group answers itself (src/dns/hosts.rs:22-64 at v0.3.7).
  more('hosts', { label: 'dnsHosts', help: true }),
]

/**
 * A DNS server written as an object (`DnsServerSpec::WithOptions`, src/config/types/dns.rs:34-75).
 * `url` is the protocol, host, port and path; `client_chain` is its route. The defaults:
 * `ip_strategy` ipv4_then_ipv6, timeouts 5 s, one attempt; `native_cache_secs` is for `system`
 * only (config/validate.rs:1094-1097).
 */
export const DNS_SERVER_FIELDS: FieldSpec[] = [
  main('url', { label: 'dnsUrl', help: true }),
  main('server_name', { label: 'dnsServerName', help: true }),
  main('bootstrap_url', { label: 'dnsBootstrap', help: true }),
  main('client_chain', { label: 'dnsRoute', help: true }),
  // types/dns.rs:43-44 at v0.3.7: read as written; the card writes `client_chain` on a change.
  alias('client_chains', 'client_chain', 'dnsRoute'),
  more('ip_strategy', { help: true }),
  more('timeout_secs', { label: 'dnsTimeout', help: true }),
  more('connect_timeout_secs', { label: 'dnsConnectTimeout', help: true }),
  more('attempts', { label: 'dnsAttempts', help: true }),
  more('native_cache_secs', { help: true }),
]

/**
 * The DNS server protocols, by URL scheme, with the port shoes uses when the URL has none and
 * the path the form starts `https` and `h3` with; shoes uses the URL's own path
 * (src/dns/parsed.rs:180-250). There is no `quic://`. `system` takes no chain, and `udp` and
 * `h3` take a direct one only (src/config/validate.rs:1115-1137).
 */
export const DNS_PROTOCOLS: DnsProtocol[] = [
  { scheme: 'system', labelKey: 'forms.dnsProtocol.system', serverName: false, route: 'none', nativeCache: true },
  { scheme: 'udp', labelKey: 'forms.dnsProtocol.udp', port: 53, serverName: false, route: 'direct', nativeCache: false },
  { scheme: 'tcp', labelKey: 'forms.dnsProtocol.tcp', port: 53, serverName: false, route: 'any', nativeCache: false },
  { scheme: 'tls', labelKey: 'forms.dnsProtocol.tls', port: 853, serverName: true, route: 'any', nativeCache: false },
  { scheme: 'https', labelKey: 'forms.dnsProtocol.https', port: 443, path: '/dns-query', serverName: true, route: 'any', nativeCache: false },
  { scheme: 'h3', labelKey: 'forms.dnsProtocol.h3', port: 443, path: '/dns-query', serverName: true, route: 'direct', nativeCache: false },
]

/**
 * Fake IP's options (`FakeIpOptions`, src/dns/fake_ip/options.rs:6-63): the IPv4 range defaults
 * to 198.18.0.0/15 and IPv6 to none, `max_entries` to 65536, both policies to `forward`.
 */
export const FAKE_IP_FIELDS: FieldSpec[] = [
  main('ipv4_range', { help: true }),
  main('ipv6_range', { help: true }),
  main('bypass_domains', { widget: 'string-list', help: true }),
  more('max_entries', { help: true }),
  more('missing_family', { help: true }),
  more('https_records', { help: true }),
  more('state_file', { label: 'fakeIpStateFile', help: true }),
]

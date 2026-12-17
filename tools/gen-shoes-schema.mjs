// Generates schema/shoes-config.panel-0.3.8-6.json, the JSON Schema the panel's YAML
// editor uses for hints. The generator is the source of truth: edit it, never
// the JSON, and regenerate with
//
//   node tools/gen-shoes-schema.mjs [output-path]
//
// The default output is schema/shoes-config.panel-0.3.8-6.json in this repo. The
// schema follows the serde types in shoes' src/config/ at the tag below;
// schema/README.md has the procedure for a new shoes version.
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// SHOES_VERSION in deploy/shoes-pins.env.
const SHOES_VERSION = 'panel-0.3.8-6'
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const defaultOut = resolve(repoRoot, `schema/shoes-config.${SHOES_VERSION}.json`)

const ref = (name, description) => (description ? { $ref: `#/$defs/${name}`, description } : { $ref: `#/$defs/${name}` })
const str = (description, extra = {}) => ({ type: 'string', description, ...extra })
const bool = (description, def) => ({ type: 'boolean', description, ...(def === undefined ? {} : { default: def }) })
const int = (description, extra = {}) => ({ type: 'integer', minimum: 0, description, ...extra })
const nullable = (schema) => ({ ...schema, type: [schema.type, 'null'] })
const strArray = (description, extra = {}) => ({ type: 'array', items: { type: 'string' }, description, ...extra })
const oneOrSomeStr = (description) => ({ description, anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] })
const noneOrSomeStr = (description) => ({ description, anyOf: [{ type: 'null' }, { type: 'string' }, { type: 'array', items: { type: 'string' } }] })
const map = (valueSchema, description) => ({ type: 'object', additionalProperties: valueSchema, description })
// One of several alias keys must be present.
const requireOneOf = (...keys) => ({ anyOf: keys.map((k) => ({ required: [k] })) })
const not = (...keys) => ({ not: { anyOf: keys.map((k) => ({ required: [k] })) } })
// A field with serde aliases: every spelling gets the same schema; the alias
// description points at the canonical key.
const aliased = (canonical, schema, ...aliases) => {
  const props = { [canonical]: schema }
  for (const a of aliases) props[a] = { ...schema, description: schema.description ? `Alias of \`${canonical}\`. ${schema.description}` : `Alias of \`${canonical}\`.` }
  return props
}
const typeProp = (names, description) => ({ type: { enum: names, description } })

const defs = {}

// ---- scalars and small shared shapes ------------------------------------

defs.netLocation = str('A host and port, such as "example.com:443" or "1.2.3.4:80".', { examples: ['example.com:443'] })
defs.bindAddress = str('A listen address: "ip:port", a port range "ip:p1-p2", or "[::]:port".', { examples: ['0.0.0.0:443', '[::]:443', '0.0.0.0:20000-20010'] })
defs.transport = { enum: ['tcp', 'quic', 'udp'], description: 'Transport: tcp (default), quic, or udp (WireGuard only).' }
defs.keyExchangeGroups = {
  type: 'array',
  description: 'Ordered TLS key exchange groups. Non-empty, no duplicates; a hybrid-only list is incompatible with vision and TUIC 0-RTT.',
  items: { enum: ['X25519MLKEM768', 'SecP256r1MLKEM768', 'X25519', 'SecP256r1', 'SecP384r1'] },
  minItems: 1,
  uniqueItems: true,
}
defs.cipherSuites = {
  description: 'TLS 1.3 cipher suites for REALITY. Empty or absent uses the default set.',
  anyOf: [
    { type: 'null' },
    { $ref: '#/$defs/cipherSuite' },
    { type: 'array', items: { $ref: '#/$defs/cipherSuite' } },
  ],
}
defs.cipherSuite = { enum: ['TLS_AES_128_GCM_SHA256', 'TLS_AES_256_GCM_SHA384', 'TLS_CHACHA20_POLY1305_SHA256'], description: 'A TLS 1.3 cipher suite name.' }
defs.tcpSettings = {
  type: ['object', 'null'],
  description: 'TCP socket options. Only valid with transport tcp.',
  additionalProperties: false,
  properties: { no_delay: bool('Set TCP_NODELAY on sockets.', true) },
}
defs.xhttpRange = {
  description: 'An integer or a "min-max" range string.',
  anyOf: [{ type: 'integer' }, { type: 'string' }],
}
// TunResourceLimits (config/types/tun.rs), on a TUN and on WireGuard. The TCP buffer defaults
// to 128 KiB on both (WireGuard's `default_resource_limits`, config/types/wireguard.rs; iOS's
// 32 KiB doesn't apply to a server).
defs.resourceLimits = {
  type: 'object',
  description: 'Userspace network stack limits.',
  additionalProperties: false,
  properties: {
    tcp_buffer_size: int('Per-connection TCP buffer size in bytes, 1024 to 16 MiB; 128 KiB by default.', { default: 131072 }),
    tcp_memory_bytes: nullable(int('Total TCP buffer memory; caps connections at memory / 4 / tcp_buffer_size. Unlimited on a TUN when omitted, 128 MiB on WireGuard.')),
    max_tcp_connections: nullable(int('Maximum TCP connections. Unlimited on a TUN when omitted, 256 on WireGuard.', { minimum: 1 })),
    max_udp_sessions: nullable(int('Maximum UDP sessions. Unlimited on a TUN when omitted, 1024 on WireGuard.', { minimum: 1 })),
    max_udp_destinations: nullable(int('Maximum UDP destinations in total. Unlimited on a TUN when omitted, 4096 on WireGuard.', { minimum: 1 })),
    max_udp_destinations_per_session: nullable(int('Maximum UDP destinations per session. Unlimited on a TUN when omitted, 64 on WireGuard.', { minimum: 1 })),
    max_udp_queued_bytes: nullable(int('Shared outbound UDP payload allowance in bytes, at least 65535.')),
  },
}
// PathPermissions (config/types/path_permissions.rs): only beside a Unix socket `path` on a TCP
// server that isn't WireGuard (ServerConfig::check_permission_context, types/server.rs). The
// struct denies unknown fields, its fields refuse null (`present`), and the block itself must be
// a mapping, so `path_permissions: null` fails too. `{}` is the same as leaving it out.
const principal = (what) => ({
  description: `The socket's ${what}: a name, or a numeric ID as an integer or a decimal string. Names are looked up when shoes checks the config; 4294967295 is reserved.`,
  anyOf: [{ type: 'integer', minimum: 0, maximum: 4294967294 }, { type: 'string', minLength: 1 }],
})
defs.pathPermissions = {
  type: 'object',
  description: 'Owner, group and mode for the Unix socket at `path`, set before it listens. Changing them on a running listener needs a restart of shoes.',
  additionalProperties: false,
  properties: {
    user: principal('owner'),
    group: principal('group'),
    // shoes reads a plain 0660 as a string (serde_yaml keeps digits with a leading zero as
    // one), while YAML 1.2 tools, this editor's linter included, read it as the number 660.
    // So a number passes here; shoes refuses one without a leading zero, such as 660.
    mode: {
      description: 'Permission bits as a quoted octal string, "600" or "0660". shoes refuses a number such as 660.',
      anyOf: [{ type: 'string', pattern: '^0?[0-7]{3}$' }, { type: 'integer', minimum: 0, maximum: 777 }],
    },
  },
}
defs.h2mux = {
  type: ['object', 'null'],
  description: 'HTTP/2 multiplexing (sing-box h2mux) over this client.',
  additionalProperties: false,
  properties: {
    max_connections: nullable(int('Maximum underlying connections.', { default: 4 })),
    min_streams: nullable(int('Streams per connection before another connection opens.', { default: 4 })),
    max_streams: nullable(int('Maximum streams per connection; 0 means no limit.', { default: 0 })),
    padding: bool('Enable h2mux padding.', false),
  },
}
defs.shadowsocksConfig = {
  type: ['object', 'null'],
  description: 'Shadowsocks layer inside Trojan.',
  required: ['cipher', 'password'],
  properties: {
    cipher: ref('shadowsocksCipher'),
    password: str('Shadowsocks password, or base64 keys for 2022 ciphers.'),
  },
}
defs.shadowsocksCipher = str('Cipher, such as aes-128-gcm, aes-256-gcm, chacha20-ietf-poly1305 or 2022-blake3-aes-256-gcm.', {
  examples: ['aes-128-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305'],
})
defs.vmessCipher = str('VMess cipher: aes-128-gcm, chacha20-poly1305 (chacha20-ietf-poly1305) or none.', {
  examples: ['aes-128-gcm', 'chacha20-poly1305', 'chacha20-ietf-poly1305', 'none'],
})
defs.wsPingType = {
  enum: ['disabled', 'pingframe', 'ping', 'ping-frame', 'emptyframe', 'empty', 'empty-frame'],
  description: 'Keepalive frames: ping-frame (default), empty-frame for clients that drop pings, or disabled.',
}
defs.xhttpMode = { enum: ['auto', 'packet-up', 'stream-up', 'stream-one'], description: 'XHTTP upload mode.', default: 'auto' }
defs.xhttpVersion = { enum: ['auto', 'h1', 'h2', 'h3'], description: 'HTTP version for XHTTP.', default: 'auto' }
defs.xhttpLimits = {
  type: 'object',
  description: 'XHTTP session, buffer and timeout limits.',
  additionalProperties: false,
  properties: {
    max_sessions: nullable(int('Maximum concurrent sessions.')),
    max_pending_sessions: nullable(int('Maximum sessions waiting for their second half.')),
    max_buffered_bytes: nullable(int('Maximum buffered bytes across sessions.')),
    max_session_buffered_bytes: nullable(int('Maximum buffered bytes per session.')),
    max_requests_per_connection: int('Maximum requests per HTTP connection.'),
    max_requests_per_session: nullable(int('Maximum requests per session.')),
    max_requests: nullable(int('Maximum concurrent requests.')),
    h2_stream_window_bytes: int('HTTP/2 stream flow-control window in bytes.'),
    // Optional since v0.3.7: a client defaults to 64 MiB, a server to 8 MiB (types/xhttp.rs:161-162, :198-220).
    h2_connection_window_bytes: int('HTTP/2 connection flow-control window in bytes, 65535 or more. Defaults to 64 MiB on a client and 8 MiB on a server.'),
    setup_timeout_secs: int('Seconds to wait for a session to be set up.'),
    packet_timeout_secs: int('Seconds to wait for the next packet-up request.'),
    response_header_timeout_secs: int('Seconds to wait for response headers.'),
  },
}

// ---- DNS ----------------------------------------------------------------

defs.fakeIp = {
  description: 'Fake-IP DNS: true for defaults, false to disable, or options.',
  anyOf: [
    { type: 'boolean' },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        ipv4_range: nullable(str('IPv4 pool for fake addresses.', { default: '198.18.0.0/15' })),
        ipv6_range: nullable(str('IPv6 pool for fake addresses; null disables IPv6 fake answers.')),
        max_entries: int('Maximum fake-IP mappings kept.', { default: 65536 }),
        bypass_domains: strArray('Domains answered with real addresses.'),
        missing_family: { enum: ['forward', 'nodata'], description: 'Queries for a family without a pool: forward them or answer NODATA.', default: 'forward' },
        https_records: { enum: ['forward', 'suppress'], description: 'HTTPS/SVCB records: forward them or suppress them.', default: 'forward' },
        state_file: nullable(str('File that persists mappings across restarts.')),
      },
    },
  ],
}
defs.dnsServerSpec = {
  description: 'A DNS server: a URL ("system", "udp://8.8.8.8", "tls://1.1.1.1", "https://…"), a dns_group name, or an object with options.',
  anyOf: [
    { type: 'string', examples: ['system', 'udp://1.1.1.1', 'tcp://1.1.1.1', 'tls://1.1.1.1', 'https://1.1.1.1/dns-query', 'h3://1.1.1.1/dns-query'] },
    {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: {
        url: str('DNS server URL, or "system" for the OS resolver.'),
        // NoneOrSome<ClientChain> with alias client_chains (types/dns.rs:43-44): a list of hops is
        // one chain; alternatives need {chain: …} wrappers.
        ...aliased('client_chain', ref('clientChains', 'Proxy chain used to reach this DNS server: a list of hops is one chain, a → b; [{chain: [a]}, {chain: [b]}] are alternatives. UDP and H3 servers need a direct chain.'), 'client_chains'),
        bootstrap_url: str('Resolver for this server\'s hostname: an IP-only DNS URL or a dns_group name.'),
        server_name: str('TLS server name override for tls/https/h3 servers.'),
        ip_strategy: { enum: ['ipv4_only', 'ipv6_only', 'ipv4_and_ipv6', 'ipv4_then_ipv6', 'ipv6_then_ipv4'], description: 'Which address families to query.', default: 'ipv4_then_ipv6' },
        timeout_secs: int('Query timeout in seconds; 0 disables it.', { default: 5 }),
        connect_timeout_secs: int('Connection timeout in seconds.', { default: 5 }),
        attempts: int('Attempts per query.', { default: 1 }),
        native_cache_secs: int('Cache lifetime for the system resolver only; 0 disables caching.'),
      },
    },
  ],
}
// StaticHosts (src/dns/hosts.rs:22-68): hostname → one IP or a nonempty list, answered with TTL 60.
defs.dnsHosts = {
  type: 'object',
  description: 'Static DNS answers: hostname → an IP address or a list of them, answered with TTL 60 before any server is asked.',
  additionalProperties: {
    anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }],
  },
}
defs.dnsServers = {
  description: 'DNS servers: a dns_group name, a server, or a list of servers.',
  anyOf: [{ type: 'null' }, { $ref: '#/$defs/dnsServerSpec' }, { type: 'array', items: { $ref: '#/$defs/dnsServerSpec' } }],
}
defs.dnsConfig = {
  type: ['object', 'null'],
  description: 'DNS for this listener: servers (a dns_group name or inline servers), fake_ip and static hosts. Defaults to global_settings.default_dns, else the system resolver.',
  additionalProperties: false,
  properties: {
    hosts: ref('dnsHosts'),
    fake_ip: ref('fakeIp'),
    ...aliased('servers', ref('dnsServers', 'A dns_group name or inline DNS servers.'), 'server'),
  },
}

// ---- rules and masks ----------------------------------------------------

// RuleSource (src/rule_set/mod.rs:43-69, deny_unknown_fields): a local file (`path`) or a
// remote list (`url` with `download`). An object with `path` or `url` is a source wherever an
// expression goes (src/rules/config.rs:85-87).
const ruleSourceFields = {
  path: str('Rule-set file path, relative to this config file. For a remote source, where the download is cached.'),
  url: str('Remote rule-set URL (http or https), downloaded by shoes and refreshed every update_interval. shoes check never downloads.'),
  download: ref('ruleDownload'),
  update_interval: str('How often to refresh a remote source, such as "24h" or "30m"; 1s to 365d.', { default: '24h', examples: ['24h', '12h', '30m'] }),
  format: { enum: ['srs', 'singbox_json', 'mihomo_yaml', 'mihomo_text', 'mrs', 'geosite_dat', 'geoip_dat'], description: 'File format. Inferred from the content or extension when omitted.' },
  behavior: { enum: ['domain', 'ipcidr', 'classical'], description: 'Mihomo rule-set behavior.' },
  code: str('Geosite or GeoIP code to load from a .dat file.'),
  attributes: strArray('Geosite attributes to filter by.'),
}
defs.ruleSource = {
  type: 'object',
  description: 'A rule-set source: a local file (path) or a remote list (url, with download).',
  additionalProperties: false,
  ...requireOneOf('path', 'url'),
  properties: ruleSourceFields,
}
defs.ruleDownload = {
  type: 'object',
  description: 'How to fetch a remote rule-set source. Both keys are required for a remote source.',
  additionalProperties: false,
  required: ['client_chain', 'bootstrap_url'],
  properties: {
    client_chain: ref('clientChain', 'Proxy chain the download goes through, such as direct.'),
    bootstrap_url: str('Resolver for the download host: direct, or an inline TCP DNS URL with an IP, or system.'),
  },
}
const leaf = (description) => ({ type: 'array', items: { type: 'string' }, description })
// One of `network` or `protocol`: a value or a list (src/rules/config.rs:118-119, :168-174).
const alternatives = (values, description) => ({
  description,
  anyOf: [{ enum: values }, { type: 'array', items: { enum: values } }],
})
// Expression::parse_config (src/rules/config.rs:70-134): an object without `path` or `url`
// holds exactly one predicate.
defs.maskPredicate = {
  type: 'object',
  description: 'A typed predicate with exactly one key.',
  minProperties: 1,
  maxProperties: 1,
  additionalProperties: false,
  properties: {
    masks: {
      description: 'Mask strings (CIDR, ip:port or hostname): one, or a nonempty list matching any of them. Use it to put masks inside all, any or not.',
      anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }],
    },
    any_destination: bool('Match every destination.'),
    domain: leaf('Exact domain names.'),
    domain_suffix: leaf('Domain suffixes.'),
    subdomains: leaf('Domains and all their subdomains.'),
    domain_pattern: leaf('Domain wildcard patterns.'),
    domain_keyword: leaf('Substrings of the domain.'),
    domain_regex: leaf('Regular expressions matched against the domain.'),
    ip_cidr: leaf('IP networks in CIDR notation.'),
    destination_port: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 65535 }, description: 'Destination ports.' },
    destination_port_range: leaf('Destination port ranges, "start:end".'),
    network: alternatives(['tcp', 'udp'], 'Match the transport: tcp or udp, or a list.'),
    protocol: alternatives(['stun', 'dtls'], 'Match a UDP protocol sniffed from the first datagram: stun or dtls, or a list. The listener then peeks at UDP traffic.'),
    rule_source_group: str('Match the sources of this rule_source_group.'),
    all: { type: 'array', items: { $ref: '#/$defs/masks' }, minItems: 1, description: 'Match when every child matches.' },
    any: { type: 'array', items: { $ref: '#/$defs/masks' }, minItems: 1, description: 'Match when any child matches.' },
    not: ref('masks', 'Match when the child does not match.'),
  },
}
defs.masks = {
  description: 'What a rule matches: a mask string (CIDR, ip:port or hostname), a list (any of them), a typed predicate, or a rule-set source {path} or {url}.',
  anyOf: [
    { type: 'string', examples: ['0.0.0.0/0', '::/0', 'example.com'] },
    { type: 'array', items: { $ref: '#/$defs/masks' }, minItems: 1 },
    { $ref: '#/$defs/ruleSource' },
    { $ref: '#/$defs/maskPredicate' },
  ],
}
// RuleConfig's deserializer (src/config/types/rules.rs:255-368): one of conditions, masks or
// mask; or a flat source (path/url and its keys) beside the action, but not both.
const conditionKeys = ['conditions', 'masks', 'mask']
const flatSourceKeys = ['format', 'behavior', 'code', 'attributes', 'download', 'update_interval']
defs.rule = {
  type: 'object',
  description: 'A routing rule: what to match (conditions, or a flat rule-set source) and what to do with matching traffic.',
  additionalProperties: false,
  ...requireOneOf(...conditionKeys, 'path', 'url'),
  allOf: [
    // Only one spelling of the conditions.
    { not: { anyOf: [{ required: ['conditions', 'masks'] }, { required: ['conditions', 'mask'] }, { required: ['masks', 'mask'] }] } },
    {
      if: requireOneOf('path', 'url'),
      then: not(...conditionKeys),
      else: not(...flatSourceKeys),
    },
  ],
  properties: {
    ...aliased('conditions', ref('masks', 'What this rule matches: masks, predicates, all/any/not, or a rule-set source.'), 'masks', 'mask'),
    no_resolve: bool('Match IP masks without resolving hostnames.', false),
    action: { enum: ['allow', 'block'], description: 'allow (default) routes the traffic; block drops it.', default: 'allow' },
    override_address: str('Rewrite the destination to host[:port] (allow only).'),
    ...aliased('client_chains', ref('clientChains', 'Proxy chains for matching traffic. A list of chains is chosen round-robin. Defaults to direct.'), 'client_chain'),
    ...aliased('client_proxies', ref('clientSelections', 'Deprecated: use client_chains. Proxies for matching traffic; several form a pool.'), 'client_proxy'),
    // A flat source: the rule matches this rule-set source (types/rules.rs:300-322).
    ...Object.fromEntries(Object.entries(ruleSourceFields).map(([k, v]) => [k, { ...v, description: `Flat rule-set source: ${v.description ?? defs[v.$ref?.replace('#/$defs/', '')]?.description}` }])),
  },
}
defs.rules = {
  description: 'Routing rules: a rule_group name, a rule, or a list of rules and rule_group names. Defaults to allow everything direct.',
  anyOf: [
    { type: 'null' },
    { type: 'string', description: 'A rule_group name, or allow-all-direct / block-all.' },
    { $ref: '#/$defs/rule' },
    { type: 'array', items: { anyOf: [{ type: 'string' }, { $ref: '#/$defs/rule' }] } },
  ],
}
// An item of a rule_source_group (types/groups.rs:518-548): a string is a file path; anything
// else is an expression.
defs.ruleSourceItem = {
  description: 'A rule-set file path, a rule-set source {path} or {url}, or a rule expression (masks, predicates, all/any/not).',
  anyOf: [{ type: 'string', description: 'A rule-set file path.' }, { $ref: '#/$defs/masks' }],
}

// ---- client chains ------------------------------------------------------

defs.clientSelection = {
  description: 'A client_group name or an inline client.',
  anyOf: [{ type: 'string', description: 'A client_group name; "direct" is built in.' }, { $ref: '#/$defs/client' }],
}
defs.clientSelections = {
  description: 'A client_group name, an inline client, or a list of them.',
  anyOf: [{ type: 'null' }, { $ref: '#/$defs/clientSelection' }, { type: 'array', items: { $ref: '#/$defs/clientSelection' } }],
}
defs.clientChainHop = {
  description: 'One hop: a client_group name, an inline client, or {pool: […]} to round-robin at this hop.',
  anyOf: [
    { type: 'string', description: 'A client_group name.' },
    {
      type: 'object',
      required: ['pool'],
      properties: {
        pool: {
          description: 'Clients or client_group names used round-robin at this hop.',
          anyOf: [{ $ref: '#/$defs/clientSelection' }, { type: 'array', items: { $ref: '#/$defs/clientSelection' }, minItems: 1 }],
        },
      },
    },
    { $ref: '#/$defs/client' },
  ],
}
defs.clientChain = {
  description: 'A proxy chain: a client_group name, a list of hops (in order), {chain: [hops]}, or an inline client.',
  anyOf: [
    { type: 'string', description: 'A client_group name.' },
    { type: 'array', items: { $ref: '#/$defs/clientChainHop' }, minItems: 1 },
    {
      type: 'object',
      required: ['chain'],
      properties: {
        chain: {
          description: 'Hops in order, first to last.',
          anyOf: [{ $ref: '#/$defs/clientChainHop' }, { type: 'array', items: { $ref: '#/$defs/clientChainHop' }, minItems: 1 }],
        },
      },
    },
    { $ref: '#/$defs/client' },
  ],
}
// ClientGroupMember (src/config/types/groups.rs:25-100): a mapping with `chain` is a member
// (`{name, chain}`, deny_unknown_fields); anything else is read as a ClientChain, so a bare
// list of hops is one sequential member.
defs.clientGroupMember = {
  description: 'A group member: a client_group name, an inline client, a list of hops (one chain, in order), or {chain: [hops]} with an optional name.',
  anyOf: [
    { type: 'string', description: 'A client_group name; "direct" is built in.' },
    { type: 'array', items: { $ref: '#/$defs/clientChainHop' }, minItems: 1 },
    { $ref: '#/$defs/client' },
    {
      type: 'object',
      additionalProperties: false,
      required: ['chain'],
      properties: {
        name: str('Label for this member in the dashboard and controller (a Relay node).'),
        chain: {
          description: 'Hops in order, first to last.',
          anyOf: [{ $ref: '#/$defs/clientChainHop' }, { type: 'array', items: { $ref: '#/$defs/clientChainHop' }, minItems: 1 }],
        },
      },
    },
  ],
}
defs.clientChains = {
  description: 'One chain, or a list of chains chosen round-robin. A bare list of hops is one sequential chain.',
  anyOf: [{ type: 'null' }, { $ref: '#/$defs/clientChain' }, { type: 'array', items: { $ref: '#/$defs/clientChain' } }],
}

// ---- QUIC settings ------------------------------------------------------

const tlsIdentity = {
  certificate_source: str('Name of a certificate_source entry. Use this or cert and key, not both.'),
  key_exchange_groups: ref('keyExchangeGroups'),
  cert: str('Certificate: a pem entry name, a file path, or inline PEM.'),
  key: str('Private key: a pem entry name, a file path, or inline PEM.'),
}
const serverTlsAuth = {
  ...aliased('alpn_protocols', noneOrSomeStr('ALPN protocols to offer, such as h2 and http/1.1.'), 'alpn_protocol'),
  ...aliased('client_ca_certs', noneOrSomeStr('CA certificates that client certificates must chain to (mTLS).'), 'client_ca_cert'),
  ...aliased('client_fingerprints', noneOrSomeStr('SHA-256 fingerprints of allowed client certificates (mTLS).'), 'client_fingerprint'),
}
defs.serverQuicSettings = {
  type: ['object', 'null'],
  description: 'QUIC TLS settings. Required with transport quic.',
  properties: {
    ...tlsIdentity,
    ...serverTlsAuth,
    num_endpoints: int('QUIC endpoints to run; 0 uses the thread count.', { default: 0 }),
  },
}
const clientTlsVerify = {
  verify: bool('Verify the server certificate.', true),
  ...aliased('server_fingerprints', noneOrSomeStr('SHA-256 fingerprints the server certificate must match.'), 'server_fingerprint'),
  sni_hostname: { type: ['string', 'null'], description: 'SNI to send. Defaults to the address host; null sends none.' },
  ...aliased('alpn_protocols', noneOrSomeStr('ALPN protocols to offer.'), 'alpn_protocol'),
  key: { type: ['string', 'null'], description: 'Client private key for mTLS: a pem name, a file path, or inline PEM.' },
  cert: { type: ['string', 'null'], description: 'Client certificate for mTLS: a pem name, a file path, or inline PEM.' },
}
defs.clientQuicSettings = {
  type: ['object', 'null'],
  description: 'QUIC TLS settings for this client.',
  properties: {
    key_exchange_groups: ref('keyExchangeGroups'),
    ...clientTlsVerify,
  },
}

// ---- server protocols ---------------------------------------------------

const overrideRules = aliased('override_rules', ref('rules', 'Rules that replace the server\'s rules for this target.'), 'override_rule')
const udp = { udp_enabled: bool('Enable UDP relaying.', true) }
const users = (item, description) => ({ description, anyOf: [item, { type: 'array', items: item, minItems: 1 }] })

defs.tlsServerTarget = {
  type: 'object',
  description: 'A TLS target: the certificate to present and the protocol inside TLS.',
  required: ['protocol'],
  properties: {
    ...tlsIdentity,
    ...serverTlsAuth,
    vision: bool('Enable XTLS-Vision. The inner protocol must be VLESS.', false),
    protocol: ref('serverProtocol', 'Protocol carried inside TLS.'),
    ...overrideRules,
  },
}
defs.realityServerTarget = {
  type: 'object',
  description: 'A REALITY target: borrows the TLS handshake of dest.',
  required: ['private_key', 'dest', 'protocol'],
  properties: {
    mldsa65_seed: str('ML-DSA-65 seed for post-quantum signatures (optional).'),
    private_key: str('X25519 private key, base64url (from shoes generate-reality-keypair).'),
    ...aliased('short_ids', oneOrSomeStr('Accepted short IDs, hex strings up to 16 characters.'), 'short_id'),
    dest: ref('netLocation', 'Real TLS server to borrow the handshake from and to fall back to, host:port.'),
    max_time_diff: { type: ['integer', 'null'], minimum: 0, description: 'Maximum client clock difference in milliseconds.', default: 60000 },
    min_client_version: { type: ['array', 'null'], items: { type: 'integer', minimum: 0, maximum: 255 }, minItems: 3, maxItems: 3, description: 'Minimum client version [major, minor, patch].' },
    max_client_version: { type: ['array', 'null'], items: { type: 'integer', minimum: 0, maximum: 255 }, minItems: 3, maxItems: 3, description: 'Maximum client version [major, minor, patch].' },
    ...aliased('cipher_suites', ref('cipherSuites'), 'cipher_suite'),
    vision: bool('Enable XTLS-Vision. The inner protocol must be VLESS.', false),
    protocol: ref('serverProtocol', 'Protocol carried inside REALITY.'),
    dest_client_chain: {
      description: 'Hops used to reach dest. Defaults to direct.',
      anyOf: [{ type: 'null' }, { $ref: '#/$defs/clientChainHop' }, { type: 'array', items: { $ref: '#/$defs/clientChainHop' } }],
    },
    ...overrideRules,
  },
}
defs.shadowTlsHandshake = {
  type: 'object',
  description: 'ShadowTLS handshake: local (cert and key) or remote (address of a real TLS server).',
  if: { anyOf: [{ required: ['cert'] }, { required: ['key'] }] },
  then: {
    additionalProperties: false,
    required: ['cert', 'key'],
    properties: {
      cert: str('Certificate for the local handshake: a pem name, a file path, or inline PEM.'),
      key: str('Private key for the local handshake: a pem name, a file path, or inline PEM.'),
      ...serverTlsAuth,
    },
  },
  else: {
    additionalProperties: false,
    required: ['address'],
    properties: {
      address: ref('netLocation', 'Real TLS server to handshake with, host:port.'),
      client_chain: {
        description: 'Hops used to reach the handshake server. Defaults to direct.',
        anyOf: [{ type: 'null' }, { $ref: '#/$defs/clientChainHop' }, { type: 'array', items: { $ref: '#/$defs/clientChainHop' } }],
      },
      ...aliased('client_proxies', ref('clientSelections', 'Deprecated: use client_chain.'), 'client_proxy'),
    },
  },
}
defs.shadowTlsServerTarget = {
  type: 'object',
  description: 'A ShadowTLS v3 target.',
  additionalProperties: false,
  required: ['password', 'handshake', 'protocol'],
  properties: {
    password: str('ShadowTLS password.'),
    handshake: ref('shadowTlsHandshake'),
    protocol: ref('serverProtocol', 'Protocol carried inside ShadowTLS.'),
    ...overrideRules,
  },
}
// WebSocket early data (types/server.rs:689-697, types/client.rs:685-693, validated in
// src/websocket/early_data.rs:76-112).
const earlyData = (verb) => ({
  max_early_data: int(`${verb} up to this many bytes of early data in the handshake; 0 (default) turns it off.`, { default: 0 }),
  early_data_header_name: str('Header that carries the early data, such as Sec-WebSocket-Protocol. Without it the data goes in the path. Needs max_early_data.'),
})
defs.websocketServerTarget = {
  type: 'object',
  description: 'A WebSocket target, chosen by path and headers.',
  required: ['protocol'],
  properties: {
    matching_path: { type: ['string', 'null'], description: 'Request path this target serves.' },
    matching_headers: { type: ['object', 'null'], additionalProperties: { type: 'string' }, description: 'Headers the request must carry.' },
    ...earlyData('Accept'),
    protocol: ref('serverProtocol', 'Protocol carried inside WebSocket.'),
    ping_type: ref('wsPingType'),
    ...overrideRules,
  },
}
defs.wireguardPeer = {
  type: 'object',
  description: 'A WireGuard peer.',
  additionalProperties: false,
  required: ['public_key', 'allowed_ips'],
  properties: {
    public_key: str('Peer public key, base64.'),
    pre_shared_key: str('Pre-shared key, base64.'),
    endpoint: str('Peer endpoint, host:port.'),
    allowed_ips: strArray('Networks routed to this peer.'),
    persistent_keepalive: int('Keepalive interval in seconds; 0 disables it.', { default: 0, maximum: 65535 }),
  },
}

// AmneziaWG and Phobos (config/types/wireguard_obfuscation.rs, both deny_unknown_fields): the
// fork's, not upstream's (cfal/shoes#275). gotatun checks the values, so they are typed loosely.
defs.amneziaValue = {
  description: 'A number or a "lo-hi" range string.',
  anyOf: [{ type: 'integer', minimum: 0, maximum: 4294967295 }, { type: 'string' }],
}
const u16 = (description) => int(description, { maximum: 65535 })
const timer = (what) => ref('amneziaValue', `${what}, a number or a "lo-hi" range; 0 keeps WireGuard's. AmneziaWG 3.0.`)
defs.amneziaSettings = {
  type: 'object',
  description: 'AmneziaWG obfuscation. Both ends must use the same values; a server has one block for all its peers.',
  additionalProperties: false,
  properties: {
    jc: u16('How many junk packets to send before a handshake.'),
    jmin: u16('Smallest junk packet, in bytes.'),
    jmax: u16('Largest junk packet, in bytes.'),
    s1: u16('Random bytes before an initiation packet.'),
    s2: u16('Random bytes before a response packet.'),
    s3: u16('Random bytes before a cookie packet.'),
    s4: u16('Random bytes before every transport packet; they lower the default MTU.'),
    h1: ref('amneziaValue', 'Message type of initiation packets, a number or a "lo-hi" range. Ranges must not overlap.'),
    h2: ref('amneziaValue', 'Message type of response packets, a number or a "lo-hi" range.'),
    h3: ref('amneziaValue', 'Message type of cookie packets, a number or a "lo-hi" range.'),
    h4: ref('amneziaValue', 'Message type of transport packets, a number or a "lo-hi" range.'),
    ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`i${n}`, str(`Signature packet ${n} sent before a handshake, as a chain of tags.`, { examples: ['<b 0xc0ffee><r 16><t>'] })])),
    header_protection_key: str('Header protection key, 64 hex characters or base64 of 32 bytes. s1 to s4 must then be at least 12. AmneziaWG 3.0.'),
    content_padding_addition: ref('amneziaValue', 'Zero bytes added to transport packets, a number or a "lo-hi" range. AmneziaWG 3.0.'),
    rekey_after_time: timer('Seconds before a rekey'),
    rekey_timeout: timer('Seconds before a handshake is retried'),
    reject_after_time: timer('Seconds before a session is refused'),
    keepalive_timeout: timer('Seconds before a passive keepalive'),
    max_handshake_attempts: timer('How many times a handshake is tried'),
    random_trailers: bool('Add random trailers to packets. AmneziaWG 3.1.'),
    disable_cookies: bool('Send no cookie replies. AmneziaWG 3.1.'),
  },
}
defs.phobosSettings = {
  type: 'object',
  description: 'Phobos, for a WireGuard server behind a Phobos proxy. Client only, and not together with amnezia.',
  additionalProperties: false,
  required: ['key'],
  properties: {
    key: str('The shared key. Quote it: a bare number is refused.'),
    masking: { enum: ['none', 'stun', 'media', 'auto', 'tls'], description: 'What packets are framed as. auto and tls frame nothing over UDP, as none.', default: 'none' },
    max_dummy: u16('Longest random tail on transport and cookie packets.'),
    obfuscate_bytes: int('How many leading bytes the keystream covers.', { maximum: 4294967295 }),
    media_pt: int('RTP payload type, for masking media.', { maximum: 255 }),
    media_ssrc: int('RTP SSRC, for masking media.', { maximum: 4294967295 }),
    media_clock: u16('RTP clock, for masking media.'),
  },
}

// SudokuMaskConfig (src/sudoku_mask/mod.rs:141-157, deny_unknown_fields), on both sides.
const sudokuMask = (inner) => ({
  closed: true,
  required: ['protocol'],
  properties: {
    password: str('Mask password; both sides must match.'),
    ascii: str('Byte layout: entropy (default) or ascii, also prefer_entropy or prefer_ascii.', { examples: ['entropy', 'ascii', 'prefer_entropy', 'prefer_ascii'] }),
    ...aliased('custom_table', str('A custom table pattern for the entropy layout.'), 'customTable'),
    ...aliased('custom_tables', strArray('Custom table patterns, one layout each.'), 'customTables'),
    ...aliased('padding_min', int('Minimum padding percentage, up to 100.', { default: 0 }), 'paddingMin'),
    ...aliased('padding_max', int('Maximum padding percentage, up to 100.', { default: 0 }), 'paddingMax'),
    protocol: ref(inner, 'Protocol carried inside the mask.'),
  },
})

const serverProtocols = [
  ['wireguard', [], 'WireGuard server.', {
    closed: true,
    required: ['private_key', 'addresses', 'peers'],
    properties: {
      wireguard_name: str('Name of this WireGuard server, unique across the config.'),
      private_key: str('Interface private key, base64.'),
      addresses: strArray('Interface addresses in CIDR notation.'),
      peers: { type: 'array', items: ref('wireguardPeer'), description: 'Peers allowed to connect.' },
      mtu: int('Interface MTU. 1408 by default, less what amnezia adds to a packet.', { maximum: 65535 }),
      amnezia: ref('amneziaSettings'),
      resource_limits: ref('resourceLimits'),
      bind_interface: str('Network interface to bind to.'),
      peer_client_chain: ref('clientChain', 'Proxy chain used to reach peers.'),
    },
  }],
  ['xhttp', ['splithttp'], 'XHTTP (SplitHTTP) server.', {
    closed: true,
    required: ['protocol'],
    properties: {
      path: str('Request path prefix.'),
      host: { type: ['string', 'null'], description: 'Host header to require.' },
      matching_headers: { type: 'object', additionalProperties: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] }, description: 'Headers the request must carry.' },
      mode: ref('xhttpMode'),
      http_version: ref('xhttpVersion'),
      x_padding_bytes: ref('xhttpRange', 'Response padding length, bytes or a range.'),
      sc_max_each_post_bytes: ref('xhttpRange', 'Maximum size of one upload POST.'),
      sc_max_buffered_posts: int('Maximum buffered out-of-order POSTs.'),
      sc_stream_up_server_secs: ref('xhttpRange', 'Seconds between server keepalives on stream-up.'),
      server_max_header_bytes: int('Maximum request header size in bytes.'),
      no_sse_header: bool('Do not send the text/event-stream content type.', false),
      limits: ref('xhttpLimits'),
      protocol: ref('serverProtocol', 'Protocol carried inside XHTTP.'),
    },
  }],
  ['http', [], 'HTTP proxy server.', {
    properties: { username: str('Username for proxy authentication.'), password: str('Password for proxy authentication.') },
  }],
  ['socks', ['socks5'], 'SOCKS5 server.', {
    properties: { username: str('Username for SOCKS authentication.'), password: str('Password for SOCKS authentication.'), ...udp },
  }],
  ['shadowsocks', ['ss'], 'Shadowsocks server.', {
    closed: true,
    required: ['cipher', 'password'],
    properties: { cipher: ref('shadowsocksCipher'), password: str('Password, or base64 keys for 2022 ciphers.'), ...udp },
  }],
  ['snell', [], 'Snell server.', {
    required: ['cipher', 'password'],
    properties: { cipher: ref('shadowsocksCipher'), password: str('Snell password.'), ...udp },
  }],
  ['vless', [], 'VLESS server.', {
    required: ['user_id'],
    properties: {
      user_id: str('Client UUID.'),
      decryption: str('VLESS encryption server setting (from shoes generate-vless-encryption), or "none".'),
      vision: bool('Enable native VLESS Vision.', false),
      encryption_limits: {
        type: ['object', 'null'],
        description: 'Limits for VLESS encryption sessions and replay tracking.',
        additionalProperties: false,
        properties: {
          max_sessions: int('Maximum resumable sessions.'),
          max_replays: int('Maximum tracked replay tickets.'),
          max_replays_per_session: int('Maximum tracked replay tickets per session.'),
        },
      },
      ...udp,
      fallback: ref('netLocation', 'Where to proxy failed authentication attempts, host:port.'),
    },
  }],
  ['trojan', [], 'Trojan server.', {
    required: ['password'],
    properties: { password: str('Trojan password.'), shadowsocks: ref('shadowsocksConfig') },
  }],
  ['tls', [], 'TLS, REALITY and ShadowTLS server, routed by SNI.', {
    properties: {
      ...aliased('tls_targets', map(ref('tlsServerTarget'), 'TLS targets keyed by SNI hostname.'), 'sni_targets', 'targets'),
      ...aliased('default_tls_target', { ...ref('tlsServerTarget'), description: 'Target for connections whose SNI matches nothing.' }, 'default_target'),
      shadowtls_targets: map(ref('shadowTlsServerTarget'), 'ShadowTLS v3 targets keyed by SNI hostname.'),
      reality_targets: map(ref('realityServerTarget'), 'REALITY targets keyed by SNI hostname.'),
      tls_buffer_size: { type: ['integer', 'null'], minimum: 0, description: 'TLS record buffer size in bytes.' },
    },
  }],
  ['vmess', [], 'VMess server (AEAD only).', {
    closed: true,
    required: ['cipher', 'user_id'],
    properties: {
      cipher: ref('vmessCipher'),
      user_id: str('Client UUID.'),
      ...udp,
      force_aead: { const: true, description: 'Deprecated; AEAD is always on. Remove it.' },
    },
  }],
  ['anytls', [], 'AnyTLS server (use inside TLS).', {
    anyOf: [{ required: ['users'] }, { required: ['user'] }],
    properties: {
      ...aliased('users', users(ref('anytlsUser'), 'Accepted users.'), 'user'),
      ...aliased('padding_scheme', { type: ['array', 'null'], items: { type: 'string' }, description: 'Padding scheme lines.' }, 'padding'),
      ...udp,
      fallback: ref('netLocation', 'Where to proxy failed authentication attempts, host:port.'),
    },
  }],
  ['websocket', ['ws'], 'WebSocket server.', {
    anyOf: [{ required: ['targets'] }, { required: ['target'] }],
    properties: aliased('targets', users(ref('websocketServerTarget'), 'WebSocket targets.'), 'target'),
  }],
  ['portforward', ['forward'], 'Port forwarding to fixed destinations.', {
    anyOf: [{ required: ['targets'] }, { required: ['target'] }],
    properties: aliased('targets', users(ref('netLocation'), 'Destinations, host:port; several are used round-robin.'), 'target'),
  }],
  ['hysteria2', [], 'Hysteria2 server (transport quic).', {
    required: ['password'],
    properties: { password: str('Hysteria2 password.'), ...udp },
  }],
  ['tuicv5', ['tuic'], 'TUIC v5 server (transport quic).', {
    required: ['uuid', 'password'],
    properties: {
      uuid: str('Client UUID.'),
      password: str('Client password.'),
      zero_rtt_handshake: bool('Enable 0-RTT (replayable) handshakes.', false),
    },
  }],
  ['mixed', ['http+socks', 'socks+http'], 'HTTP and SOCKS5 on one port.', {
    properties: { username: str('Username for proxy authentication.'), password: str('Password for proxy authentication.'), ...udp },
  }],
  ['naiveproxy', ['naive'], 'NaiveProxy server (use inside TLS).', {
    anyOf: [{ required: ['users'] }, { required: ['user'] }],
    properties: {
      ...aliased('users', users(ref('naiveUser'), 'Accepted users.'), 'user'),
      padding: bool('Enable the padding protocol.', true),
      fallback: str('Absolute directory to serve files from for probes.', { pattern: '^/' }),
      udp_enabled: bool('Enable UDP-over-TCP.', true),
    },
  }],
  ['sudoku_mask', [], 'Sudoku mask: a byte-level disguise around another protocol (outermost layer, TCP only).', sudokuMask('serverProtocol')],
]
defs.anytlsUser = {
  type: 'object',
  description: 'An AnyTLS user.',
  additionalProperties: false,
  required: ['password'],
  properties: { name: str('Label for this user.'), password: str('User password.') },
}
defs.naiveUser = {
  type: 'object',
  description: 'A NaiveProxy user.',
  additionalProperties: false,
  required: ['username', 'password'],
  properties: { name: str('Label for this user.'), username: str('Username.'), password: str('Password.') },
}

// ---- client protocols ---------------------------------------------------

const clientProtocols = [
  ['direct', [], 'Connect directly.', { properties: {} }],
  ['wireguard', [], 'WireGuard client (hop 0 only).', {
    closed: true,
    required: ['private_key', 'public_key', 'addresses'],
    properties: {
      private_key: str('Interface private key, base64.'),
      public_key: str('Server public key, base64.'),
      pre_shared_key: str('Pre-shared key, base64.'),
      addresses: strArray('Interface addresses in CIDR notation.'),
      allowed_ips: strArray('Networks routed through the tunnel.'),
      persistent_keepalive: int('Keepalive interval in seconds; 0 disables it.', { maximum: 65535 }),
      mtu: int('Interface MTU. 1408 by default, less what amnezia or phobos adds to a packet.', { maximum: 65535 }),
      amnezia: ref('amneziaSettings'),
      phobos: ref('phobosSettings'),
      resource_limits: ref('resourceLimits'),
      peer_client_chain: ref('clientChain', 'Proxy chain used to reach the server.'),
    },
  }],
  ['http', [], 'HTTP CONNECT proxy client.', {
    properties: {
      username: str('Username for proxy authentication.'),
      password: str('Password for proxy authentication.'),
      resolve_hostname: bool('Resolve hostnames locally before connecting.', false),
      http_version: { enum: ['h1', 'h2'], description: 'HTTP version for CONNECT.', default: 'h1' },
    },
  }],
  ['socks', ['socks5'], 'SOCKS5 client.', {
    properties: { username: str('Username for SOCKS authentication.'), password: str('Password for SOCKS authentication.') },
  }],
  ['shadowsocks', ['ss'], 'Shadowsocks client.', {
    closed: true,
    required: ['cipher', 'password'],
    properties: { cipher: ref('shadowsocksCipher'), password: str('Password, or base64 keys for 2022 ciphers.'), ...udp },
  }],
  ['snell', [], 'Snell client.', {
    closed: true,
    required: ['cipher', 'password'],
    properties: { cipher: ref('shadowsocksCipher'), password: str('Snell password.'), ...udp },
  }],
  ['vless', [], 'VLESS client.', {
    required: ['user_id'],
    properties: {
      user_id: str('User UUID.'),
      encryption: str('VLESS encryption client setting (from shoes generate-vless-encryption), or "none".'),
      vision: bool('Enable native VLESS Vision.', false),
      ...udp,
      h2mux: ref('h2mux'),
    },
  }],
  ['trojan', [], 'Trojan client.', {
    required: ['password'],
    properties: { password: str('Trojan password.'), shadowsocks: ref('shadowsocksConfig'), h2mux: ref('h2mux') },
  }],
  ['reality', [], 'REALITY client.', {
    required: ['public_key', 'protocol'],
    properties: {
      mldsa65_verify: str('ML-DSA-65 verification key (optional).'),
      public_key: str('Server X25519 public key, base64url.'),
      short_id: str('Short ID, hex.', { default: '0000000000000000' }),
      sni_hostname: str('SNI to send; must be a server reality_targets key.'),
      ...aliased('cipher_suites', ref('cipherSuites'), 'cipher_suite'),
      vision: bool('Enable XTLS-Vision. The inner protocol must be VLESS.', false),
      protocol: ref('clientProtocol', 'Protocol carried inside REALITY.'),
    },
  }],
  ['shadowtls', [], 'ShadowTLS v3 client.', {
    closed: true,
    required: ['password', 'protocol'],
    properties: {
      password: str('ShadowTLS password.'),
      sni_hostname: str('SNI to send.'),
      protocol: ref('clientProtocol', 'Protocol carried inside ShadowTLS.'),
    },
  }],
  ['tls', [], 'TLS client.', {
    closed: true,
    required: ['protocol'],
    properties: {
      key_exchange_groups: ref('keyExchangeGroups'),
      ...clientTlsVerify,
      tls_buffer_size: { type: ['integer', 'null'], minimum: 0, description: 'TLS record buffer size in bytes.' },
      shadowtls_password: str('Deprecated: use type shadowtls.'),
      vision: bool('Enable XTLS-Vision. The inner protocol must be VLESS.', false),
      protocol: ref('clientProtocol', 'Protocol carried inside TLS.'),
    },
  }],
  ['vmess', [], 'VMess client (AEAD only).', {
    closed: true,
    required: ['cipher', 'user_id'],
    properties: {
      cipher: ref('vmessCipher'),
      user_id: str('User UUID.'),
      ...aliased('aead', { const: true, description: 'Deprecated; AEAD is always on. Remove it.' }, 'force_aead'),
      ...udp,
      h2mux: ref('h2mux'),
    },
  }],
  ['websocket', ['ws'], 'WebSocket client.', {
    required: ['protocol'],
    properties: {
      matching_path: { type: ['string', 'null'], description: 'Request path.' },
      matching_headers: { type: ['object', 'null'], additionalProperties: { type: 'string' }, description: 'Request headers to send.' },
      ...earlyData('Send'),
      ping_type: ref('wsPingType'),
      protocol: ref('clientProtocol', 'Protocol carried inside WebSocket.'),
    },
  }],
  ['xhttp', ['splithttp'], 'XHTTP (SplitHTTP) client.', {
    closed: true,
    required: ['protocol'],
    properties: {
      path: str('Request path prefix.'),
      host: { type: ['string', 'null'], description: 'Host header to send.' },
      mode: ref('xhttpMode'),
      http_version: ref('xhttpVersion'),
      x_padding_bytes: ref('xhttpRange', 'Request padding length, bytes or a range.'),
      sc_max_each_post_bytes: ref('xhttpRange', 'Maximum size of one upload POST.'),
      sc_min_posts_interval_ms: ref('xhttpRange', 'Minimum milliseconds between upload POSTs.'),
      no_grpc_header: bool('Do not send the gRPC content type.', false),
      download_idle_timeout_secs: int('Seconds before an idle download stream closes.'),
      packet_pipeline_depth: int('Upload requests in flight for packet-up.'),
      headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Extra request headers.' },
      limits: ref('xhttpLimits'),
      pool: {
        type: 'object',
        description: 'HTTP connection pool.',
        additionalProperties: false,
        properties: {
          max_connections: int('Maximum pooled connections.'),
          max_h1_connections: int('Maximum pooled HTTP/1.1 connections.'),
          idle_timeout_secs: int('Seconds before an idle connection closes.'),
          h2_receive_admission: bool('Admit HTTP/2 downloads against the receive window before opening streams.', false),
        },
      },
      protocol: ref('clientProtocol', 'Protocol carried inside XHTTP.'),
    },
  }],
  ['portforward', ['noop'], 'No protocol: pass the stream through as is.', { properties: {} }],
  ['anytls', [], 'AnyTLS client (use inside TLS).', {
    required: ['password'],
    properties: {
      password: str('User password.'),
      ...udp,
      padding_scheme: { type: ['array', 'null'], items: { type: 'string' }, description: 'Padding scheme lines.' },
      // Session reuse (types/client.rs:575-584): on unless disable_reuse.
      idle_session_check_interval_secs: int('Seconds between checks for idle sessions; 5 or less uses 30.', { default: 30 }),
      idle_session_timeout_secs: int('Seconds an idle session is kept for reuse; 5 or less uses 30.', { default: 30 }),
      min_idle_session: int('Idle sessions always kept, however old.', { default: 0 }),
      disable_reuse: bool('Open a new session for every connection.', false),
    },
  }],
  ['naiveproxy', ['naive'], 'NaiveProxy client (use inside TLS).', {
    required: ['username', 'password'],
    properties: {
      username: str('Username.'),
      password: str('Password.'),
      padding: bool('Enable the padding protocol.', true),
    },
  }],
  // Native QUIC clients (src/config/types/quic_client.rs:15-170, deny_unknown_fields); transport
  // defaults to quic (types/client.rs:351-359), and only at hop 0 (quic_client/mod.rs:28-42).
  ['hysteria2', ['hy2'], 'Hysteria2 client (native QUIC, hop 0 only).', {
    closed: true,
    required: ['password'],
    properties: {
      password: str('Hysteria2 password.'),
      obfs: ref('hysteria2Obfs'),
      hopping: ref('hysteria2Hopping'),
      ...udp,
    },
  }],
  ['tuic', ['tuicv5'], 'TUIC v5 client (native QUIC, hop 0 only).', {
    closed: true,
    required: ['uuid', 'password'],
    properties: {
      uuid: str('User UUID, hexadecimal.'),
      password: str('User password.'),
      udp_relay_mode: { enum: ['native', 'quic'], description: 'How UDP is relayed: native (datagrams, default) or quic (streams).', default: 'native' },
      heartbeat_interval_secs: int('Seconds between heartbeats, 1-30.', { minimum: 1, maximum: 30, default: 10 }),
      ...udp,
    },
  }],
  ['sudoku_mask', [], 'Sudoku mask: a byte-level disguise around another protocol (outermost layer, TCP only).', sudokuMask('clientProtocol')],
]
defs.hysteria2Obfs = {
  type: 'object',
  description: 'Salamander obfuscation; the server must use the same password.',
  additionalProperties: false,
  required: ['type', 'password'],
  properties: {
    type: { const: 'salamander', description: 'The obfuscation type: salamander.' },
    password: str('Salamander password, at least 4 bytes.', { minLength: 4 }),
  },
}
defs.hysteria2Hopping = {
  type: 'object',
  description: 'Port hopping: move between the listed server ports on a timer.',
  additionalProperties: false,
  required: ['ports'],
  properties: {
    ports: str('Server ports: a comma-separated list of ports and start-end ranges.', { examples: ['20000-50000', '443,8443,20000-20100'] }),
    interval_secs: int('Seconds between hops, at least 5. Use this or min/max_interval_secs.', { minimum: 5, default: 30 }),
    min_interval_secs: int('Shortest random hop interval in seconds, at least 5 (with max_interval_secs).', { minimum: 5 }),
    max_interval_secs: int('Longest random hop interval in seconds (with min_interval_secs).', { minimum: 5 }),
  },
}

// A protocol object tagged by `type`. Each type adds its fields through
// if/then so editors can offer the right keys once `type` is set.
const protocolSchema = (protocols, kind) => {
  const names = protocols.flatMap(([name, aliases]) => [name, ...aliases])
  const lines = protocols.map(([name, aliases, d]) => `${[name, ...aliases].join(' / ')}: ${d}`)
  return {
    type: 'object',
    description: `${kind} protocol, chosen by type.`,
    required: ['type'],
    properties: {
      type: { enum: names, description: `Protocol type.\n${lines.join('\n')}` },
    },
    allOf: protocols.map(([name, aliases, description, spec]) => {
      const then = { description, properties: { type: { description }, ...spec.properties } }
      if (spec.required) then.required = spec.required
      if (spec.anyOf) then.anyOf = spec.anyOf
      if (spec.closed) then.additionalProperties = false
      return { if: { properties: { type: { enum: [name, ...aliases] } }, required: ['type'] }, then }
    }),
  }
}
defs.serverProtocol = protocolSchema(serverProtocols, 'Server')
defs.clientProtocol = protocolSchema(clientProtocols, 'Client')

defs.client = {
  type: 'object',
  description: 'An outbound client: where to connect and which protocol to speak.',
  additionalProperties: false,
  required: ['protocol'],
  properties: {
    name: str('Label for this client in the dashboard and controller.'),
    bind_interface: { type: ['string', 'null'], description: 'Network interface to bind outbound sockets to (Linux, Android).' },
    address: ref('netLocation', 'Server to connect to, host:port. Not needed for direct.'),
    protocol: ref('clientProtocol'),
    transport: ref('transport', 'Transport: tcp (default), quic (the default for hysteria2 and tuic), or udp (the default for WireGuard).'),
    tcp_settings: ref('tcpSettings'),
    quic_settings: ref('clientQuicSettings'),
  },
}

// ---- top-level entries --------------------------------------------------

// shoes picks the entry kind from the first key present, in this order
// (src/config/types/groups.rs:691-820, Config::deserialize). A null kind is a key shoes
// rejects outright: `rule_cache_dir` at the top level (:707-711) and `rule_set` (:759-762).
const order = [
  [null, ['rule_cache_dir']],
  ['global_settings', ['global_settings', 'global_limits']],
  ['clash_api', ['clash_api_address', 'clash_api_path']],
  ['cache_file', ['cache_file_path']],
  [null, ['rule_set']],
  ['certificate_source', ['certificate_source']],
  ['pem', ['pem']],
  ['client_group', ['client_group']],
  ['rule_source_group', ['rule_source_group']],
  ['rule_group', ['rule_group']],
  ['dns_group', ['dns_group']],
  ['tun', ['device_name', 'device_fd']],
  ['server', ['address', 'addresses', 'path', 'protocol']],
]
const earlier = (kind) => {
  const keys = []
  for (const [k, ks] of order) {
    if (k === kind) break
    keys.push(...ks)
  }
  return keys
}
const discriminated = (kind, body) => {
  const keys = order.find(([k]) => k === kind)[1]
  const prior = earlier(kind)
  const allOf = [requireOneOf(...keys)]
  if (prior.length) allOf.push(not(...prior))
  return { ...body, allOf: [...allOf, ...(body.allOf ?? [])] }
}

defs.clashApiEntry = discriminated('clash_api', {
  type: 'object',
  title: 'clash_api',
  description: 'Clash-compatible controller API listener (used by the panel).',
  additionalProperties: false,
  required: ['secret'],
  oneOf: [{ required: ['clash_api_address'] }, { required: ['clash_api_path'] }],
  properties: {
    clash_api_address: { description: 'Listen address(es) for the controller, ip:port.', anyOf: [ref('bindAddress'), { type: 'array', items: ref('bindAddress'), minItems: 1 }] },
    clash_api_path: str('Absolute Unix socket path for the controller.', { pattern: '^/' }),
    secret: str('Bearer secret clients must send. Must not be empty.', { minLength: 1 }),
    cors_origins: strArray('Allowed browser origins: "*" or exact http(s) origins.'),
    allow_private_network: bool('Answer Private Network Access preflights.', false),
    connection_notes: bool('Record per-connection notes for the dashboard.', false),
  },
})
defs.cacheFileEntry = discriminated('cache_file', {
  type: 'object',
  title: 'cache_file',
  description: 'Where the controller persists selections. At most one per config.',
  additionalProperties: false,
  required: ['cache_file_path'],
  properties: { cache_file_path: str('Cache file path. The .lock suffix is reserved.', { minLength: 1 }) },
})
// GlobalSettings (src/config/types/global.rs:3-80): the limits (GlobalLimits,
// deny_unknown_fields) and three keys of its own, in one flat map. Any other key fails as an
// unknown limit. The ranges are GlobalLimits::validate's (:82-153).
defs.globalSettings = {
  type: 'object',
  description: 'Process-wide settings: admission caps (omit for unlimited), QUIC buffer sizes, the rule cache, the default DNS and NTP.',
  additionalProperties: false,
  properties: {
    max_connections: int('Maximum concurrent connections.', { minimum: 1 }),
    max_connections_per_ip: int('Maximum concurrent connections per client IP.', { minimum: 1 }),
    max_streams: int('Maximum concurrent multiplexed streams.', { minimum: 1 }),
    max_streams_per_connection: int('Maximum streams per connection, up to 65535.', { minimum: 1, maximum: 65535 }),
    max_udp_destinations: int('Maximum UDP destinations.', { minimum: 1 }),
    quic_memory_bytes: int('QUIC memory budget in bytes.', { minimum: 1 }),
    quic_receive_window: int('QUIC connection receive window, 64 KiB to 64 MiB.', { minimum: 65536, maximum: 67108864, default: 2097152 }),
    quic_send_window: int('QUIC send window, 64 KiB to 64 MiB.', { minimum: 65536, maximum: 67108864, default: 2097152 }),
    quic_stream_window: int('QUIC stream receive window, 16 KiB to 64 MiB.', { minimum: 16384, maximum: 67108864, default: 262144 }),
    quic_dns_memory_bytes: int('Admission estimate for DNS-over-H3 memory, 1 MiB to 1 GiB.', { minimum: 1048576, maximum: 1073741824, default: 16777216 }),
    quic_socket_buffer: int('UDP socket buffer for QUIC listeners, outbound QUIC and DoH3, 64 KiB to 16 MiB.', { minimum: 65536, maximum: 16777216, default: 8388608 }),
    wireguard_socket_buffer: int('Receive buffer of each direct WireGuard UDP socket, 64 KiB to 16 MiB; the send buffer is this or 128 KiB, whichever is less.', { minimum: 65536, maximum: 16777216, default: 4194304 }),
    reload_grace_secs: int('Seconds old connections may live after a reload, up to 86400.', { maximum: 86400, default: 300 }),
    // rule_set/mod.rs:543-585; changing it requires a restart (src/process.rs:64-70).
    rule_cache_dir: str('Directory for downloaded remote rule sources, so they survive restarts. Absolute after anchoring to the config directory, not world-writable. Changing it requires a restart.'),
    // Listeners, TUNs and WireGuard inbounds without dns inherit it (src/config/validate.rs:314-321).
    default_dns: ref('dnsConfig', 'DNS for every listener, TUN and WireGuard inbound whose dns is absent or null. An explicit dns replaces it whole.'),
    ntp: ref('ntpConfig'),
  },
}
// NtpConfig (src/config/types/ntp.rs:8-44, deny_unknown_fields).
defs.ntpConfig = {
  type: 'object',
  description: 'An NTP server whose clock shoes measures for time-sensitive protocols. shoes never sets the system clock.',
  additionalProperties: false,
  required: ['server'],
  properties: {
    server: ref('netLocation', 'NTP server, host:port (a unicast address).'),
    interval_secs: int('Seconds between queries, 60 to 86400.', { minimum: 60, maximum: 86400, default: 1800 }),
    timeout_secs: int('Query timeout in seconds, 1 to 30.', { minimum: 1, maximum: 30, default: 5 }),
  },
}
defs.globalSettingsEntry = discriminated('global_settings', {
  type: 'object',
  title: 'global_settings',
  description: 'Process-wide settings. At most one across all config files, counting global_limits.',
  additionalProperties: false,
  // serde reads both spellings into one field, so both at once is a duplicate (groups.rs:713-718).
  not: { required: ['global_settings', 'global_limits'] },
  properties: {
    ...aliased('global_settings', ref('globalSettings'), 'global_limits'),
  },
})
defs.certificateSourceEntry = discriminated('certificate_source', {
  type: 'object',
  title: 'certificate_source',
  description: 'A named certificate source: files on disk or ACME.',
  required: ['certificate_source', 'type'],
  properties: {
    certificate_source: str('Source name, 1-128 characters from A-Z a-z 0-9 - _ .', { pattern: '^[A-Za-z0-9._-]{1,128}$' }),
    type: { enum: ['files', 'acme'], description: 'files: a certificate and key on disk (hot-reloaded). acme: issued and renewed automatically.' },
  },
  oneOf: [
    {
      properties: {
        certificate_source: true,
        type: { const: 'files' },
        cert: str('Certificate chain file path.'),
        key: str('Private key file path.'),
      },
      required: ['cert', 'key'],
      additionalProperties: false,
    },
    {
      properties: {
        certificate_source: true,
        type: { const: 'acme' },
        domains: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100, uniqueItems: true, description: 'Lowercase DNS names to certify; no wildcards or IPs.' },
        directory_url: str('ACME directory URL.', { examples: ['https://acme-v02.api.letsencrypt.org/directory', 'https://acme-staging-v02.api.letsencrypt.org/directory'] }),
        state_dir: str('Directory for the account and certificates; distinct per source.', { minLength: 1 }),
        terms_of_service: { type: ['string', 'null'], description: 'Exact terms-of-service URL you accept.' },
        contacts: strArray('Contact URLs, mailto: only.'),
        challenge: {
          type: 'object',
          description: 'ACME challenge type.',
          required: ['type'],
          oneOf: [
            {
              additionalProperties: false,
              required: ['listen'],
              properties: {
                type: { const: 'http01', description: 'HTTP-01 on the listen addresses.' },
                listen: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 16, description: 'Socket addresses for the HTTP-01 responder, ip:port.' },
              },
            },
            {
              additionalProperties: false,
              properties: { type: { const: 'tls_alpn01', description: 'TLS-ALPN-01 on a TLS listener covering every domain.' } },
            },
          ],
          properties: { type: { enum: ['http01', 'tls_alpn01'], description: 'http01 or tls_alpn01.' } },
        },
        ca_cert: { type: ['string', 'null'], description: 'CA certificate file to trust for the ACME server.' },
      },
      required: ['domains', 'directory_url', 'state_dir', 'challenge'],
      additionalProperties: false,
    },
  ],
})
defs.pemEntry = discriminated('pem', {
  type: 'object',
  title: 'pem',
  description: 'Named PEM data that cert, key and CA fields can refer to.',
  additionalProperties: false,
  required: ['pem'],
  oneOf: [{ required: ['path'] }, { required: ['data'] }],
  properties: {
    pem: str('PEM name, unique across the config.'),
    path: str('PEM file path, relative to the working directory.'),
    data: str('Inline PEM text.'),
  },
})
// RawClientGroup (src/config/types/groups.rs:137-161, deny_unknown_fields) and its TryFrom
// (:175-235): members in client_chains (or the deprecated client_proxies), not both.
const chainMembers = ['client_chains', 'client_chain']
const proxyMembers = ['client_proxies', 'client_proxy']
defs.clientGroupEntry = discriminated('client_group', {
  type: 'object',
  title: 'client_group',
  description: 'A named group of clients that rules and chains refer to.',
  additionalProperties: false,
  required: ['client_group'],
  anyOf: [...chainMembers, ...proxyMembers].map((k) => ({ required: [k] })),
  not: { anyOf: chainMembers.flatMap((c) => proxyMembers.map((p) => ({ required: [c, p] }))) },
  properties: {
    client_group: str('Group name, unique across the config. "direct" is built in.'),
    type: { enum: ['round-robin', 'selector', 'url-test'], description: 'round-robin (default; each member gets a turn, a nested group keeps its own policy), selector (picked in the dashboard) or url-test (lowest latency).', default: 'round-robin' },
    default: str('Member selected by default (selector only).'),
    ...aliased('client_chains', {
      description: 'Members, each its own alternative: [{chain: [a]}, {chain: [b]}]. A bare list [a, b] is one member, a chain a → b.',
      anyOf: [ref('clientGroupMember'), { type: 'array', items: ref('clientGroupMember'), minItems: 1 }],
    }, 'client_chain'),
    ...aliased('client_proxies', {
      description: 'Deprecated: use client_chains. Members, each its own alternative: clients or client_group names.',
      anyOf: [ref('clientSelection'), { type: 'array', items: ref('clientSelection'), minItems: 1 }],
    }, 'client_proxy'),
    url: str('Probe URL, http(s) (url-test only).'),
    interval: int('Seconds between probes, 1-86400 (url-test only).', { minimum: 1, maximum: 86400, default: 300 }),
    timeout: int('Probe timeout in ms, 1-60000 and at most interval (url-test only).', { minimum: 1, maximum: 60000, default: 5000 }),
    tolerance: int('Latency difference in ms before switching (url-test only).', { maximum: 65535, default: 50 }),
    lazy: bool('Probe only while the group is in use (url-test only).', true),
  },
})
// RuleSourceGroup (src/config/types/groups.rs:506-548, deny_unknown_fields): rule-set sources,
// referred to as {rule_source_group: name} in conditions. It shares its namespace with rule_group
// (src/rule_set/mod.rs:607-626).
defs.ruleSourceGroupEntry = discriminated('rule_source_group', {
  type: 'object',
  title: 'rule_source_group',
  description: 'A named set of rule-set sources that conditions refer to as {rule_source_group: name}.',
  additionalProperties: false,
  required: ['rule_source_group'],
  anyOf: [{ required: ['rules'] }, { required: ['rule'] }],
  properties: {
    rule_source_group: str('Group name, unique across rule_group and rule_source_group entries.'),
    ...aliased('rules', {
      description: 'Rule-set sources (paths, {path} or {url} objects) or expressions over them. Matches when any item matches.',
      anyOf: [ref('ruleSourceItem'), { type: 'array', items: ref('ruleSourceItem'), minItems: 1 }],
    }, 'rule'),
  },
})
// RuleConfigGroup (src/config/types/groups.rs:458-504): policy rules only; a bare string item
// is refused (:490-493).
defs.ruleGroupEntry = discriminated('rule_group', {
  type: 'object',
  title: 'rule_group',
  description: 'A named list of rules that servers refer to.',
  additionalProperties: false,
  required: ['rule_group'],
  anyOf: [{ required: ['rules'] }, { required: ['rule'] }],
  properties: {
    rule_group: str('Group name, unique across rule_group and rule_source_group entries (allow-all-direct and block-all are built in).'),
    ...aliased('rules', {
      description: 'Rules, in order. Rule-set files go in a rule_source_group.',
      anyOf: [ref('rule'), { type: 'array', items: ref('rule'), minItems: 1 }],
    }, 'rule'),
  },
})
defs.dnsGroupEntry = discriminated('dns_group', {
  type: 'object',
  title: 'dns_group',
  description: 'A named set of DNS servers.',
  additionalProperties: false,
  required: ['dns_group'],
  anyOf: [{ required: ['dns_servers'] }, { required: ['dns_server'] }],
  properties: {
    dns_group: str('Group name, unique across the config.'),
    hosts: ref('dnsHosts'),
    fake_ip: ref('fakeIp'),
    ...aliased('dns_servers', ref('dnsServers', 'DNS servers, tried in order.'), 'dns_server'),
  },
})
defs.tunEntry = discriminated('tun', {
  type: 'object',
  title: 'tun',
  description: 'A TUN device listener (VPN mode).',
  additionalProperties: false,
  properties: {
    // Managed mode (types/tun.rs:29-49, :186-208, desktop/linux/spec.rs): shoes sets up routes,
    // DNS and nftables itself. Needs root or CAP_NET_ADMIN and nft (Linux).
    auto_route: bool('Managed mode: route the system\'s traffic into this TUN (Linux, needs CAP_NET_ADMIN and nft). One per process; changing it requires a restart.', false),
    auto_redirect: bool('Managed mode: redirect TCP with nftables instead of routing it through the TUN (needs auto_route).', false),
    auto_dns: bool('Managed mode: point the host resolver at the TUN (systemd-resolved). Defaults to true with auto_route.'),
    addresses: strArray('Managed mode: interface CIDRs, IPv4 and IPv6 (instead of address and netmask).'),
    route_address: strArray('Managed mode: networks to route into the TUN. Defaults to everything.'),
    route_exclude_address: strArray('Managed mode: networks kept out of the TUN.'),
    bootstrap_dns: strArray('Managed mode: 1-8 literal DNS socket addresses (ip:port) shoes itself uses. Required with auto_route.'),
    linux: {
      type: 'object',
      description: 'Managed mode on Linux: the routing table, rule priority and packet marks shoes uses.',
      additionalProperties: false,
      properties: {
        table: int('Routing table number.', { default: 12000 }),
        rule_priority: int('Priority of the policy routing rules.', { default: 12000 }),
        capture_mark: int('Packet mark for captured traffic.', { default: 536870912 }),
        bypass_mark: int('Packet mark for shoes\' own traffic.', { default: 1073741824 }),
        mark_mask: int('Mask covering both marks.', { default: 1610612736 }),
      },
    },
    dns_hijack: bool('Answer DNS queries captured by the TUN. Defaults to true with auto_route; otherwise it follows the fake-IP policy.'),
    name: str('Label for this listener in the dashboard.'),
    sniff: bool('Sniff TLS SNI and HTTP Host to recover hostnames.', false),
    segmentation_offload: { type: ['boolean', 'null'], description: 'TCP segmentation offload; automatic for owned Linux devices.' },
    resource_limits: ref('resourceLimits'),
    packet_information: { type: ['boolean', 'null'], description: 'The fd carries a 4-byte packet information header (iOS sockets).' },
    device_name: str('TUN device name, such as tun0 (Linux).'),
    device_fd: { type: 'integer', description: 'File descriptor of an existing TUN device (iOS, Android).' },
    address: str('Device IP address.'),
    netmask: str('Device netmask.'),
    destination: str('Device destination or gateway address (Linux).'),
    mtu: int('Device MTU.', { maximum: 65535, default: 1500 }),
    tcp_enabled: bool('Handle TCP.', true),
    udp_enabled: bool('Handle UDP.', true),
    icmp_enabled: bool('Handle ICMP echo (needs TCP).', true),
    ...aliased('rules', ref('rules'), 'rule'),
    dns: ref('dnsConfig'),
  },
})
defs.serverEntry = discriminated('server', {
  type: 'object',
  title: 'server',
  description: 'An inbound listener: where to listen, which protocol to accept and how to route it.',
  additionalProperties: false,
  required: ['protocol'],
  properties: {
    name: str('Label for this listener in the dashboard and controller.'),
    address: { description: 'Listen address(es): ip:port, a port range, or a list.', anyOf: [ref('bindAddress'), { type: 'array', items: ref('bindAddress'), minItems: 1 }] },
    addresses: { description: 'Alias of `address`. Listen address(es).', anyOf: [ref('bindAddress'), { type: 'array', items: ref('bindAddress'), minItems: 1 }] },
    path: str('Unix socket path to listen on (transport tcp only).'),
    path_permissions: ref('pathPermissions'),
    protocol: ref('serverProtocol'),
    transport: ref('transport'),
    tcp_settings: ref('tcpSettings'),
    quic_settings: ref('serverQuicSettings'),
    ...aliased('rules', ref('rules'), 'rule'),
    dns: ref('dnsConfig'),
    sniff: bool('Sniff TLS SNI and HTTP Host to recover hostnames.', false),
  },
  allOf: [
    {
      // Only WireGuard may omit the listen address.
      if: { properties: { protocol: { properties: { type: { const: 'wireguard' } }, required: ['type'] } }, required: ['protocol'] },
      else: requireOneOf('address', 'addresses', 'path'),
    },
  ],
})

defs.entry = {
  description: 'One config entry. shoes picks the kind from the keys present, in this order: global_settings/global_limits, clash_api_address/clash_api_path, cache_file_path, certificate_source, pem, client_group, rule_source_group, rule_group, dns_group, device_name/device_fd (TUN), then address/addresses/path/protocol (server).',
  oneOf: [
    ref('globalSettingsEntry'),
    ref('clashApiEntry'),
    ref('cacheFileEntry'),
    ref('certificateSourceEntry'),
    ref('pemEntry'),
    ref('clientGroupEntry'),
    ref('ruleSourceGroupEntry'),
    ref('ruleGroupEntry'),
    ref('dnsGroupEntry'),
    ref('tunEntry'),
    ref('serverEntry'),
  ],
}

// ---- Option<_> fields accept null ----------------------------------------
//
// serde reads `key: null` as None for every Option<_> field, so shoes accepts
// it. The fields below are the Option<_> fields of the structs in shoes
// v0.3.7 src/config/ (and certificates, rule_set), by the def that holds them.
// Fields whose Option has a custom deserializer that rejects null are left
// out on purpose: ClientConfig.transport (explicit_transport),
// RawClientGroup.client_chains and client_proxies (deserialize_present) and
// DnsServerSpec.native_cache_secs (deserialize_native_cache_secs). Also not
// optional: cache_file_path, a plain PathBuf in CacheFileConfig (the Option in
// ControlConfig is internal). Leaving a field out
// only costs a missed hint; listing one wrongly would flag a valid config.

// Wraps a property schema so it also accepts null, keeping its description.
const allowNull = (prop) => {
  if (prop.$ref || prop.oneOf || prop.allOf) {
    const { description: own, ...rest } = prop
    // Keep the hover text: a $ref's own, or else the target def's.
    const description = own ?? (prop.$ref ? defs[prop.$ref.replace('#/$defs/', '')]?.description : undefined)
    return { ...(description ? { description } : {}), anyOf: [{ type: 'null' }, rest] }
  }
  if (prop.anyOf) return prop.anyOf.some((a) => a.type === 'null') ? prop : { ...prop, anyOf: [{ type: 'null' }, ...prop.anyOf] }
  const out = { ...prop }
  if (out.type !== undefined) {
    const types = Array.isArray(out.type) ? out.type : [out.type]
    if (!types.includes('null')) out.type = [...types, 'null']
  }
  if (out.enum && !out.enum.includes(null)) out.enum = [...out.enum, null]
  return out
}

// Makes the listed keys (and their aliases) nullable in every `properties`
// object under `node`. `if` and `not` only test values, so they are skipped.
// Throws when a key isn't found, so a rename can't silently drop one.
const makeOptional = (label, node, keys) => {
  const found = new Set()
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (!n || typeof n !== 'object') return
    if (n.properties && typeof n.properties === 'object') {
      for (const [name, prop] of Object.entries(n.properties)) {
        if (!prop || typeof prop !== 'object') continue
        const canonical = keys.find((k) => k === name || prop.description?.startsWith(`Alias of \`${k}\`.`))
        if (canonical) {
          n.properties[name] = allowNull(prop)
          found.add(canonical)
        }
      }
    }
    for (const [key, child] of Object.entries(n)) {
      if (key === 'if' || key === 'not') continue
      if (key === 'properties') Object.values(child).forEach(walk)
      else walk(child)
    }
  }
  walk(node)
  const missing = keys.filter((k) => !found.has(k))
  if (missing.length) throw new Error(`makeOptional(${label}): no such properties: ${missing.join(', ')}`)
}

// The `then` branch of one protocol type inside a protocolSchema def.
const protocolBranch = (def, name) => {
  const branch = def.allOf.find((a) => a.if.properties.type.enum[0] === name)
  if (!branch) throw new Error(`no protocol branch ${name}`)
  return branch.then
}

const optionalFields = {
  // Shared shapes.
  resourceLimits: ['tcp_memory_bytes', 'max_tcp_connections', 'max_udp_sessions', 'max_udp_destinations', 'max_udp_destinations_per_session', 'max_udp_queued_bytes'],
  h2mux: ['max_connections', 'min_streams', 'max_streams'],
  xhttpLimits: ['max_sessions', 'max_pending_sessions', 'max_buffered_bytes', 'max_session_buffered_bytes', 'max_requests_per_session', 'max_requests', 'h2_connection_window_bytes'],
  dnsServerSpec: ['bootstrap_url', 'server_name'],
  dnsConfig: ['fake_ip'],
  ruleSource: ['url', 'download', 'update_interval', 'format', 'behavior', 'code'],
  // A flat source's keys are moved into a RuleSource (types/rules.rs:300-322), so its Option
  // fields take null there too.
  rule: ['action', 'override_address', 'url', 'download', 'update_interval', 'format', 'behavior', 'code'],
  clientGroupMember: ['name'],
  serverQuicSettings: ['certificate_source'],
  clientQuicSettings: ['key', 'cert'],
  tlsServerTarget: ['certificate_source'],
  realityServerTarget: ['mldsa65_seed', 'max_time_diff', 'min_client_version', 'max_client_version'],
  websocketServerTarget: ['matching_path', 'matching_headers', 'early_data_header_name'],
  hysteria2Hopping: ['interval_secs', 'min_interval_secs', 'max_interval_secs'],
  // GlobalLimits' Option fields, and the three keys GlobalSettings reads as Option (global.rs:22-33).
  globalSettings: ['max_connections', 'max_connections_per_ip', 'max_streams', 'max_streams_per_connection', 'max_udp_destinations', 'quic_memory_bytes', 'rule_cache_dir', 'default_dns', 'ntp'],
  wireguardPeer: ['pre_shared_key', 'endpoint'],
  amneziaSettings: Object.keys(defs.amneziaSettings.properties),
  phobosSettings: ['masking', 'max_dummy', 'obfuscate_bytes', 'media_pt', 'media_ssrc', 'media_clock'],
  client: ['name', 'tcp_settings', 'quic_settings'],
  // Top-level entries.
  clashApiEntry: ['clash_api_address', 'clash_api_path'],
  globalSettingsEntry: ['global_settings'],
  certificateSourceEntry: ['terms_of_service', 'ca_cert'],
  clientGroupEntry: ['default', 'url', 'interval', 'timeout', 'tolerance', 'lazy'],
  dnsGroupEntry: ['fake_ip'],
  tunEntry: ['auto_dns', 'linux', 'dns_hijack', 'name', 'segmentation_offload', 'packet_information', 'device_name', 'device_fd', 'address', 'netmask', 'destination', 'dns'],
  // Not `name`: the server's hand-written deserializer reads it as a String (types/server.rs:335-339),
  // so `name: null` fails.
  serverEntry: ['tcp_settings', 'quic_settings', 'dns'],
}
for (const [def, keys] of Object.entries(optionalFields)) makeOptional(def, defs[def], keys)

// Per protocol type, so a required field of one type (trojan's password) isn't
// loosened because another type (socks) has it optional.
const optionalProtocolFields = {
  serverProtocol: {
    wireguard: ['wireguard_name', 'mtu', 'amnezia', 'bind_interface', 'peer_client_chain'],
    http: ['username', 'password'],
    socks: ['username', 'password'],
    mixed: ['username', 'password'],
    vless: ['encryption_limits', 'fallback'],
    trojan: ['shadowsocks'],
    tls: ['default_tls_target', 'tls_buffer_size'],
    anytls: ['padding_scheme', 'fallback'],
    naiveproxy: ['fallback'],
    vmess: ['force_aead'],
    xhttp: ['host'],
  },
  clientProtocol: {
    wireguard: ['pre_shared_key', 'mtu', 'amnezia', 'phobos', 'peer_client_chain'],
    http: ['username', 'password'],
    socks: ['username', 'password'],
    vless: ['h2mux'],
    trojan: ['shadowsocks', 'h2mux'],
    reality: ['mldsa65_verify', 'sni_hostname'],
    shadowtls: ['sni_hostname'],
    tls: ['tls_buffer_size', 'key', 'cert', 'shadowtls_password'],
    vmess: ['aead', 'h2mux'],
    websocket: ['matching_path', 'matching_headers', 'early_data_header_name'],
    xhttp: ['host'],
    anytls: ['padding_scheme'],
    hysteria2: ['obfs', 'hopping'],
  },
}
for (const [def, byType] of Object.entries(optionalProtocolFields)) {
  for (const [type, keys] of Object.entries(byType)) makeOptional(`${def}.${type}`, protocolBranch(defs[def], type), keys)
}

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `https://github.com/AYastrebov/signalbox/schema/shoes-config.${SHOES_VERSION}.json`,
  title: 'shoes config',
  description: `A shoes config file: a list of entries (listeners, groups, DNS, certificates, controller). Written against shoes ${SHOES_VERSION}. Hints only; shoes check is authoritative.`,
  'x-shoes-version': SHOES_VERSION,
  type: 'array',
  items: { $ref: '#/$defs/entry' },
  $defs: defs,
}

/** The schema as the exact text written to disk. */
export const schemaText = JSON.stringify(schema, null, 2) + '\n'

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(process.argv[2] ? resolve(process.argv[2]) : defaultOut, schemaText)
}

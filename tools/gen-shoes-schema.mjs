// Generates schema/shoes-config.v0.3.6.json, the JSON Schema the panel's YAML
// editor uses for hints. The generator is the source of truth: edit it, never
// the JSON, and regenerate with
//
//   node tools/gen-shoes-schema.mjs [output-path]
//
// The default output is schema/shoes-config.v0.3.6.json in this repo. The
// schema follows the serde types in shoes' src/config/ at the tag below;
// schema/README.md has the procedure for a new shoes version.
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SHOES_VERSION = '0.3.6'
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const defaultOut = resolve(repoRoot, `schema/shoes-config.v${SHOES_VERSION}.json`)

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
  for (const a of aliases) props[a] = { ...schema, description: `Alias of \`${canonical}\`. ${schema.description}` }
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
defs.resourceLimits = {
  type: 'object',
  description: 'Userspace network stack limits (TUN and WireGuard).',
  additionalProperties: false,
  properties: {
    tcp_buffer_size: int('Per-connection TCP buffer size in bytes, 1024 to 16 MiB.', { default: 32768 }),
    tcp_memory_bytes: nullable(int('Total TCP buffer memory; caps connections at memory / 4 / tcp_buffer_size.')),
    max_tcp_connections: nullable(int('Maximum TCP connections. Omit for unlimited.', { minimum: 1 })),
    max_udp_sessions: nullable(int('Maximum UDP sessions. Omit for unlimited.', { minimum: 1 })),
    max_udp_destinations: nullable(int('Maximum UDP destinations in total. Omit for unlimited.', { minimum: 1 })),
    max_udp_destinations_per_session: nullable(int('Maximum UDP destinations per session. Omit for unlimited.', { minimum: 1 })),
    max_udp_queued_bytes: nullable(int('Shared outbound UDP payload allowance in bytes, at least 65535.')),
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
    h2_connection_window_bytes: int('HTTP/2 connection flow-control window in bytes.'),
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
        client_chain: ref('clientChains', 'Proxy chain used to reach this DNS server. UDP and H3 servers need a direct chain.'),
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
defs.dnsServers = {
  description: 'DNS servers: a dns_group name, a server, or a list of servers.',
  anyOf: [{ type: 'null' }, { $ref: '#/$defs/dnsServerSpec' }, { type: 'array', items: { $ref: '#/$defs/dnsServerSpec' } }],
}
defs.dnsConfig = {
  type: ['object', 'null'],
  description: 'DNS for this listener: servers (a dns_group name or inline servers) and fake_ip. Defaults to the system resolver.',
  additionalProperties: false,
  properties: {
    fake_ip: ref('fakeIp'),
    ...aliased('servers', ref('dnsServers', 'A dns_group name or inline DNS servers.'), 'server'),
  },
}

// ---- rules and masks ----------------------------------------------------

defs.ruleSource = {
  type: 'object',
  description: 'A local rule-set file.',
  additionalProperties: false,
  required: ['path'],
  properties: {
    path: str('Rule-set file path, relative to this config file.'),
    format: { enum: ['srs', 'singbox_json', 'mihomo_yaml', 'mihomo_text', 'mrs', 'geosite_dat', 'geoip_dat'], description: 'File format. Inferred from the extension when omitted.' },
    behavior: { enum: ['domain', 'ipcidr', 'classical'], description: 'Mihomo rule-set behavior.' },
    code: str('Geosite or GeoIP code to load from a .dat file.'),
    attributes: strArray('Geosite attributes to filter by.'),
  },
}
const leaf = (description) => ({ type: 'array', items: { type: 'string' }, description })
defs.maskPredicate = {
  type: 'object',
  description: 'A typed predicate with exactly one key.',
  minProperties: 1,
  maxProperties: 1,
  additionalProperties: false,
  properties: {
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
    rule_group: str('Match the sources of this rule_group.'),
    all: { type: 'array', items: { $ref: '#/$defs/masks' }, minItems: 1, description: 'Match when every child matches.' },
    any: { type: 'array', items: { $ref: '#/$defs/masks' }, minItems: 1, description: 'Match when any child matches.' },
    not: ref('masks', 'Match when the child does not match.'),
  },
}
defs.masks = {
  description: 'What a rule matches: a mask string (CIDR, ip:port or hostname), a list (any of them), a typed predicate, or a rule-set file {path}.',
  anyOf: [
    { type: 'string', examples: ['0.0.0.0/0', '::/0', 'example.com'] },
    { type: 'array', items: { $ref: '#/$defs/masks' }, minItems: 1 },
    { $ref: '#/$defs/ruleSource' },
    { $ref: '#/$defs/maskPredicate' },
  ],
}
defs.rule = {
  type: 'object',
  description: 'A routing rule: masks to match and what to do with matching traffic.',
  additionalProperties: false,
  ...requireOneOf('masks', 'mask'),
  properties: {
    ...aliased('masks', ref('masks', 'Destinations this rule matches.'), 'mask'),
    no_resolve: bool('Match IP masks without resolving hostnames.', false),
    action: { enum: ['allow', 'block'], description: 'allow (default) routes the traffic; block drops it.', default: 'allow' },
    override_address: str('Rewrite the destination to host[:port] (allow only).'),
    ...aliased('client_chains', ref('clientChains', 'Proxy chains for matching traffic. A list of chains is chosen round-robin. Defaults to direct.'), 'client_chain'),
    ...aliased('client_proxies', ref('clientSelections', 'Deprecated: use client_chains. Proxies for matching traffic; several form a pool.'), 'client_proxy'),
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
defs.ruleGroupItem = {
  description: 'A rule, a rule-set file path, or a rule-set file object. A group holds either rules or files, not both.',
  anyOf: [{ type: 'string', description: 'A rule-set file path.' }, { $ref: '#/$defs/ruleSource' }, { $ref: '#/$defs/rule' }],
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
defs.websocketServerTarget = {
  type: 'object',
  description: 'A WebSocket target, chosen by path and headers.',
  required: ['protocol'],
  properties: {
    matching_path: { type: ['string', 'null'], description: 'Request path this target serves.' },
    matching_headers: { type: ['object', 'null'], additionalProperties: { type: 'string' }, description: 'Headers the request must carry.' },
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

const serverProtocols = [
  ['wireguard', [], 'WireGuard server.', {
    closed: true,
    required: ['private_key', 'addresses', 'peers'],
    properties: {
      wireguard_name: str('Name of this WireGuard server, unique across the config.'),
      private_key: str('Interface private key, base64.'),
      addresses: strArray('Interface addresses in CIDR notation.'),
      peers: { type: 'array', items: ref('wireguardPeer'), description: 'Peers allowed to connect.' },
      mtu: int('Interface MTU.', { maximum: 65535 }),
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
      mtu: int('Interface MTU.', { maximum: 65535 }),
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
]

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
    transport: ref('transport'),
    tcp_settings: ref('tcpSettings'),
    quic_settings: ref('clientQuicSettings'),
  },
}

// ---- top-level entries --------------------------------------------------

// shoes picks the entry kind from the first key present, in this order
// (src/config/types/groups.rs, Config::deserialize).
const order = [
  ['clash_api', ['clash_api_address', 'clash_api_path']],
  ['cache_file', ['cache_file_path']],
  [null, ['rule_set']],
  ['global_limits', ['global_limits']],
  ['certificate_source', ['certificate_source']],
  ['pem', ['pem']],
  ['client_group', ['client_group']],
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
defs.globalLimitsEntry = discriminated('global_limits', {
  type: 'object',
  title: 'global_limits',
  description: 'Process-wide limits. At most one per config.',
  additionalProperties: false,
  properties: {
    global_limits: {
      type: ['object', 'null'],
      description: 'Admission caps (omit for unlimited) and QUIC buffer sizes.',
      additionalProperties: false,
      properties: {
        max_connections: nullable(int('Maximum concurrent connections.', { minimum: 1 })),
        max_connections_per_ip: nullable(int('Maximum concurrent connections per client IP.', { minimum: 1 })),
        max_streams: nullable(int('Maximum concurrent multiplexed streams.', { minimum: 1 })),
        max_streams_per_connection: nullable(int('Maximum streams per connection, up to 65535.', { minimum: 1, maximum: 65535 })),
        max_udp_destinations: nullable(int('Maximum UDP destinations.', { minimum: 1 })),
        quic_memory_bytes: nullable(int('QUIC memory budget in bytes.', { minimum: 1 })),
        quic_receive_window: int('QUIC connection receive window, 64 KiB to 64 MiB.', { minimum: 65536, maximum: 67108864, default: 2097152 }),
        quic_send_window: int('QUIC send window, 64 KiB to 64 MiB.', { minimum: 65536, maximum: 67108864, default: 2097152 }),
        quic_stream_window: int('QUIC stream receive window, 16 KiB to 64 MiB.', { minimum: 16384, maximum: 67108864, default: 262144 }),
        quic_dns_memory_bytes: int('Admission estimate for DNS-over-H3 memory, 1 MiB to 1 GiB.', { minimum: 1048576, maximum: 1073741824, default: 16777216 }),
        quic_socket_buffer: int('QUIC UDP socket buffer, 64 KiB to 16 MiB.', { minimum: 65536, maximum: 16777216, default: 1048576 }),
        reload_grace_secs: int('Seconds old connections may live after a reload, up to 86400.', { maximum: 86400, default: 300 }),
      },
    },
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
defs.clientGroupEntry = discriminated('client_group', {
  type: 'object',
  title: 'client_group',
  description: 'A named group of clients that rules and chains refer to.',
  additionalProperties: false,
  required: ['client_group'],
  anyOf: [{ required: ['client_proxies'] }, { required: ['client_proxy'] }],
  properties: {
    client_group: str('Group name, unique across the config. "direct" is built in.'),
    type: { enum: ['round-robin', 'selector', 'url-test', 'fallback'], description: 'round-robin (default), selector (picked in the dashboard), url-test (lowest latency) or fallback (first healthy).', default: 'round-robin' },
    default: str('Member selected by default (selector only).'),
    ...aliased('client_proxies', {
      description: 'Members: clients, client_group names, or {name, chain} entries.',
      anyOf: [ref('clientSelection'), { type: 'array', items: ref('clientSelection'), minItems: 1 }],
    }, 'client_proxy'),
    url: str('Probe URL, http(s) (url-test only).'),
    interval: int('Seconds between probes, 1-86400 (url-test only).', { minimum: 1, maximum: 86400, default: 300 }),
    timeout: int('Probe timeout in ms, 1-60000 (url-test only).', { minimum: 1, maximum: 60000, default: 5000 }),
    tolerance: int('Latency difference in ms before switching (url-test only).', { maximum: 65535, default: 50 }),
    lazy: bool('Probe only while the group is in use (url-test only).', true),
    health_check: {
      type: 'object',
      description: 'Health check (fallback only).',
      additionalProperties: false,
      required: ['url', 'interval_secs'],
      properties: {
        url: str('Probe URL, http(s).'),
        interval_secs: int('Seconds between checks.'),
        timeout_ms: int('Check timeout in ms, 1-32767.', { default: 5000 }),
        expected_status: int('HTTP status that counts as healthy.', { default: 204 }),
      },
    },
  },
})
defs.ruleGroupEntry = discriminated('rule_group', {
  type: 'object',
  title: 'rule_group',
  description: 'A named list of rules, or of rule-set files, that servers and masks refer to.',
  additionalProperties: false,
  required: ['rule_group'],
  anyOf: [{ required: ['rules'] }, { required: ['rule'] }],
  properties: {
    rule_group: str('Group name, unique across the config (allow-all-direct and block-all are built in).'),
    ...aliased('rules', {
      description: 'Rules, or rule-set files (paths or {path} objects). Not both.',
      anyOf: [ref('ruleGroupItem'), { type: 'array', items: ref('ruleGroupItem'), minItems: 1 }],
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
  description: 'One config entry. shoes picks the kind from the keys present, in this order: clash_api_address/clash_api_path, cache_file_path, global_limits, certificate_source, pem, client_group, rule_group, dns_group, device_name/device_fd (TUN), then address/addresses/path/protocol (server).',
  oneOf: [
    ref('clashApiEntry'),
    ref('cacheFileEntry'),
    ref('globalLimitsEntry'),
    ref('certificateSourceEntry'),
    ref('pemEntry'),
    ref('clientGroupEntry'),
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
// v0.3.6 src/config/ (and certificates, rule_set), by the def that holds them.
// Fields whose Option has a custom deserializer that rejects null are left
// out on purpose: ClientConfig.transport (explicit_transport),
// RawClientGroup.health_check (health_check_if_present) and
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
  xhttpLimits: ['max_sessions', 'max_pending_sessions', 'max_buffered_bytes', 'max_session_buffered_bytes', 'max_requests_per_session', 'max_requests'],
  dnsServerSpec: ['bootstrap_url', 'server_name'],
  dnsConfig: ['fake_ip'],
  ruleSource: ['format', 'behavior', 'code'],
  rule: ['action', 'override_address'],
  serverQuicSettings: ['certificate_source'],
  clientQuicSettings: ['key', 'cert'],
  tlsServerTarget: ['certificate_source'],
  realityServerTarget: ['mldsa65_seed', 'max_time_diff', 'min_client_version', 'max_client_version'],
  websocketServerTarget: ['matching_path', 'matching_headers'],
  wireguardPeer: ['pre_shared_key', 'endpoint'],
  client: ['name', 'tcp_settings', 'quic_settings'],
  // Top-level entries.
  clashApiEntry: ['clash_api_address', 'clash_api_path'],
  globalLimitsEntry: ['global_limits', 'max_connections', 'max_connections_per_ip', 'max_streams', 'max_streams_per_connection', 'max_udp_destinations', 'quic_memory_bytes'],
  certificateSourceEntry: ['terms_of_service', 'ca_cert'],
  clientGroupEntry: ['default', 'url', 'interval', 'timeout', 'tolerance', 'lazy'],
  dnsGroupEntry: ['fake_ip'],
  tunEntry: ['name', 'segmentation_offload', 'packet_information', 'device_name', 'device_fd', 'address', 'netmask', 'destination', 'dns'],
  serverEntry: ['name', 'tcp_settings', 'quic_settings', 'dns'],
}
for (const [def, keys] of Object.entries(optionalFields)) makeOptional(def, defs[def], keys)

// Per protocol type, so a required field of one type (trojan's password) isn't
// loosened because another type (socks) has it optional.
const optionalProtocolFields = {
  serverProtocol: {
    wireguard: ['wireguard_name', 'bind_interface', 'peer_client_chain'],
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
    wireguard: ['pre_shared_key', 'peer_client_chain'],
    http: ['username', 'password'],
    socks: ['username', 'password'],
    vless: ['h2mux'],
    trojan: ['shadowsocks', 'h2mux'],
    reality: ['mldsa65_verify', 'sni_hostname'],
    shadowtls: ['sni_hostname'],
    tls: ['tls_buffer_size', 'key', 'cert', 'shadowtls_password'],
    vmess: ['aead', 'h2mux'],
    websocket: ['matching_path', 'matching_headers'],
    xhttp: ['host'],
    anytls: ['padding_scheme'],
  },
}
for (const [def, byType] of Object.entries(optionalProtocolFields)) {
  for (const [type, keys] of Object.entries(byType)) makeOptional(`${def}.${type}`, protocolBranch(defs[def], type), keys)
}

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: `https://github.com/AYastrebov/shoes-panel/schema/shoes-config.v${SHOES_VERSION}.json`,
  title: 'shoes config',
  description: 'A shoes config file: a list of entries (listeners, groups, DNS, certificates, controller). Written against shoes v0.3.6. Hints only; shoes check is authoritative.',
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

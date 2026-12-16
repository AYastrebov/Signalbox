// The names an entry refers to: the client groups it sends traffic through, and the inline clients it
// holds. Kept apart from the rules that check them (exit-rules.ts), so a page's list can read them
// without loading the forms.
import { CHAINS_KEYS, MEMBER_KEYS } from './group-members'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const join = (...parts: string[]) => parts.filter((p) => p !== '').join('.')

/** A reference to a group by name, and where it sits in the entry. */
export interface Ref {
  name: string
  path: string
}

/** What a walk over an entry finds, in the order shoes reads it. */
interface Found {
  refs: Ref[]
  /** The inline clients; null is one shoes adds itself, where nothing is written. */
  clients: (Obj | null)[]
}

type Walk = (value: unknown, path: string, out: Found) => void

function walkKeys(o: Obj, keys: string[], base: string, out: Found, walk: Walk) {
  for (const k of keys) if (k in o) walk(o[k], join(base, k), out)
}

/** A chain, hop, pool or selection value: a string names a group (sidecar names.rs `chain`), an object with a protocol is a client. */
const chainRefs: Walk = (value, path, out) => {
  if (typeof value === 'string') out.refs.push({ name: value, path })
  else if (Array.isArray(value)) value.forEach((v, i) => chainRefs(v, join(path, String(i)), out))
  else if (isObj(value) && 'chain' in value) walkKeys(value, ['chain'], path, out, chainRefs)
  else if (isObj(value) && 'pool' in value) walkKeys(value, ['pool'], path, out, chainRefs)
  else if (isObj(value) && 'protocol' in value) {
    // The way to a WireGuard client's peer is read before the client.
    if (isObj(value.protocol)) walkKeys(value.protocol, ['peer_client_chain'], join(path, 'protocol'), out, chainRefs)
    out.clients.push(value)
  }
}

/** Rules: an allow rule's chains; a block rule's are parsed and dropped (rules.rs:264-336). */
const ruleRefs: Walk = (value, path, out) => {
  if (Array.isArray(value)) value.forEach((v, i) => ruleRefs(v, join(path, String(i)), out))
  else if (isObj(value) && value.action !== 'block') {
    walkKeys(value, ['client_proxies', 'client_proxy', 'client_chains', 'client_chain'], path, out, chainRefs)
  }
}

/** DNS servers: only the option form has a `client_chain` (dns.rs). */
const dnsRefs: Walk = (value, path, out) => {
  if (Array.isArray(value)) value.forEach((v, i) => dnsRefs(v, join(path, String(i)), out))
  else if (isObj(value)) walkKeys(value, ['client_chain'], path, out, chainRefs)
}

const HANDSHAKE_CHAINS = ['client_proxies', 'client_proxy', 'client_chain']

/** A TLS, ShadowTLS, Reality or WebSocket target (names.rs `target`). */
const targetRefs: Walk = (value, path, out) => {
  if (!isObj(value)) return
  walkKeys(value, ['override_rules', 'override_rule'], path, out, ruleRefs)
  if ('protocol' in value) serverProtocolRefs(value.protocol, join(path, 'protocol'), out)
  if (isObj(value.handshake)) {
    walkKeys(value.handshake, HANDSHAKE_CHAINS, join(path, 'handshake'), out, chainRefs)
    // A ShadowTLS handshake with another server goes straight there unless it says otherwise.
    if ('address' in value.handshake && !HANDSHAKE_CHAINS.some((k) => k in (value.handshake as Obj))) out.clients.push(null)
  }
  walkKeys(value, ['dest_client_chain'], path, out, chainRefs)
}

/** Targets by name, in the order of their names (client_visit.rs `sorted_targets`). */
const mapRefs = (value: unknown, path: string, out: Found) => {
  if (isObj(value)) for (const k of Object.keys(value).sort()) targetRefs(value[k], join(path, k), out)
}

/** A server protocol body (names.rs `server_protocol`). */
const serverProtocolRefs: Walk = (value, path, out) => {
  if (!isObj(value)) return
  const type = value.type
  if (type === 'wireguard') walkKeys(value, ['peer_client_chain'], path, out, chainRefs)
  else if (type === 'xhttp' || type === 'splithttp' || type === 'sudoku_mask') serverProtocolRefs(value.protocol, join(path, 'protocol'), out)
  else if (type === 'websocket' || type === 'ws') {
    for (const k of ['targets', 'target']) {
      const v = value[k]
      if (Array.isArray(v)) v.forEach((t, i) => targetRefs(t, join(path, k, String(i)), out))
      else if (k in value) targetRefs(v, join(path, k), out)
    }
  } else if (type === 'tls') {
    for (const k of ['tls_targets', 'sni_targets', 'targets']) mapRefs(value[k], join(path, k), out)
    for (const k of ['default_tls_target', 'default_target']) if (k in value) targetRefs(value[k], join(path, k), out)
    for (const k of ['shadowtls_targets', 'reality_targets']) mapRefs(value[k], join(path, k), out)
  }
}

/**
 * The walk shoes uses for inline clients (src/config/client_visit.rs, mirrored by
 * sidecar/src/panel_config/names.rs): a group's members, a rule group's rules, a server's or TUN's
 * rules, nested targets and DNS servers, a DNS group's servers, the default DNS's, what a rule-set
 * file is downloaded through, and every WireGuard `peer_client_chain` on the way.
 */
function walkEntry(entry: Obj): Found {
  const out: Found = { refs: [], clients: [] }
  if ('client_group' in entry) walkKeys(entry, [...MEMBER_KEYS], '', out, chainRefs)
  else if ('rule_group' in entry) walkKeys(entry, ['rules', 'rule'], '', out, ruleRefs)
  else if ('dns_group' in entry) walkKeys(entry, ['dns_servers', 'dns_server'], '', out, dnsRefs)
  else if (isObj(entry.global_settings) || isObj(entry.global_limits)) {
    const key = isObj(entry.global_settings) ? 'global_settings' : 'global_limits'
    const dns = (entry[key] as Obj).default_dns
    if (isObj(dns)) walkKeys(dns, ['servers', 'server'], `${key}.default_dns`, out, dnsRefs)
  } else if (!('rule_source_group' in entry)) {
    // Without rules shoes gives a listener one that sends everything straight out.
    if ('protocol' in entry && !['rules', 'rule'].some((k) => entry[k] !== undefined && entry[k] !== null)) out.clients.push(null)
    walkKeys(entry, ['rules', 'rule'], '', out, ruleRefs)
    if ('protocol' in entry) serverProtocolRefs(entry.protocol, 'protocol', out)
    if (isObj(entry.dns)) walkKeys(entry.dns, ['servers', 'server'], 'dns', out, dnsRefs)
  }
  downloadRefs(entry, '', out)
  return out
}

/** Every place an entry names a group, in walk order. */
export const refsOf = (entry: Obj): Ref[] => walkEntry(entry).refs

/**
 * An entry's inline clients in the order shoes counts them, which is all that tells what it means by
 * `client-<entry>-<n>`. Null stands for a direct one shoes adds itself.
 */
export const clientsOf = (entry: Obj): (Obj | null)[] => walkEntry(entry).clients

/** The exits that rule-set files download through, wherever a source sits (rule_set.rs `visit_sources`). */
function downloadRefs(value: unknown, path: string, out: Found) {
  if (Array.isArray(value)) value.forEach((v, i) => downloadRefs(v, join(path, String(i)), out))
  else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'download' && isObj(v)) walkKeys(v, ['client_chain'], join(path, k), out, chainRefs)
      else downloadRefs(v, join(path, k), out)
    }
  }
}

/** Every group name the entry refers to, in walk order (`direct` included, repeats kept). */
export function groupReferences(entry: Obj): string[] {
  return refsOf(entry).map((r) => r.name)
}

/** The keys whose values hold inline clients: chains, pools, group members, hops (names.rs `inline_client_names`). */
const CLIENT_KEYS = new Set(['client_proxies', 'client_proxy', 'client_chains', 'client_chain', 'dest_client_chain', 'peer_client_chain', 'chain', 'pool'])

/** `members`: the value is a client group's members, where a `{name, chain}` names a chain. */
function namedClients(value: unknown, path: string, inChain: boolean, out: Ref[], members = false) {
  if (Array.isArray(value)) value.forEach((v, i) => namedClients(v, join(path, String(i)), inChain, out, members))
  else if (isObj(value) && value.action !== 'block') {
    if (members && 'chain' in value) {
      // A named member chain claims a controller name (catalog.rs:237-243 at v0.3.7).
      if (typeof value.name === 'string') out.push({ name: value.name, path: join(path, 'name') })
      namedClients(value.chain, join(path, 'chain'), true, out)
    } else if (inChain && 'protocol' in value && !('chain' in value) && !('pool' in value)) {
      if (typeof value.name === 'string') out.push({ name: value.name, path: join(path, 'name') })
      if (isObj(value.protocol)) namedClients(value.protocol.peer_client_chain, join(path, 'protocol', 'peer_client_chain'), true, out)
    } else {
      for (const [k, v] of Object.entries(value)) namedClients(v, join(path, k), CLIENT_KEYS.has(k), out)
    }
  }
}

/**
 * The explicit `name` of every inline client in an entry, and where it sits: the walk shoes uses
 * for inline clients (src/config/client_visit.rs, mirrored by names.rs `inline_client_names`).
 * A client is an object with a `protocol` in a chain, pool or member position; a block rule's
 * chains are dropped (rules.rs:264-336). A client group's named member chains are listed too,
 * since they claim a controller name as well (names.rs `member_names`).
 */
export function inlineClientNames(entry: Obj): Array<{ name: string; path: string }> {
  const out: Ref[] = []
  if (!('client_group' in entry)) {
    namedClients(entry, '', false, out)
    return out
  }
  for (const [k, v] of Object.entries(entry)) {
    if ((CHAINS_KEYS as readonly string[]).includes(k)) namedClients(v, k, true, out, true)
    else namedClients(v, k, CLIENT_KEYS.has(k), out)
  }
  return out
}

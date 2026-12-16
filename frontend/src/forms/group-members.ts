// A client group's members as shoes 0.3.7 reads them (specs/28-shoes-0.3.7.md, "Panel → Exits").
// Pure helpers with no registry imports, so the entries pages can respell a row without loading
// the forms.
//
// shoes 0.3.7 (src/config/types/groups.rs at v0.3.7):
// - `client_chains` (alias `client_chain`) is `OneOrSome<ClientGroupMember>` (:149-155). Untagged,
//   it tries One first, so a plain list of hops `[a, b]` is ONE member, the chain a → b; a list
//   holding a `{chain: […]}` object can't be one chain and is read as a list of members, each its
//   own alternative (composition.rs:142-175, `group_wrappers_are_alternatives_and_bare_lists_are_sequences`).
//   So is a list holding a list: a hop is never a list, so each item is a member, an inner list
//   one chain.
// - A member is `{chain: hops}` or `{name, chain: hops}` (:81-104), else a hop: a group name, an
//   inline client or `{pool: […]}`. An unnamed one-hop wrapper of a name or client is that name
//   or client itself (`from_chain`, :46-62).
// - `client_proxies` (alias `client_proxy`) is deprecated (WARN, :191-195): each item is an
//   alternative. Both spellings in one group are refused (:185-188).

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const join = (...parts: string[]) => parts.filter((p) => p !== '').join('.')

/** The current spelling and its alias. */
export const CHAINS_KEYS = ['client_chains', 'client_chain'] as const
/** The deprecated spelling and its alias: still read, never written. */
export const PROXIES_KEYS = ['client_proxies', 'client_proxy'] as const
export const MEMBER_KEYS = [...CHAINS_KEYS, ...PROXIES_KEYS] as const

const firstOf = (entry: Obj, keys: readonly string[]) => keys.find((k) => Object.hasOwn(entry, k))

/** A `{chain: …}` (or `{name, chain}`) member object. */
export const isChainMember = (v: unknown): v is Obj => isObj(v) && 'chain' in v

/** A `{pool: […]}` hop. */
export const isPool = (v: unknown): v is Obj => isObj(v) && 'pool' in v

/** One member of a group, where it sits, and its hops. */
export interface GroupMember {
  /** The member as written. */
  value: unknown
  /** Where the member sits (`client_chains.1`, or the key for a single value). */
  path: string
  /** A `{name, chain}` member's name. */
  name?: string
  /** The member's hops, in order: one for a plain name, client or pool. */
  hops: unknown[]
  /** Where hop `i` sits. */
  hopPath: (i: number) => string
}

/** Both spellings at once, which shoes refuses (groups.rs:185-188 at v0.3.7). */
export function hasBothSpellings(entry: Obj): boolean {
  return firstOf(entry, CHAINS_KEYS) !== undefined && firstOf(entry, PROXIES_KEYS) !== undefined
}

/** The key the members sit under: the current spelling first, else the deprecated one. */
export function membersKey(entry: Obj): string | undefined {
  return firstOf(entry, CHAINS_KEYS) ?? firstOf(entry, PROXIES_KEYS)
}

function memberOf(value: unknown, path: string): GroupMember {
  if (isChainMember(value)) {
    const chain = value.chain
    const hops = Array.isArray(chain) ? chain : chain === undefined || chain === null ? [] : [chain]
    const name = typeof value.name === 'string' ? value.name : undefined
    return { value, path, name, hops, hopPath: (i) => (Array.isArray(chain) ? join(path, 'chain', String(i)) : join(path, 'chain')) }
  }
  if (Array.isArray(value)) return { value, path, hops: value, hopPath: (i) => join(path, String(i)) }
  return { value, path, hops: [value], hopPath: () => path }
}

/** A list read as one chain: no item is a `{chain}` member or a list (OneOrSome tries One first). */
const isSequence = (list: unknown[]) => list.length > 0 && !list.some((v) => isChainMember(v) || Array.isArray(v))

/** The group's members as shoes reads them, from whichever spelling it uses. */
export function readMembers(entry: Obj): GroupMember[] {
  const key = membersKey(entry)
  if (key === undefined) return []
  const value = entry[key]
  if ((PROXIES_KEYS as readonly string[]).includes(key)) {
    // Each item is one selection, an alternative of its own.
    if (Array.isArray(value)) return value.map((v, i) => ({ value: v, path: join(key, String(i)), hops: [v], hopPath: () => join(key, String(i)) }))
    return value === undefined || value === null ? [] : [{ value, path: key, hops: [value], hopPath: () => key }]
  }
  return readChains(value, key)
}

/**
 * A chain value as shoes reads it, at `path`: one chain or a list of alternatives. A group's
 * `client_chains` (`OneOrSome<ClientGroupMember>`) and a rule's or DNS server's `client_chain`
 * (`NoneOrSome<ClientChain>`, types/rules.rs:120-190 and option_util.rs:32-41 at v0.3.7) read
 * alike: untagged, One is tried first, so a plain list of hops is one chain a → b, and a list
 * holding a `{chain}` object or a list is a list of chains, each its own alternative. A lone
 * name, client, pool or `{chain}` is one chain. None (or an empty list) is no chain.
 */
export function readChains(value: unknown, path: string): GroupMember[] {
  if (!Array.isArray(value)) return value === undefined || value === null ? [] : [memberOf(value, path)]
  if (isSequence(value)) return [{ value, path, hops: value, hopPath: (i) => join(path, String(i)) }]
  return value.map((v, i) => memberOf(v, join(path, String(i))))
}

/** The members as the form writes them: each its own `{chain: [...]}` alternative. */
function wrapped(entry: Obj, key: string): unknown[] {
  const value = entry[key]
  const wrap = (v: unknown) => (isChainMember(v) ? v : { chain: Array.isArray(v) ? v : [v] })
  if ((PROXIES_KEYS as readonly string[]).includes(key)) return (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).map((v) => ({ chain: [v] }))
  if (!Array.isArray(value)) return value === undefined || value === null ? [] : [wrap(value)]
  // A plain list of hops is one chain: wrapped whole, its hops unchanged.
  if (isSequence(value)) return [{ chain: value }]
  return value.map(wrap)
}

/**
 * A client group as the panel writes it: its members under `client_chains`, in the key's place,
 * each a `{chain: […]}` alternative with the same meaning (a deprecated `client_proxies` item
 * becomes its own one-hop chain, a plain list of hops one chain). A member already wrapped, named
 * or not, is kept as it is. Any other entry, a group with both spellings (shoes refuses it, and the
 * form shows why) and a group already written this way come back as they are.
 */
export function withWrappedMembers(entry: Obj): Obj {
  if (!('client_group' in entry) || hasBothSpellings(entry)) return entry
  const key = membersKey(entry)
  if (key === undefined) return entry
  const members = wrapped(entry, key)
  if (key === 'client_chains' && JSON.stringify(members) === JSON.stringify(entry[key])) return entry
  return Object.fromEntries(Object.entries(entry).map(([k, v]) => (k === key ? ['client_chains', members] : [k, v])))
}

/**
 * The one hop a member card can edit: an unnamed `{chain: [hop]}` (nothing else in it) whose hop
 * is a group name or an inline client. A multi-hop chain, a pool or a named chain has none and
 * shows as YAML.
 */
export function editableHop(member: unknown): unknown | undefined {
  if (!isChainMember(member) || Object.keys(member).length !== 1) return undefined
  const chain = member.chain
  const hops = Array.isArray(chain) ? chain : [chain]
  if (hops.length !== 1) return undefined
  const hop = hops[0]
  if (typeof hop === 'string') return hop
  return isObj(hop) && !isPool(hop) && !isChainMember(hop) ? hop : undefined
}

/** A one-hop member as the form writes it. */
export const wrapHop = (hop: unknown): Obj => ({ chain: [hop] })

/**
 * The member an unnamed one-hop wrapper stands for (`from_chain`, groups.rs:46-62): the name or
 * client itself. A named, pooled or multi-hop member has none.
 */
export function unwrappedHop(m: GroupMember): unknown | undefined {
  if (m.name !== undefined || m.hops.length !== 1 || isPool(m.hops[0])) return undefined
  return m.hops[0]
}

/** `direct` is the controller's DIRECT (api_group, src/control/catalog.rs:113-115 at v0.3.7). */
export const apiGroup = (name: string) => (name === 'direct' ? 'DIRECT' : name)

export const isPlainDirect = (c: Obj) => isObj(c.protocol) && c.protocol.type === 'direct' && !('address' in c) && !('bind_interface' in c)

/**
 * A member's controller name (group_member_name, src/control/catalog.rs:142-156 at v0.3.7, with
 * the names `capture` assigns at :229-283): a group by its name, an inline client by its `name`,
 * an unnamed plain direct client as DIRECT, a named chain by its name. Any other member gets a
 * position-based name that never repeats, so it has none here.
 */
export function memberControlName(m: GroupMember): string | undefined {
  if (m.name !== undefined) return m.name
  const hop = unwrappedHop(m)
  if (typeof hop === 'string') return apiGroup(hop)
  if (!isObj(hop)) return undefined
  if (typeof hop.name === 'string') return hop.name
  return isPlainDirect(hop) ? 'DIRECT' : undefined
}

/**
 * The name a selector member is picked by (explicit_name, groups.rs:72-78 at v0.3.7): a group's
 * name, an inline client's `name` or a named chain's. A selector refuses a member without one.
 */
export function memberExplicitName(m: GroupMember): string | undefined {
  if (m.name !== undefined) return m.name
  const hop = unwrappedHop(m)
  if (typeof hop === 'string') return hop
  return isObj(hop) && typeof hop.name === 'string' ? hop.name : undefined
}

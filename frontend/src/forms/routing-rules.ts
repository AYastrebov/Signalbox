// Cross-field rules for stage 4's routing kinds: rule groups (policies), rule-set groups
// (`rule_source_group`, rule-set files) and DNS groups (specs/27-protocol-forms.md, "Stage 4",
// Routing; specs/28-shoes-0.3.7.md, "Panel"). Each rule cites where shoes v0.3.7 refuses the
// case, by path under src/. Like rules.ts, these are the checks the JSON Schema can't express,
// and an alias counts as its canonical key (`rule`, `mask`, `client_chain`, `client_proxy`,
// `dns_server`).
import { isObj } from './field-shape'
import { samePath } from '../lib/paths'
import { chainRules, expandGroup } from './exit-rules'
import { readChains } from './group-members'
import { DNS_PROTOCOLS, RULE_SOURCE_FORMATS } from './registry'
import type { DnsProtocol } from './registry/types'
import type { FieldProblem } from './rules'

type Obj = Record<string, unknown>

/** Every entry the routing rules look across, from all sources, by name. */
export interface RoutingContext {
  /**
   * Every rule group and rule-set group, one namespace (rule_set/mod.rs:603-626 at v0.3.7); the
   * edited one may be in it under its old or new name. `isSourceGroup` tells the kinds apart.
   */
  ruleGroups: Map<string, Obj>
  /** Every DNS group; the edited one may be in it under its old or new name. */
  dnsGroups: Map<string, Obj>
  /** Every client group, for the chain checks. */
  clientGroups: Map<string, Obj>
  /** Every TUN entry, for the fake IP overlap. */
  tuns: Map<string, Obj>
  /** The hub's config dir, which shoes runs in: relative paths resolve against it. */
  configDir?: string
  /**
   * `global_settings.rule_cache_dir` from whichever source holds it: null when none is set,
   * undefined when the page doesn't know. The panel offers a remote rule-set source only with
   * one (spec 28 B11), so the download survives a restart and later checks pass from the cache.
   */
  ruleCacheDir?: string | null
}

const present = (v: unknown) => v !== undefined && v !== null
const pick = (o: Obj, ...names: string[]) => names.find((n) => n in o)
const join = (...parts: string[]) => parts.filter((p) => p !== '').join('.')
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const msg = (key: string) => `forms.problem.${key}`

// ---------------------------------------------------------------------------------------------
// Addresses

export interface Ip {
  v6: boolean
  n: bigint
}

/** An IPv4 or IPv6 literal (brackets allowed), with IPv4-mapped IPv6 read as IPv4 (`to_canonical`). */
export function parseIp(text: string): Ip | null {
  const s = text.trim().replace(/^\[(.*)\]$/, '$1')
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (v4) {
    const parts = v4.slice(1).map(Number)
    if (parts.some((p) => p > 255)) return null
    return { v6: false, n: parts.reduce((a, p) => (a << 8n) | BigInt(p), 0n) }
  }
  if (!s.includes(':') || !/^[0-9a-fA-F:.]+$/.test(s)) return null
  let body = s
  const tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(body)
  if (tail) {
    const ip = parseIp(tail[1])
    if (!ip) return null
    body = `${body.slice(0, tail.index)}${(ip.n >> 16n).toString(16)}:${(ip.n & 0xffffn).toString(16)}`
  }
  const halves = body.split('::')
  if (halves.length > 2) return null
  const groups = (h: string) => (h === '' ? [] : h.split(':'))
  const head = groups(halves[0])
  const rest = halves.length === 2 ? groups(halves[1]) : []
  const fill = 8 - head.length - rest.length
  if ((halves.length === 1 && fill !== 0) || fill < 0) return null
  const all = [...head, ...Array<string>(fill).fill('0'), ...rest]
  if (all.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null
  return { v6: true, n: all.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n) }
}

const bits = (ip: Ip) => (ip.v6 ? 128n : 32n)
/** An IPv4-mapped IPv6 address as IPv4. */
const canonical = (ip: Ip): Ip => (ip.v6 && ip.n >> 32n === 0xffffn ? { v6: false, n: ip.n & 0xffffffffn } : ip)

interface Net extends Ip {
  prefix: bigint
}

/** `a.b.c.d/len` or `v6/len`, without IPv4-mapped folding; null if it doesn't parse. */
function parseCidr(text: string): Net | null {
  const m = /^([^/]+)\/(\d{1,3})$/.exec(text.trim())
  if (!m) return null
  const s = m[1].replace(/^\[(.*)\]$/, '$1')
  const ip = parseIp(s)
  if (!ip) return null
  const prefix = BigInt(Number(m[2]))
  if (prefix > bits(ip)) return null
  return { ...ip, prefix }
}

const shift = (net: Net) => bits(net) - net.prefix
const contains = (net: Net, ip: Ip) => net.v6 === ip.v6 && ip.n >> shift(net) === net.n >> shift(net)

/** A legacy mask that is an IP, a CIDR or an `ip:port`. */
function ipMask(s: string): boolean {
  const t = s.trim()
  if (parseCidr(t) || parseIp(t)) return true
  const bracket = /^\[(.+)\]:\d+$/.exec(t)
  if (bracket) return !!parseIp(bracket[1])
  const port = /^(.+):\d+$/.exec(t)
  return !!port && !port[1].includes(':') && !!parseIp(port[1])
}

// ---------------------------------------------------------------------------------------------
// Rule groups

/** shoes' built-in policy groups (src/rule_set/mod.rs:597-599 at v0.3.7). */
const BUILT_IN_GROUPS: readonly string[] = ['allow-all-direct', 'block-all']

/**
 * A rule-set group, `rule_source_group` (groups.rs:507-516 at v0.3.7): what a
 * `{rule_source_group}` mask names (rules/compile.rs:192-210). shoes reads the key before
 * `rule_group` (groups.rs:779), so an entry with both is one.
 */
export const isSourceGroup = (entry: Obj | undefined) => !!entry && 'rule_source_group' in entry

/** A rule group of policies: what a listener's `rules` names (rule_set/mod.rs:627-640 at v0.3.7). */
export const isPolicyGroup = (entry: Obj | undefined) => !!entry && 'rule_group' in entry && !isSourceGroup(entry)

/** A rule-set source object: `path` or `url` (rules/config.rs:83-85 at v0.3.7). */
const isSourceObject = (v: unknown): boolean => isObj(v) && ('path' in v || 'url' in v)

/** A remote rule-set source: it has a `url` (rule_set/mod.rs:213-247 at v0.3.7). */
export const isRemoteSource = (v: unknown): boolean => isObj(v) && 'url' in v

/**
 * A rule-set group item the sources form shows as a card: a path, a `{path}` source with only
 * the keys a local file takes, or a remote `{url, download}` source with only its keys and no
 * cache `path` of its own (spec 28 B11). Anything else in the group (an expression, a remote
 * source that names its cache file) opens the group's items as YAML.
 */
export const isFileItem = (v: unknown) => {
  if (typeof v === 'string') return true
  if (!isObj(v)) return false
  const only = (o: Obj, keys: Set<string>) => Object.keys(o).every((k) => keys.has(k))
  if (!('url' in v)) return 'path' in v && only(v, FILE_KEYS)
  return only(v, REMOTE_KEYS) && (v.download === undefined || (isObj(v.download) && only(v.download, DOWNLOAD_KEYS)))
}
const FILE_KEYS = new Set(['path', 'format', 'behavior', 'code', 'attributes'])
const REMOTE_KEYS = new Set(['url', 'download', 'update_interval', 'format', 'behavior', 'code', 'attributes'])
const DOWNLOAD_KEYS = new Set(['client_chain', 'bootstrap_url'])

/** What a new remote source starts as: fetched directly, its host resolved by the system. */
export const newRemoteSource = (): Obj => ({ url: '', download: { client_chain: 'direct', bootstrap_url: 'system' } })

/** The file name a source's format is detected from: the path, or a URL's path without its query (mod.rs:93-116). */
export function sourceFileName(source: Obj): string {
  if (!isRemoteSource(source)) return typeof source.path === 'string' ? source.path : ''
  try {
    return new URL(String(source.url)).pathname
  } catch {
    return ''
  }
}

/** A rule group item the rule cards show: a rule object, not a flat source (types/rules.rs:300-322 at v0.3.7). */
export const isRuleItem = (v: unknown) => isObj(v) && !isSourceObject(v)

const STRING_KEYS = new Set(['domain', 'domain_suffix', 'subdomains', 'domain_pattern', 'domain_keyword', 'domain_regex', 'ip_cidr'])
const MAX_STRING_BYTES = 64 * 1024
const encoder = new TextEncoder()

/** compile.rs:81-88: "rule strings must be ASCII and at most 64 KiB". */
function ruleString(s: string, path: string, out: FieldProblem[]) {
  const ascii = [...s].every((ch) => ch.charCodeAt(0) < 128)
  if (!ascii || encoder.encode(s).length > MAX_STRING_BYTES) out.push({ path, messageKey: msg('rule.ruleString') })
}

/** A port range shoes takes: `start:end`, 1 <= start <= end <= 65535 (compile.rs:168-184). */
function portRange(s: unknown): boolean {
  const m = typeof s === 'string' ? /^(\d{1,5}):(\d{1,5})$/.exec(s) : null
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return a >= 1 && b <= 65535 && a <= b
}

/** The checks for one mask value at `path`, through `all`, `any`, `not` and lists. */
function maskRules(value: unknown, path: string, ctx: RoutingContext, own: Obj, out: FieldProblem[], root = path) {
  if (typeof value === 'string') {
    // The panel is stricter than shoes here: an empty mask is a value the form left blank.
    if (value.trim() === '') {
      out.push({ path, messageKey: msg('required') })
      return
    }
    ruleString(value, path, out)
    // compile.rs:333-343: "legacy wildcard mask … is unsupported; use subdomains or domain_pattern".
    if (!ipMask(value) && (value.startsWith('.') || value.includes('*'))) out.push({ path, messageKey: msg('rule.legacyWildcard') })
    return
  }
  if (Array.isArray(value)) {
    // rules/config.rs:76-78 at v0.3.7: "rule expression list cannot be empty".
    if (value.length === 0) out.push({ path, messageKey: msg('rule.matchEmpty'), covers: root })
    value.forEach((v, i) => maskRules(v, join(path, String(i)), ctx, own, out, root))
    return
  }
  if (!isObj(value)) return
  if (isSourceObject(value)) {
    out.push(...ruleSourceRules(value, path, ctx))
    return
  }
  const keys = Object.keys(value)
  if (keys.length !== 1) return
  const key = keys[0]
  const v = value[key]
  const at = join(path, key)
  if (key === 'all' || key === 'any') {
    // config.rs:136-139: "all/any requires at least one predicate".
    // The emptied list fails every branch of the schema's union for the Match, so this one
    // problem stands for the schema's leftovers across it.
    if (Array.isArray(v) && v.length === 0) out.push({ path: at, messageKey: msg('rule.matchEmpty'), covers: root })
    else if (Array.isArray(v)) v.forEach((c, i) => maskRules(c, join(at, String(i)), ctx, own, out, root))
  } else if (key === 'not') maskRules(v, at, ctx, own, out, root)
  // config.rs:96-108: a `{masks}` leaf is a mask string or a list of them, checked as masks.
  else if (key === 'masks' && (typeof v === 'string' || (Array.isArray(v) && v.every((s) => typeof s === 'string')))) maskRules(v, at, ctx, own, out, root)
  // compile.rs:99-102: "any_destination must be true".
  else if (key === 'any_destination' && v === false) out.push({ path: at, messageKey: msg('rule.anyDestination') })
  // rules/config.rs:121-123 at v0.3.7: "rule_group predicate was renamed; use {rule_source_group: name}".
  else if (key === 'rule_group') out.push({ path: at, messageKey: msg('rule.groupPredicateRenamed') })
  else if (key === 'rule_source_group' && typeof v === 'string') {
    // rules/compile.rs:192-210 at v0.3.7: "rule group '<name>' contains policies with actions; use
    // it in rules, not masks", then "unknown rule source group: <name>"; the edited entry is in the
    // namespace under its own name. rules/config.rs:24-30: "cyclic rule source group: <name>".
    const ownName = isSourceGroup(own) ? own.rule_source_group : own.rule_group
    const target = v === ownName ? own : ctx.ruleGroups.get(v)
    if (BUILT_IN_GROUPS.includes(v) || (target && !isSourceGroup(target))) out.push({ path: at, messageKey: msg('rule.groupNotSource'), params: { name: v } })
    else if (!target) out.push({ path: at, messageKey: msg('rule.unknownSourceGroup'), params: { name: v } })
    else if (isSourceGroup(own) && typeof ownName === 'string' && reaches(v, ownName, ctx)) out.push({ path: at, messageKey: msg('rule.sourceGroupCycle'), params: { name: v } })
  } else if (key === 'destination_port' && Array.isArray(v)) {
    // compile.rs:154-157: "typed destination ports must be 1-65535".
    v.forEach((p, i) => {
      if (p === 0) out.push({ path: join(at, String(i)), messageKey: msg('rule.port') })
    })
  } else if (key === 'destination_port_range' && Array.isArray(v)) {
    v.forEach((s, i) => {
      if (!portRange(s)) out.push({ path: join(at, String(i)), messageKey: msg('rule.portRange') })
    })
  } else if ((key === 'network' || key === 'protocol') && Array.isArray(v) && v.length === 0) {
    // rules/config.rs:168-174 at v0.3.7 takes an empty list, and the condition then never matches
    // (the release's own test): the panel is stricter, as for an empty name.
    out.push({ path: at, messageKey: msg('rule.choicesEmpty') })
  } else if (STRING_KEYS.has(key) && Array.isArray(v)) {
    v.forEach((s, i) => {
      // An empty name is a value the form left blank, not a match (the panel is stricter here).
      if (s === '') out.push({ path: join(at, String(i)), messageKey: msg('required') })
      else if (typeof s === 'string') ruleString(s, join(at, String(i)), out)
    })
  }
}

/** Whether a mask has an IP condition: `ip_cidr`, or a legacy IP mask, at any depth. */
function hasIp(value: unknown): boolean {
  if (typeof value === 'string') return ipMask(value)
  if (Array.isArray(value)) return value.some(hasIp)
  if (!isObj(value) || isSourceObject(value)) return false
  return Object.entries(value).some(([k, v]) => (k === 'ip_cidr' ? asList(v).length > 0 : k === 'all' || k === 'any' || k === 'not' ? hasIp(v) : false))
}

/** `host` or `host:port` (NetLocation::from_str with a default port, address.rs). */
function hostPort(s: unknown): boolean {
  if (typeof s !== 'string' || s.trim() === '') return false
  const t = s.trim()
  const portOk = (p: string | undefined) => p === undefined || (/^\d{1,5}$/.test(p) && Number(p) <= 65535)
  const bracket = /^\[([^\]]+)\](?::([^:]*))?$/.exec(t)
  if (bracket) return !!parseIp(bracket[1]) && portOk(bracket[2])
  if ((t.match(/:/g) ?? []).length > 1) return !!parseIp(t)
  const [host, port] = t.split(':')
  return /^[A-Za-z0-9._-]+$/.test(host) && portOk(port)
}

/**
 * chainRules for a chain value at `path`, read as shoes 0.3.7 reads it (readChains): a plain list
 * of hops is one chain, `[{chain: [a]}, {chain: [b]}]` alternatives, each checked as a chain of
 * its own (validate.rs:1101-1108 compiles each). A lone name's or client's problems sit on the
 * value itself, and an alternative's on its hop (`client_chain.1.chain.0`).
 */
function chainProblems(value: unknown, groups: Map<string, Obj>, path: string): FieldProblem[] {
  // An empty list is no chain to shoes; the form flags it (chainRules).
  if (Array.isArray(value) && value.length === 0) return chainRules([], groups, path)
  const BASE = '\u0000'
  return readChains(value, path).flatMap((m) =>
    chainRules(m.hops, groups, BASE).map((p) => {
      if (p.path === BASE) return { ...p, path: m.path }
      const hop = /^\u0000\.(\d+)(.*)$/.exec(p.path)
      return hop ? { ...p, path: m.hopPath(Number(hop[1])) + hop[2] } : p
    }),
  )
}

/** The checks for one rule object (src/config/types/rules.rs:263-372). */
function policyRules(rule: Obj, path: string, ctx: RoutingContext, own: Obj, out: FieldProblem[]) {
  const mk = pick(rule, 'masks', 'mask', 'conditions')
  // types/rules.rs:300-322 at v0.3.7: a `{path}` or `{url}` item is a flat source policy, its
  // source the match, allow by default.
  if (isSourceObject(rule)) out.push(...ruleSourceRules(sourceOf(rule), path, ctx))
  // The schema requires a mask; the form drops it when no condition is left (rules/config.rs:76-78).
  // Without one the rule matches no shape of a group item, so the schema's problems on it (a
  // rule-set file's `path`, `action` unknown there, the `mask` alias) are left to this one.
  else if (!mk || !present(rule[mk])) out.push({ path: join(path, mk ?? 'masks'), messageKey: msg('rule.matchEmpty'), covers: path })
  else maskRules(rule[mk], join(path, mk), ctx, own, out)
  // rules.rs:332-336: a block rule's chain and override_address are never parsed.
  if (rule.action === 'block') return
  if ('override_address' in rule && rule.override_address !== null && !hostPort(rule.override_address)) {
    // rules.rs:337-346: "invalid override_address … expected format like 'host:port' or 'host'".
    out.push({ path: join(path, 'override_address'), messageKey: msg('rule.overrideAddress') })
  }
  const proxies = pick(rule, 'client_proxies', 'client_proxy')
  const chains = pick(rule, 'client_chains', 'client_chain')
  const filled = (k: string | undefined) => !!k && present(rule[k]) && !(Array.isArray(rule[k]) && (rule[k] as unknown[]).length === 0)
  if (filled(proxies) && filled(chains)) {
    // rules.rs:235-240: "cannot specify both 'client_proxies' and 'client_chains'/'client_chain'".
    out.push({ path: join(path, proxies as string), messageKey: msg('rule.proxiesAndChains') })
    return
  }
  // client_chains and client_chain read the same (rules.rs:277-282).
  if (chains && present(rule[chains])) out.push(...chainProblems(rule[chains], ctx.clientGroups, join(path, chains)))
  else if (proxies && filled(proxies)) {
    // rules.rs:229-253: the deprecated proxies are one hop, a pool when several.
    const list = asList(rule[proxies])
    const at = join(path, proxies)
    const hop = list.length === 1 ? list[0] : { pool: list }
    out.push(...chainRules([hop], ctx.clientGroups, at).map((p) => ({ ...p, path: p.path.replace(new RegExp(`^${at.replace(/\./g, '\\.')}\\.0(\\.pool)?`), at) })))
  }
}

/** A rule group's or rule-set group's items, with their paths: `rules` or its alias `rule`, one value or a list. */
function groupItems(entry: Obj): { key: string; items: unknown[]; at: (i: number) => string } {
  const key = pick(entry, 'rules', 'rule') ?? 'rules'
  const value = entry[key]
  return { key, items: asList(value), at: (i) => (Array.isArray(value) ? join(key, String(i)) : key) }
}

/** The source keys of a flat source policy (types/rules.rs:303-318 at v0.3.7). */
const SOURCE_KEYS = ['path', 'url', 'format', 'behavior', 'code', 'attributes', 'download', 'update_interval']
const sourceOf = (rule: Obj): Obj => Object.fromEntries(SOURCE_KEYS.filter((k) => k in rule).map((k) => [k, rule[k]]))

/** Whether the rule-set group `from` names `to`, through the groups it names at any depth. */
function reaches(from: string, to: string, ctx: RoutingContext, seen = new Set<string>()): boolean {
  if (from === to) return true
  if (seen.has(from)) return false
  seen.add(from)
  const group = ctx.ruleGroups.get(from)
  if (!isSourceGroup(group)) return false
  return sourceRefs(groupItems(group!).items).some((name) => reaches(name, to, ctx, seen))
}

/** The rule-set groups an expression names, at any depth. */
function sourceRefs(value: unknown, depth = 0): string[] {
  if (depth > 32) return []
  if (Array.isArray(value)) return value.flatMap((v) => sourceRefs(v, depth + 1))
  if (!isObj(value) || isSourceObject(value)) return []
  if (typeof value.rule_source_group === 'string') return [value.rule_source_group]
  return Object.values(value).flatMap((v) => sourceRefs(v, depth + 1))
}

/** The name checks both kinds share (rule_set/mod.rs:597-626 at v0.3.7): "duplicate or empty rule group name", the built-ins included. */
function groupName(entry: Obj, key: 'rule_group' | 'rule_source_group', out: FieldProblem[]) {
  const name = entry[key]
  if (name === '') out.push({ path: key, messageKey: msg('required') })
  else if (typeof name === 'string' && BUILT_IN_GROUPS.includes(name)) out.push({ path: key, messageKey: msg('rule.nameBuiltIn') })
}

/**
 * The checks for one `rule_group` entry: the name, then each rule's Match, action and chain.
 * shoes 0.3.7 holds only policies there: a bare string is refused, and a `{path}` item is a flat
 * source policy. `ctx` holds every rule group and rule-set group from all sources.
 */
export function ruleGroupRules(entry: Obj, ctx: RoutingContext): FieldProblem[] {
  const out: FieldProblem[] = []
  groupName(entry, 'rule_group', out)
  const { key, items, at } = groupItems(entry)
  // groups.rs:478-480 at v0.3.7: "rule group cannot be empty".
  if (items.length === 0) {
    out.push({ path: key, messageKey: msg('rule.groupEmpty') })
    return out
  }
  items.forEach((item, i) => {
    // groups.rs:490-494 at v0.3.7: "action-free file sources moved to rule_source_group; rule_group requires policy objects".
    if (typeof item === 'string') out.push({ path: at(i), messageKey: msg('rule.bareString') })
    else if (isObj(item)) policyRules(item, at(i), ctx, entry, out)
  })
  return out
}

/**
 * The checks for one `rule_source_group` entry (groups.rs:507-542 at v0.3.7): the name, shared
 * with the rule groups, then each item: a path or `{path}` source gets the source checks, any
 * other expression the mask checks, a `{rule_source_group}` in it naming another rule-set group
 * without a cycle.
 */
export function ruleSourceGroupRules(entry: Obj, ctx: RoutingContext): FieldProblem[] {
  const out: FieldProblem[] = []
  groupName(entry, 'rule_source_group', out)
  const { key, items, at } = groupItems(entry)
  // groups.rs:529-531 at v0.3.7: "rule source group cannot be empty".
  if (items.length === 0) {
    out.push({ path: key, messageKey: msg('rule.sourceGroupEmpty') })
    return out
  }
  items.forEach((item, i) => {
    if (typeof item === 'string') out.push(...ruleSourceRules(item, at(i), ctx))
    else maskRules(item, at(i), ctx, entry, out)
  })
  return out
}

/**
 * The rule groups a server's or TUN's `rules` (alias `rule`) name: each string item is a group
 * name (config/rule_visit.rs `rules`). shoes refuses an unknown one, "unknown rule group: <name>",
 * and a rule-set group, "'<name>' is a rule source group; reference it with masks:
 * {rule_source_group: <name>} and an action" (rule_set/mod.rs:627-640 at v0.3.7). `ruleGroups`
 * holds every rule group and rule-set group from all sources; the built-ins are always there.
 */
export function listenerRuleGroupRules(entry: Obj, ruleGroups: Map<string, Obj>): FieldProblem[] {
  const key = pick(entry, 'rules', 'rule')
  if (!key) return []
  const value = entry[key]
  const out: FieldProblem[] = []
  asList(value).forEach((item, i) => {
    if (typeof item !== 'string' || BUILT_IN_GROUPS.includes(item)) return
    const path = Array.isArray(value) ? join(key, String(i)) : key
    const group = ruleGroups.get(item)
    if (!group) out.push({ path, messageKey: msg('rule.unknownGroup'), params: { name: item } })
    else if (isSourceGroup(group)) out.push({ path, messageKey: msg('rule.groupIsSource'), params: { name: item } })
  })
  return out
}

/**
 * What shoes only warns about in a rule group: a block rule whose IP conditions don't resolve
 * can let traffic fall through (types/rules.rs:52-58).
 */
export function ruleGroupWarnings(entry: Obj): FieldProblem[] {
  const { items, at } = groupItems(entry)
  const out: FieldProblem[] = []
  items.forEach((rule, i) => {
    if (!isObj(rule) || !isRuleItem(rule) || rule.action !== 'block' || rule.no_resolve !== true) return
    const mk = pick(rule, 'masks', 'mask', 'conditions')
    if (mk && hasIp(rule[mk])) out.push({ path: join(at(i), 'no_resolve'), messageKey: msg('rule.blockNoResolve') })
  })
  return out
}

/**
 * What a remote source adds (rule_set/mod.rs:192-247 at v0.3.7): the URL, the interval and the
 * download's two keys. False when the URL is missing, so the format checks have nothing to read.
 */
function remoteSourceRules(o: Obj, at: (k: string) => string, ctx: RoutingContext | undefined, out: FieldProblem[]): boolean {
  const raw = typeof o.url === 'string' ? o.url : ''
  if (raw === '') {
    out.push({ path: at('url'), messageKey: msg('required') })
    return false
  }
  let url: URL | null = null
  try {
    url = new URL(raw)
  } catch {
    // mod.rs:226: "invalid rule source URL".
    out.push({ path: at('url'), messageKey: msg('rule.sourceUrl') })
  }
  // mod.rs:223-236: "rule source URL exceeds 8192 bytes", "rule source requires HTTP(S) without
  // credentials or fragment" (an empty `#` is a fragment too).
  if (url && (new TextEncoder().encode(raw).length > 8192 || !['http:', 'https:'].includes(url.protocol) || url.hostname === '' || url.username !== '' || url.password !== '' || raw.includes('#')))
    out.push({ path: at('url'), messageKey: msg('rule.sourceUrl') })
  // The panel's own rule: without a cache folder shoes downloads at every start, and can't start offline.
  else if (url && ctx?.ruleCacheDir === null) out.push({ path: at('url'), messageKey: msg('rule.sourceNeedsCache') })
  // mod.rs:192-210: "update_interval requires 1s to 365d, using s, m, h or d".
  if (present(o.update_interval)) {
    const m = typeof o.update_interval === 'string' ? /^(\d+)([smhd])$/.exec(o.update_interval) : null
    const secs = m ? Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2] as 's'] : 0
    if (!(secs >= 1 && secs <= 365 * 86400)) out.push({ path: at('update_interval'), messageKey: msg('rule.sourceInterval') })
  }
  // mod.rs:237-241: "remote rules require explicit download.client_chain and download.bootstrap_url".
  const download = isObj(o.download) ? o.download : {}
  const dl = (k: string) => join(at('download'), k)
  if (!present(download.client_chain) || download.client_chain === '') out.push({ path: dl('client_chain'), messageKey: msg('required') })
  const bootstrap = download.bootstrap_url
  if (typeof bootstrap !== 'string' || bootstrap === '') out.push({ path: dl('bootstrap_url'), messageKey: msg('required') })
  // A DNS URL must name its server by IP; anything without `://` names a DNS group
  // (rule_updater/http.rs `validate_literal_endpoints`, docs routing/remote-sources).
  else if (isUrlString(bootstrap) && !(parseDnsUrl(bootstrap)?.ip || bootstrap === 'system')) out.push({ path: dl('bootstrap_url'), messageKey: msg('rule.sourceBootstrap') })
  return url !== null
}

/**
 * The checks for one rule-set source at `path`: a path string, `{path, format, behavior, code,
 * attributes}` (src/rule_set/mod.rs:43-61), or a remote `{url, download, update_interval, …}`
 * (spec 28 B11). A string's problems sit on the string itself.
 */
export function ruleSourceRules(source: unknown, path: string, ctx?: RoutingContext): FieldProblem[] {
  const out: FieldProblem[] = []
  const o: Obj = typeof source === 'string' ? { path: source } : isObj(source) ? source : {}
  const at = (k: string) => (typeof source === 'string' ? path : join(path, k))
  if (isRemoteSource(o)) {
    if (!remoteSourceRules(o, at, ctx, out)) return out
  } else if (typeof o.path !== 'string' || o.path === '') {
    out.push({ path: at('path'), messageKey: msg('required') })
    return out
  }
  const file = sourceFileName(o)
  const ext = /\.([^./\\]+)$/.exec(file)?.[1].toLowerCase() ?? ''
  const written = typeof o.format === 'string' ? o.format : undefined
  // mod.rs:170-190 and :250-259: magic bytes, then the extension; a .dat never detects.
  if (!written && ext === 'dat') {
    out.push({ path: at('format'), messageKey: msg('rule.sourceDetect') })
    return out
  }
  const f = RULE_SOURCE_FORMATS.find((x) => (written ? x.format === written : x.extensions.includes(ext)))
  if (!f) return out
  const behavior = o.behavior
  if (present(behavior)) {
    // mod.rs:798-805: "behavior is only valid for Mihomo formats".
    if (f.behavior === 'none') out.push({ path: at('behavior'), messageKey: msg('rule.sourceBehavior') })
    // rule_set/mrs.rs:47-56: "unsupported MRS behavior (classical is not supported)".
    else if (f.behaviors && !f.behaviors.includes(behavior as 'domain')) out.push({ path: at('behavior'), messageKey: msg('rule.sourceMrsClassical') })
  } else if (f.behavior === 'required') {
    // mod.rs:845-852: "Mihomo YAML/text requires behavior".
    out.push({ path: at('behavior'), messageKey: msg('rule.sourceBehaviorRequired') })
  }
  const attributes = asList(o.attributes)
  if (!f.code) {
    // mod.rs:806-812: "code and attributes are only valid for DAT formats".
    if (present(o.code)) out.push({ path: at('code'), messageKey: msg('rule.sourceDatOnly') })
    if (attributes.length > 0) out.push({ path: at('attributes'), messageKey: msg('rule.sourceDatOnly') })
    return out
  }
  // mod.rs:854-863: "DAT sources require an explicit code".
  if (typeof o.code !== 'string' || o.code === '') out.push({ path: at('code'), messageKey: msg('rule.sourceCode') })
  // rule_set/geodata.rs:106-108: "GeoIP has no attribute filters".
  if (!f.attributes && attributes.length > 0) out.push({ path: at('attributes'), messageKey: msg('rule.sourceGeoipAttributes') })
  return out
}

// ---------------------------------------------------------------------------------------------
// DNS groups

export interface DnsUrl {
  scheme: DnsProtocol['scheme']
  /** The host without brackets; empty for `system`. */
  host: string
  port?: number
  path?: string
  /** The host is an IP literal. */
  ip: boolean
}

/**
 * A DNS server URL as shoes parses it (ParsedDnsUrl::parse_with_server_name,
 * src/dns/parsed.rs:176-250): `system`, or a known scheme with a host, and the scheme's port
 * when the URL has none. Null for anything shoes refuses.
 */
export function parseDnsUrl(url: string): DnsUrl | null {
  if (url === 'system') return { scheme: 'system', host: '', ip: false }
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(url)
  const proto = m ? DNS_PROTOCOLS.find((p) => p.scheme === m[1].toLowerCase() && p.scheme !== 'system') : undefined
  if (!proto) return null
  // No host between `://` and the path. shoes' url crate (WHATWG) reads `https:///dns-query`
  // as the host `dns-query`, but that's the form's blank server, its Host field empty: the
  // panel asks for the host rather than save a server named after its path.
  if (/^[^:]+:\/\/(?:[/?#]|$)/.test(url)) return null
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1')
  if (host === '') return null
  const out: DnsUrl = { scheme: proto.scheme, host, port: u.port ? Number(u.port) : proto.port, ip: !!parseIp(host) }
  if (proto.path !== undefined) out.path = u.pathname
  return out
}

/** DnsServerSpec::is_url_string (types/dns.rs:80-82): anything else names a DNS group. */
export const isUrlString = (s: string) => s === 'system' || s.includes('://')

/** The clients one hop holds, its groups expanded. */
function hopClients(hop: unknown, groups: Map<string, Obj>): Obj[] {
  if (typeof hop === 'string') return expandGroup(hop, groups)
  if (isObj(hop) && 'pool' in hop) return asList(hop.pool).flatMap((s) => hopClients(s, groups))
  return isObj(hop) ? [hop] : []
}

const protocolIs = (c: Obj, type: string) => isObj(c.protocol) && c.protocol.type === type

/**
 * Every chain direct only (validate.rs:1122-1125 at v0.3.7, composition.rs:87-97 direct_only):
 * each alternative one hop, every client in it direct.
 */
function directOnly(value: unknown, groups: Map<string, Obj>): boolean {
  return readChains(value, '').every((m) => m.hops.length === 1 && hopClients(m.hops[0], groups).every((c) => protocolIs(c, 'direct')))
}

/** chain_uses_wireguard (validate.rs:1187-1193 at v0.3.7), for any chain, after the groups expand. */
const usesWireguard = (value: unknown, groups: Map<string, Obj>) =>
  readChains(value, '').some((m) => m.hops.some((h) => hopClients(h, groups).some((c) => protocolIs(c, 'wireguard'))))

const serversOf = (group: Obj | undefined) => {
  if (!group) return []
  const key = pick(group, 'dns_servers', 'dns_server')
  return asList(key ? group[key] : undefined)
}

/** The servers a DNS group splices in, composition followed (validate.rs:918-938). */
function expandServers(name: string, groups: Map<string, Obj>, seen = new Set<string>()): unknown[] {
  if (seen.has(name)) return []
  seen.add(name)
  return serversOf(groups.get(name)).flatMap((s) => (typeof s === 'string' && !isUrlString(s) ? expandServers(s, groups, seen) : [s]))
}

/** Whether `from` reaches `to` through composition references. */
function reachesDns(from: string, to: string, groups: Map<string, Obj>, seen = new Set<string>()): boolean {
  if (from === to) return true
  if (seen.has(from)) return false
  seen.add(from)
  return serversOf(groups.get(from)).some((s) => typeof s === 'string' && !isUrlString(s) && reachesDns(s, to, groups, seen))
}

/** A fake IP value that turns it on: `true` or options (FakeIpConfig::options, fake_ip/options.rs:13-21). */
const fakeOn = (v: unknown) => v === true || isObj(v)

const DEFAULT_V4_RANGE = '198.18.0.0/15'
const DEFAULT_MAX_ENTRIES = 65_536
/** persistence.rs:10-16: (256 MiB - 4096) / 700 snapshot bytes per entry. */
const MAX_PERSISTENT_ENTRIES = Math.floor((256 * 1024 * 1024 - 4096) / 700)
const MAPPED: Net = { v6: true, n: 0xffffn << 32n, prefix: 96n }

/** The fake IP checks (fake_ip/pool.rs:28-194, responder.rs:135-154); returns the pool's valid ranges. */
function fakeIpRules(entry: Obj, ctx: RoutingContext, out: FieldProblem[]): Net[] {
  const value = entry.fake_ip
  const o: Obj = isObj(value) ? value : {}
  // options.rs:52-63: a missing ipv4_range is the default; null turns the family off.
  const sources: Array<[string, unknown, boolean]> = [
    ['ipv4_range', 'ipv4_range' in o ? o.ipv4_range : DEFAULT_V4_RANGE, false],
    ['ipv6_range', o.ipv6_range, true],
  ]
  if (sources.every(([, v]) => !present(v))) {
    // pool.rs:192-194: "fake IP requires at least one address family".
    out.push({ path: 'fake_ip', messageKey: msg('dns.fakeIpFamily') })
    return []
  }
  const ranges: Net[] = []
  let capacity = 0n
  let sound = true
  for (const [key, v, v6] of sources) {
    if (typeof v !== 'string') continue
    const at = join('fake_ip', key)
    const net = parseCidr(v)
    // pool.rs:28-38: "fake IP range must have the specified family and no host bits".
    if (!net || net.v6 !== v6 || net.n & ((1n << shift(net)) - 1n)) {
      out.push({ path: at, messageKey: msg('dns.fakeIpRange') })
      sound = false
      continue
    }
    // pool.rs:39-46: "fake IPv6 range must not overlap IPv4-mapped addresses".
    if (v6 && (contains(net, MAPPED) || contains(MAPPED, net))) {
      out.push({ path: at, messageKey: msg('dns.fakeIpMapped') })
      sound = false
      continue
    }
    // pool.rs:47-64: the network and base+1 are kept out, and IPv4's broadcast too.
    const count = (1n << shift(net)) - (v6 ? 2n : 3n)
    if (count < 1n) {
      out.push({ path: at, messageKey: msg('dns.fakeIpSmall') })
      sound = false
      continue
    }
    capacity += count
    ranges.push(net)
  }
  const max = typeof o.max_entries === 'number' ? o.max_entries : DEFAULT_MAX_ENTRIES
  // pool.rs:167-176: "fake IP max_entries must be positive and fit the address ranges".
  if (sound && (max <= 0 || BigInt(Math.floor(max)) > capacity)) {
    out.push({ path: 'fake_ip.max_entries', messageKey: msg('dns.fakeIpMaxEntries'), params: { capacity: capacity.toString() } })
  }
  if ('state_file' in o && o.state_file !== null) {
    const file = o.state_file
    // responder.rs:146-154: "fake DNS state_file must not be empty".
    if (file === '') out.push({ path: 'fake_ip.state_file', messageKey: msg('required') })
    // pool.rs:140-152: "fake DNS state_file suffix .lock is reserved for ownership locks".
    else if (typeof file === 'string' && /\.lock$/i.test(file)) out.push({ path: 'fake_ip.state_file', messageKey: msg('lockSuffix') })
    else if (typeof file === 'string') {
      // pool.rs:153-159: "persistent fake IP max_entries must not exceed …".
      if (max > MAX_PERSISTENT_ENTRIES) out.push({ path: 'fake_ip.max_entries', messageKey: msg('dns.fakeIpPersistMax'), params: { max: MAX_PERSISTENT_ENTRIES } })
      // validate.rs:329-340: "multiple fake DNS contexts own the same state_file" (PathBuf equality;
      // each file is locked when it opens, so `./x` and `x` collide at start too): compared resolved.
      for (const [name, g] of ctx.dnsGroups) {
        const theirs = isObj(g.fake_ip) ? g.fake_ip.state_file : undefined
        if (name !== entry.dns_group && typeof theirs === 'string' && theirs !== '' && samePath(theirs, file, ctx.configDir)) {
          out.push({ path: 'fake_ip.state_file', messageKey: msg('dns.stateFileShared'), params: { name } })
        }
      }
    }
  }
  // config/fake_dns.rs:40-78: a TUN's address or gateway inside the pool, base+1 excepted.
  for (const [key, tun] of ctx.tuns) {
    for (const k of ['address', 'destination']) {
      const raw = tun[k]
      const ip = typeof raw === 'string' ? parseIp(raw.split('/')[0]) : null
      if (!ip) continue
      const c = canonical(ip)
      if (ranges.some((r) => contains(r, c) && c.n !== r.n + 1n)) {
        out.push({ path: 'fake_ip', messageKey: msg('dns.tunOverlap'), params: { name: typeof tun.name === 'string' ? tun.name : key, ip: raw as string } })
      }
    }
  }
  return ranges
}

/** dns/builder.rs:905-924: a server's or bootstrap's IP inside this group's fake IP pool. */
function endpointInRange(url: DnsUrl | null, ranges: Net[], path: string, out: FieldProblem[]) {
  const ip = url?.ip ? parseIp(url.host) : null
  if (ip && ranges.some((r) => contains(r, canonical(ip)))) out.push({ path, messageKey: msg('dns.serverInRange'), params: { ip: url!.host } })
}

/** The checks for one DNS server object at `path` (DnsServerSpec::WithOptions, types/dns.rs:34-75). */
function serverRules(s: Obj, path: string, groups: Map<string, Obj>, ctx: RoutingContext, ranges: Net[], out: FieldProblem[]) {
  const url = typeof s.url === 'string' ? parseDnsUrl(s.url) : null
  // validate.rs:1081-1083: the URL must parse.
  if (typeof s.url === 'string' && !url) out.push({ path: join(path, 'url'), messageKey: msg('dns.url') })
  endpointInRange(url, ranges, join(path, 'url'), out)
  if ('native_cache_secs' in s) {
    // dns.rs:25-30: an explicit null is refused.
    if (s.native_cache_secs === null) out.push({ path: join(path, 'native_cache_secs'), messageKey: msg('dns.nativeCacheNull') })
    // validate.rs:1093-1098: "native_cache_secs is only supported for system DNS resolver".
    else if (url && url.scheme !== 'system') out.push({ path: join(path, 'native_cache_secs'), messageKey: msg('dns.nativeCacheSystem') })
  }
  // types/dns.rs:43-44 at v0.3.7: `client_chain`, alias `client_chains`.
  const chainKey = pick(s, 'client_chain', 'client_chains') ?? 'client_chain'
  const chain = s[chainKey]
  const routed = present(chain) && !(Array.isArray(chain) && chain.length === 0)
  const chainAt = join(path, chainKey)
  if (routed && url) {
    const proto = DNS_PROTOCOLS.find((p) => p.scheme === url.scheme)
    // validate.rs:1113-1120 at v0.3.7: "client_chain is not supported for system DNS resolver".
    if (proto?.route === 'none') out.push({ path: chainAt, messageKey: msg('dns.systemChain') })
    // validate.rs:1122-1140: "UDP DNS only supports direct client_chain", and H3 the same, for
    // any chain that isn't direct, alternatives included.
    // Otherwise each chain's hops by position (validate.rs:1101-1108 compiles each chain).
    else if (proto?.route === 'direct' && !directOnly(chain, ctx.clientGroups)) out.push({ path: chainAt, messageKey: msg('dns.directOnly'), params: { protocol: url.scheme } })
    else out.push(...chainProblems(chain, ctx.clientGroups, chainAt))
  }
  const bootstrap = typeof s.bootstrap_url === 'string' ? s.bootstrap_url : undefined
  // validate.rs:1143-1149: "WireGuard DNS requires a literal upstream IP and no bootstrap_url".
  if (routed && url && usesWireguard(chain, ctx.clientGroups) && ((url.scheme !== 'system' && !url.ip) || bootstrap !== undefined)) {
    out.push({ path: join(path, 'url'), messageKey: msg('dns.wireguardLiteral') })
  }
  if (bootstrap === undefined) return
  const at = join(path, 'bootstrap_url')
  if (groups.has(bootstrap)) {
    // validate.rs:652-685: "DNS bootstrap cannot depend on a WireGuard-routed group".
    const tunnel = expandServers(bootstrap, groups).some((x) => isObj(x) && usesWireguard(x[pick(x, 'client_chain', 'client_chains') ?? 'client_chain'], ctx.clientGroups))
    if (tunnel) out.push({ path: at, messageKey: msg('dns.bootstrapWireguard'), params: { name: bootstrap } })
    return
  }
  // validate.rs:1147-1166: "… contains hostname - must use IP address or dns_group name".
  const b = parseDnsUrl(bootstrap)
  if (!b || (b.scheme !== 'system' && !b.ip)) out.push({ path: at, messageKey: msg('dns.bootstrap') })
  else endpointInRange(b, ranges, at, out)
}

/**
 * A hosts name as shoes keys it (dns/mod.rs:40-57 at v0.3.7): one trailing dot dropped,
 * 1-253 characters, labels of letters, digits and `-` (not first or last), at most 63 each, and
 * never an IP; lowercased. Null when shoes refuses it.
 */
export function canonicalHostname(name: string): string | null {
  const n = name.endsWith('.') ? name.slice(0, -1) : name
  if (n === '' || n.length > 253 || parseIp(n)) return null
  const label = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
  return n.split('.').every((l) => label.test(l)) ? n.toLowerCase() : null
}

/**
 * The addresses a static host may not resolve to (config/fake_dns.rs:170-210, :283-290 at
 * v0.3.7): with any fake IP pool, every pool and every TUN endpoint; with none, the TUN
 * endpoints only while a TUN routes or hijacks DNS (`auto_route`, `dns_hijack: true`).
 * A TUN's endpoints are its address, destination and `addresses` (fake_dns.rs:31-37).
 */
function reservedForHosts(pools: Net[], tuns: Map<string, Obj>): Net[] {
  const endpoints: Net[] = []
  let guarded = false
  for (const tun of tuns.values()) {
    if (tun.auto_route === true || tun.dns_hijack === true) guarded = true
    const raw = [tun.address, tun.destination, ...asList(tun.addresses)]
    for (const v of raw) {
      const ip = typeof v === 'string' ? parseIp(v.split('/')[0]) : null
      if (ip) {
        const c = canonical(ip)
        endpoints.push({ ...c, prefix: c.v6 ? 128n : 32n })
      }
    }
  }
  if (pools.length) return [...pools, ...endpoints]
  return guarded ? endpoints : []
}

/**
 * Whether shoes reserves `ip` (an IP literal) given every DNS group and TUN: in a fake IP pool, or
 * a TUN endpoint while one is guarded (reservedForHosts). For the NTP server, which shoes checks
 * the same way (config/fake_dns.rs:182-189, :222-224 at v0.3.7). False for anything not an IP.
 */
export function reservedAddress(ip: string, dnsGroups: Map<string, Obj>, tuns: Map<string, Obj>): boolean {
  const parsed = parseIp(ip)
  if (!parsed) return false
  const pools = [...dnsGroups.values()].flatMap((g) => poolRanges(g))
  const c = canonical(parsed)
  return reservedForHosts(pools, tuns).some((r) => contains(r, c))
}

/** A group's fake IP pools as shoes would build them, for the hosts overlap (lenient: no checks). */
function poolRanges(g: Obj | undefined): Net[] {
  const v = g?.fake_ip
  if (!fakeOn(v)) return []
  const o: Obj = isObj(v) ? v : {}
  const texts = ['ipv4_range' in o ? o.ipv4_range : DEFAULT_V4_RANGE, o.ipv6_range]
  return texts.flatMap((t) => (typeof t === 'string' ? [parseCidr(t)].filter((n): n is Net => n !== null) : []))
}

/**
 * The static hosts of a DNS group (StaticHosts, dns/hosts.rs:22-64 at v0.3.7): a map of
 * hostname to one IP or a list. "invalid hosts hostname", "duplicate hosts hostname" (after
 * canonicalising), "unspecified hosts address", and config/fake_dns.rs:170-300's "static hosts
 * address overlaps an active fake IP range or TUN endpoint" for an address in `reserved`. An
 * empty list is flagged as required (the panel is stricter, as for an empty name).
 */
function hostsRules(value: unknown, path: string, reserved: Net[], out: FieldProblem[]) {
  if (!isObj(value)) return
  const seen = new Map<string, string>()
  for (const [name, ips] of Object.entries(value)) {
    const at = join(path, name)
    const key = canonicalHostname(name)
    if (!key) out.push({ path: at, messageKey: msg('dns.hostsName'), params: { name } })
    else if (seen.has(key)) out.push({ path: at, messageKey: msg('dns.hostsDuplicate'), params: { name, other: seen.get(key)! } })
    else seen.set(key, name)
    const list = Array.isArray(ips) ? ips : [ips]
    if (Array.isArray(ips) && ips.length === 0) out.push({ path: at, messageKey: msg('required') })
    list.forEach((ip, i) => {
      const ipAt = Array.isArray(ips) ? join(at, String(i)) : at
      if (ip === '') return out.push({ path: ipAt, messageKey: msg('required') })
      const parsed = typeof ip === 'string' ? parseIp(ip) : null
      // The schema flags a value that isn't an IP; the field rules name it for the card.
      if (!parsed) return out.push({ path: ipAt, messageKey: msg('dns.hostsIp') })
      const c = canonical(parsed)
      if (c.n === 0n) out.push({ path: ipAt, messageKey: msg('dns.hostsUnspecified') })
      else if (reserved.some((r) => contains(r, c))) out.push({ path: ipAt, messageKey: msg('dns.hostsReserved'), params: { ip: String(ip) } })
    })
  }
}

/**
 * The checks for one `dns_group` entry: at least one server, composition, each server's URL,
 * route, bootstrap and options, and fake IP. `ctx` holds every DNS group, client group and TUN
 * from all sources.
 */
export function dnsGroupRules(entry: Obj, ctx: RoutingContext): FieldProblem[] {
  const out: FieldProblem[] = []
  const own = typeof entry.dns_group === 'string' ? entry.dns_group : ''
  if (entry.dns_group === '') out.push({ path: 'dns_group', messageKey: msg('required') })
  const groups = new Map(ctx.dnsGroups)
  if (own) groups.set(own, entry)
  const ranges = fakeOn(entry.fake_ip) ? fakeIpRules(entry, ctx, out) : []
  // Every group's pool counts, this one's as written now (config/fake_dns.rs:174-181).
  const pools = [...ranges, ...[...groups].filter(([name]) => name !== own).flatMap(([, g]) => poolRanges(g))]
  hostsRules(entry.hosts, 'hosts', reservedForHosts(pools, ctx.tuns), out)
  const key = pick(entry, 'dns_servers', 'dns_server') ?? 'dns_servers'
  const value = entry[key]
  const servers = asList(value)
  // dns/builder.rs:998-999: "no DNS servers configured".
  if (servers.length === 0) out.push({ path: key, messageKey: msg('dns.serversEmpty') })
  servers.forEach((s, i) => {
    const at = Array.isArray(value) ? join(key, String(i)) : key
    if (isObj(s)) serverRules(s, at, groups, ctx, ranges, out)
    else if (typeof s === 'string' && isUrlString(s)) {
      const url = parseDnsUrl(s)
      if (!url) out.push({ path: at, messageKey: msg('dns.url') })
      endpointInRange(url, ranges, at, out)
    } else if (typeof s === 'string') {
      const target = groups.get(s)
      // validate.rs:885-906: "DNS group '<g>' references unknown group '<r>'".
      if (!target) out.push({ path: at, messageKey: msg('dns.unknownGroup'), params: { name: s } })
      // validate.rs:909-915: "Circular dependency detected in DNS groups (composition)".
      else if (own && reachesDns(s, own, groups)) out.push({ path: at, messageKey: msg('dns.cycle'), params: { name: s } })
      // validate.rs:340-363: composing a fake IP group needs a fake_ip policy here (false counts).
      else if (!present(entry.fake_ip) && fakeOn(target.fake_ip)) out.push({ path: at, messageKey: msg('dns.composeFakeIp'), params: { name: s } })
    }
  })
  return out
}

/**
 * What the DNS form only warns about: a server named by hostname without a bootstrap. shoes
 * asks for IPs (types/dns.rs:38) but no check enforces it; resolving it needs another resolver.
 */
export function dnsGroupWarnings(entry: Obj): FieldProblem[] {
  const out: FieldProblem[] = []
  const key = pick(entry, 'dns_servers', 'dns_server') ?? 'dns_servers'
  const value = entry[key]
  asList(value).forEach((s, i) => {
    const at = Array.isArray(value) ? join(key, String(i)) : key
    const url = typeof s === 'string' && isUrlString(s) ? parseDnsUrl(s) : isObj(s) && typeof s.url === 'string' ? parseDnsUrl(s.url) : null
    if (!url || url.ip || url.scheme === 'system' || (isObj(s) && present(s.bootstrap_url))) return
    out.push({ path: isObj(s) ? join(at, 'url') : at, messageKey: msg('dns.hostnameNoBootstrap') })
  })
  return out
}

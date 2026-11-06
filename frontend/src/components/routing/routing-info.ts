// What the Routing page derives from `GET entries` rows (specs/27-protocol-forms.md, "Stage 4",
// Routing): every rule group and DNS group by name, a group's kind and one-line summary, and the
// entries that use a group, found by shape as the Exits page finds an exit's. Facts from shoes
// v0.3.6: a listener's `rules` (alias `rule`) and a target's `override_rules` (alias
// `override_rule`) name policy groups (src/config/types/server.rs:183, :400, :453, :463, :679);
// a `{rule_group: <name>}` mask names a source group (src/rules/config.rs:49); a listener's
// `dns: {servers}` (alias `server`) and a DNS group's `dns_servers` (alias `dns_server`) hold
// server specs, where a plain string may name a group, and `bootstrap_url` may too
// (src/config/types/dns.rs:35-93, :189-211).
import { entriesByName } from '../listeners/listener-info'
import { isSourceItem, ruleGroupKind } from '../../forms/routing-rules'
import { t } from '../../i18n'
import type { EntryRow } from '../../types/hub'

export { ruleGroupKind }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const pick = (o: Obj, ...keys: string[]) => keys.find((k) => Object.hasOwn(o, k))

/** Every rule group shoes reads, by name, from every source (a disabled panel row isn't rendered). */
export const ruleGroups = (rows: EntryRow[]) => entriesByName(rows, 'rule_group')
/** Every DNS group shoes reads, by name, from every source. */
export const dnsGroups = (rows: EntryRow[]) => entriesByName(rows, 'dns_group')

/** A rule group's items as written: `rules` or its alias `rule`, one value or a list. */
export function ruleItems(entry: Obj | null): unknown[] {
  if (!entry) return []
  const key = pick(entry, 'rules', 'rule')
  return key ? asList(entry[key]) : []
}

/** A DNS group's servers as written: `dns_servers` or its alias `dns_server`. */
export function dnsItems(entry: Obj | null): unknown[] {
  if (!entry) return []
  const key = pick(entry, 'dns_servers', 'dns_server')
  return key ? asList(entry[key]) : []
}

/** Whether a rule group is a rule-set files group: what Reload shoes is for. */
export const isSourceRow = (r: EntryRow) => r.kind === 'rule_group' && ruleGroupKind(r.entry ?? undefined) === 'source'

/** The first hop of a rule's chain when it isn't `direct`: the exit it goes through. */
function exitOf(rule: Obj): string | null {
  if (rule.action === 'block') return null
  // A hop is a group name, an inline client, or a pool of them (a list).
  let hop: unknown = asList(rule.client_chain ?? rule.client_chains)[0]
  if (Array.isArray(hop)) hop = hop[0]
  if (hop === undefined || hop === 'direct') return null
  if (typeof hop === 'string') return hop
  return isObj(hop) && typeof hop.name === 'string' && hop.name ? hop.name : t('routing.summary.inline')
}

const FORMAT_LABELS: Record<string, string> = {
  srs: 'SRS',
  mrs: 'MRS',
  singbox_json: 'sing-box JSON',
  mihomo_yaml: 'Mihomo YAML',
  mihomo_text: 'Mihomo text',
  geosite_dat: 'geosite',
  geoip_dat: 'geoip',
}

/** A file's format: as written, else by extension (as shoes detects it, rule_set/mod.rs:93-116). */
function formatOf(item: unknown): string | null {
  const format = isObj(item) && typeof item.format === 'string' ? item.format : null
  if (format) return FORMAT_LABELS[format] ?? format
  const path = typeof item === 'string' ? item : isObj(item) && typeof item.path === 'string' ? item.path : ''
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
  return ext ? ext : null
}

/** A DNS server spec in a line: its URL, or the group it names. */
function serverLine(spec: unknown): string {
  if (typeof spec === 'string') return spec
  if (isObj(spec) && typeof spec.url === 'string') return spec.url
  return '?'
}

/**
 * A group in one line: `3 rules · 1 through nl`, `2 files · geosite`,
 * `https://1.1.1.1/dns-query · fake IP`.
 */
export function summary(entry: Obj | null, kind: 'rule_group' | 'dns_group'): string {
  if (!entry) return ''
  if (kind === 'dns_group') {
    const servers = dnsItems(entry)
    const parts: string[] = []
    if (servers.length) {
      const first = serverLine(servers[0])
      parts.push(servers.length > 1 ? t('routing.summary.more', { first, n: servers.length - 1 }) : first)
    } else parts.push(t('routing.summary.noServers'))
    const fake = entry.fake_ip
    if (fake === true || isObj(fake)) parts.push(t('routing.summary.fakeIp'))
    return parts.join(' · ')
  }
  const items = ruleItems(entry)
  const groupKind = ruleGroupKind(entry)
  if (groupKind === 'empty') return t('routing.summary.empty')
  if (groupKind === 'mixed') return t('routing.summary.mixed')
  if (groupKind === 'source') {
    const formats = [...new Set(items.map(formatOf).filter((f): f is string => f !== null))]
    return [t('routing.summary.files', { n: items.length }, items.length), ...formats].join(' · ')
  }
  const rules = items.filter(isObj)
  const parts = [t('routing.summary.rules', { n: rules.length }, rules.length)]
  const exits = rules.map(exitOf).filter((e): e is string => e !== null)
  if (exits.length) {
    const names = [...new Set(exits)]
    const through = names.length === 1 ? names[0] : t('routing.summary.exits')
    parts.push(t('routing.summary.through', { n: exits.length, name: through }, exits.length))
  }
  const blocks = rules.filter((r) => r.action === 'block').length
  if (blocks) parts.push(t('routing.summary.blocks', { n: blocks }, blocks))
  return parts.join(' · ')
}

/** Whether a selection (`rules`, `override_rules`) names the group: a plain string in it. */
const namesGroup = (v: unknown, name: string) => asList(v).some((x) => x === name)

/** Whether `v` holds a `{rule_group: name}` mask anywhere. */
function hasMask(v: unknown, name: string, depth = 0): boolean {
  if (depth > 32) return false
  if (Array.isArray(v)) return v.some((x) => hasMask(x, name, depth + 1))
  if (!isObj(v)) return false
  if (v.rule_group === name) return true
  return Object.values(v).some((x) => hasMask(x, name, depth + 1))
}

/** Whether a listener's or target's rules, at any depth, name the policy group `name`. */
function rulesName(v: unknown, name: string, depth = 0): boolean {
  if (depth > 32) return false
  if (Array.isArray(v)) return v.some((x) => rulesName(x, name, depth + 1))
  if (!isObj(v)) return false
  for (const [k, x] of Object.entries(v)) {
    if ((k === 'rules' || k === 'rule' || k === 'override_rules' || k === 'override_rule') && namesGroup(x, name)) return true
    if (rulesName(x, name, depth + 1)) return true
  }
  return false
}

/** Whether a list of DNS server specs names the DNS group `name`, as a member or a bootstrap. */
const specsName = (specs: unknown[], name: string) =>
  specs.some((s) => s === name || (isObj(s) && s.bootstrap_url === name))

/** Whether a listener's or TUN's `dns`, at any depth, names the DNS group `name`. */
function dnsNames(v: unknown, name: string, depth = 0): boolean {
  if (depth > 32) return false
  if (Array.isArray(v)) return v.some((x) => dnsNames(x, name, depth + 1))
  if (!isObj(v)) return false
  for (const [k, x] of Object.entries(v)) {
    if (k === 'dns' && isObj(x)) {
      const key = pick(x, 'servers', 'server')
      if (key && specsName(asList(x[key]), name)) return true
    }
    if (dnsNames(x, name, depth + 1)) return true
  }
  return false
}

/** Whether one row's entry uses the group `name` of `kind`. */
function uses(r: EntryRow, kind: 'rule_group' | 'dns_group', name: string): boolean {
  const e = r.entry
  if (!e) return false
  if (kind === 'rule_group') {
    if (r.kind === 'rule_group') {
      // A policy group's rules may mask a source group; a group's items are never names
      // (a string there is a file path, groups.rs:466-472).
      if (e.rule_group === name) return false
      return ruleItems(e).some((item) => !isSourceItem(item) && isObj(item) && hasMask(item.masks ?? item.mask, name))
    }
    if (r.kind === 'dns_group') return false
    return rulesName(e, name) || hasMask(e, name)
  }
  if (r.kind === 'dns_group') return e.dns_group !== name && specsName(dnsItems(e), name)
  if (r.kind === 'rule_group') return false
  return dnsNames(e, name)
}

/** The rows of every source whose entry uses the group `name` of `kind` (not the group itself). */
export function usedBy(rows: EntryRow[], kind: 'rule_group' | 'dns_group', name: string): EntryRow[] {
  return rows.filter((r) => uses(r, kind, name))
}

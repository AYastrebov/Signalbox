// Field rules for the singletons: `global_settings` and `cache_file_path`
// (specs/27-protocol-forms.md, "Stage 4", Global; spec 28). Each rule cites where shoes v0.3.7
// refuses the case, by path under src/. The ranges come from GLOBAL_LIMIT_FIELDS, the registry's
// copy of the schema's.
import { globalSettingsOf } from './entry-kinds'
import { isObj } from './field-shape'
import { resolvePath } from '../lib/paths'
import { GLOBAL_LIMIT_FIELDS } from './registry'
import { isUrlString, reservedAddress } from './routing-rules'
import { parseIp } from '../utils/ip'
import type { FieldProblem } from './rules'

type Obj = Record<string, unknown>

/** What the cache check looks across. */
export interface GlobalContext {
  /** Every DNS group from all sources, for the fake IP state files and pools. */
  dnsGroups: Map<string, Obj>
  /** Every TUN from all sources, whose endpoints the NTP server may not be. */
  tuns?: Map<string, Obj>
  /** The hub's config dir, which shoes runs in: relative paths resolve against it. */
  configDir?: string
}

const msg = (key: string) => `forms.problem.${key}`

/**
 * The limits' checks for a `{global_settings: {...}}` entry, or one written `global_limits`
 * (GlobalLimits::validate, config/types/global.rs:83-150 at v0.3.7). shoes' messages start
 * `global_settings.` under either name ("global_settings.max_connections must be in 1..=…; omit
 * it for unlimited"), and the paths are the form's, under `global_settings`. An absent or null
 * key is shoes' default; the schema covers types.
 */
export function globalLimitsRules(entry: Obj): FieldProblem[] {
  const out: FieldProblem[] = []
  const value = globalSettingsOf(entry)
  const limits = isObj(value) ? value : {}
  for (const f of GLOBAL_LIMIT_FIELDS) {
    const v = limits[f.key]
    if (typeof v !== 'number' || !Number.isInteger(v)) continue
    const path = `global_settings.${f.key}`
    // global.rs:83-110: an admission cap of 0 is refused: "omit it for unlimited".
    if (v === 0 && f.min === 1 && f.default === undefined) out.push({ path, messageKey: msg('global.unlimited') })
    // global.rs:111-150: "must be in <min>..=<max>", reload_grace_secs "at most 86400".
    else if (v < f.min || (f.max !== undefined && v > f.max)) out.push({ path, messageKey: msg('global.range'), params: { min: f.min, max: f.max ?? '∞' } })
  }
  return out
}

/**
 * The checks for a `{cache_file_path: <path>}` entry: a file name that doesn't end in `.lock`
 * (config/types/clash_api.rs:150-160), and no file a fake IP `state_file` owns, or its lock
 * (control/validation.rs:8-27; neither can end in `.lock`, so the locks overlap only when the
 * files do).
 */
export function cacheFileRules(entry: Obj, ctx: GlobalContext): FieldProblem[] {
  const v = entry.cache_file_path
  const path = 'cache_file_path'
  if (typeof v !== 'string' || v === '' || v.endsWith('/')) return [{ path, messageKey: msg('global.cacheName') }]
  if (v.endsWith('.lock')) return [{ path, messageKey: msg('lockSuffix') }]
  // store.rs absolute_path (:47-59): the files compare resolved.
  const own = resolvePath(v, ctx.configDir)
  for (const [name, g] of ctx.dnsGroups) {
    const file = isObj(g.fake_ip) ? g.fake_ip.state_file : undefined
    if (typeof file === 'string' && file !== '' && resolvePath(file, ctx.configDir) === own) {
      return [{ path, messageKey: msg('global.cacheOverlap'), params: { name } }]
    }
  }
  return []
}

/**
 * `host:port` as NetLocation::from_str reads it with no default port (address.rs:120-140 at
 * v0.3.7): the port after the last `:`, an IPv6 literal in brackets. Null when shoes refuses it.
 */
function netLocation(text: string): { host: string; port: number } | null {
  const i = text.lastIndexOf(':')
  if (i < 0 || !/^\d{1,5}$/.test(text.slice(i + 1))) return null
  const port = Number(text.slice(i + 1))
  let host = text.slice(0, i)
  if (port > 65535 || host === '') return null
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  else if (host.includes(':')) return null
  return { host, port }
}

/**
 * The NTP server's checks (NtpConfig::validate, config/types/ntp.rs:26-56 at v0.3.7): host:port
 * with a port ("server port must be nonzero"), and an IP literal must be unicast ("server must
 * be a unicast address": not unspecified, multicast or 255.255.255.255). config/fake_dns.rs:
 * 182-189 refuses one in a fake IP pool or on a guarded TUN endpoint ("NTP server overlaps …").
 * The intervals' ranges are the schema's.
 */
function ntpRules(ntp: unknown, ctx: GlobalContext | undefined, out: FieldProblem[]) {
  if (!isObj(ntp) || typeof ntp.server !== 'string') return
  const path = 'global_settings.ntp.server'
  if (ntp.server === '') return void out.push({ path, messageKey: msg('required') })
  const loc = netLocation(ntp.server)
  if (!loc) return void out.push({ path, messageKey: msg('global.ntpServer') })
  if (loc.port === 0) return void out.push({ path, messageKey: msg('global.ntpPort') })
  const ip = parseIp(loc.host)
  if (!ip) return
  const v4 = ip.v6 && ip.n >> 32n === 0xffffn ? ip.n & 0xffffffffn : ip.v6 ? null : ip.n
  const unicast = v4 !== null ? v4 !== 0n && v4 >> 28n !== 0xen && v4 !== 0xffffffffn : ip.n !== 0n && ip.n >> 120n !== 0xffn
  if (!unicast) out.push({ path, messageKey: msg('global.ntpUnicast') })
  else if (ctx && reservedAddress(loc.host, ctx.dnsGroups, ctx.tuns ?? new Map())) out.push({ path, messageKey: msg('global.ntpReserved'), params: { ip: loc.host } })
}

/**
 * The rule cache directory (rule_set/mod.rs:544-586 at v0.3.7): not empty ("rule_cache_dir must
 * not be empty"), and once a relative path is anchored to the config dir, absolute with a final
 * component and no `..` ("rule_cache_dir must be an absolute directory without parent
 * traversal"). Whether the directory is world-writable only the disk shows (rule_updater/
 * install.rs:494).
 */
function ruleCacheDirRules(dir: unknown, out: FieldProblem[]) {
  if (typeof dir !== 'string') return
  const path = 'global_settings.rule_cache_dir'
  if (dir === '') return void out.push({ path, messageKey: msg('required') })
  const parts = dir.split('/')
  if (parts.includes('..') || /^\/+$/.test(dir)) out.push({ path, messageKey: msg('global.ruleCacheDir') })
}

/**
 * The default DNS (spec 28 B4): a group it names must exist, as for a listener's `dns`
 * (validate.rs:1050-1060 at v0.3.7, "unknown dns_group in global_settings.default_dns"). The rest of its shape is a
 * listener's DNS, which shoes checks the same way.
 */
function defaultDnsRules(dns: unknown, ctx: GlobalContext | undefined, out: FieldProblem[]) {
  if (!ctx || !isObj(dns)) return
  const key = 'servers' in dns ? 'servers' : 'server' in dns ? 'server' : null
  if (!key) return
  const v = dns[key]
  const list = Array.isArray(v) ? v : [v]
  list.forEach((s, i) => {
    if (typeof s !== 'string' || isUrlString(s) || ctx.dnsGroups.has(s)) return
    const path = `global_settings.default_dns.${key}${Array.isArray(v) ? `.${i}` : ''}`
    out.push({ path, messageKey: msg('dns.unknownGroup'), params: { name: s } })
  })
}

/**
 * Every check of a `{global_settings: {...}}` entry (or one written `global_limits`): the limits,
 * the NTP server and the rule cache directory. `ctx` holds the DNS groups and TUNs from all
 * sources, for the NTP server's reserved addresses.
 */
export function globalSettingsRules(entry: Obj, ctx?: GlobalContext): FieldProblem[] {
  const out = globalLimitsRules(entry)
  const value = globalSettingsOf(entry)
  if (!isObj(value)) return out
  ntpRules(value.ntp, ctx, out)
  defaultDnsRules(value.default_dns, ctx, out)
  ruleCacheDirRules(value.rule_cache_dir, out)
  return out
}

// Field rules for the singletons: `global_settings` and `cache_file_path`
// (specs/27-protocol-forms.md, "Stage 4", Global; spec 28). The limits' rules cite where shoes
// v0.3.7 refuses the case, by path under src/; the cache's, v0.3.6, unchanged in 0.3.7. The ranges come from GLOBAL_LIMIT_FIELDS, the registry's copy of the
// schema's.
import { globalSettingsOf } from './entry-kinds'
import { isObj } from './field-shape'
import { resolvePath } from '../lib/paths'
import { GLOBAL_LIMIT_FIELDS } from './registry'
import type { FieldProblem } from './rules'

type Obj = Record<string, unknown>

/** What the cache check looks across. */
export interface GlobalContext {
  /** Every DNS group from all sources, for the fake IP state files. */
  dnsGroups: Map<string, Obj>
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

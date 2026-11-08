// The entry kinds a form edits, and the schema def each validates against. Kept apart from
// validate.ts so code that only needs the names doesn't pull in the generated validators.
import { withWrappedMembers } from './group-members'

/**
 * The entry kinds a form edits, named as the hub's entry kinds (managed.rs `entry_kind`):
 * a listener, a TUN, an exit (client group), and stage 4's rule group, rule-set group
 * (`rule_source_group`, shoes 0.3.7's group of rule-set files), DNS group,
 * certificate source, PEM, global settings (`global_settings`, which an old `global_limits` entry
 * is too) and selection cache (`cache_file`, an entry holding `cache_file_path`).
 */
export type EntryKind =
  | 'server'
  | 'tun'
  | 'client_group'
  | 'rule_source_group'
  | 'rule_group'
  | 'dns_group'
  | 'certificate_source'
  | 'pem'
  | 'global_settings'
  | 'cache_file'

/** Each kind's `$defs` entry in the pinned schema (tools/gen-entry-validator.mjs compiles the same list). */
export const ENTRY_DEFS = {
  server: 'serverEntry',
  tun: 'tunEntry',
  client_group: 'clientGroupEntry',
  rule_source_group: 'ruleSourceGroupEntry',
  rule_group: 'ruleGroupEntry',
  dns_group: 'dnsGroupEntry',
  certificate_source: 'certificateSourceEntry',
  pem: 'pemEntry',
  // shoes 0.3.7 reads `global_limits` as an alias of `global_settings` (groups.rs:712-730).
  global_settings: 'globalSettingsEntry',
  cache_file: 'cacheFileEntry',
} as const satisfies Record<EntryKind, string>

type Obj = Record<string, unknown>

/**
 * shoes 0.3.7 reads `global_limits` as the old name of `global_settings` (groups.rs:712-730) and
 * warns that it is going; the hub refuses to write it (entries.rs `require_form_kind`). The entry
 * as the panel writes it: a `global_limits` key renamed `global_settings`, in its place among the
 * keys, its value kept (the hub's Adopt does the same). Any other entry comes back as it is.
 */
export function withCurrentKeys(entry: Obj): Obj {
  if (!('global_limits' in entry)) return entry
  return Object.fromEntries(Object.entries(entry).map(([k, v]) => [k === 'global_limits' ? 'global_settings' : k, v]))
}

/**
 * The entry as a form or a toggle writes it: withCurrentKeys, and a client group's members
 * under `client_chains`, each its own `{chain: […]}` alternative (withWrappedMembers): shoes 0.3.7
 * still reads `client_proxies` but the panel never writes it (spec 28, Exits). The review diff
 * shows the respelling. Adopt only renames `global_limits`, as the hub does.
 */
export function asWritten(entry: Obj): Obj {
  return withWrappedMembers(withCurrentKeys(entry))
}

/** A global settings entry's value, under either name: `null` or absent is shoes' defaults. */
export const globalSettingsOf = (entry: Obj | null | undefined): unknown => entry?.global_settings ?? entry?.global_limits

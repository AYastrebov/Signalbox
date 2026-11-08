// The entry kinds a form edits, and the schema def each validates against. Kept apart from
// validate.ts so code that only needs the names doesn't pull in the generated validators.

/**
 * The entry kinds a form edits, named as the hub's entry kinds (managed.rs `entry_kind`):
 * a listener, a TUN, an exit (client group), and stage 4's rule group, DNS group,
 * certificate source, PEM, global limits and selection cache (`cache_file`, an entry
 * holding `cache_file_path`).
 */
export type EntryKind =
  | 'server'
  | 'tun'
  | 'client_group'
  | 'rule_group'
  | 'dns_group'
  | 'certificate_source'
  | 'pem'
  | 'global_limits'
  | 'cache_file'

/** Each kind's `$defs` entry in the pinned schema (tools/gen-entry-validator.mjs compiles the same list). */
export const ENTRY_DEFS = {
  server: 'serverEntry',
  tun: 'tunEntry',
  client_group: 'clientGroupEntry',
  rule_group: 'ruleGroupEntry',
  dns_group: 'dnsGroupEntry',
  certificate_source: 'certificateSourceEntry',
  pem: 'pemEntry',
  // shoes 0.3.7 reads `global_limits` as an alias of `global_settings` (groups.rs:712-730).
  global_limits: 'globalSettingsEntry',
  cache_file: 'cacheFileEntry',
} as const satisfies Record<EntryKind, string>

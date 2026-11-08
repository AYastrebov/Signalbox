import { alias, main, more } from '../fields'
import type { FieldSpec } from '../types'

/**
 * A `client_group` entry: an exit (src/config/types/groups.rs:143-233 at v0.3.7). `default` is
 * for selectors; `url`, `interval`, `timeout`, `tolerance` and `lazy` for URL tests, which need
 * `url`. The form shows each with its type. The members are `client_chains`, each a
 * `{chain: […]}` alternative (MembersSection); the deprecated `client_proxies` is read and saved
 * as `client_chains` (forms/group-members.ts `withWrappedMembers`).
 */
export const CLIENT_GROUP_FIELDS: FieldSpec[] = [
  main('client_group', { label: 'groupName', help: true }),
  main('type', { label: 'groupType', help: true }),
  main('client_chains', { label: 'groupMembers', help: true }),
  alias('client_chain', 'client_chains', 'groupMembers'),
  main('default', { label: 'groupDefault', help: true }),
  main('url', { label: 'probeUrl', help: true }),
  more('interval', { label: 'probeInterval', help: true }),
  more('timeout', { label: 'probeTimeout', help: true }),
  more('tolerance', { label: 'probeTolerance', help: true }),
  more('lazy', { label: 'probeLazy', help: true }),
]

/** The probe URL a new URL test starts with: Google's empty 204 answer. */
export const PROBE_URL = 'https://www.gstatic.com/generate_204'

/**
 * Each group type's own keys (groups.rs:205-219 at v0.3.7): shoes refuses them on any other
 * type. Round robin has none.
 */
export const GROUP_TYPE_KEYS: Record<string, string[]> = {
  'round-robin': [],
  selector: ['default'],
  'url-test': ['url', 'interval', 'timeout', 'tolerance', 'lazy'],
}

/**
 * What a group of each type starts with: a URL test needs `url` (groups.rs:223); the interval
 * is shoes' default, written so it's visible.
 */
export function groupPrefill(type: string): Record<string, unknown> {
  if (type === 'url-test') return { url: PROBE_URL, interval: 300 }
  return {}
}

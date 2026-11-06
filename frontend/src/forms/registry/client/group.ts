import { alias, main, more } from '../fields'
import type { FieldSpec } from '../types'

/**
 * A `client_group` entry: an exit. `default` is for selectors; `url`, `interval`, `timeout`,
 * `tolerance` and `lazy` for URL tests, which need `url`; `health_check` for fallbacks, which
 * need it (src/config/types/groups.rs:70-140 at v0.3.6). The form shows each with its type.
 */
export const CLIENT_GROUP_FIELDS: FieldSpec[] = [
  main('client_group', { label: 'groupName', help: true }),
  main('type', { label: 'groupType', help: true }),
  main('client_proxies', { label: 'groupMembers', help: true }),
  alias('client_proxy', 'client_proxies'),
  main('default', { label: 'groupDefault', help: true }),
  main('url', { label: 'probeUrl', help: true }),
  main('health_check', { help: true }),
  more('interval', { label: 'probeInterval', help: true }),
  more('timeout', { label: 'probeTimeout', help: true }),
  more('tolerance', { label: 'probeTolerance', help: true }),
  more('lazy', { label: 'probeLazy', help: true }),
]

/** A fallback group's `health_check` (HealthCheckConfig, src/config/types/groups.rs:44-60). */
export const HEALTH_CHECK_FIELDS: FieldSpec[] = [
  main('url', { label: 'probeUrl', help: true }),
  main('interval_secs', { label: 'checkInterval', help: true }),
  more('timeout_ms', { label: 'checkTimeout', help: true }),
  more('expected_status', { help: true }),
]

/** The probe URL a new URL test or fallback starts with: Google's empty 204 answer. */
export const PROBE_URL = 'https://www.gstatic.com/generate_204'

/**
 * Each group type's own keys (src/config/types/groups.rs:100-117 at v0.3.6): shoes refuses
 * them on any other type. Round robin has none.
 */
export const GROUP_TYPE_KEYS: Record<string, string[]> = {
  'round-robin': [],
  selector: ['default'],
  'url-test': ['url', 'interval', 'timeout', 'tolerance', 'lazy'],
  fallback: ['health_check'],
}

/**
 * What a group of each type starts with: a URL test needs `url` and a fallback `health_check`
 * (groups.rs:118-136); the interval is shoes' default, written so it's visible.
 */
export function groupPrefill(type: string): Record<string, unknown> {
  if (type === 'url-test') return { url: PROBE_URL, interval: 300 }
  if (type === 'fallback') return { health_check: { url: PROBE_URL, interval_secs: 300 } }
  return {}
}

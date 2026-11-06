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

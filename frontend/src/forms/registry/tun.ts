import { alias, main, more } from './fields'
import type { FieldSpec } from './types'
import { RESOURCE_LIMITS_FIELDS } from './nested'

/** The TUN page on the docs site. */
export const TUN_DOCS = 'https://shoes-rs.github.io/config/tun/'

/**
 * A TUN entry's keys. `device_fd` is for the mobile apps (iOS, Android), which hand shoes an
 * open device; on a server the form makes a named device. `rules` and `dns` get the routing
 * and DNS widgets, as on a server entry.
 */
export const TUN_FIELDS: FieldSpec[] = [
  main('name', { help: true }),
  main('device_name', { help: true }),
  main('address', { label: 'tunAddress', help: true }),
  main('netmask', { help: true }),
  main('rules', { help: true }),
  alias('rule', 'rules'),
  more('destination', { help: true }),
  more('mtu', { label: 'tunMtu', help: true }),
  more('tcp_enabled', { help: true }),
  more('udp_enabled', { label: 'tunUdpEnabled', help: true }),
  more('icmp_enabled', { help: true }),
  more('sniff', { help: true }),
  more('dns', { help: true }),
  more('segmentation_offload', { help: true }),
  more('resource_limits', { help: true, fields: RESOURCE_LIMITS_FIELDS }),
  more('packet_information', { help: true }),
  more('device_fd', { help: true }),
]

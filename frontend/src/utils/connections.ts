import type { Connection } from '../types/api'
import { t } from '../i18n'
import { criteriaLabel } from './rules'

/** `host:port`, else `destinationIP:port` (bracketed for IPv6). */
export function destinationLabel(c: Connection): string {
  const m = c.metadata
  const host = m.host || m.destinationIP || m.remoteDestination || '?'
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return m.destinationPort ? `${bracketed}:${m.destinationPort}` : bracketed
}

export function sourceLabel(c: Connection): string {
  const ip = c.metadata.sourceIP
  if (!ip) return ''
  const bracketed = ip.includes(':') ? `[${ip}]` : ip
  return c.metadata.sourcePort ? `${bracketed}:${c.metadata.sourcePort}` : bracketed
}

/** The exit (innermost) outbound; shoes sends `chains` exit first. */
export function exitOf(c: Connection): string {
  return c.chains[0] ?? ''
}

/** Groups the connection passed through, outermost first. */
export function groupsOf(c: Connection): string[] {
  return c.chains.slice(1).reverse()
}

/**
 * The matched rule's criteria. shoes prefixes `rulePayload` with
 * `<inbound> (<scope>): `; the listener is already its own column. Masks
 * are unwrapped as on the Rules page (`criteriaLabel`).
 */
export function ruleLabel(c: Connection): string {
  const payload = c.rulePayload
  if (!payload) return c.rule || t('connections.route.unmatched')
  const m = /^.+? \([^)]*\): (.*)$/s.exec(payload)
  return criteriaLabel(m ? m[1] : payload)
}

/** Breadcrumb parts in display order: rule → groups… → exit. */
export function routeParts(c: Connection): { rule: string; groups: string[]; exit: string } {
  return { rule: ruleLabel(c), groups: groupsOf(c), exit: exitOf(c) }
}

/** Lower-cased text the search box matches against. */
export function searchText(c: Connection): string {
  const m = c.metadata
  return [
    m.host,
    m.sniffHost,
    m.destinationIP,
    m.sourceIP,
    m.remoteDestination,
    c.id,
    m.inboundName,
    m.type,
    m.sniffProtocol,
    m.destinationPort,
  ]
    .join('\n')
    .toLowerCase()
}

export function startMs(c: Connection): number {
  const t = Date.parse(c.start)
  return Number.isNaN(t) ? 0 : t
}

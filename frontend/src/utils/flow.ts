import type { Connection } from '../types/api'
import type { Rate } from './rates'

/**
 * Route flow: open connections aggregated into paths
 * listener → group? → exit. The group is the outermost one in the chain
 * (the rule's target); nested groups stay visible in the Connections view.
 * A connection that went through a group's chain member (a Relay node in
 * /proxies, shoes 0.3.7; spec 28 B9) ends at that chain, not at its last hop.
 */

export type FlowColumn = 'listener' | 'group' | 'exit'
export type FlowMetric = 'rate' | 'count'

export interface FlowStats {
  /** Bytes per second, up + down. Unknown rates (a connection's first frame) count as 0. */
  rate: number
  /** Open connections. */
  count: number
  /** Bytes moved by the open connections so far (shoes keeps no per-node lifetime counters). */
  bytes: number
}

export interface FlowNode extends FlowStats {
  /** `<column>:<name>`, unique across columns. */
  id: string
  column: FlowColumn
  name: string
  /** Inbound protocol, for listeners. */
  protocol: string
  /** A listener from /rules with no open connections. */
  idle: boolean
  /** The terminal REJECT node. */
  reject: boolean
  /** For an exit that is a chain (a Relay): its hops, first to last. */
  hops?: string[]
  /**
   * For a chain: the Connections filter that finds its connections, since no
   * connection names the Relay. The first hop as `group`, and the last hop's
   * exit when every connection shares it.
   */
  filter?: { group: string; exit?: string }
}

/** A Relay node from /proxies: a group's multi-hop (or named) member. */
export interface FlowRelay {
  name: string
  /** Its hops, first to last (`all`). */
  hops: string[]
  /** The groups that have it as a member. */
  groups: string[]
}

/** The Relay nodes of /proxies, each with the groups that hold it. */
export function relaysOf(proxies: Record<string, { type: string; all?: string[] }>): FlowRelay[] {
  const list = Object.entries(proxies)
  return list
    .filter(([, p]) => p.type === 'Relay' && Array.isArray(p.all) && p.all.length > 0)
    .map(([name, p]) => ({
      name,
      hops: p.all!,
      groups: list.filter(([, g]) => g.type !== 'Relay' && g.all?.includes(name)).map(([g]) => g),
    }))
}

/**
 * The Relay a connection went through. `chains` never names it (shoes lists
 * the hops instead, each hop group followed by the client it picked), so it
 * is the Relay whose hops the chain follows in order, under a group that has
 * the Relay as a member. The one with the most hops wins.
 */
export function relayOf(chains: readonly string[], relays: readonly FlowRelay[]): FlowRelay | null {
  if (relays.length === 0 || chains.length < 2) return null
  const outward = [...chains].reverse()
  let best: FlowRelay | null = null
  for (const r of relays) {
    if (best && best.hops.length >= r.hops.length) continue
    if (!r.groups.some((g) => outward.includes(g))) continue
    let at = 0
    for (const name of outward) if (name === r.hops[at]) at++
    if (at === r.hops.length) best = r
  }
  return best
}

export interface FlowPath extends FlowStats {
  key: string
  listener: string
  group: string | null
  exit: string
}

export interface FlowGraph {
  listeners: FlowNode[]
  groups: FlowNode[]
  exits: FlowNode[]
  paths: FlowPath[]
}

export const REJECT = 'REJECT'

export const nodeId = (column: FlowColumn, name: string) => `${column}:${name}`

function emptyStats(): FlowStats {
  return { rate: 0, count: 0, bytes: 0 }
}

function add(into: FlowStats, rate: number, bytes: number) {
  into.rate += rate
  into.count += 1
  into.bytes += bytes
}

/**
 * Where a connection went. `chains` is exit-first. shoes registers a flow only
 * once a chain connects, so blocked connections don't appear in /connections
 * today; a `REJECT` exit is handled in case that changes. Unrouted connections
 * (empty `chains`) are left out.
 */
export function pathOf(c: Connection): { listener: string; group: string | null; exit: string } | null {
  if (c.chains.length === 0) return null
  const exit = c.chains[0]
  const group = c.chains.length > 1 ? c.chains[c.chains.length - 1] : null
  return { listener: c.metadata.inboundName, group, exit }
}

export function buildFlow(
  connections: readonly Connection[],
  rates: ReadonlyMap<string, Rate>,
  inbounds: readonly string[] = [],
  relays: readonly FlowRelay[] = [],
): FlowGraph {
  const paths = new Map<string, FlowPath>()
  const nodes = new Map<string, FlowNode>()

  const node = (column: FlowColumn, name: string, protocol = ''): FlowNode => {
    const id = nodeId(column, name)
    let n = nodes.get(id)
    if (!n) {
      n = { id, column, name, protocol, idle: false, reject: column === 'exit' && name === REJECT, ...emptyStats() }
      nodes.set(id, n)
    }
    if (protocol && !n.protocol) n.protocol = protocol
    return n
  }

  for (const c of connections) {
    const p = pathOf(c)
    if (!p) continue
    const relay = relayOf(c.chains, relays)
    if (relay) {
      const n = node('exit', relay.name)
      const lastExit = p.exit
      if (!n.hops) {
        n.hops = relay.hops
        n.filter = { group: relay.hops[0], exit: lastExit }
      } else if (n.filter && n.filter.exit !== lastExit) {
        n.filter = { group: n.filter.group }
      }
      p.exit = relay.name
    }
    const r = rates.get(c.id)
    const rate = (r?.upRate ?? 0) + (r?.downRate ?? 0)
    const bytes = c.upload + c.download

    add(node('listener', p.listener, c.metadata.type), rate, bytes)
    if (p.group) add(node('group', p.group), rate, bytes)
    add(node('exit', p.exit), rate, bytes)

    const key = `${p.listener}\u0000${p.group ?? ''}\u0000${p.exit}`
    let path = paths.get(key)
    if (!path) {
      path = { key, ...p, ...emptyStats() }
      paths.set(key, path)
    }
    add(path, rate, bytes)
  }

  for (const name of inbounds) {
    if (!nodes.has(nodeId('listener', name))) node('listener', name).idle = true
  }

  const all = [...nodes.values()]
  return {
    listeners: all.filter((n) => n.column === 'listener'),
    groups: all.filter((n) => n.column === 'group'),
    exits: all.filter((n) => n.column === 'exit'),
    paths: [...paths.values()],
  }
}

export function metricOf(s: FlowStats, metric: FlowMetric): number {
  return metric === 'rate' ? s.rate : s.count
}

/** Most traffic first; ties (and the all-zero first frame) by count, then name. Idle last. */
export function rankNodes(list: readonly FlowNode[], metric: FlowMetric): FlowNode[] {
  return [...list].sort(
    (a, b) =>
      Number(a.idle) - Number(b.idle) ||
      Number(a.reject) - Number(b.reject) ||
      metricOf(b, metric) - metricOf(a, metric) ||
      b.count - a.count ||
      a.name.localeCompare(b.name),
  )
}

export interface Destination extends FlowStats {
  host: string
  /** The exit carrying most of this destination's traffic. */
  exit: string
  /** How many other exits carry some of it now. */
  others: number
}

/** Top destinations by bytes/s (raw host, not eTLD+1), each with its main exit. */
export function topDestinations(
  connections: readonly Connection[],
  rates: ReadonlyMap<string, Rate>,
  limit = 8,
): Destination[] {
  const byHost = new Map<string, Destination & { exits: Map<string, { rate: number; bytes: number }> }>()
  for (const c of connections) {
    const host = c.metadata.host || c.metadata.destinationIP
    if (!host) continue
    const r = rates.get(c.id)
    const rate = (r?.upRate ?? 0) + (r?.downRate ?? 0)
    let d = byHost.get(host)
    if (!d) {
      d = { host, exit: '', others: 0, exits: new Map(), ...emptyStats() }
      byHost.set(host, d)
    }
    add(d, rate, c.upload + c.download)
    const exit = c.chains[0] ?? ''
    const e = d.exits.get(exit) ?? { rate: 0, bytes: 0 }
    e.rate += rate
    e.bytes += c.upload + c.download
    d.exits.set(exit, e)
  }
  return [...byHost.values()]
    .map(({ exits, ...d }) => ({
      ...d,
      // Current rate decides; lifetime bytes only break ties (an idle
      // connection with a big history isn't where the traffic goes now).
      exit:
        [...exits.entries()].sort(
          (a, b) => b[1].rate - a[1].rate || b[1].bytes - a[1].bytes || a[0].localeCompare(b[0]),
        )[0]?.[0] ?? '',
      // The same "now": with traffic moving, an exit that only idles isn't one.
      others: Math.max(0, [...exits.values()].filter((e) => d.rate === 0 || e.rate > 0).length - 1),
    }))
    .sort((a, b) => b.rate - a.rate || b.bytes - a.bytes || a.host.localeCompare(b.host))
    .slice(0, limit)
}

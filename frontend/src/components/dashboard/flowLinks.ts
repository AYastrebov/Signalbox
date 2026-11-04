import type { RouteLocationRaw } from 'vue-router'
import type { FlowColumn, FlowNode } from '../../utils/flow'

/** The Connections view, filtered to a flow node (spec 18 deep links). */
export function flowLink(n: Pick<FlowNode, 'column' | 'name'>): RouteLocationRaw {
  const key = n.column === 'listener' ? 'inbound' : n.column
  return { name: 'connections', query: { [key]: n.name } }
}

export function columnLabel(c: FlowColumn): string {
  return c === 'listener' ? 'Listener' : c === 'group' ? 'Group' : 'Exit'
}

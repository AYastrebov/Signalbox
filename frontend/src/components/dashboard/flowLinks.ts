import type { RouteLocationRaw } from 'vue-router'
import type { FlowColumn, FlowNode } from '../../utils/flow'
import { exitLabel } from '../../utils/direct-routes'
import { t } from '../../i18n'

/** The Connections view, filtered to a flow node. */
export function flowLink(n: Pick<FlowNode, 'column' | 'name' | 'filter'>): RouteLocationRaw {
  // A chain: no connection names it, so the link filters by its hops.
  if (n.filter) return { name: 'connections', query: { ...n.filter } }
  const key = n.column === 'listener' ? 'inbound' : n.column
  return { name: 'connections', query: { [key]: n.name } }
}

/** A node's name on its own: DIRECT reads This server (`exitLabel`). */
export const shortName = (n: Pick<FlowNode, 'column' | 'name'>) => (n.column === 'exit' ? exitLabel(n.name) : n.name)

/** A node's name for labels and tooltips: a chain's with its hops, `via-nl (nl → de)`, as the Exits page writes it. */
export function nodeName(n: Pick<FlowNode, 'column' | 'name' | 'hops'>): string {
  return n.hops ? t('dashboard.flow.chain', { name: n.name, hops: hopsText(n.hops) }) : shortName(n)
}

/** A chain's hops, first to last. */
export const hopsText = (hops: readonly string[]) => hops.join(' → ')

/** The column's name for labels; call it inside a render or computed so it follows the locale. */
export function columnLabel(c: FlowColumn): string {
  return t(`dashboard.flow.column.${c}`)
}

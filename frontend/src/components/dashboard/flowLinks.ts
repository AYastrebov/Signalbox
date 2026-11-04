import type { RouteLocationRaw } from 'vue-router'
import type { FlowColumn, FlowNode } from '../../utils/flow'
import { t } from '../../i18n'

/** The Connections view, filtered to a flow node (spec 18 deep links). */
export function flowLink(n: Pick<FlowNode, 'column' | 'name'>): RouteLocationRaw {
  const key = n.column === 'listener' ? 'inbound' : n.column
  return { name: 'connections', query: { [key]: n.name } }
}

/** The column's name for labels; call it inside a render or computed so it follows the locale. */
export function columnLabel(c: FlowColumn): string {
  return t(`dashboard.flow.column.${c}`)
}

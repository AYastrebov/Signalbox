import { metricOf, nodeId, rankNodes, type FlowGraph, type FlowMetric, type FlowNode, type FlowPath } from './flow'

/**
 * Hand-rolled layout for the route flow (spec 17): fixed columns, nodes ranked
 * by weight, one band per path stacked inside each node, cubic Bézier links.
 * Pure and deterministic, so the same graph always draws the same picture.
 */

export interface LayoutOptions {
  width: number
  /** Space reserved left of the listener column and right of the exit column for labels. */
  labelWidth: number
  nodeWidth: number
  /** Vertical gap between nodes in a column. */
  gap: number
  /** Height of a node with no traffic (idle listeners, all-zero first frame). */
  minNode: number
  /** Minimum drawing height, and per-node height budget for the busiest column. */
  minHeight: number
  rowHeight: number
  /** Thinnest band drawn for a path that has open connections. */
  hairline: number
  /** Minimum vertical slot per node, so two-line labels of thin neighbours don't collide. */
  labelSlot: number
}

export const DEFAULT_LAYOUT: LayoutOptions = {
  width: 1000,
  labelWidth: 190,
  nodeWidth: 10,
  gap: 12,
  minNode: 10,
  minHeight: 220,
  rowHeight: 56,
  hairline: 1.5,
  labelSlot: 32,
}

export interface NodeBox {
  node: FlowNode
  x: number
  y: number
  w: number
  h: number
}

export interface BandBox {
  path: FlowPath
  /** One or two cubic segments as a single SVG path. */
  d: string
  thickness: number
  /** Node ids the band passes through, for hover highlighting. */
  through: string[]
}

export interface FlowLayout {
  width: number
  height: number
  columns: NodeBox[][]
  nodes: Map<string, NodeBox>
  bands: BandBox[]
}

function pathNodes(p: FlowPath): string[] {
  const ids = [nodeId('listener', p.listener)]
  if (p.group) ids.push(nodeId('group', p.group))
  ids.push(nodeId('exit', p.exit))
  return ids
}

export function layoutFlow(graph: FlowGraph, metric: FlowMetric, opts: LayoutOptions = DEFAULT_LAYOUT): FlowLayout {
  const ranked = [rankNodes(graph.listeners, metric), rankNodes(graph.groups, metric), rankNodes(graph.exits, metric)].filter(
    (col, i) => i !== 1 || col.length > 0,
  )

  // One scale for every column, so equal traffic is equally thick everywhere.
  const tallest = Math.max(...ranked.map((c) => c.length), 1)
  const target = Math.max(opts.minHeight, tallest * opts.rowHeight)
  let k = Infinity
  for (const col of ranked) {
    const total = col.reduce((s, n) => s + metricOf(n, metric), 0)
    if (total <= 0) continue
    const room = target - opts.gap * (col.length - 1) - opts.minNode * col.length
    k = Math.min(k, Math.max(room, 0) / total)
  }
  if (!Number.isFinite(k)) k = 0

  const thickness = new Map<string, number>()
  for (const p of graph.paths) {
    const w = metricOf(p, metric) * k
    thickness.set(p.key, p.count > 0 ? Math.max(opts.hairline, w) : 0)
  }

  // Node heights from the bands passing through them.
  const bandSum = new Map<string, number>()
  for (const p of graph.paths) {
    for (const id of pathNodes(p)) bandSum.set(id, (bandSum.get(id) ?? 0) + thickness.get(p.key)!)
  }

  const xs =
    ranked.length === 3
      ? [opts.labelWidth, (opts.width - opts.nodeWidth) / 2, opts.width - opts.labelWidth - opts.nodeWidth]
      : [opts.labelWidth, opts.width - opts.labelWidth - opts.nodeWidth]

  const columns: NodeBox[][] = ranked.map((col, ci) => {
    let y = 0
    return col.map((node) => {
      const h = opts.minNode + (bandSum.get(node.id) ?? 0)
      const slot = Math.max(h, opts.labelSlot)
      const box = { node, x: xs[ci], y: y + (slot - h) / 2, w: opts.nodeWidth, h }
      y += slot + opts.gap
      return box
    })
  })

  // Centre each column on the tallest one.
  const slotEnd = (b: NodeBox) => b.y + b.h + (Math.max(b.h, opts.labelSlot) - b.h) / 2
  const heights = columns.map((col) => (col.length ? slotEnd(col[col.length - 1]) : 0))
  const height = Math.max(opts.minHeight, ...heights)
  columns.forEach((col, i) => {
    const shift = (height - heights[i]) / 2
    for (const b of col) b.y += shift
  })

  const nodes = new Map<string, NodeBox>()
  for (const col of columns) for (const b of col) nodes.set(b.node.id, b)

  // Slots: within a node, bands are ordered by where they come from / go to,
  // so links don't cross needlessly. Ties fall back to the path key.
  const centerY = (id: string) => {
    const b = nodes.get(id)!
    return b.y + b.h / 2
  }
  const slotY = new Map<string, number>() // `${nodeId}|in|${key}` / `${nodeId}|out|${key}`
  const assign = (id: string, side: 'in' | 'out', list: FlowPath[], order: (p: FlowPath) => number[]) => {
    const box = nodes.get(id)!
    const sorted = [...list].sort((a, b) => {
      const oa = order(a)
      const ob = order(b)
      for (let i = 0; i < oa.length; i++) if (oa[i] !== ob[i]) return oa[i] - ob[i]
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
    })
    let y = box.y + opts.minNode / 2
    for (const p of sorted) {
      const t = thickness.get(p.key)!
      slotY.set(`${id}|${side}|${p.key}`, y + t / 2)
      y += t
    }
  }

  const byNode = new Map<string, FlowPath[]>()
  for (const p of graph.paths) {
    for (const id of pathNodes(p)) {
      const list = byNode.get(id) ?? []
      list.push(p)
      byNode.set(id, list)
    }
  }

  for (const [id, list] of byNode) {
    const box = nodes.get(id)
    if (!box) continue
    const col = box.node.column
    const next = (p: FlowPath) => {
      const ids = pathNodes(p)
      return ids[ids.indexOf(id) + 1]
    }
    const prev = (p: FlowPath) => {
      const ids = pathNodes(p)
      return ids[ids.indexOf(id) - 1]
    }
    if (col !== 'exit') {
      assign(id, 'out', list, (p) => [centerY(next(p)), centerY(nodeId('exit', p.exit))])
    }
    if (col !== 'listener') {
      assign(id, 'in', list, (p) => [centerY(prev(p)), centerY(nodeId('listener', p.listener))])
    }
  }

  const bands: BandBox[] = graph.paths
    .filter((p) => thickness.get(p.key)! > 0)
    .map((p) => {
      const ids = pathNodes(p)
      let d = ''
      for (let i = 0; i < ids.length - 1; i++) {
        const a = nodes.get(ids[i])!
        const b = nodes.get(ids[i + 1])!
        const x1 = a.x + a.w
        const x2 = b.x
        const y1 = slotY.get(`${ids[i]}|out|${p.key}`)!
        const y2 = slotY.get(`${ids[i + 1]}|in|${p.key}`)!
        const mx = (x1 + x2) / 2
        d += `M${r(x1)} ${r(y1)}C${r(mx)} ${r(y1)} ${r(mx)} ${r(y2)} ${r(x2)} ${r(y2)}`
      }
      return { path: p, d, thickness: thickness.get(p.key)!, through: ids }
    })
    // Thick bands first, so thin ones stay visible on top.
    .sort((a, b) => b.thickness - a.thickness || (a.path.key < b.path.key ? -1 : 1))

  return { width: opts.width, height, columns, nodes, bands }
}

function r(n: number): string {
  return (Math.round(n * 10) / 10).toString()
}

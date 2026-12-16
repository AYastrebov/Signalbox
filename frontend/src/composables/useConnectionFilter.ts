import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { useRoute, useRouter, type LocationQuery } from 'vue-router'
import type { Connection } from '../types/api'
import type { Rate } from '../utils/rates'
import {
  destinationLabel,
  sourceLabel,
  exitOf,
  groupsOf,
  ruleLabel,
  searchText,
  startMs,
} from '../utils/connections'
import { exitLabel } from '../utils/direct-routes'
import { payloadLabel } from '../utils/rules'

export type SortKey = 'dest' | 'source' | 'inbound' | 'route' | 'down' | 'up' | 'downTotal' | 'upTotal' | 'age'
export type SortDir = 'asc' | 'desc'
export type NetFilter = 'all' | 'tcp' | 'udp'

export interface ConnectionFilter {
  q: string
  /** A user's id (links from the Users page). */
  user: string
  inbound: string
  exit: string
  /** An exit anywhere on the way (links from the dashboard's route flow and the Exits page). */
  group: string
  /** Full `rulePayload`. */
  rule: string
  net: NetFilter
  sort: SortKey
  dir: SortDir
}

export const DEFAULT_FILTER: ConnectionFilter = {
  q: '',
  user: '',
  inbound: '',
  exit: '',
  group: '',
  rule: '',
  net: 'all',
  sort: 'down',
  dir: 'desc',
}

const SORT_KEYS: SortKey[] = ['dest', 'source', 'inbound', 'route', 'down', 'up', 'downTotal', 'upTotal', 'age']
/** Natural first direction per column: numbers and recency high-first. */
export const DEFAULT_DIR: Record<SortKey, SortDir> = {
  dest: 'asc',
  source: 'asc',
  inbound: 'asc',
  route: 'asc',
  down: 'desc',
  up: 'desc',
  downTotal: 'desc',
  upTotal: 'desc',
  age: 'asc',
}

function str(v: unknown): string {
  const s = Array.isArray(v) ? v[0] : v
  return typeof s === 'string' ? s : ''
}

export function parseFilter(query: LocationQuery): ConnectionFilter {
  const sort = str(query.sort) as SortKey
  const net = str(query.net)
  const validSort = SORT_KEYS.includes(sort) ? sort : DEFAULT_FILTER.sort
  const dir = str(query.dir)
  return {
    q: str(query.q),
    user: str(query.user),
    inbound: str(query.inbound),
    exit: str(query.exit),
    group: str(query.group),
    rule: str(query.rule),
    net: net === 'tcp' || net === 'udp' ? net : 'all',
    sort: validSort,
    dir: dir === 'asc' || dir === 'desc' ? dir : SORT_KEYS.includes(sort) ? DEFAULT_DIR[validSort] : DEFAULT_FILTER.dir,
  }
}

/** Only non-default values go into the URL, so a clean view has a clean URL. */
export function filterToQuery(f: ConnectionFilter): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of ['q', 'user', 'inbound', 'exit', 'group', 'rule'] as const) {
    if (f[key]) out[key] = f[key]
  }
  if (f.net !== 'all') out.net = f.net
  if (f.sort !== DEFAULT_FILTER.sort || f.dir !== DEFAULT_FILTER.dir) {
    out.sort = f.sort
    out.dir = f.dir
  }
  return out
}

export function matches(c: Connection, f: ConnectionFilter, needle = f.q.trim().toLowerCase()): boolean {
  if (f.user && c.user?.id !== f.user) return false
  if (f.inbound && c.metadata.inboundName !== f.inbound) return false
  if (f.exit && exitOf(c) !== f.exit) return false
  if (f.group && !c.chains.includes(f.group)) return false
  if (f.rule && c.rulePayload !== f.rule) return false
  if (f.net !== 'all' && c.metadata.network !== f.net) return false
  if (needle && !searchText(c).includes(needle)) return false
  return true
}

type Keyed = { c: Connection; key: string | number }

function sortValue(c: Connection, sort: SortKey, rates: Map<string, Rate>): string | number {
  switch (sort) {
    case 'dest':
      return destinationLabel(c).toLowerCase()
    case 'source':
      return sourceLabel(c)
    case 'inbound':
      return `${c.metadata.inboundName} ${c.metadata.type}`.toLowerCase()
    case 'route':
      return [ruleLabel(c), ...groupsOf(c), exitLabel(exitOf(c))].join(' ').toLowerCase()
    case 'down':
      return rates.get(c.id)?.downRate ?? -1
    case 'up':
      return rates.get(c.id)?.upRate ?? -1
    case 'downTotal':
      return c.download
    case 'upTotal':
      return c.upload
    case 'age':
      // Youngest first when ascending by age.
      return -startMs(c)
  }
}

/**
 * Sort with a deterministic tie-break (older first, then id), so rows with
 * equal values keep their order from frame to frame instead of jumping.
 */
export function sortConnections(
  list: readonly Connection[],
  sort: SortKey,
  dir: SortDir,
  rates: Map<string, Rate>,
): Connection[] {
  const sign = dir === 'asc' ? 1 : -1
  const keyed: Keyed[] = list.map((c) => ({ c, key: sortValue(c, sort, rates) }))
  keyed.sort((a, b) => {
    if (a.key !== b.key) {
      const cmp =
        typeof a.key === 'number' && typeof b.key === 'number'
          ? a.key - b.key
          : String(a.key).localeCompare(String(b.key))
      if (cmp !== 0) return cmp * sign
    }
    return startMs(a.c) - startMs(b.c) || (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0)
  })
  return keyed.map((k) => k.c)
}

export interface FacetValue {
  value: string
  label: string
  count: number
}

function facet(list: readonly Connection[], pick: (c: Connection) => string, label = (v: string, _c: Connection) => v): FacetValue[] {
  const counts = new Map<string, FacetValue>()
  for (const c of list) {
    const value = pick(c)
    if (!value) continue
    const entry = counts.get(value)
    if (entry) entry.count++
    else counts.set(value, { value, label: label(value, c), count: 1 })
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

/** Values seen in the current frame, with counts, for the facet menus. */
export function facets(list: readonly Connection[]) {
  return {
    user: facet(list, (c) => c.user?.id ?? '', (id, c) => c.user?.name ?? id),
    inbound: facet(list, (c) => c.metadata.inboundName, (v, c) => `${v} · ${c.metadata.type}`),
    exit: facet(list, exitOf, exitLabel),
    rule: facet(list, (c) => c.rulePayload, payloadLabel),
  }
}

/** URL-backed filter and sort over a connection list. */
export function useConnectionFilter(
  connections: MaybeRefOrGetter<readonly Connection[]>,
  rates: MaybeRefOrGetter<Map<string, Rate>>,
  /** What `connections` call an exit a link may know by the controller's name. */
  nameOf: (name: string) => string = (name) => name,
) {
  const route = useRoute()
  const router = useRouter()

  const filter = computed(() => {
    const f = parseFilter(route.query)
    return { ...f, exit: nameOf(f.exit), group: nameOf(f.group) }
  })
  const filtered = computed(() => {
    const f = filter.value
    const needle = f.q.trim().toLowerCase()
    const list = toValue(connections).filter((c) => matches(c, f, needle))
    return sortConnections(list, f.sort, f.dir, toValue(rates))
  })
  const facetValues = computed(() => facets(toValue(connections)))
  const active = computed(() => {
    const f = filter.value
    return !!(f.q || f.user || f.inbound || f.exit || f.group || f.rule || f.net !== 'all')
  })

  function update(patch: Partial<ConnectionFilter>) {
    const next = { ...filter.value, ...patch }
    // replace, not push: typing shouldn't fill the history.
    void router.replace({ query: filterToQuery(next) })
  }

  /** Click a column header: same column flips direction, a new one starts at its natural one. */
  function toggleSort(key: SortKey) {
    const f = filter.value
    update(f.sort === key ? { dir: f.dir === 'asc' ? 'desc' : 'asc' } : { sort: key, dir: DEFAULT_DIR[key] })
  }

  function clear() {
    const { sort, dir } = filter.value
    update({ ...DEFAULT_FILTER, sort, dir })
  }

  return { filter, filtered, facets: facetValues, active, update, toggleSort, clear }
}

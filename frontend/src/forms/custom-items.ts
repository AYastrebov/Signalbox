// The items of the editor's custom text, located the way the hub's span-keeping parser
// locates them (specs/27-protocol-forms.md, "Which lines go"): each item's lines, plus the
// comment and blank lines directly above it. The mock hub cuts with it; the Listeners page
// uses it to preview what Adopt does to the custom text, and the Config page to link to the
// pages that can adopt its rows (`customKinds`). The hub stays the authority.
import { LineCounter, isMap, isSeq, parseDocument } from 'yaml'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface CustomItem {
  /** `null` when JSON can't hold the item. */
  entry: Record<string, unknown> | null
  /** The line of the item's `-`. */
  line: number
  /** Offsets of the lines the hub removes when adopting: the comment block above, the item itself. */
  from: number
  to: number
}

/** The items of the custom text, as the hub's span-keeping parser sees them. */
export function customItems(text: string): CustomItem[] {
  const lineCounter = new LineCounter()
  const doc = parseDocument(text, { lineCounter })
  if (doc.errors.length || !isSeq(doc.contents)) return []
  const items: CustomItem[] = []
  for (const node of doc.contents.items) {
    const range = (node as { range?: [number, number, number] | null }).range ?? [0, 0, 0]
    const json = (node as { toJSON(): unknown }).toJSON()
    // The item's `-` line: a dash-only item starts its value on a later line.
    let dash = text.lastIndexOf('\n', range[0] - 1) + 1
    while (dash > 0 && !/^-(\s|$)/.test(text.slice(dash, dash + 2))) {
      dash = text.lastIndexOf('\n', dash - 2) + 1
    }
    const nl = text.indexOf('\n', Math.max(range[1] - 1, range[0]))
    const to = nl < 0 ? text.length : nl + 1
    // Back over the comment and blank lines directly above, down to the previous item's last line.
    const floor = items.length ? items[items.length - 1].to : 0
    let from = dash
    while (from > floor) {
      const prev = text.lastIndexOf('\n', from - 2) + 1
      if (prev < floor || !/^\s*(#.*)?$/.test(text.slice(prev, from - 1))) break
      from = prev
    }
    items.push({
      entry: isMap(node) && isObject(json) ? json : null,
      line: lineCounter.linePos(dash).line,
      from,
      to,
    })
  }
  return items
}

/**
 * Whether Adopt would remove a comment with item `index`: in the block directly above it (for
 * the first item, the top of the text) or inside it. A ` #` inside a quoted value counts too,
 * which only shows the note when it needn't.
 */
export function itemHasComments(text: string, index: number): boolean {
  const item = customItems(text)[index]
  if (!item) return false
  return text
    .slice(item.from, item.to)
    .split('\n')
    .some((line) => /(^|\s)#/.test(line))
}

/** The custom text without item `index` and the comments directly above it; null when there is no such item. */
export function cutItem(text: string, index: number): string | null {
  const item = customItems(text)[index]
  return item ? text.slice(0, item.from) + text.slice(item.to) : null
}

/**
 * The kind shoes gives an entry, by key presence in shoes' order (managed.rs `entry_kind`;
 * src/config/types/groups.rs:707-830 at v0.3.7). `global_limits` is the old name of
 * `global_settings`, so both are the kind `global_settings`, read first; a rule-set group
 * comes before a rule group.
 */
export function entryKind(entry: Record<string, unknown>): string {
  const has = (...keys: string[]) => keys.some((k) => k in entry)
  if (has('global_settings', 'global_limits')) return 'global_settings'
  if (has('clash_api_address', 'clash_api_path')) return 'clash_api'
  if (has('cache_file_path')) return 'cache_file'
  if (has('certificate_source')) return 'certificate_source'
  if (has('pem')) return 'pem'
  if (has('client_group')) return 'client_group'
  if (has('rule_source_group')) return 'rule_source_group'
  if (has('rule_group')) return 'rule_group'
  if (has('dns_group')) return 'dns_group'
  if (has('device_name', 'device_fd')) return 'tun'
  return 'server'
}

/** The kinds of the custom text's items; empty while the text doesn't parse. */
export function customKinds(text: string): Set<string> {
  return new Set(customItems(text).flatMap((i) => (i.entry ? [entryKind(i.entry)] : [])))
}

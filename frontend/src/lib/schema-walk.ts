// The JSON Schema walker shared by the Config editor's completion and the
// protocol forms: resolves `$ref`s, picks the `allOf` / `oneOf` / `if` parts
// that apply to a mapping given its keys, and orders keys by schema.

export type Schema = Record<string, unknown>

/** The keys of one mapping, each with its scalar value, or '' for a block value. */
export type Siblings = Map<string, string>
export type Segment = { kind: 'key'; name: string; siblings: Siblings } | { kind: 'item' }

/** Follows `#/…` references; anything else resolves to nothing. */
export function deref(node: unknown, root: Schema): Schema | null {
  let s = node
  for (let n = 0; n < 32; n++) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null
    const ref = (s as Schema).$ref
    if (typeof ref !== 'string') return s as Schema
    if (!ref.startsWith('#')) return null
    let at: unknown = root
    for (const part of ref.slice(1).split('/').filter(Boolean)) {
      at = (at as Schema | undefined)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')]
    }
    s = at
  }
  return null
}

export const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/**
 * Whether an `if` holds for a mapping's keys: true, false, or undefined when
 * the text can't tell (a block value against a nested condition).
 */
function holds(cond: unknown, data: Siblings | undefined, root: Schema): boolean | undefined {
  const c = deref(cond, root)
  if (!c || !data) return undefined
  let unknown = false
  // `anyOf` in a condition (ShadowTLS's handshake: local when `cert` or `key` is set).
  const any = asArray(c.anyOf)
  if (any.length) {
    const each = any.map((alt) => holds(alt, data, root))
    if (each.includes(true)) {
      // Holds if the rest of the condition holds too.
    } else if (each.every((r) => r === false)) return false
    else unknown = true
  }
  for (const key of asArray(c.required)) if (!data.has(String(key))) return false
  for (const [key, sub] of Object.entries((c.properties as Schema | undefined) ?? {})) {
    if (!data.has(key)) continue
    const s = deref(sub, root)
    if (!s) continue
    const value = data.get(key)!
    const pinned = s.const !== undefined || Array.isArray(s.enum)
    if (value === '') {
      if (pinned) return false
      unknown = true
      continue
    }
    if (s.const !== undefined && String(s.const) !== value) return false
    if (Array.isArray(s.enum) && !s.enum.map(String).includes(value)) return false
    if (!pinned && (s.properties || s.required)) unknown = true
  }
  return unknown ? undefined : true
}

/** A schema with the parts that apply to it, given the mapping's keys. */
export function expand(node: unknown, data: Siblings | undefined, root: Schema, out: Schema[] = [], depth = 0): Schema[] {
  const s = deref(node, root)
  if (!s || depth > 24 || out.includes(s)) return out
  out.push(s)
  for (const sub of asArray(s.allOf)) expand(sub, data, root, out, depth + 1)
  const alternatives = [...asArray(s.oneOf), ...asArray(s.anyOf)]
  for (const alt of keepMatching(alternatives, data, root)) expand(alt, data, root, out, depth + 1)
  if (s.if !== undefined) {
    const ok = holds(s.if, data, root)
    if (ok !== false && s.then !== undefined) expand(s.then, data, root, out, depth + 1)
    if (ok !== true && s.else !== undefined) expand(s.else, data, root, out, depth + 1)
  }
  return out
}

/** Drops the closed alternatives (additionalProperties: false) that can't hold a key already present. */
function keepMatching(alternatives: unknown[], data: Siblings | undefined, root: Schema): unknown[] {
  if (!data?.size || alternatives.length < 2) return alternatives
  const kept = alternatives.filter((alt) => {
    const parts = expand(alt, data, root)
    if (!parts.some((p) => p.additionalProperties === false)) return true
    const keys = new Set(parts.flatMap((p) => Object.keys((p.properties as Schema | undefined) ?? {})))
    return [...data.keys()].every((k) => keys.has(k))
  })
  return kept.length ? kept : alternatives
}

export function children(parts: Schema[], segment: Segment): unknown[] {
  if (segment.kind === 'item') return parts.map((p) => p.items).filter((i) => i && typeof i === 'object')
  const named = parts.map((p) => (p.properties as Schema | undefined)?.[segment.name]).filter((p) => p !== undefined)
  if (named.length) return named
  return parts.map((p) => p.additionalProperties).filter((a) => a && typeof a === 'object')
}

/** The schema parts for the mapping (or list item) at the end of the path. */
export function resolve(path: Segment[], last: Siblings | undefined, root: Schema): Schema[] {
  let nodes: unknown[] = [root]
  for (const segment of path) {
    const data = segment.kind === 'key' ? segment.siblings : undefined
    const parts = nodes.flatMap((n) => expand(n, data, root))
    nodes = children(parts, segment)
    if (!nodes.length) return []
  }
  return nodes.flatMap((n) => expand(n, last, root))
}

/** The properties the parts define: name → its schemas (as written, `$ref`s unresolved), in schema order. */
export function propertiesOf(parts: Schema[]): Map<string, Schema[]> {
  const out = new Map<string, Schema[]>()
  for (const part of parts) {
    for (const [name, sub] of Object.entries((part.properties as Schema | undefined) ?? {})) {
      out.set(name, [...(out.get(name) ?? []), sub as Schema])
    }
  }
  return out
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function sortWith(value: unknown, nodes: unknown[], root: Schema): unknown {
  if (Array.isArray(value)) {
    const items = nodes.flatMap((n) => children(expand(n, undefined, root), { kind: 'item' }))
    return value.map((v) => sortWith(v, items, root))
  }
  if (!isObject(value)) return value
  const siblings: Siblings = new Map(Object.entries(value).map(([k, v]) => [k, v !== null && typeof v === 'object' ? '' : String(v)]))
  const parts = nodes.flatMap((n) => expand(n, siblings, root))
  const order = [...propertiesOf(parts).keys()]
  // A map (no named properties, values by additionalProperties) keeps the
  // operator's key order: it is data, like the order of SNI targets.
  const isMap = !order.length && parts.some((p) => isObject(p.additionalProperties) || isObject(p.patternProperties))
  const own = Object.keys(value)
  const known = order.filter((k) => Object.hasOwn(value, k))
  const unknown = own.filter((k) => !order.includes(k))
  const keys = isMap ? own : [...known, ...unknown.sort()]
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    // defineProperty: a plain assignment to `__proto__` would set the prototype.
    Object.defineProperty(out, key, {
      value: sortWith(value[key], children(parts, { kind: 'key', name: key, siblings }), root),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

/**
 * `value` with every mapping's keys in the schema's property order (what
 * `node` and the parts that apply to it list), unknown keys after them in
 * alphabetical order. A map keeps its own key order. Recurses through mappings, maps and lists.
 */
export function sortKeys(value: unknown, node: unknown, root: Schema): unknown {
  return sortWith(value, [node], root)
}

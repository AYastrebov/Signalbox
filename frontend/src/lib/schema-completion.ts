// Schema completion for the Config editor (#66). codemirror-json-schema's own
// YAML completion misses a mapping's first key (a half-typed key with no colon
// parses as a scalar) and every value once the path goes through a `$ref`, and
// the shoes schema is mostly `$ref`s. This reads the key path from the text by
// indentation and walks the schema itself, so it works on half-typed lines.
// Pure: no CodeMirror here, YamlEditor turns the result into a completion.

import { asArray, children, deref, expand, resolve, type Schema, type Segment, type Siblings } from './schema-walk'

export interface SchemaOption {
  label: string
  /** What to insert: `key: ` for a key, the value (quoted when YAML needs it) for a value. */
  apply: string
  kind: 'key' | 'value'
  detail?: string
  info?: string
  /** Required keys sort first. */
  boost?: number
  /** A key whose value has its own suggestions (enum, const, boolean): ask for them next. */
  opensValues?: boolean
}

export interface SchemaCompletion {
  /** What's typed so far: the completion replaces it. */
  typed: string
  /** A value (after `key: `) rather than a key or a list item. */
  value: boolean
  options: SchemaOption[]
}


interface Line {
  start: number
  /** The columns of the `- ` markers before the key, outermost first. */
  dashes: number[]
  keyCol: number | null
  key: string | null
  /** The scalar after `key:`, or '' for none (a block below). */
  value: string
}

const unquote = (s: string) => (/^(["']).*\1$/.test(s) ? s.slice(1, -1) : s)

function parseLine(text: string): Line | null {
  const trimmed = text.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  let i = 0
  while (text[i] === ' ') i++
  const start = i
  const dashes: number[] = []
  while (text[i] === '-' && (i + 1 === text.length || text[i + 1] === ' ')) {
    dashes.push(i)
    i++
    while (text[i] === ' ') i++
  }
  const m = /^([\w.-]+|"[^"]*"|'[^']*'):(?:\s+(.*))?$/.exec(text.slice(i))
  if (!m) return { start, dashes, keyCol: null, key: null, value: '' }
  const value = unquote((m[2] ?? '').replace(/(^|\s)#.*$/, '').trim())
  return { start, dashes, keyCol: i, key: unquote(m[1]), value }
}

/** Collects the keys of the mapping at `col` on the lines after `from`. */
function scanBelow(lines: string[], from: number, col: number, siblings: Siblings): void {
  for (let i = from + 1; i < lines.length; i++) {
    const l = parseLine(lines[i])
    if (!l) continue
    if (l.start < col) return
    if (l.keyCol === col && !l.dashes.length && l.key) siblings.set(l.key, l.value)
  }
}

/**
 * The path from the document root to the mapping whose key starts at `keyCol`
 * on line `index` (after the `- ` markers at `dashes`), and that mapping's
 * keys. Null when the lines above don't nest into it.
 */
function contextAt(
  lines: string[],
  index: number,
  keyCol: number,
  dashes: number[],
): { path: Segment[]; siblings: Siblings } | null {
  const reversed: Segment[] = []
  const target = new Map<string, string>()
  let siblings = target
  let col = keyCol
  let inSequence = false
  const enterItems = (ds: number[]) => {
    for (let j = ds.length - 1; j >= 0; j--) reversed.push({ kind: 'item' })
    col = ds[0]
    inSequence = true
  }
  scanBelow(lines, index, keyCol, target)
  if (dashes.length) enterItems(dashes)
  for (let i = index - 1; i >= 0; i--) {
    const l = parseLine(lines[i])
    if (!l || l.start > col) continue
    if (inSequence) {
      // Another item of the same list.
      if (l.dashes[0] === col) continue
    } else {
      if (l.keyCol === col && l.key) {
        siblings.set(l.key, l.value)
        // The line that opens the list item this mapping is.
        if (l.dashes.length) enterItems(l.dashes)
        continue
      }
      // A sibling's list written flush with its key (`rules:` then `- x`).
      if (l.dashes[0] === col) continue
    }
    // Otherwise this is the parent: a key with a block value, left of the
    // mapping (or flush with a list under it).
    if (!l.key || l.value || l.keyCol! > col || (!inSequence && l.keyCol === col)) return null
    siblings = new Map([[l.key, '']])
    reversed.push({ kind: 'key', name: l.key, siblings })
    col = l.keyCol!
    inSequence = false
    scanBelow(lines, i, col, siblings)
    if (l.dashes.length) enterItems(l.dashes)
  }
  return { path: reversed.reverse(), siblings: target }
}

const typesOf = (parts: Schema[]) => new Set(parts.flatMap((p) => (Array.isArray(p.type) ? p.type : [p.type])).filter(Boolean))

function typeLabel(parts: Schema[]): string | undefined {
  if (parts.some((p) => Array.isArray(p.enum) || p.const !== undefined)) return 'enum'
  const types = [...typesOf(parts)].filter((t) => t !== 'null')
  if (!types.length && parts.some((p) => p.properties)) return 'object'
  return types.length ? types.join(' | ') : undefined
}

const describe = (parts: Schema[]) => parts.map((p) => p.description).find((d) => typeof d === 'string') as string | undefined

function keyOptions(parts: Schema[], present: Siblings, root: Schema): SchemaOption[] {
  const required = new Set(parts.flatMap((p) => asArray(p.required).map(String)))
  const seen = new Map<string, Schema[]>()
  for (const p of parts) {
    for (const [key, sub] of Object.entries((p.properties as Schema | undefined) ?? {})) {
      if (present.has(key)) continue
      const s = deref(sub, root)
      if (s) seen.set(key, [...(seen.get(key) ?? []), s])
    }
  }
  return [...seen].map(([key, subs]) => {
    const sub = subs.flatMap((s) => expand(s, undefined, root))
    const detail = typeLabel(sub)
    // A block below (object or list): no trailing space, Enter nests under it.
    const block = detail === 'object' || detail === 'array' || detail === 'object | array' || detail === 'array | object'
    return {
      label: key,
      apply: block ? `${key}:` : `${key}: `,
      opensValues: valueOptions(sub).length > 0,
      kind: 'key' as const,
      detail,
      info: describe(sub),
      boost: required.has(key) ? 1 : 0,
    }
  })
}

// Plain YAML scalars that read back as the same string; anything else is quoted.
const yamlScalar = (v: string) =>
  /^[\w.+/-][\w.+/:-]*$/.test(v) && !/^(true|false|null|yes|no|on|off|~|[-+]?\d[\d._]*(e[-+]?\d+)?)$/i.test(v) && !v.includes(': ')
    ? v
    : JSON.stringify(v)

function valueOptions(parts: Schema[]): SchemaOption[] {
  const values = new Map<string, string>()
  for (const p of parts) {
    for (const v of Array.isArray(p.enum) ? p.enum : p.const !== undefined ? [p.const] : []) {
      if (v === null || typeof v === 'object') continue
      values.set(String(v), typeof v === 'string' ? yamlScalar(v) : String(v))
    }
  }
  if (typesOf(parts).has('boolean')) for (const b of ['true', 'false']) values.set(b, b)
  const info = describe(parts)
  return [...values].map(([label, apply]) => ({ label, apply, kind: 'value' as const, info }))
}

/**
 * Completions for the cursor at `col` on `lines[index]`, from `schema`: keys
 * for a key (or list item) being typed, values after `key: `. Null when the
 * cursor isn't on either, or the text above doesn't nest.
 */
export function schemaCompletionAt(lines: string[], index: number, col: number, schema: object): SchemaCompletion | null {
  const root = schema as Schema
  const before = lines[index].slice(0, col)
  const markers = (lead: string) => {
    const out: number[] = []
    for (let i = 0; i < lead.length; i++) if (lead[i] === '-' && (i === 0 || lead[i - 1] === ' ')) out.push(i)
    return out
  }

  const value = /^(\s*(?:-\s+)*)([\w.-]+|"[^"]*"|'[^']*'):\s+([^\s#"'[{][^\s#]*|)$/.exec(before)
  if (value) {
    const [, lead, rawKey, typed] = value
    const ctx = contextAt(lines, index, lead.length, markers(lead))
    if (!ctx) return null
    const key = unquote(rawKey)
    ctx.siblings.delete(key)
    const parent = resolve(ctx.path, ctx.siblings, root)
    const options = valueOptions(children(parent, { kind: 'key', name: key, siblings: ctx.siblings }).flatMap((n) => expand(n, undefined, root)))
    return { typed, value: true, options }
  }

  const key = /^(\s*(?:-\s+)*)([\w.-]*)$/.exec(before)
  if (!key) return null
  const [, lead, typed] = key
  const dashes = markers(lead)
  const ctx = contextAt(lines, index, lead.length, dashes)
  if (!ctx) return null
  const parts = resolve(ctx.path, ctx.siblings, root)
  const options = keyOptions(parts, ctx.siblings, root)
  // A list item may be a scalar: offer its values too.
  if (dashes.length && !ctx.siblings.size) options.push(...valueOptions(parts))
  return { typed, value: false, options }
}

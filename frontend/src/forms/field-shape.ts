// How a form control renders a field, read from the field's JSON Schema, and the small
// object helpers the forms share. The schema stays the authority: the overlay's widget only
// picks between controls that fit the same values.
import { asArray, deref, type Schema } from '../lib/schema-walk'
import type { FieldSpec } from './registry'

export type Obj = Record<string, unknown>

export type Shape =
  | { kind: 'boolean'; nullable: boolean; default?: boolean }
  /** `range`: it also takes a `lo-hi` string. */
  | { kind: 'number'; nullable: boolean; integer: boolean; range?: true; default?: number }
  | { kind: 'string'; nullable: boolean; examples: string[]; default?: string }
  | { kind: 'enum'; nullable: boolean; values: string[]; default?: string }
  /** A list of strings; `single` when shoes also takes one string on its own. */
  | { kind: 'string-list'; nullable: boolean; single: boolean }
  /** A list of enum values, edited as checkboxes; `single` as for string-list. */
  | { kind: 'enum-list'; nullable: boolean; values: string[]; single: boolean }
  /** Anything else (mappings, lists of objects): edited as YAML. */
  | { kind: 'yaml' }

export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

const typesOf = (s: Schema): string[] => (Array.isArray(s.type) ? s.type.map(String) : typeof s.type === 'string' ? [s.type] : [])

/** The alternatives a value may take, `$ref`s and `anyOf`/`oneOf` flattened. */
function alternatives(schemas: Schema[], root: Schema, depth = 0): Schema[] {
  const out: Schema[] = []
  for (const raw of schemas) {
    const s = deref(raw, root)
    if (!s || depth > 8) continue
    const alts = [...asArray(s.anyOf), ...asArray(s.oneOf)] as Schema[]
    if (alts.length) out.push(...alternatives(alts, root, depth + 1))
    if (typesOf(s).length || s.enum || s.const !== undefined || s.items || s.properties || s.additionalProperties) out.push(s)
  }
  return out
}

const enumValues = (s: Schema): string[] | null => {
  if (Array.isArray(s.enum) && s.enum.every((v) => typeof v === 'string')) return s.enum as string[]
  if (typeof s.const === 'string') return [s.const]
  return null
}

const firstDefault = (schemas: Schema[], root: Schema): unknown => {
  for (const raw of schemas) {
    const s = deref(raw, root)
    if (s && s.default !== undefined) return s.default
  }
  return undefined
}

/** The control for a field: from its schemas, with the overlay's widget as a hint. */
export function shapeOf(schemas: Schema[], root: Schema, widget?: FieldSpec['widget']): Shape {
  const alts = alternatives(schemas, root)
  let nullable = false
  const kinds = new Set<string>()
  const enums: string[] = []
  let listItems: Schema[] = []
  let examples: string[] = []
  let integer = true
  for (const a of alts) {
    const types = typesOf(a)
    if (types.includes('null')) nullable = true
    const values = enumValues(a)
    if (values) {
      kinds.add('enum')
      enums.push(...values)
      continue
    }
    for (const t of types) {
      if (t === 'null') continue
      if (t === 'array') listItems = listItems.concat(alternatives([a.items as Schema], root))
      if (t === 'number') integer = false
      kinds.add(t === 'number' ? 'integer' : t)
    }
    if (Array.isArray(a.examples)) examples = examples.concat(a.examples.filter((e): e is string => typeof e === 'string'))
  }
  const def = firstDefault(schemas, root)
  const only = (...k: string[]) => kinds.size > 0 && [...kinds].every((x) => k.includes(x))

  if (only('enum')) return { kind: 'enum', nullable, values: [...new Set(enums)], default: typeof def === 'string' ? def : undefined }
  if (only('boolean')) return { kind: 'boolean', nullable, default: typeof def === 'boolean' ? def : undefined }
  if (only('integer')) return { kind: 'number', nullable, integer, default: typeof def === 'number' ? def : undefined }
  if (widget === 'range' && only('integer', 'string')) return { kind: 'number', nullable, integer: true, range: true }
  if (only('string') && widget !== 'string-list') return { kind: 'string', nullable, examples, default: typeof def === 'string' ? def : undefined }
  if (only('array', 'string', 'enum') && kinds.has('array') && listItems.length) {
    const itemEnums = listItems.map(enumValues)
    const single = kinds.has('string') || kinds.has('enum')
    if (itemEnums.every((v) => v)) return { kind: 'enum-list', nullable, values: [...new Set(itemEnums.flat() as string[])], single }
    if (listItems.every((i) => typesOf(i).every((t) => t === 'string')) && !kinds.has('enum')) {
      return { kind: 'string-list', nullable, single }
    }
  }
  if (only('string') && widget === 'string-list') return { kind: 'string-list', nullable, single: true }
  return { kind: 'yaml' }
}

/**
 * `obj` with `key` set to `value` in place (a new key goes last), or removed when `value` is
 * undefined. Returns a new object; defineProperty keeps a `__proto__` key a plain key.
 */
export function withKey(obj: Obj, key: string, value: unknown): Obj {
  const out: Obj = {}
  const put = (k: string, v: unknown) => Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true })
  let done = false
  for (const [k, v] of Object.entries(obj)) {
    if (k === key) {
      done = true
      if (value !== undefined) put(k, value)
    } else put(k, v)
  }
  if (!done && value !== undefined) put(key, value)
  return out
}

/** `map` with the key at `from` renamed to `to`, keeping its position. */
export function renameKey(map: Obj, from: string, to: string): Obj {
  const out: Obj = {}
  for (const [k, v] of Object.entries(map)) {
    Object.defineProperty(out, k === from ? to : k, { value: v, enumerable: true, writable: true, configurable: true })
  }
  return out
}

/**
 * The key a field edits: the first of its canonical key and its aliases (registry order) that
 * the object has, else the canonical key. The form writes back under that same key.
 */
export function sourceKey(obj: Obj, spec: FieldSpec, fields: FieldSpec[]): string {
  const aliases = fields.filter((f) => f.aliasOf === spec.key).map((f) => f.key)
  return [spec.key, ...aliases].find((k) => Object.hasOwn(obj, k)) ?? spec.key
}

/** The keys a group of fields renders for `obj`: every canonical key plus the alias in use. */
export function knownKeys(obj: Obj, fields: FieldSpec[], extra: string[] = []): Set<string> {
  const out = new Set(extra)
  for (const f of fields) {
    if (f.aliasOf) continue
    out.add(f.key)
    out.add(sourceKey(obj, f, fields))
  }
  return out
}

/** The scalar siblings of a mapping, as schema-walk's `expand` reads them. */
export function siblingsOf(obj: Obj): Map<string, string> {
  return new Map(Object.entries(obj).map(([k, v]) => [k, v !== null && typeof v === 'object' ? '' : String(v)]))
}

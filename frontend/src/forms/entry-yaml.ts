import { Document, Scalar, isMap, isSeq, parseDocument, visit, type Pair } from 'yaml'

type Obj = Record<string, unknown>

/**
 * Splits an entry into the keys the form renders and the rest, keeping each side's key order.
 * `known` must include the aliases of the keys the form renders (`addresses`, `user`, ...), or
 * the alias lands in `other` and the YAML shows a key the form also edits.
 */
export function splitKnown(entry: Obj, known: Set<string>): { known: Obj; other: Obj } {
  const k: Obj = {}
  const other: Obj = {}
  for (const [key, value] of Object.entries(entry)) (known.has(key) ? k : other)[key] = value
  return { known: k, other }
}

/** A problem in YAML the operator typed that the parser accepts but the panel can't keep. */
export class EntryYamlError extends Error {
  readonly messageKey: string
  readonly params: Record<string, string>
  constructor(messageKey: string, params: Record<string, string>) {
    super(`${messageKey}: ${params.value ?? ''}`)
    this.name = 'EntryYamlError'
    this.messageKey = messageKey
    this.params = params
  }
}

const NULLS = new Set(['', '~', 'null', 'Null', 'NULL'])
const TRUE = new Set(['true', 'True', 'TRUE'])
const FALSE = new Set(['false', 'False', 'FALSE'])
// Lower-case prefixes only, digits right after them (`0x_1F` and `0X1F` are strings).
const RADIX = /^([+-]?)0(?:x([0-9a-fA-F]+)|o([0-7]+)|b([01]+))$/
// No leading zeros: `0123` is a string, `-0` is zero.
const DECIMAL = /^[+-]?(?:0|[1-9][0-9]*)$/
// Needs a point or an exponent; leading zeros are fine here (`012.5` is 12.5).
const FLOAT = /^[+-]?(?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+(?=[eE]))(?:[eE][+-]?[0-9]+)?$/
const NON_FINITE = /^(?:[+-]?\.inf|\.nan)$/i

function exact(n: number | bigint, source: string): number {
  if (typeof n === 'bigint') {
    if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < -BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new EntryYamlError('forms.problem.yamlUnsafeInteger', { value: source })
    }
    return Number(n)
  }
  return n === 0 ? 0 : n
}

/**
 * What shoes' YAML reader (serde_yaml 0.9) makes of a plain scalar, as the sidecar measured
 * it: null, booleans in three spellings, integers in decimal (no leading zeros) and lower-case
 * 0x/0o/0b, floats with a point or an exponent; everything else is a string, including YAML
 * 1.1's yes/no/on/off. `.inf` and `.nan` have no JSON form, and an integer beyond 2^53 has no
 * exact JavaScript one: both are refused rather than changed.
 */
export function plainScalar(source: string): unknown {
  if (NULLS.has(source)) return null
  if (TRUE.has(source)) return true
  if (FALSE.has(source)) return false
  const radix = RADIX.exec(source)
  if (radix) {
    const [, sign, hex, oct, bin] = radix
    const n = BigInt(hex !== undefined ? `0x${hex}` : oct !== undefined ? `0o${oct}` : `0b${bin}`)
    return exact(sign === '-' ? -n : n, source)
  }
  if (DECIMAL.test(source)) return exact(BigInt(source.replace(/^\+/, '')), source)
  if (FLOAT.test(source)) {
    const n = Number(source)
    // `1e999` overflows to Infinity, which JSON would turn into null.
    if (!Number.isFinite(n)) throw new EntryYamlError('forms.problem.yamlNonFinite', { value: source })
    return exact(n, source)
  }
  if (NON_FINITE.test(source)) throw new EntryYamlError('forms.problem.yamlNonFinite', { value: source })
  return source
}

const STR_TAG = 'tag:yaml.org,2002:str'

/**
 * Parses YAML the operator typed (Other fields, a field's YAML block) the way shoes reads it:
 * every scalar starts as a string (the failsafe schema), and plain ones are resolved by
 * plainScalar. Quoted and block scalars stay strings, `!!str` forces one, and any other tag
 * or a mapping or list used as a key is refused. Throws the parser's first error on bad
 * syntax, or an EntryYamlError for a value the panel can't keep. entryToYaml quotes every
 * string this would read as something else, so text → value → text round-trips.
 */
export function parseEntryYaml(text: string): unknown {
  const doc = parseDocument(text, { schema: 'failsafe' })
  if (doc.errors.length) throw doc.errors[0]
  visit(doc, {
    Pair(_key, pair: Pair) {
      // A mapping or list as a key has no JSON form (`? [1, 2]`).
      if (isMap(pair.key) || isSeq(pair.key)) throw new EntryYamlError('forms.problem.yamlComplexKey', { value: String(pair.key) })
    },
    Map(_key, node) {
      if (node.tag) throw new EntryYamlError('forms.problem.yamlTag', { value: node.tag })
    },
    Seq(_key, node) {
      if (node.tag) throw new EntryYamlError('forms.problem.yamlTag', { value: node.tag })
    },
    Scalar(key, node: Scalar) {
      const source = typeof node.source === 'string' ? node.source : String(node.value ?? '')
      // `!!str` forces a string, as serde_yaml does; any other tag is refused.
      if (node.tag === STR_TAG) node.value = source
      else if (node.tag) throw new EntryYamlError('forms.problem.yamlTag', { value: node.tag })
      // A key is its text: `null: a` is the key "null", as a JSON key must be a string anyway.
      else if (key === 'key') node.value = source
      else if (node.type === 'PLAIN') node.value = plainScalar(source)
    },
  })
  return doc.toJS()
}

const readsAsString = (s: string) => {
  try {
    return plainScalar(s) === s
  } catch {
    return false
  }
}

/**
 * Adds the keys of the "other fields" YAML to the form's values. A key the form has keeps the
 * form's value (pass `known` with its aliases, as for `splitKnown`), and so does a key in
 * `owned`, the keys the form renders whether set or not; such keys are listed in `ignored` so
 * the form can say so. `error` is the YAML parser's message for bad syntax, or a message key
 * (with `params`): `forms.problem.otherNotMapping` when the text isn't a mapping, or an
 * EntryYamlError's key for a value the panel can't keep.
 */
export function mergeOther(
  known: Obj,
  otherYaml: string,
  owned: Set<string> = new Set(),
): { entry: Obj; ignored?: string[] } | { error: string; params?: Record<string, string> } {
  let doc: unknown
  try {
    doc = parseEntryYaml(otherYaml)
  } catch (e) {
    if (e instanceof EntryYamlError) return { error: e.messageKey, params: e.params }
    return { error: e instanceof Error ? e.message : String(e) }
  }
  if (doc === null || doc === undefined) return { entry: { ...known } }
  if (typeof doc !== 'object' || Array.isArray(doc)) return { error: 'forms.problem.otherNotMapping' }
  const isOwned = (k: string) => Object.hasOwn(known, k) || owned.has(k)
  const ignored = Object.keys(doc).filter(isOwned)
  const entry = orderFirst(known, doc as Obj, isOwned)
  return ignored.length ? { entry, ignored } : { entry }
}

// Form keys first, then the YAML's extra keys, so the entry reads the way the form wrote it.
// Own keys only: `constructor` or `toString` in the YAML are keys like any other.
function orderFirst(known: Obj, other: Obj, isOwned: (k: string) => boolean): Obj {
  const out: Obj = { ...known }
  for (const [k, v] of Object.entries(other)) {
    if (!isOwned(k)) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true })
  }
  return out
}

const RESERVED = new Set(['y', 'n', 'yes', 'no', 'on', 'off', 'true', 'false', 'null', '~'])

/** A plain scalar YAML 1.1 or 1.2 would read as another type; mirrors the hub's renderer (panel_config/managed.rs). */
function ambiguous(s: string): boolean {
  // Whatever shoes would read as another type (or refuse) is quoted.
  if (!readsAsString(s)) return true
  const lower = s.toLowerCase()
  if (RESERVED.has(lower)) return true
  const t = s.replace(/^[+-]/, '')
  const tl = t.toLowerCase()
  if (['.inf', '.nan', 'inf', 'nan', 'infinity'].includes(tl)) return true
  if (/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return true
  if (/^0(x[0-9a-f_]+|o[0-7_]+|b[01_]+)$/i.test(tl)) return true
  if (/^\d[\d_]*$/.test(t)) return true
  if (/^\d+(:\d+)+(\.\d*)?$/.test(t)) return true
  return /^\d{4}-\d{2}-\d{2}/.test(s)
}

/** What "View YAML" shows: block style, with strings YAML would misread double-quoted. */
export function entryToYaml(entry: unknown): string {
  const doc = new Document(entry, { version: '1.1' })
  visit(doc, {
    Scalar(_key, node: Scalar) {
      if (typeof node.value === 'string' && ambiguous(node.value)) node.type = 'QUOTE_DOUBLE'
    },
  })
  return doc.toString({ lineWidth: 0 })
}

import { Document, Scalar, parse, visit } from 'yaml'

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

/**
 * Adds the keys of the "other fields" YAML to the form's values. A key the form has keeps the
 * form's value (pass `known` with its aliases, as for `splitKnown`). `error` is the YAML parser's message for bad syntax, or the message key
 * `forms.problem.otherNotMapping` when the text isn't a mapping.
 */
export function mergeOther(known: Obj, otherYaml: string): { entry: Obj } | { error: string } {
  let doc: unknown
  try {
    doc = parse(otherYaml)
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
  if (doc === null || doc === undefined) return { entry: { ...known } }
  if (typeof doc !== 'object' || Array.isArray(doc)) return { error: 'forms.problem.otherNotMapping' }
  return { entry: orderFirst(known, doc as Obj) }
}

// Form keys first, then the YAML's extra keys, so the entry reads the way the form wrote it.
function orderFirst(known: Obj, other: Obj): Obj {
  const out: Obj = { ...known }
  for (const [k, v] of Object.entries(other)) if (!(k in known)) out[k] = v
  return out
}

const RESERVED = new Set(['y', 'n', 'yes', 'no', 'on', 'off', 'true', 'false', 'null', '~'])

/** A plain scalar YAML 1.1 or 1.2 would read as another type; mirrors the hub's renderer (panel_config/managed.rs). */
function ambiguous(s: string): boolean {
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

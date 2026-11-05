import { parse, stringify } from 'yaml'

type Obj = Record<string, unknown>

/** Splits an entry into the keys the form renders and the rest, keeping each side's key order. */
export function splitKnown(entry: Obj, known: Set<string>): { known: Obj; other: Obj } {
  const k: Obj = {}
  const other: Obj = {}
  for (const [key, value] of Object.entries(entry)) (known.has(key) ? k : other)[key] = value
  return { known: k, other }
}

/**
 * Adds the keys of the "other fields" YAML to the form's values. A key the form has keeps the
 * form's value. `error` is the YAML parser's message for bad syntax, or the message key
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

/** What "View YAML" shows: block style, strings YAML would misread quoted. */
export function entryToYaml(entry: unknown): string {
  return stringify(entry, { lineWidth: 0, version: '1.1' })
}

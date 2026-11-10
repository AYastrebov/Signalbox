// A rule's Match (`masks`) as a list of conditions, and back (specs/27-protocol-forms.md,
// "Stage 4", the rules form). shoes reads a mask string, a list, a predicate object or a
// rule-set source {path} (src/rules/config.rs:69-127 at v0.3.7):
// - a string, or a list of nothing but strings, is one legacy address mask;
// - any other list is `any` of its items, each string in it a legacy mask of its own;
// - an object with `path` is a rule-set file, any other object one predicate key; a remote
//   source (`url`) as a condition opens as YAML (downloads have their cards in a rule-set group).
// A list is shoes' `any` already, so the conditions are an implicit any. A top-level
// `{any: [...]}` of plain items opens as conditions too: an unchanged save hands back the value
// read, and a changed one writes the plain list shoes reads the same way.
//
// `all`, `any` and `not` are conditions that hold conditions (spec 28 B10). shoes reads each
// child of `all` and `any` as an expression of its own (config.rs:136-144), so a string there is
// one mask and several masks that match as one are a `{masks: [...]}` leaf (:96-108), which is
// how a mask condition inside them is read and written. `not` takes one expression, read and
// written as a rule's whole Match is: its conditions are an implicit any, so it matches when
// none of them does. Every shape shoes refuses, and a list nested straight inside a list, still
// opens as Match as YAML.
import { isObj } from './field-shape'
import { CONDITION_TYPES } from './registry'

type Obj = Record<string, unknown>

/**
 * One condition: a CONDITION_TYPES key and its values. `legacy` holds bare mask strings,
 * `rule_source_group` one rule-set group's name, `any_destination` none, and `path` its rule-set
 * file in `source`. `all`, `any` and `not` hold the conditions inside them in `children`.
 */
export interface Condition {
  type: string
  values: Array<string | number>
  source?: Obj
  children?: Condition[]
}

/** The conditions that hold conditions. */
export const COMPOSITE_CONDITIONS: readonly string[] = ['all', 'any', 'not']
export const isComposite = (type: string) => COMPOSITE_CONDITIONS.includes(type)

export type MasksView = { conditions: Condition[] } | { yaml: true }

const YAML: MasksView = { yaml: true }
const PREDICATES = new Map(CONDITION_TYPES.filter((c) => c.key !== 'path' && c.key !== 'legacy' && c.value !== 'composite').map((c) => [c.key, c.value]))
const CHOICES = new Map(CONDITION_TYPES.flatMap((c) => (c.choices ? [[c.key, c.choices] as const] : [])))

/** The key a rule's Match sits under: `mask` when only the alias is set (rules.rs:240-241). */
/**
 * The key a rule's Match is under: `masks`, or the `mask` or `conditions` it was written with
 * (shoes 0.3.7 reads all three, `conditions` being the canonical one: types/rules.rs:266-268).
 * The form writes back under that key, so a rule never gains a second spelling.
 */
export const masksKey = (rule: Obj): 'masks' | 'mask' | 'conditions' => (['masks', 'mask', 'conditions'] as const).find((k) => k in rule) ?? 'masks'

/** One predicate object as a condition, or null when the conditions can't show it. */
function predicate(o: Obj): Condition | null {
  if ('url' in o) return null
  if ('path' in o) return { type: 'path', values: [], source: o }
  const keys = Object.keys(o)
  // rules/config.rs:31-36: exactly one key.
  if (keys.length !== 1) return null
  const key = keys[0]
  const kind = PREDICATES.get(key)
  const v = o[key]
  // config.rs:96-108: "a masks leaf requires a mask string or a nonempty list of mask strings".
  if (key === 'masks') {
    if (typeof v === 'string') return { type: 'legacy', values: [v] }
    return Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === 'string') ? { type: 'legacy', values: [...v] } : null
  }
  if (key === 'all' || key === 'any') {
    // An empty list is kept, for the rules to flag (config.rs:136-139).
    const children = Array.isArray(v) ? childConditions(v) : null
    return children ? { type: key, values: [], children } : null
  }
  if (key === 'not') {
    if (Array.isArray(v) && v.length === 0) return { type: key, values: [], children: [] }
    const inner = readMasks(v)
    return 'conditions' in inner ? { type: key, values: [], children: inner.conditions } : null
  }
  if (kind === 'group') return typeof v === 'string' ? { type: key, values: [v] } : null
  // compile.rs:79-82: any_destination must be true.
  if (kind === 'none') return v === true ? { type: key, values: [] } : null
  // rules/config.rs:168-174 at v0.3.7: one value or a list; a value shoes doesn't know is refused,
  // so it stays YAML where the schema flags it. An empty list is kept, for the rules to flag.
  if (kind === 'choices') {
    const list = typeof v === 'string' ? [v] : v
    const known = CHOICES.get(key) ?? []
    return Array.isArray(list) && list.every((x) => typeof x === 'string' && known.includes(x)) ? { type: key, values: [...list] } : null
  }
  if (!Array.isArray(v)) return null
  if (kind === 'ports') return v.every((p) => Number.isInteger(p)) ? { type: key, values: [...v] } : null
  if (kind) return v.every((s) => typeof s === 'string') ? { type: key, values: [...v] } : null
  return null
}

/**
 * The children of an `all` or `any`, each an expression of its own: a string is one mask, a
 * `{masks}` leaf or a list of strings several that match as one. Null when a child is something
 * the conditions can't show.
 */
function childConditions(list: unknown[]): Condition[] | null {
  const out: Condition[] = []
  for (const item of list) {
    let c: Condition | null = null
    if (typeof item === 'string') c = { type: 'legacy', values: [item] }
    else if (Array.isArray(item)) c = item.length > 0 && item.every((s) => typeof s === 'string') ? { type: 'legacy', values: [...item] } : null
    else if (isObj(item)) c = predicate(item)
    if (!c) return null
    out.push(c)
  }
  return out
}

/** The items of an `any` (a list or `{any: [...]}`): runs of strings become one legacy condition. */
function items(list: unknown[]): MasksView {
  const out: Condition[] = []
  for (const item of list) {
    if (typeof item === 'string') {
      const last = out[out.length - 1]
      if (last?.type === 'legacy') last.values.push(item)
      else out.push({ type: 'legacy', values: [item] })
      continue
    }
    const c = isObj(item) ? predicate(item) : null
    if (!c) return YAML
    out.push(c)
  }
  return { conditions: out }
}

/** A rule's mask as conditions, or `{ yaml: true }` when only Match as YAML can keep it. */
export function readMasks(value: unknown): MasksView {
  if (typeof value === 'string') return { conditions: [{ type: 'legacy', values: [value] }] }
  if (Array.isArray(value)) {
    // config.rs:76-78 at v0.3.7: "rule expression list cannot be empty".
    if (value.length === 0) return YAML
    if (value.every((v) => typeof v === 'string')) return { conditions: [{ type: 'legacy', values: [...value] }] }
    return items(value)
  }
  if (!isObj(value)) return YAML
  const keys = Object.keys(value)
  if (keys.length === 1 && keys[0] === 'any') {
    // config.rs:62-65: an empty any is refused.
    return Array.isArray(value.any) && value.any.length > 0 ? items(value.any) : YAML
  }
  const c = predicate(value)
  return c ? { conditions: [c] } : YAML
}

/** One condition as shoes writes it. */
function toValue(c: Condition): unknown {
  if (c.type === 'legacy') return c.values.length === 1 ? c.values[0] : [...c.values]
  if (c.type === 'path') return c.source ?? { path: '' }
  if (c.type === 'all' || c.type === 'any') return { [c.type]: (c.children ?? []).map(childValue) }
  // No conditions left is an empty list, which the rules flag.
  if (c.type === 'not') return { not: writeConditions(c.children ?? []) ?? [] }
  const kind = PREDICATES.get(c.type)
  if (kind === 'group') return { [c.type]: c.values[0] ?? '' }
  if (kind === 'none') return { [c.type]: true }
  // One pick reads best as shoes' single value; several (or none, for the rules to flag) a list.
  if (kind === 'choices') return { [c.type]: c.values.length === 1 ? c.values[0] : [...c.values] }
  return { [c.type]: [...c.values] }
}

/** A condition as a child of `all` or `any`: one mask is a string, several a `{masks}` leaf. */
function childValue(c: Condition): unknown {
  if (c.type === 'legacy') return c.values.length === 1 ? c.values[0] : { masks: [...c.values] }
  return toValue(c)
}

/**
 * Conditions as a rule's Match or a `not`'s expression: one is a single predicate (a legacy one
 * a string, or a list of strings), several a list with legacy strings spread into it, none no
 * value.
 */
function writeConditions(conditions: Condition[]): unknown {
  if (conditions.length === 0) return undefined
  if (conditions.length === 1) return toValue(conditions[0])
  return conditions.flatMap((c) => (c.type === 'legacy' ? [...c.values] : [toValue(c)]))
}

const same = (a: Condition[], b: Condition[]) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The mask to write for `conditions`. With the conditions `original` reads as, it returns
 * `original` itself, so a no-op save is byte-equal. Otherwise one condition is a single
 * predicate (a legacy one a string, or a list of strings), and several are a list with legacy
 * strings spread into it. No conditions write no mask (undefined), never an empty list; the
 * rule then lacks Match, which ruleGroupRules flags.
 */
export function writeMasks(conditions: Condition[], original: unknown): unknown {
  const before = readMasks(original)
  if ('conditions' in before && same(before.conditions, conditions)) return original
  return writeConditions(conditions)
}

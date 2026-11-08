// Validates an entry against the generated JSON Schema. Import this only from lazy forms
// code: the validator is large and must stay out of the entry chunk (npm run check:bundle).
//
// The validator is compiled ahead of time (tools/gen-entry-validator.mjs, `npm run
// gen:validator`) from the pinned schema the hub serves. ajv's runtime compiler runs the
// code it generates with `new Function`, which the hub's CSP refuses.
import type { ErrorObject } from 'ajv'
import {
  validateCacheFileEntry,
  validateCertificateSourceEntry,
  validateClientGroupEntry,
  validateDnsGroupEntry,
  validateGlobalSettingsEntry,
  validatePemEntry,
  validateRuleGroupEntry,
  validateRuleSourceGroupEntry,
  validateServerEntry,
  validateTunEntry,
} from './entry-validator.generated'
import type { EntryKind } from './entry-kinds'
import { problemId, type FieldProblem } from './rules'

export type { EntryKind }
const VALIDATORS: Record<EntryKind, typeof validateServerEntry> = {
  server: validateServerEntry,
  tun: validateTunEntry,
  client_group: validateClientGroupEntry,
  rule_source_group: validateRuleSourceGroupEntry,
  rule_group: validateRuleGroupEntry,
  dns_group: validateDnsGroupEntry,
  certificate_source: validateCertificateSourceEntry,
  pem: validatePemEntry,
  global_settings: validateGlobalSettingsEntry,
  cache_file: validateCacheFileEntry,
}

/** `/protocol/reality_targets/x.example.com/dest` to `protocol.reality_targets.x.example.com.dest`. */
function pathOf(pointer: string): string {
  return pointer
    .split('/')
    .slice(1)
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
    .join('.')
}

const schemaKey = (k: string) => `forms.problem.schema.${k}`

/** The JSON types, in the order a message names them. */
const TYPES = ['integer', 'number', 'string', 'boolean', 'array', 'object', 'null'] as const
/** The sets of more than one type the pinned schema accepts somewhere (null aside), by message. */
const TYPE_SETS = ['integerString', 'booleanObject', 'objectString', 'arrayString', 'arrayObject', 'arrayObjectString'] as const

/** Every message key the validator can emit, for the English and Russian check. */
export const SCHEMA_MESSAGE_KEYS: string[] = [
  ...['unknownKey', 'enum', 'minItems', 'maxItems', 'minLength', 'minProperties', 'maxProperties', 'minimum', 'maximum', 'pattern', 'format', 'const', 'uniqueItems', 'anyOf'],
  ...TYPES.map((t) => `type.${t}`),
  ...TYPE_SETS.map((t) => `types.${t}`),
].map(schemaKey)

/**
 * The panel's message for a value of the wrong type, from the types the schema accepts there:
 * what to enter, never the JSON type names. `null` only means the key may be left out, so it
 * isn't named beside another type; a whole number is also a number.
 */
function typeProblem(path: string, accepted: Iterable<string>): FieldProblem {
  const set = new Set(accepted)
  if (set.size > 1) set.delete('null')
  if (set.has('integer') && set.has('number')) set.delete('integer')
  const one = [...set]
  if (one.length === 1 && (TYPES as readonly string[]).includes(one[0])) return { path, messageKey: schemaKey(`type.${one[0]}`) }
  const combo = one.sort().map((t, i) => (i ? t[0].toUpperCase() + t.slice(1) : t)).join('')
  if ((TYPE_SETS as readonly string[]).includes(combo)) return { path, messageKey: schemaKey(`types.${combo}`) }
  return { path, messageKey: schemaKey('anyOf') }
}

function problem(e: ErrorObject): FieldProblem | null {
  const base = pathOf(e.instancePath)
  const at = (key: string) => (base ? `${base}.${key}` : key)
  switch (e.keyword) {
    case 'additionalProperties':
      return { path: at(String(e.params.additionalProperty)), messageKey: schemaKey('unknownKey'), params: { key: String(e.params.additionalProperty) } }
    case 'required':
      return { path: at(String(e.params.missingProperty)), messageKey: 'forms.problem.required' }
    case 'enum':
      return { path: base, messageKey: schemaKey('enum'), params: { allowed: (e.params.allowedValues as unknown[]).join(', ') } }
    case 'type':
      // ajv's `params.type` is the schema's list joined with commas ("integer,null").
      return typeProblem(base, String(e.params.type).split(','))
    case 'minimum':
    case 'maximum':
    case 'maxItems':
    case 'maxProperties':
      return { path: base, messageKey: schemaKey(e.keyword), params: { limit: Number(e.params.limit) } }
    // The pinned schema's minLength and minProperties are all 1: "can't be empty", "add a key".
    case 'minLength':
    case 'minProperties':
    case 'minItems':
    case 'pattern':
    case 'format':
    case 'const':
    case 'uniqueItems':
      return { path: base, messageKey: schemaKey(e.keyword) }
    default:
      // oneOf, if, allOf and not only wrap the specific failures reported next to them (the
      // schema's one `not` refuses another kind's key, which additionalProperties names too).
      // anyOf is handled in validateEntry, where its sibling errors are known.
      return null
  }
}

/**
 * An `anyOf` reports one error per branch plus its own. For `anyOf` at P:
 * - the sibling `type`/`enum` errors at exactly P are dropped;
 * - if some error sits deeper than P (a missing or unknown key under P counts), only the deeper
 *   ones are kept (the branch that matched the value's shape failed inside it);
 * - otherwise one problem at P: the values to pick from when some branch is an enum, else
 *   what to enter, from the accepted types.
 */
function anyOfProblems(errors: ErrorObject[]): { drop: Set<ErrorObject>; extra: FieldProblem[] } {
  const drop = new Set<ErrorObject>()
  const extra: FieldProblem[] = []
  const anyOfs = new Set(errors.filter((e) => e.keyword === 'anyOf').map((e) => e.instancePath))
  for (const p of anyOfs) {
    const siblings = errors.filter((e) => e.instancePath === p && (e.keyword === 'type' || e.keyword === 'enum'))
    siblings.forEach((e) => drop.add(e))
    // A missing or unknown key is reported at P but belongs to the key's own path (a nullable
    // mapping such as Trojan's `shadowsocks: {}` without its cipher), so it counts as deeper.
    const inside = (e: ErrorObject) =>
      (e.instancePath.startsWith(`${p}/`) && e.keyword !== 'anyOf') ||
      (e.instancePath === p && (e.keyword === 'required' || e.keyword === 'additionalProperties'))
    const deeper = errors.some(inside)
    if (deeper) continue
    const types = new Set<string>()
    const values: string[] = []
    for (const e of siblings) {
      if (e.keyword === 'type') String(e.params.type).split(',').forEach((t) => types.add(t))
      else (e.params.allowedValues as unknown[]).forEach((v) => values.push(String(v)))
    }
    if (values.length) extra.push({ path: pathOf(p), messageKey: schemaKey('enum'), params: { allowed: values.join(', ') } })
    else if (types.size) extra.push(typeProblem(pathOf(p), types))
    else extra.push({ path: pathOf(p), messageKey: schemaKey('anyOf') })
  }
  return { drop, extra }
}

/**
 * A `oneOf` picked by a discriminator (a certificate source's or a challenge's `type`) reports
 * every branch's failures. A branch whose `const` fails on a key right under the `oneOf`'s value
 * isn't the one the entry means: its errors are dropped, as long as some branch's discriminator
 * matches (otherwise the `enum` on the key says what's wrong).
 */
function oneOfNoise(errors: ErrorObject[]): Set<ErrorObject> {
  const drop = new Set<ErrorObject>()
  for (const e of errors) {
    if (e.keyword !== 'oneOf') continue
    const base = `${e.schemaPath.slice(0, -'/oneOf'.length)}/oneOf/`
    const depth = e.instancePath.split('/').length + 1
    const branches = new Map<string, ErrorObject[]>()
    for (const x of errors) {
      if (!x.schemaPath.startsWith(base)) continue
      const i = x.schemaPath.slice(base.length).split('/')[0]
      branches.set(i, [...(branches.get(i) ?? []), x])
    }
    const mismatched = [...branches.values()].filter((list) =>
      list.some((x) => x.keyword === 'const' && x.instancePath.startsWith(`${e.instancePath}/`) && x.instancePath.split('/').length === depth),
    )
    if (mismatched.length < branches.size) for (const list of mismatched) list.forEach((x) => drop.add(x))
  }
  return drop
}

/** Schema problems for one entry of `kind`, as field paths. Empty means the schema accepts it. */
export function validateEntry(entry: unknown, kind: EntryKind = 'server'): FieldProblem[] {
  const validate = VALIDATORS[kind]
  if (validate(entry)) return []
  const errors = validate.errors ?? []
  const { drop, extra } = anyOfProblems(errors)
  for (const e of oneOfNoise(errors)) drop.add(e)
  const seen = new Set<string>()
  const out: FieldProblem[] = []
  for (const p of [...errors.filter((e) => !drop.has(e)).map(problem), ...extra]) {
    if (!p) continue
    const id = problemId(p)
    if (!seen.has(id)) {
      seen.add(id)
      out.push(p)
    }
  }
  return out
}

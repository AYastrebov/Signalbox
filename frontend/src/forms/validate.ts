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
  validateGlobalLimitsEntry,
  validatePemEntry,
  validateRuleGroupEntry,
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
  rule_group: validateRuleGroupEntry,
  dns_group: validateDnsGroupEntry,
  certificate_source: validateCertificateSourceEntry,
  pem: validatePemEntry,
  global_limits: validateGlobalLimitsEntry,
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

function problem(e: ErrorObject): FieldProblem | null {
  const base = pathOf(e.instancePath)
  const at = (key: string) => (base ? `${base}.${key}` : key)
  switch (e.keyword) {
    case 'additionalProperties':
      return { path: at(String(e.params.additionalProperty)), messageKey: 'forms.problem.schema.unknownKey', params: { key: String(e.params.additionalProperty) } }
    case 'required':
      return { path: at(String(e.params.missingProperty)), messageKey: 'forms.problem.required' }
    case 'enum':
      return { path: base, messageKey: 'forms.problem.schema.enum', params: { allowed: (e.params.allowedValues as unknown[]).join(', ') } }
    case 'type':
      return { path: base, messageKey: 'forms.problem.schema.type', params: { type: String(e.params.type) } }
    case 'minItems':
    case 'minimum':
    case 'maximum':
    case 'pattern':
    case 'format':
    case 'const':
    case 'uniqueItems':
      return { path: base, messageKey: `forms.problem.schema.${e.keyword}` }
    default:
      // oneOf, if, allOf and not only wrap the specific failures reported next to them.
      // anyOf is handled in validateEntry, where its sibling errors are known.
      return null
  }
}

/**
 * An `anyOf` reports one error per branch plus its own. For `anyOf` at P:
 * - the sibling `type`/`enum` errors at exactly P are dropped;
 * - if some error sits deeper than P, only the deeper ones are kept (the branch that
 *   matched the value's shape failed inside it);
 * - otherwise one problem at P lists the accepted types.
 */
function anyOfProblems(errors: ErrorObject[]): { drop: Set<ErrorObject>; extra: FieldProblem[] } {
  const drop = new Set<ErrorObject>()
  const extra: FieldProblem[] = []
  const anyOfs = new Set(errors.filter((e) => e.keyword === 'anyOf').map((e) => e.instancePath))
  for (const p of anyOfs) {
    const siblings = errors.filter((e) => e.instancePath === p && (e.keyword === 'type' || e.keyword === 'enum'))
    siblings.forEach((e) => drop.add(e))
    const deeper = errors.some((e) => e.instancePath.startsWith(`${p}/`) && e.keyword !== 'anyOf')
    if (deeper) continue
    const types = new Set<string>()
    for (const e of siblings) {
      if (e.keyword === 'type') String(e.params.type).split(',').forEach((t) => types.add(t))
      else (e.params.allowedValues as unknown[]).forEach((v) => types.add(String(v)))
    }
    extra.push(
      types.size
        ? { path: pathOf(p), messageKey: 'forms.problem.schema.anyOfTypes', params: { types: [...types].join(', ') } }
        : { path: pathOf(p), messageKey: 'forms.problem.schema.anyOf' },
    )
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

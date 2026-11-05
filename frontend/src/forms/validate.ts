// Validates an entry against the generated JSON Schema. Import this only from lazy forms
// code: ajv is large and must stay out of the entry chunk (npm run check:bundle).
import Ajv2020, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020'
import type { FieldProblem } from './rules'

const compiled = new WeakMap<object, ValidateFunction>()
let compileCount = 0

function compile(schema: object): ValidateFunction {
  let fn = compiled.get(schema)
  if (!fn) {
    compileCount++
    const ajv = new Ajv2020({ strict: false, allErrors: true })
    // The root is an array of entries; a listener is checked against $defs/serverEntry, which
    // gives errors for the server's keys instead of one failure per entry kind.
    ajv.addSchema(schema, 'shoes')
    fn = ajv.getSchema('shoes#/$defs/serverEntry')
    if (!fn) throw new Error('validateEntry: the schema has no $defs/serverEntry')
    compiled.set(schema, fn)
  }
  return fn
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

/** Schema problems for one server entry, as field paths. Empty means the schema accepts it. */
export function validateEntry(entry: unknown, schema: object): FieldProblem[] {
  const fn = compile(schema)
  if (fn(entry)) return []
  const errors = fn.errors ?? []
  const { drop, extra } = anyOfProblems(errors)
  const seen = new Set<string>()
  const out: FieldProblem[] = []
  for (const p of [...errors.filter((e) => !drop.has(e)).map(problem), ...extra]) {
    if (!p) continue
    const id = `${p.path}|${p.messageKey}|${JSON.stringify(p.params ?? {})}`
    if (!seen.has(id)) {
      seen.add(id)
      out.push(p)
    }
  }
  return out
}

/** Test hook: how many validators were compiled (one per schema object). */
export function compiledCount(): number {
  return compileCount
}

// Validates an entry against the generated JSON Schema. Import this only from lazy forms
// code: ajv is large and must stay out of the entry chunk (npm run check:bundle).
import Ajv2020, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020'
import type { FieldProblem } from './rules'

const compiled = new WeakMap<object, ValidateFunction>()

function compile(schema: object): ValidateFunction {
  let fn = compiled.get(schema)
  if (!fn) {
    const ajv = new Ajv2020({ strict: false, allErrors: true })
    // The root is an array of entries; a listener is checked against $defs/serverEntry, which
    // gives errors for the server's keys instead of one failure per entry kind.
    ajv.addSchema(schema, 'shoes')
    fn = ajv.getSchema('shoes#/$defs/serverEntry') as ValidateFunction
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
      // anyOf, oneOf, if, allOf and not only wrap the specific failures reported next to them.
      return null
  }
}

/** Schema problems for one server entry, as field paths. Empty means the schema accepts it. */
export function validateEntry(entry: unknown, schema: object): FieldProblem[] {
  const fn = compile(schema)
  if (fn(entry)) return []
  const seen = new Set<string>()
  const out: FieldProblem[] = []
  for (const e of fn.errors ?? []) {
    const p = problem(e)
    if (!p) continue
    const id = `${p.path}|${p.messageKey}|${JSON.stringify(p.params ?? {})}`
    if (!seen.has(id)) {
      seen.add(id)
      out.push(p)
    }
  }
  return out
}

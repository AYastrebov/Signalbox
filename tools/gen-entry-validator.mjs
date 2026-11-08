// Generates frontend/src/forms/entry-validator.generated.js, the protocol forms'
// schema validators for one entry of each kind a form edits (DEFS below: `#/$defs/serverEntry`,
// `#/$defs/tunEntry`, `#/$defs/clientGroupEntry`, and stage 4's rule group, DNS group,
// certificate source, PEM, global settings and cache file entries, and spec 28's rule source group, of the pinned shoes config
// schema). It is generated output: edit this script, never the JS, and
// regenerate with
//
//   cd frontend && npm run gen:validator       (or: node tools/gen-entry-validator.mjs [output-path])
//
// Why ahead of time: ajv compiles a schema into JavaScript source and runs it with
// `new Function`, which the hub's Content Security Policy (`default-src 'self'`, no
// 'unsafe-eval'; sidecar/src/http/ui.rs) refuses, so a runtime compile left the
// Listeners form empty. ajv's standalone mode writes that source to a module instead.
//
// The schema is schema/shoes-config.v<SHOES_VERSION>.json for the version pinned in
// deploy/shoes-pins.env, the file the hub embeds and serves at /api/v1/config/schema.
// When it changes, regenerate: frontend/src/forms/__tests__/entry-validator.spec.ts
// fails while the committed file differs from this script's output.
//
// ajv comes from frontend/node_modules (run `npm install` there first).
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(resolve(repoRoot, 'frontend/package.json'))
const Ajv2020 = require('ajv/dist/2020').default
const standaloneCode = require('ajv/dist/standalone').default

const pins = readFileSync(resolve(repoRoot, 'deploy/shoes-pins.env'), 'utf8')
const SHOES_VERSION = pins.match(/^SHOES_VERSION=v?(\S+)$/m)?.[1]
if (!SHOES_VERSION) throw new Error('gen-entry-validator: no SHOES_VERSION in deploy/shoes-pins.env')
const schemaPath = `schema/shoes-config.v${SHOES_VERSION}.json`
const defaultOut = resolve(repoRoot, 'frontend/src/forms/entry-validator.generated.js')

// Annotations don't change what validates or which errors come out, and leaving them
// out keeps the module smaller (about 13% gzip). Only schema positions are walked, so a
// property that happens to be called `description` stays.
const ANNOTATIONS = new Set(['title', 'description', 'examples', 'default', 'deprecated', '$comment', 'markdownDescription'])
const MAPS = ['properties', 'patternProperties', '$defs', 'dependentSchemas']
const LISTS = ['allOf', 'anyOf', 'oneOf', 'prefixItems']
const ONE = ['items', 'additionalProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems']
function strip(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const out = {}
  for (const [k, v] of Object.entries(schema)) {
    if (ANNOTATIONS.has(k)) continue
    if (MAPS.includes(k)) out[k] = Object.fromEntries(Object.entries(v).map(([name, s]) => [name, strip(s)]))
    else if (LISTS.includes(k)) out[k] = v.map(strip)
    else if (ONE.includes(k)) out[k] = strip(v)
    else out[k] = v
  }
  return out
}

/** The defs a form validates an entry against, one exported validator each. */
const DEFS = [
  'serverEntry', 'tunEntry', 'clientGroupEntry',
  'ruleGroupEntry', 'ruleSourceGroupEntry', 'dnsGroupEntry', 'certificateSourceEntry', 'pemEntry', 'globalSettingsEntry', 'cacheFileEntry',
]

/**
 * The module as the exact text written to disk.
 *
 * The validation options match what src/forms/validate.ts used to compile at runtime:
 * draft 2020-12, `strict: false`, `allErrors: true`. `inlineRefs: false` only changes
 * the generated code's shape (one function per $ref'd def instead of copies), not the
 * errors, and keeps it smaller.
 */
export function validatorText(schema = JSON.parse(readFileSync(resolve(repoRoot, schemaPath), 'utf8'))) {
  const ajv = new Ajv2020({ strict: false, allErrors: true, inlineRefs: false, code: { source: true, esm: true } })
  ajv.addSchema(strip(schema), 'shoes')
  for (const def of DEFS) {
    if (!ajv.getSchema(`shoes#/$defs/${def}`)) throw new Error(`gen-entry-validator: ${schemaPath} has no $defs/${def}`)
  }
  // `serverEntry` is exported as `validateServerEntry`, and so on.
  let code = standaloneCode(ajv, Object.fromEntries(DEFS.map((def) => [`validate${def[0].toUpperCase()}${def.slice(1)}`, `shoes#/$defs/${def}`])))
  // ajv's ESM output still pulls its runtime helpers (ajv/dist/runtime/*, CommonJS) in
  // with require(). Turn each into an import; `cjs` picks the helper out under both
  // Node's CommonJS interop (Vitest) and the bundler's.
  const imports = []
  code = code.replace(/const (func\d+) = require\("(ajv\/dist\/runtime\/[\w-]+)"\)\.default;/g, (_, name, mod) => {
    imports.push(`import * as ${name}$ from '${mod}.js'`)
    return `const ${name} = cjs(${name}$);`
  })
  if (/\brequire\(/.test(code)) throw new Error('gen-entry-validator: the generated code has a require() this script does not rewrite')
  if (/new Function|\beval\(/.test(code)) throw new Error('gen-entry-validator: the generated code evaluates strings, which the hub CSP refuses')
  const header = [
    '// @ts-nocheck',
    `// Generated by tools/gen-entry-validator.mjs from ${schemaPath} (${DEFS.map((d) => `#/$defs/${d}`).join(', ')}). Do not edit;`,
    '// regenerate with `npm run gen:validator` in frontend/.',
    ...imports,
    'const cjs = (m) => (m.default && m.default.__esModule ? m.default.default : m.default)',
  ]
  return `${header.join('\n')}\n${code.replace(/^"use strict";/, '')}\n`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(process.argv[2] ? resolve(process.argv[2]) : defaultOut, validatorText())
}

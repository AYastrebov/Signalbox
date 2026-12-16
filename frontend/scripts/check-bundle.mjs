#!/usr/bin/env node
// Bundle budget for the main entry (spec 26): run after `npm run build`.
//
// Fails when
//   - the entry chunk's gzip size is more than 5120 B over bundle-baseline.json, or
//   - the initial JS (the entry plus its static import closure, gzip bytes summed) is more
//     than 10240 B over initialGzipBytes in bundle-baseline.json, or
//   - the `codemirror` chunk is reachable from the entry through static imports
//     (it may only load through a dynamic import, on /config), or
//   - a page that loads its forms late (LATE_FORMS) imports the form, the validator or
//     CodeMirror statically, so that opening it would download them, or
//   - a lazy locale area (forms, listeners, exits, …) is in the entry's static closure, or
//   - any built chunk calls `new Function` or `eval`, which the hub's CSP refuses.
//
// Raise the baseline only on purpose, in its own commit, with the reason.
import { readdirSync, readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BUDGET_BYTES = 5120
const INITIAL_BUDGET_BYTES = 10240
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')

function fail(message) {
  console.error(`check-bundle: ${message}`)
  process.exit(1)
}

let manifest
try {
  manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'))
} catch (e) {
  fail(`can't read dist/.vite/manifest.json (${e.message}). Run \`npm run build\` first.`)
}
const { entryGzipBytes: baseline, initialGzipBytes } = JSON.parse(readFileSync(join(root, 'bundle-baseline.json'), 'utf8'))
if (!Number.isInteger(baseline)) fail('bundle-baseline.json has no integer entryGzipBytes.')
if (!Number.isInteger(initialGzipBytes)) fail('bundle-baseline.json has no integer initialGzipBytes.')

const entries = Object.entries(manifest).filter(([, chunk]) => chunk.isEntry)
if (entries.length !== 1) fail(`expected one entry chunk, found ${entries.length}.`)
const [entryKey, entry] = entries[0]

const gzipBytes = (file) => gzipSync(readFileSync(join(dist, file))).length
const isCodemirror = (chunk) => chunk.name === 'codemirror'

// Everything the entry loads before the first route: its static imports, transitively.
const closureOf = (key, seen = new Set()) => {
  if (seen.has(key)) return seen
  seen.add(key)
  for (const dep of manifest[key].imports ?? []) closureOf(dep, seen)
  return seen
}
const staticClosure = closureOf(entryKey)

const codemirror = Object.entries(manifest).filter(([, chunk]) => isCodemirror(chunk))
if (!codemirror.length) fail('no `codemirror` chunk in the manifest; check build.rolldownOptions in vite.config.ts.')
const leaked = codemirror.filter(([key]) => staticClosure.has(key)).map(([, c]) => c.file)
if (leaked.length) {
  fail(`the entry imports the codemirror chunk statically (${leaked.join(', ')}). It must load only through a dynamic import (the Config view's editor).`)
}
// The forms' schema validator (the generated module plus ajv's runtime helpers, in the
// `ajv` chunk) is as lazy as CodeMirror. It has no chunk until some code imports it,
// so a missing chunk is fine; one in the static closure is not.
const ajv = Object.entries(manifest).filter(([, chunk]) => chunk.name === 'ajv')
const ajvLeaked = ajv.filter(([key]) => staticClosure.has(key)).map(([, c]) => c.file)
if (ajvLeaked.length) {
  fail(`the entry imports the ajv chunk statically (${ajvLeaked.join(', ')}). Only the lazy forms code (src/forms/validate.ts) may import the entry validator.`)
}
// These pages show what runs, and load their forms when one opens (spec 37, "Loading").
const LATE_FORMS = ['src/views/ExitsView.vue', 'src/views/RoutingView.vue']
for (const page of LATE_FORMS) {
  if (!manifest[page]) fail(`${page} has no chunk of its own.`)
  const heavy = [...closureOf(page)].filter((key) => ['codemirror', 'ajv', 'registry', 'EntryForm'].includes(manifest[key].name))
  if (heavy.length) fail(`${page} imports ${heavy.map((key) => manifest[key].file).join(', ')} statically. Load the forms with lazyForm (src/lib/lazy-form.ts).`)
}
// The lazy locale areas (LazyAreas in src/i18n/locales/en/index.ts: type-only imports)
// load with their routes. A static import inlines the file into the entry and leaves
// no chunk of its own, so each must have a chunk, outside the static closure.
const enIndex = readFileSync(join(root, 'src/i18n/locales/en/index.ts'), 'utf8')
const lazyAreas = [...enIndex.matchAll(/typeof import\('\.\/(\w+)\.json'\)/g)].map((m) => m[1])
if (!lazyAreas.length) fail('found no lazy areas (typeof import(...)) in src/i18n/locales/en/index.ts.')
for (const area of lazyAreas) {
  const key = `src/i18n/locales/en/${area}.json`
  if (!manifest[key]) fail(`the English ${area} area has no chunk of its own; something imports ${key} statically. Load it with loadAreas.`)
  if (staticClosure.has(key)) fail(`the entry imports the English ${area} area statically (${manifest[key].file}). Load it with loadAreas.`)
}
const reachable = new Set()
const walkAll = (key) => {
  if (reachable.has(key)) return
  reachable.add(key)
  for (const dep of [...(manifest[key].imports ?? []), ...(manifest[key].dynamicImports ?? [])]) walkAll(dep)
}
walkAll(entryKey)
if (!codemirror.some(([key]) => reachable.has(key))) fail('the codemirror chunk is not reachable from the entry at all.')

// A static import cycle between two chunks lets one evaluate before the other
// has defined what it imports (v0.3.0: `codemirror` ↔ `YamlEditor` left the
// loglevel wrapper undefined and the editor failed to load). Fail on any cycle.
const state = new Map() // key → 'open' | 'done'
const cycleFrom = (key, path) => {
  if (state.get(key) === 'done') return null
  if (state.get(key) === 'open') return [...path.slice(path.indexOf(key)), key]
  state.set(key, 'open')
  for (const dep of manifest[key].imports ?? []) {
    const found = cycleFrom(dep, [...path, key])
    if (found) return found
  }
  state.set(key, 'done')
  return null
}
for (const key of Object.keys(manifest)) {
  const cycle = cycleFrom(key, [])
  if (cycle) fail(`static import cycle between chunks: ${cycle.map((k) => manifest[k].file).join(' → ')}. Check codeSplitting groups in vite.config.ts.`)
}

// The hub's CSP (sidecar/src/http/mod.rs) has no 'unsafe-eval', so the browser refuses
// `new Function` and `eval`. v0.3.x compiled the forms' validator with ajv at runtime and
// the Listeners form rendered empty on the hub; the validator is now generated ahead of
// time (tools/gen-entry-validator.mjs). Every chunk is scanned, third-party ones included.
// Minifiers drop the `new`, so a bare `Function(` counts too.
const EVAL_PATTERNS = [/new\s+Function\b/g, /(?<![\w$.])Function\s*\((?!\?)/g, /(?<![\w$.])eval\s*\(/g]
// Known code that can't run in a browser, each matched exactly where it stands (a regex
// on the 80 characters before the match). Empty since JSON5, and the core-js global
// lookup it brought, left the codemirror chunk (vite.config.ts, SCHEMA_SWAPS).
const EVAL_ALLOWED = []
const assets = join(dist, 'assets')
const evals = []
for (const file of readdirSync(assets).filter((f) => f.endsWith('.js'))) {
  const text = readFileSync(join(assets, file), 'utf8')
  for (const re of EVAL_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const before = text.slice(Math.max(0, m.index - 80), m.index)
      if (EVAL_ALLOWED.some((ok) => ok.test(before))) continue
      evals.push(`${file}: …${text.slice(Math.max(0, m.index - 40), m.index + 40).replace(/\s+/g, ' ')}…`)
    }
  }
}
if (evals.length) {
  fail(`built code evaluates strings, which the hub's CSP refuses (no 'unsafe-eval'):\n  ${evals.join('\n  ')}\nIf this is ajv compiling a schema, use the generated validator (npm run gen:validator).`)
}

const size = gzipBytes(entry.file)
const delta = size - baseline
const sign = delta >= 0 ? '+' : ''
console.log(`check-bundle: entry ${entry.file} ${size} B gzip, baseline ${baseline} B, delta ${sign}${delta} B (budget +${BUDGET_BYTES} B)`)
console.log(`check-bundle: codemirror chunk ${codemirror.map(([, c]) => `${c.file} ${gzipBytes(c.file)} B gzip`).join(', ')}, dynamic only`)
// The entry plus its static imports (vue-i18n, the English messages, shared chunks):
// what a first visit downloads before any route.
const initial = [...staticClosure].reduce((sum, key) => sum + gzipBytes(manifest[key].file), 0)
const initialDelta = initial - initialGzipBytes
console.log(`check-bundle: initial JS ${initial} B gzip, baseline ${initialGzipBytes} B, delta ${initialDelta >= 0 ? '+' : ''}${initialDelta} B (budget +${INITIAL_BUDGET_BYTES} B)`)
if (delta > BUDGET_BYTES) fail(`the entry grew by ${delta} B gzip, over the ${BUDGET_BYTES} B budget.`)
if (initialDelta > INITIAL_BUDGET_BYTES) fail(`the initial JS grew by ${initialDelta} B gzip, over the ${INITIAL_BUDGET_BYTES} B budget.`)

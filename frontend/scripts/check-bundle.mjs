#!/usr/bin/env node
// Bundle budget for the main entry (spec 26): run after `npm run build`.
//
// Fails when
//   - the entry chunk's gzip size is more than 5120 B over bundle-baseline.json, or
//   - the initial JS (the entry plus its static import closure, gzip bytes summed) is more
//     than 10240 B over initialGzipBytes in bundle-baseline.json, or
//   - the `codemirror` chunk is reachable from the entry through static imports
//     (it may only load through a dynamic import, on /config).
//
// Raise the baseline only on purpose, in its own commit, with the reason.
import { readFileSync } from 'node:fs'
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
const staticClosure = new Set()
const walk = (key) => {
  if (staticClosure.has(key)) return
  staticClosure.add(key)
  for (const dep of manifest[key].imports ?? []) walk(dep)
}
walk(entryKey)

const codemirror = Object.entries(manifest).filter(([, chunk]) => isCodemirror(chunk))
if (!codemirror.length) fail('no `codemirror` chunk in the manifest; check build.rolldownOptions in vite.config.ts.')
const leaked = codemirror.filter(([key]) => staticClosure.has(key)).map(([, c]) => c.file)
if (leaked.length) {
  fail(`the entry imports the codemirror chunk statically (${leaked.join(', ')}). It must load only through a dynamic import (the Config view's editor).`)
}
// ajv (the forms' schema validator) is as lazy as CodeMirror. It has no chunk until some
// code imports it, so a missing chunk is fine; one in the static closure is not.
const ajv = Object.entries(manifest).filter(([, chunk]) => chunk.name === 'ajv')
const ajvLeaked = ajv.filter(([key]) => staticClosure.has(key)).map(([, c]) => c.file)
if (ajvLeaked.length) {
  fail(`the entry imports the ajv chunk statically (${ajvLeaked.join(', ')}). Only the lazy forms code (src/forms/validate.ts) may import ajv.`)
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

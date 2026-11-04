#!/usr/bin/env node
// The release tag must match both the panel (frontend/package.json) and the
// sidecar binary, which reports its Cargo version (sidecar/Cargo.toml).
import { readFileSync } from 'fs'
import { resolve } from 'path'

const tag = process.env.TAG || process.argv[2]
if (!tag) {
  console.error('Usage: TAG=v1.2.3 node check-tag-matches-package.mjs')
  process.exit(1)
}

const expected = tag.replace(/^v/, '')

const pkgPath = 'frontend/package.json'
const pkg = JSON.parse(readFileSync(resolve(process.cwd(), pkgPath), 'utf-8'))

// `version` from the [package] table of Cargo.toml.
const cargoPath = 'sidecar/Cargo.toml'
function cargoVersion(text) {
  let inPackage = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('[')) {
      inPackage = line === '[package]'
      continue
    }
    const m = inPackage && line.match(/^version\s*=\s*"([^"]*)"/)
    if (m) return m[1]
  }
  return undefined
}
const cargo = cargoVersion(readFileSync(resolve(process.cwd(), cargoPath), 'utf-8'))

let ok = true
if (pkg.version !== expected) {
  console.error(`Version mismatch: git tag is ${tag}, ${pkgPath} version is ${pkg.version}`)
  ok = false
}
if (cargo !== expected) {
  console.error(`Version mismatch: git tag is ${tag}, ${cargoPath} version is ${cargo ?? '(none)'}`)
  ok = false
}
if (!ok) process.exit(1)

console.log(`OK: tag ${tag} matches ${pkgPath} and ${cargoPath} version ${expected}`)

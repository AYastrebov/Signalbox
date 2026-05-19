#!/usr/bin/env node
import { readFileSync } from 'fs'
import { resolve } from 'path'

const tag = process.env.TAG || process.argv[2]
if (!tag) {
  console.error('Usage: TAG=v1.2.3 node check-tag-matches-package.mjs')
  process.exit(1)
}

const expected = tag.replace(/^v/, '')
const pkgPath = resolve(process.cwd(), 'frontend/package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))

if (pkg.version !== expected) {
  console.error(`Version mismatch: git tag is ${tag}, package.json version is ${pkg.version}`)
  process.exit(1)
}

console.log(`OK: tag ${tag} matches package.json version ${pkg.version}`)

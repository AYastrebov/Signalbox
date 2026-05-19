#!/usr/bin/env node
import { readFileSync } from 'fs'
import { resolve } from 'path'

const version = process.argv[2]
if (!version) {
  console.error('Usage: node extract-changelog-section.mjs <version>')
  process.exit(1)
}

const changelogPath = resolve(process.cwd(), 'CHANGELOG.md')
const content = readFileSync(changelogPath, 'utf-8')

const header = `## [${version}]`
const start = content.indexOf(header)
if (start === -1) {
  console.error(`Section ${header} not found in CHANGELOG.md`)
  process.exit(1)
}

const nextHeader = content.indexOf('## [', start + header.length)
const end = nextHeader === -1 ? content.length : nextHeader

const section = content.slice(start + header.length, end).trim()
// Drop the date line if present
const lines = section.split('\n')
const firstLine = lines[0].trim()
if (/^—\s*\d{4}-\d{2}-\d{2}$/.test(firstLine) || /^-\s*\d{4}-\d{2}-\d{2}$/.test(firstLine)) {
  console.log(lines.slice(1).join('\n').trim())
} else {
  console.log(section.trim())
}

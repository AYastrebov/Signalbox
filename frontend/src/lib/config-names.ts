import { parseDocument } from 'yaml'

// Names the config defines, for the editor's name completion. A shoes config
// is a list of entries; a name sits under one of these keys at any depth
// (`name` inside a listener's protocol, `client_group: exits` at the top).

const DEFINING_KEYS = new Set(['name', 'client_group', 'rule_group', 'rule_source_group', 'pem', 'dns_group', 'certificate_source'])

/** Keys whose value (or list items) refers to a name defined elsewhere. */
const REFERENCING_KEYS = ['client_chain', 'rules', 'rule_source_group', 'certificate_source', 'pem', 'dns']

function walk(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, out)
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (DEFINING_KEYS.has(key) && typeof value === 'string' && value !== '') out.add(value)
      else walk(value, out)
    }
  }
}

/** Every defined name across the texts, sorted. A text that doesn't parse adds nothing. */
export function collectNames(...texts: string[]): string[] {
  const out = new Set<string>()
  for (const text of texts) {
    const doc = parseDocument(text)
    if (doc.errors.length) continue
    walk(doc.toJS(), out)
  }
  return [...out].sort()
}

const indentOf = (line: string) => /^[\s-]*/.exec(line)![0].length

/**
 * Whether the cursor (on `lineIndex`, at column `col`) is typing a name
 * reference: the value after `client_chain:` and friends on the same line, or
 * a `- ` item in a list under one. Returns the key and what's typed so far.
 */
export function nameReferenceAt(
  lines: string[],
  lineIndex: number,
  col: number,
): { key: string; typed: string } | null {
  const before = lines[lineIndex].slice(0, col)
  const keys = REFERENCING_KEYS.join('|')
  const inline = new RegExp(`^\\s*(?:-\\s+)?(${keys}):\\s+([\\w.-]*)$`).exec(before)
  if (inline) return { key: inline[1], typed: inline[2] }

  const item = /^(\s*)-\s+([\w.-]*)$/.exec(before)
  if (!item) return null
  const indent = item[1].length
  // The parent is the nearest line above that isn't another item of this list.
  for (let i = lineIndex - 1; i >= 0; i--) {
    const line = lines[i]
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    if (/^\s*-\s/.test(line) && /^\s*/.exec(line)![0].length === indent) continue
    const parent = new RegExp(`^\\s*(?:-\\s+)?(${keys}):\\s*$`).exec(line)
    return parent && indentOf(line) <= indent + 2 ? { key: parent[1], typed: item[2] } : null
  }
  return null
}

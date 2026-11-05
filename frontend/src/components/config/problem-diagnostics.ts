import type { Diagnostic } from '@codemirror/lint'
import type { Text } from '@codemirror/state'
import type { Problem } from '../../types/hub'

/**
 * Problems from `check` (YAML, panel rules, shoes) as errors on their lines,
 * with the message verbatim. One without a line is about the whole file: it
 * goes on line 1. A line past the end (stale after an edit) lands on the last.
 * Only YamlEditor imports this, so it stays in the lazy editor chunk.
 */
export function problemDiagnostics(problems: Problem[], doc: Text): Diagnostic[] {
  return problems.map((p) => {
    const line = doc.line(p.line === null ? 1 : Math.min(Math.max(p.line, 1), doc.lines))
    return { from: line.from, to: line.to, severity: 'error', source: p.source, message: p.message }
  })
}

import { describe, expect, it } from 'vitest'
import { Text } from '@codemirror/state'
import type { Problem } from '../../../types/hub'
import { problemDiagnostics } from '../problem-diagnostics'

const doc = Text.of(['- address: 0.0.0.0:443', '  protocol:', '    type: vless'])
const p = (line: number | null, message: string): Problem => ({ source: 'shoes', line, entry: null, message })

describe('problemDiagnostics', () => {
  it('marks a problem on its line, as an error with the message verbatim', () => {
    const [d] = problemDiagnostics([p(2, "missing field `name'")], doc)
    expect(d).toEqual({ from: doc.line(2).from, to: doc.line(2).to, severity: 'error', source: 'shoes', message: "missing field `name'" })
  })

  it('puts a problem without a line at the top of the file', () => {
    const [d] = problemDiagnostics([p(null, 'two controllers')], doc)
    expect(d).toMatchObject({ from: 0, to: doc.line(1).to, severity: 'error', message: 'two controllers' })
  })

  it('keeps a line past the end inside the document', () => {
    const [d] = problemDiagnostics([p(40, 'stale')], doc)
    expect(d.from).toBe(doc.line(3).from)
  })
})

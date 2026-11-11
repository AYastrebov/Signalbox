// The hub's API types are generated (tools/gen-hub-types.mjs) from the document the hub's handlers
// describe (schema/hub-openapi.json). The script runs as its own process, as the entry validator's
// does: it sits outside src/ and outside the Docker build's copy of the panel.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../../../..')
const script = join(root, 'tools/gen-hub-types.mjs')

function inTemp<T>(run: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'hub-types-'))
  try {
    return run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('hub.generated.ts', () => {
  it('is what tools/gen-hub-types.mjs makes from schema/hub-openapi.json', () => {
    inTemp((dir) => {
      const out = join(dir, 'hub.generated.ts')
      execFileSync(process.execPath, [script, out])
      const committed = readFileSync(join(root, 'frontend/src/types/hub.generated.ts'), 'utf8')
      expect(readFileSync(out, 'utf8') === committed, 'hub.generated.ts is stale: run `npm run gen:hub-types` in frontend/').toBe(true)
    })
  })

  it('refuses a schema keyword it does not know rather than guess', () => {
    inTemp((dir) => {
      const doc = join(dir, 'doc.json')
      writeFileSync(doc, JSON.stringify({ components: { schemas: { X: { type: 'object', patternProperties: {} } } } }))
      expect(() => execFileSync(process.execPath, [script, join(dir, 'out.ts'), doc], { stdio: 'pipe' })).toThrow(
        /unknown keyword patternProperties/,
      )
    })
  })
})

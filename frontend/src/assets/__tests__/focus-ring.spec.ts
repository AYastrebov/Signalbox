import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = join(import.meta.dirname, '../../')

function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return e.name === '__tests__' ? [] : vueFiles(p)
    return e.name.endsWith('.vue') ? [p] : []
  })
}

describe('focus ring on fields', () => {
  it('main.css gives inputs, selects and textareas the buttons’ 2 px accent ring', () => {
    const css = readFileSync(join(src, 'assets/main.css'), 'utf8')
    expect(css).toMatch(
      /input:focus-visible,\s*textarea:focus-visible,\s*select:focus-visible\s*\{\s*outline: 2px solid var\(--accent\);\s*outline-offset: 2px;/,
    )
  })

  it('main.css gives links, buttons, summaries and tab stops the same ring by default', () => {
    // At zero specificity, so a component's own ring (the nav's inset one) still wins.
    const css = readFileSync(join(src, 'assets/main.css'), 'utf8')
    expect(css).toMatch(/:where\(a, button, summary, \[tabindex\]\):focus-visible\s*\{\s*outline: 2px solid var\(--accent\);\s*outline-offset: 2px;/)
  })

  it('no component takes the ring off a field on focus', () => {
    // A scoped `…input:focus { outline: none }` outranks the global rule and leaves only a 1 px border.
    const rule = /([^{}]*:focus[^{}]*)\{([^{}]*)\}/g
    const offenders: string[] = []
    for (const file of vueFiles(src)) {
      const text = readFileSync(file, 'utf8')
      const style = text.slice(text.indexOf('<style'))
      for (const [, selector, body] of style.matchAll(rule)) {
        if (/outline:\s*none/.test(body) && /(input|select|textarea|cm-)/.test(selector)) {
          offenders.push(`${file.slice(src.length)}: ${selector.trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

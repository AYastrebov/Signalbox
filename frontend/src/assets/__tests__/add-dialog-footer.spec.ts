import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The Add dialogs pin their footer (Cancel, Continue) to the bottom edge, bleeding it to the
// dialog's sides with a negative margin. That margin has to follow the dialog's padding, which
// narrows to 16 px on phones: a fixed -24 px pushed the footer 8 px past the right edge at
// 375 px, so the dialog scrolled sideways (found in the 2026-11-07 UI/UX retest). jsdom has no
// layout, so this reads the styles.
const src = join(import.meta.dirname, '../../')
const DIALOGS = [
  'components/listeners/AddListenerDialog.vue',
  'components/exits/AddExitDialog.vue',
  'components/routing/AddRoutingDialog.vue',
  'components/certificates/AddCertificateDialog.vue',
]

describe('the Add dialogs’ pinned footer', () => {
  it.each(DIALOGS)('%s bleeds by the padding it has at every width', (file) => {
    const style = readFileSync(join(src, file), 'utf8').split('<style')[1]
    const footer = /\.add-actions\s*\{([^}]*)\}/.exec(style)?.[1] ?? ''
    expect(footer).toMatch(/margin: 0 calc\(-1 \* var\(--add-pad\)\) calc\(-1 \* var\(--add-pad\)\);/)
    expect(footer).toMatch(/padding: 14px var\(--add-pad\)/)
    // No fixed padding left on the body: each width sets --add-pad instead.
    const pads = [...style.matchAll(/--add-pad: (\d+)px;/g)].map((m) => m[1])
    expect(pads).toEqual(['24', '16'])
    expect(style).not.toMatch(/\n\s+padding: (16|24)px;/)
  })
})

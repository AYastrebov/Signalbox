import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SettingsAppearance from '../SettingsAppearance.vue'
import ConfirmDestructive from '../ConfirmDestructive.vue'

// Every control on the Settings page names itself through a label tied to it (`for`/`id`).
function labelOf(root: HTMLElement, el: Element) {
  return root.querySelector(`label[for="${el.id}"]`)?.textContent?.trim() ?? ''
}

describe('Settings labels', () => {
  it('ties each Appearance field’s label to its control', () => {
    setActivePinia(createPinia())
    const w = mount(SettingsAppearance, { attachTo: document.body })
    const root = w.element as HTMLElement
    const controls = [...root.querySelectorAll('select, input')]
    expect(controls).toHaveLength(5)
    expect(controls.map((c) => labelOf(root, c))).toEqual(['Language', 'Theme', 'Date format', 'Byte units', expect.any(String)])
    for (const c of controls) expect(labelOf(root, c)).not.toBe('')
    w.unmount()
  })

  it('ties the confirmation prompt to its input', () => {
    const w = mount(ConfirmDestructive, {
      props: { open: false, title: 'Delete', description: 'Gone for good.', confirmText: 'edge' },
      attachTo: document.body,
    })
    const root = w.element as HTMLElement
    const input = root.querySelector('input')!
    expect(input.id).not.toBe('')
    expect(labelOf(root, input)).toContain('edge')
    w.unmount()
  })
})

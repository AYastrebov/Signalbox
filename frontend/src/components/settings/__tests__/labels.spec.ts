import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SettingsAppearance from '../SettingsAppearance.vue'
import SettingsLatency from '../SettingsLatency.vue'
import { useSettingsStore } from '../../../stores/settings'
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
    expect(controls).toHaveLength(4)
    expect(controls.map((c) => labelOf(root, c))).toEqual(['Language', 'Theme', 'Date format', 'Byte units'])
    w.unmount()
  })

  it('ties the latency test URL’s label to its input, and its error when it is no URL', async () => {
    setActivePinia(createPinia())
    const w = mount(SettingsLatency, { attachTo: document.body })
    const input = w.get('input')
    expect(labelOf(w.element as HTMLElement, input.element)).toBe('Latency test URL')
    const before = useSettingsStore().probeUrl
    await input.setValue('not a url')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(w.get(`#${input.attributes('aria-describedby')}`).text()).not.toBe('')
    expect(useSettingsStore().probeUrl).toBe(before)
    await input.setValue('https://example.com/ping')
    expect(input.attributes('aria-invalid')).toBeUndefined()
    expect(useSettingsStore().probeUrl).toBe('https://example.com/ping')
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

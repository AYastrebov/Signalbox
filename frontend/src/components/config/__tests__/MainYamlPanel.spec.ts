import { afterEach, describe, expect, it } from 'vitest'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import MainYamlPanel from '../MainYamlPanel.vue'

enableAutoUnmount(afterEach)

const TEXT = `- address: 127.0.0.1:9090
  type: controller
  secret: ••••••
`

describe('MainYamlPanel', () => {
  it('renders the text read-only in a <pre>', () => {
    const w = mount(MainYamlPanel, { props: { text: TEXT } })
    const pre = w.find('pre')
    expect(pre.exists()).toBe(true)
    expect(pre.text()).toContain('type: controller')
    expect(w.find('textarea').exists()).toBe(false)
    expect(w.find('[contenteditable]').exists()).toBe(false)
  })

  it('keeps the redacted secret line out of a copy', () => {
    const w = mount(MainYamlPanel, { props: { text: TEXT } })
    const lines = w.findAll('.main-line')
    expect(lines).toHaveLength(3)
    const secret = lines[2]
    expect(secret.text()).toContain('secret')
    expect(secret.classes()).toContain('main-line--redacted')
    expect(secret.attributes('data-copy')).toBe('off')
    expect(lines[0].classes()).not.toContain('main-line--redacted')
    // The hidden value is announced in words, not as six bullets.
    expect(secret.find('.redacted-label').text()).toBe('Secret hidden')
  })
})

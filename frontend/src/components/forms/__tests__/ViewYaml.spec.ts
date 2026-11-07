import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ViewYaml from '../ViewYaml.vue'
import type { Schema } from '../../../lib/schema-walk'
import { schema } from './helpers'

const PEM_KEY = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----'

function open(entry: Record<string, unknown>, kind?: 'server' | 'pem') {
  const w = mount(ViewYaml, { props: { entry, root: schema as Schema, kind } })
  return w
}

async function toggle(w: ReturnType<typeof open>, isOpen: boolean) {
  const details = w.get('[data-view-yaml]').element as HTMLDetailsElement
  details.open = isOpen
  await w.get('[data-view-yaml]').trigger('toggle')
}

describe('ViewYaml', () => {
  it('hides a password and a UUID until Show secrets, and keeps the rest', async () => {
    const w = open({
      name: 'vl',
      address: '0.0.0.0:443',
      protocol: { type: 'vless', user_id: 'b0f3c1a2-1111-4222-8333-444455556666' },
    })
    const masked = w.get('[data-view-yaml] pre').text()
    expect(masked).not.toContain('b0f3c1a2')
    expect(masked).toContain('[hidden 1]')
    expect(masked).toContain('0.0.0.0:443')
    const show = w.get('[data-test="view-yaml-show-secrets"]')
    expect(show.attributes('aria-pressed')).toBe('false')
    await show.trigger('click')
    expect(w.get('[data-view-yaml] pre').text()).toContain('b0f3c1a2-1111-4222-8333-444455556666')
    expect(show.attributes('aria-pressed')).toBe('true')
  })

  it("hides a PEM's text, and hides it again when the block is closed", async () => {
    const w = open({ pem: 'tls-key', data: PEM_KEY }, 'pem')
    await toggle(w, true)
    expect(w.get('[data-view-yaml] pre').text()).not.toContain('MIIEvQ')
    await w.get('[data-test="view-yaml-show-secrets"]').trigger('click')
    expect(w.get('[data-view-yaml] pre').text()).toContain('MIIEvQ')
    await toggle(w, false)
    await toggle(w, true)
    expect(w.get('[data-view-yaml] pre').text()).not.toContain('MIIEvQ')
  })

  it('offers no Show secrets when there is nothing to hide', () => {
    const w = open({ name: 's', address: '0.0.0.0:1080', protocol: { type: 'socks' } })
    expect(w.find('[data-test="view-yaml-show-secrets"]').exists()).toBe(false)
    expect(w.get('[data-view-yaml] pre').text()).toContain('0.0.0.0:1080')
  })
})

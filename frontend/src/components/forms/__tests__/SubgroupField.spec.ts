import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { field, schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>

function mountForm(entry: Entry) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      existingNames: [],
      usedPorts: [],
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}

const last = (wrapper: ReturnType<typeof mountForm>) => (wrapper.emitted('update:modelValue') as Entry[][] | undefined)?.at(-1)?.[0]
const protocolOf = (e: Entry | undefined) => e?.protocol as Entry

describe('nested groups (SubgroupField)', () => {
  it('edits tcp_settings as a framed group, and an emptied group writes no key', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1080', protocol: { type: 'socks' } })
    const group = wrapper.get('[data-subgroup="tcp_settings"]')
    expect(group.element.tagName).toBe('FIELDSET')
    expect(group.get('legend').text()).toBe('TCP options')
    // Nothing under More options in the group, so no disclosure and no Other fields.
    expect(group.find('details').exists()).toBe(false)
    expect(group.find('[data-other]').exists()).toBe(false)

    await wrapper.get(`${field('tcp_settings.no_delay')} input`).setValue(false)
    expect(last(wrapper)?.tcp_settings).toEqual({ no_delay: false })
    await wrapper.get(`${field('tcp_settings.no_delay')} button`).trigger('click')
    expect(last(wrapper)).not.toHaveProperty('tcp_settings')
  })

  it("shows a nested group's unknown key in its own Other fields", () => {
    const wrapper = mountForm({ address: '0.0.0.0:1080', protocol: { type: 'socks' }, tcp_settings: { no_delay: true, keepalive: 30 } })
    expect(wrapper.get('[data-subgroup="tcp_settings"]').find('[data-other="tcp_settings"]').exists()).toBe(true)
  })

  it('turns a presence group on and off with a switch, keeping its values for later', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:443', protocol: { type: 'trojan', password: 'p' } })
    const toggle = () => wrapper.get(`${field('protocol.shadowsocks')} input[role="switch"]`)
    expect((toggle().element as HTMLInputElement).checked).toBe(false)
    expect(wrapper.find(field('protocol.shadowsocks.cipher')).exists()).toBe(false)

    await toggle().setValue(true)
    expect(protocolOf(last(wrapper)).shadowsocks).toEqual({})
    const group = wrapper.get('[data-subgroup="protocol.shadowsocks"] [role="group"]')
    expect(group.attributes('aria-label')).toBe('Shadowsocks layer')
    // An empty layer is flagged on its fields, not on the switch ("Leave this empty").
    expect(wrapper.get(field('protocol.shadowsocks')).classes()).not.toContain('field--invalid')
    await wrapper.get(`${field('protocol.shadowsocks.cipher')} input`).setValue('aes-256-gcm')
    expect(protocolOf(last(wrapper)).shadowsocks).toEqual({ cipher: 'aes-256-gcm' })
    // The password generator reads the cipher beside it.
    expect(wrapper.find(`${field('protocol.shadowsocks.password')} input`).exists()).toBe(true)

    await toggle().setValue(false)
    expect(protocolOf(last(wrapper))).not.toHaveProperty('shadowsocks')
    await toggle().setValue(true)
    expect(protocolOf(last(wrapper)).shadowsocks).toEqual({ cipher: 'aes-256-gcm' })
  })

  it('edits a user list as cards, a single user staying single until a second is added', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:443', protocol: { type: 'anytls', users: { password: 'secret-1' } } })
    const cards = () => wrapper.findAll('[data-subgroup="protocol.users"] [data-item]')
    expect(cards()).toHaveLength(1)
    expect(cards()[0].get('legend').text()).toBe('User 1')
    // A single user sits right under the key; its password is masked.
    const password = wrapper.get(`${field('protocol.users.password')} input`)
    expect(password.attributes('type')).toBe('password')

    await wrapper.get('[data-subgroup="protocol.users"] [data-item-add]').trigger('click')
    expect(protocolOf(last(wrapper)).users).toEqual([{ password: 'secret-1' }, {}])
    await wrapper.get(`${field('protocol.users.1.name')} input`).setValue('bob')
    expect(cards()[1].get('legend').text()).toBe('User 2: bob')

    await cards()[0].get('[data-item-remove]').trigger('click')
    expect(protocolOf(last(wrapper)).users).toEqual([{ name: 'bob' }])
    expect(cards()[0].get('[data-item-remove]').attributes('aria-label')).toBe('Remove user 1')
  })

  it('falls back to YAML for a value of another shape', () => {
    const wrapper = mountForm({ address: '0.0.0.0:443', protocol: { type: 'anytls', users: 'not-a-user' } })
    expect(wrapper.find('[data-subgroup="protocol.users"]').exists()).toBe(false)
    expect(wrapper.find(`${field('protocol.users')} textarea`).exists()).toBe(true)
  })
})

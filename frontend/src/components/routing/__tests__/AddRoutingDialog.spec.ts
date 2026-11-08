import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import AddRoutingDialog from '../AddRoutingDialog.vue'

enableAutoUnmount(afterEach)

type Obj = Record<string, unknown>

async function open(ruleGroups: string[] = [], dnsGroups: string[] = [], start?: 'rules' | 'dns') {
  const w = mount(AddRoutingDialog, { props: { open: false, ruleGroups, dnsGroups, start }, attachTo: document.body })
  await w.setProps({ open: true })
  await flushPromises()
  return w
}

type W = Awaited<ReturnType<typeof open>>
const created = (w: W) => (w.emitted('create') as [Obj, string][] | undefined)?.at(-1)
const name = (w: W) => (w.get('[data-test="add-name"]').element as HTMLInputElement).value

describe('AddRoutingDialog', () => {
  it('starts a rule group as Rules with one rule to fill in', async () => {
    const w = await open(['rules'])
    expect(name(w)).toBe('rules-2')
    await w.get('[data-test="add-name"]').setValue('ads')
    await w.get('.add-routing').trigger('submit')
    expect(created(w)).toEqual([{ rule_group: 'ads', rules: [{ masks: { domain_suffix: [''] }, action: 'allow' }] }, 'rule_group'])
  })

  it('opens on the DNS type when the DNS groups card asks', async () => {
    const w = await open(['rules'], ['dns'], 'dns')
    expect((w.get('[data-test="start-dns"]').element as HTMLInputElement).checked).toBe(true)
    expect(w.find('[data-test="preset-none"]').exists()).toBe(true)
    expect(name(w)).toBe('dns-2')
    await w.get('.add-routing').trigger('submit')
    expect(created(w)?.[1]).toBe('dns_group')
  })

  it('starts a rule-set files group with one source', async () => {
    const w = await open()
    await w.get('[data-test="start-files"]').setValue(true)
    expect(name(w)).toBe('lists')
    await w.get('.add-routing').trigger('submit')
    expect(created(w)).toEqual([{ rule_source_group: 'lists', rules: [''] }, 'rule_source_group'])
  })

  it('offers the DNS presets, names the group after one, and keeps a typed name', async () => {
    const w = await open([], ['cloudflare'])
    await w.get('[data-test="start-dns"]').setValue(true)
    expect(w.findAll('[data-test^="preset-"]').map((p) => p.attributes('data-test'))).toEqual([
      'preset-none',
      'preset-cloudflare',
      'preset-google',
      'preset-quad9',
      'preset-fake-ip-tun',
    ])
    expect(w.text()).toContain('DNS over HTTPS at 8.8.8.8.')
    await w.get('[data-test="preset-cloudflare"]').setValue(true)
    // A DNS group already has the name: the next free one.
    expect(name(w)).toBe('cloudflare-2')
    await w.get('[data-test="preset-fake-ip-tun"]').setValue(true)
    expect(name(w)).toBe('fake-ip')
    await w.get('.add-routing').trigger('submit')
    expect(created(w)).toEqual([{ dns_group: 'fake-ip', fake_ip: true, dns_servers: ['https://1.1.1.1/dns-query'] }, 'dns_group'])
    // Typed by hand, the name stays when the preset changes.
    await w.get('[data-test="add-name"]').setValue('mine')
    await w.get('[data-test="preset-google"]').setValue(true)
    expect(name(w)).toBe('mine')
    await w.get('.add-routing').trigger('submit')
    expect(created(w)).toEqual([{ dns_group: 'mine', dns_servers: ['https://8.8.8.8/dns-query'] }, 'dns_group'])
  })

  it('starts a blank DNS group with one server to fill in', async () => {
    const w = await open()
    await w.get('[data-test="start-dns"]').setValue(true)
    expect(name(w)).toBe('dns')
    await w.get('.add-routing').trigger('submit')
    expect(created(w)).toEqual([{ dns_group: 'dns', dns_servers: ['https:///dns-query'] }, 'dns_group'])
  })

  it('needs a name, labels it, and closes on Cancel', async () => {
    const w = await open()
    await w.get('[data-test="add-name"]').setValue('  ')
    expect(w.get('[data-test="add-next"]').attributes('disabled')).toBeDefined()
    await w.get('.add-routing').trigger('submit')
    expect(w.emitted('create')).toBeUndefined()
    const input = w.get('[data-test="add-name"]')
    expect(w.find(`label[for="${input.attributes('id')}"]`).exists()).toBe(true)
    await w.get('[data-test="add-cancel"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })
})

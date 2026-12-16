import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import AddRoutingDialog from '../AddRoutingDialog.vue'

enableAutoUnmount(afterEach)

type Obj = Record<string, unknown>

async function open(ruleGroups: string[] = [], dnsGroups: string[] = [], kind: 'rules' | 'dns' = 'rules') {
  const w = mount(AddRoutingDialog, { props: { open: false, ruleGroups, dnsGroups, kind }, attachTo: document.body })
  await w.setProps({ open: true })
  await flushPromises()
  return w
}
const kinds = (w: W) => w.findAll('[name="add-routing-start"]').map((r) => r.attributes('value'))

type W = Awaited<ReturnType<typeof open>>
const created = (w: W) => (w.emitted('create') as [Obj, string][] | undefined)?.at(-1)
const name = (w: W) => (w.get('[data-test="add-name"]').element as HTMLInputElement).value

describe('AddRoutingDialog', () => {
  it('starts a rule group as Rules with one rule to fill in', async () => {
    const w = await open(['rules'])
    expect(w.get('.add-title').text()).toBe('Add a rule group')
    // Its own kinds only: a DNS group is the other card's.
    expect(kinds(w)).toEqual(['rules', 'files'])
    expect(w.find('[data-test="preset-none"]').exists()).toBe(false)
    expect(name(w)).toBe('rules-2')
    await w.get('[data-test="add-name"]').setValue('ads')
    await w.get('.add-routing').trigger('submit')
    expect(created(w)).toEqual([{ rule_group: 'ads', rules: [{ masks: { domain_suffix: [''] }, action: 'allow' }] }, 'rule_group'])
  })

  it('offers DNS alone when the DNS groups card asks', async () => {
    const w = await open(['rules'], ['dns'], 'dns')
    expect(w.get('.add-title').text()).toBe('Add a DNS group')
    expect(kinds(w)).toEqual([])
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
    const w = await open([], ['cloudflare'], 'dns')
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
    const w = await open([], [], 'dns')
    expect(name(w)).toBe('dns')
    await w.get('.add-routing').trigger('submit')
    expect(created(w)).toEqual([{ dns_group: 'dns', dns_servers: ['https:///dns-query'] }, 'dns_group'])
  })

  it('opens when it is mounted open, as the first Add mounts it', async () => {
    const w = mount(AddRoutingDialog, { props: { open: true, ruleGroups: [], dnsGroups: [], kind: 'rules' }, attachTo: document.body })
    await flushPromises()
    expect((w.element as HTMLDialogElement).open).toBe(true)
    expect(document.activeElement).toBe(w.get('.add-title').element)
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

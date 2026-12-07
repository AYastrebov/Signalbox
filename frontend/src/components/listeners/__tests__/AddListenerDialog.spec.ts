import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import AddListenerDialog from '../AddListenerDialog.vue'
import type { Generators } from '../../../forms/registry'

enableAutoUnmount(afterEach)

const ANSWERS: Record<string, object> = {
  uuid: { uuid: '00000000-0000-4000-8000-000000000001' },
  'wireguard-keypair': { private_key: 'cGFuZWwtdGVzdC13aXJlZ3VhcmQtcHJpdmF0ZS1rZXk=', public_key: 'p' },
  'amnezia-params': { amnezia: { jc: 4, jmin: 40, jmax: 80, s1: 20, h1: '100-200' } },
}
const generators = { generate: vi.fn(async (kind: string) => ANSWERS[kind] ?? {}) } as unknown as Generators

function mountDialog(ruleGroups: string[] = ['streaming'], usedPorts: Array<number | [number, number]> = [], extra: Record<string, unknown> = {}) {
  return mount(AddListenerDialog, {
    props: { open: false, generators, ruleGroups, usedPorts, existingNames: ['http'], ...extra },
    attachTo: document.body,
  })
}

async function pick(w: ReturnType<typeof mountDialog>, start: string, route: string) {
  await w.setProps({ open: true })
  await flushPromises()
  await w.get(`[data-test="${start}"]`).setValue(true)
  await w.get(`[data-test="${route}"]`).setValue(true)
  await w.get('.add').trigger('submit')
  await flushPromises()
  return w.emitted('create')!.at(-1) as [Record<string, unknown>, { certificate: boolean; noteKey?: string }]
}

describe('AddListenerDialog', () => {
  it('offers a TUN device when the hub has TUN forms, on a free device name', async () => {
    const off = mountDialog()
    await off.setProps({ open: true })
    await flushPromises()
    expect(off.find('[data-test="start-tun"]').exists()).toBe(false)

    const w = mountDialog(['streaming'], [], { tunForms: true, tunDevices: ['tun0'], existingNames: ['tun'] })
    const [entry, from] = await pick(w, 'start-tun', 'route-direct')
    expect(entry).toEqual({ name: 'tun-2', device_name: 'tun1', address: '10.201.0.1', netmask: '255.255.255.0' })
    expect(from).toMatchObject({ kind: 'tun' })
  })

  it('starts an empty WireGuard form with explicit routing', async () => {
    const w = mountDialog()
    const [direct] = await pick(w, 'protocol-wireguard', 'route-direct')
    expect(direct.rules).toBe('allow-all-direct')
    const [grouped] = await pick(w, 'protocol-wireguard', 'route-streaming')
    expect(grouped.rules).toEqual(['streaming'])
  })

  it('offers everything direct (no rules key) or a rule group by name, as a rules list', async () => {
    const w = mountDialog(['streaming', 'work'])
    await w.setProps({ open: true })
    await flushPromises()
    const routes = w.findAll('[name="add-route"]').map((r) => (r.element as HTMLInputElement).value)
    expect(routes).toEqual(['', 'group:streaming', 'group:work'])

    const [direct] = await pick(w, 'preset-http', 'route-direct')
    expect('rules' in direct).toBe(false)
    const [grouped] = await pick(w, 'preset-http', 'route-work')
    // shoes-config-model.md §5: a policy group is named in a server's `rules` list.
    expect(grouped.rules).toEqual(['work'])
  })

  it('Add dialog offers Through exit for each client group', async () => {
    const w = mountDialog(['streaming'], [], { exitGroups: ['nl', 'auto'] })
    await w.setProps({ open: true })
    await flushPromises()
    const labels = w.findAll('[name="add-route"]').map((r) => r.element.parentElement!.textContent!.trim())
    expect(labels).toEqual(['Everything direct', 'Rule group streaming', 'Through exit nl', 'Through exit auto'])

    const [exit] = await pick(w, 'preset-http', 'route-exit-auto')
    // specs/27-protocol-forms.md, "Routing a listener through exits": the match-all rule.
    expect(exit.rules).toEqual([{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'auto' }])
    const [wireguard] = await pick(w, 'protocol-wireguard', 'route-exit-nl')
    expect(wireguard.rules).toEqual([{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'nl' }])
  })

  it("keeps the AmneziaWG preset's block on private networks ahead of the route", async () => {
    const w = mountDialog(['streaming'], [], { exitGroups: ['nl'], usedNetworks: ['10.77.0.1/24'] })
    const guard = expect.objectContaining({ action: 'block', masks: expect.arrayContaining(['127.0.0.0/8', '10.0.0.0/8', '::1/128']) })
    const [direct, from] = await pick(w, 'preset-amneziawg', 'route-direct')
    expect(direct).toMatchObject({ protocol: { type: 'wireguard', addresses: ['10.77.1.1/24'], amnezia: { jc: 4 } } })
    expect(direct.rules).toEqual([guard, 'allow-all-direct'])
    expect(from.noteKey).toBe('listeners.preset.amneziawgNote')
    const [exit] = await pick(w, 'preset-amneziawg', 'route-exit-nl')
    expect(exit.rules).toEqual([guard, { masks: '0.0.0.0/0', action: 'allow', client_chain: 'nl' }])
    const [group] = await pick(w, 'preset-amneziawg', 'route-streaming')
    expect(group.rules).toEqual([guard, 'streaming'])
  })

  it('builds a preset on a free port, past any range in use, with a name no one has', async () => {
    const w = mountDialog([], [[20000, 20500], 19090])
    const [entry, from] = await pick(w, 'preset-http', 'route-direct')
    expect(entry.address).toBe('0.0.0.0:20501')
    expect(entry.name).toBe('http-2')
    expect(from.certificate).toBe(false)
  })

  it('says which presets need a certificate, and offers an empty form per protocol', async () => {
    const w = mountDialog()
    const [, from] = await pick(w, 'preset-hysteria2', 'route-direct')
    expect(from.certificate).toBe(true)
    const [blank] = await pick(w, 'protocol-tuic', 'route-direct')
    expect(blank).toMatchObject({ transport: 'quic', quic_settings: {}, protocol: { type: 'tuic' } })
    expect(w.find('[data-test="protocol-tls"]').exists()).toBe(false)
  })

  it('shows a generator failure and stays open', async () => {
    const failing = { generate: vi.fn(async () => Promise.reject(new Error('shoes timed out'))) } as unknown as Generators
    const w = mount(AddListenerDialog, { props: { open: false, generators: failing, ruleGroups: [], usedPorts: [], existingNames: [] }, attachTo: document.body })
    await w.setProps({ open: true })
    await flushPromises()
    await w.get('[data-test="preset-socks5"]').setValue(true)
    await w.get('.add').trigger('submit')
    await flushPromises()
    expect(w.get('[data-test="add-error"]').text()).toContain('shoes timed out')
    expect(w.emitted('create')).toBeUndefined()
  })
})

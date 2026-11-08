import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import AddExitDialog from '../AddExitDialog.vue'

enableAutoUnmount(afterEach)

type Obj = Record<string, unknown>
const PROBE = 'https://www.gstatic.com/generate_204'

async function open(groups: string[] = [], existingNames: string[] = []) {
  const w = mount(AddExitDialog, { props: { open: false, groups, existingNames }, attachTo: document.body })
  await w.setProps({ open: true })
  await flushPromises()
  return w
}

const created = (w: Awaited<ReturnType<typeof open>>) => (w.emitted('create') as Obj[][] | undefined)?.at(-1)?.[0]

describe('AddExitDialog', () => {
  it('makes a one-server exit whose client is named <group>-1', async () => {
    const w = await open([], ['exit'])
    // A free name to start from.
    expect((w.get('[data-test="add-name"]').element as HTMLInputElement).value).toBe('exit-2')
    await w.get('[data-test="add-name"]').setValue('nl')
    await w.get('[data-test="add-protocol"]').setValue('vless')
    await w.get('.add-exit').trigger('submit')
    expect(created(w)).toEqual({ client_group: 'nl', client_chains: [{ chain: [{ name: 'nl-1', address: '', protocol: { type: 'vless' } }] }] })
  })

  it('leaves the address out of a direct exit', async () => {
    const w = await open()
    await w.get('[data-test="add-name"]').setValue('home')
    await w.get('[data-test="add-protocol"]').setValue('direct')
    await w.get('.add-exit').trigger('submit')
    expect(created(w)).toEqual({ client_group: 'home', client_chains: [{ chain: [{ name: 'home-1', protocol: { type: 'direct' } }] }] })
  })

  it('offers every client protocol', async () => {
    const w = await open()
    const types = w.get('[data-test="add-protocol"]').findAll('option').map((o) => o.attributes('value'))
    expect(types).toEqual(expect.arrayContaining(['direct', 'vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'wireguard', 'reality', 'tls']))
  })

  it('makes a group of existing exits and direct, each its own alternative, with the type prefilled', async () => {
    const w = await open(['nl', 'de'])
    await w.get('[data-test="add-name"]').setValue('auto')
    await w.get('[data-test="start-group"]').setValue(true)
    expect(w.findAll('[data-test^="member-"]').map((m) => m.attributes('data-test'))).toEqual(['member-nl', 'member-de', 'member-direct'])
    await w.get('[data-test="type-url-test"]').setValue(true)
    await w.get('[data-test="member-de"]').setValue(true)
    await w.get('[data-test="member-direct"]').setValue(true)
    await w.get('.add-exit').trigger('submit')
    expect(created(w)).toEqual({ client_group: 'auto', type: 'url-test', client_chains: [{ chain: ['de'] }, { chain: ['direct'] }], url: PROBE, interval: 300 })
  })

  it('offers round robin, selector and URL test, and no fallback (shoes 0.3.7)', async () => {
    const w = await open(['nl'])
    await w.get('[data-test="start-group"]').setValue(true)
    expect(w.findAll('[data-test^="type-"]').map((m) => m.attributes('data-test'))).toEqual(['type-selector', 'type-url-test', 'type-round-robin'])
  })

  it('writes no type for a round robin', async () => {
    const w = await open(['nl'])
    await w.get('[data-test="add-name"]').setValue('rr')
    await w.get('[data-test="start-group"]').setValue(true)
    await w.get('[data-test="type-round-robin"]').setValue(true)
    await w.get('[data-test="member-nl"]').setValue(true)
    await w.get('.add-exit').trigger('submit')
    expect(created(w)).toEqual({ client_group: 'rr', client_chains: [{ chain: ['nl'] }] })
  })

  it('needs a name, and labels it', async () => {
    const w = await open()
    await w.get('[data-test="add-name"]').setValue('  ')
    expect(w.get('[data-test="add-next"]').attributes('disabled')).toBeDefined()
    await w.get('.add-exit').trigger('submit')
    expect(w.emitted('create')).toBeUndefined()
    const input = w.get('[data-test="add-name"]')
    expect(w.find(`label[for="${input.attributes('id')}"]`).exists()).toBe(true)
  })

  it('closes on Cancel', async () => {
    const w = await open()
    await w.get('[data-test="add-cancel"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })
})

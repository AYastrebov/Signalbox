import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { resolverRule, withGuard } from '../../../forms/guard'
import { field, generate, schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, any>

const SET = { jc: 4, jmin: 40, jmax: 80, s1: 20, s2: 130, s3: 12, s4: 12, h1: '100-200', h2: '300-400', h3: '500-600', h4: '700-800' }
const FRESH = { ...SET, s1: 33, h1: '1000-2000' }
const KEY = btoa('0123456789abcdef0123456789abcdef')

const wg = (protocol: Entry = {}, top: Entry = {}): Entry => ({
  address: '0.0.0.0:51820',
  rules: ['allow-all-direct'],
  protocol: { type: 'wireguard', wireguard_name: 'awg', private_key: KEY, addresses: ['10.77.0.1/24'], peers: [{ public_key: KEY, allowed_ips: ['10.77.0.2/32'] }], ...protocol },
  ...top,
})

function mountForm(entry: Entry, extra: Entry = {}) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      existingNames: [],
      usedPorts: [],
      ...extra,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}
type W = ReturnType<typeof mountForm>
const last = (w: W) => (w.emitted('update:modelValue') as Entry[][] | undefined)?.at(-1)?.[0]
const problems = (w: W) => (w.emitted('problems')!.at(-1)![0] as { path: string }[]).map((p) => p.path)

beforeEach(() => {
  generate.mockReset()
  generate.mockImplementation(async () => ({ amnezia: FRESH }) as never)
})

describe('AmneziaWG values on a listener', () => {
  it('switches on empty, says so, and generates a set for the chosen version', async () => {
    const w = mountForm(wg())
    const toggle = w.get(`${field('protocol.amnezia')} input[type="checkbox"]`)
    await toggle.setValue(true)
    expect(last(w)!.protocol.amnezia).toEqual({})
    expect(w.get('[data-warning]').text()).toBeTruthy()

    await w.get('[data-amnezia-version]').setValue('3.1')
    await w.get('.amnezia [data-generate]').trigger('click')
    await flushPromises()
    expect(generate).toHaveBeenLastCalledWith('amnezia-params', { version: '3.1' })
    expect(last(w)!.protocol.amnezia).toEqual(FRESH)
    expect(w.find('[data-warning]').exists()).toBe(false)
    expect(w.get('[data-amnezia-state]').text()).toContain('2.0')
    expect(problems(w)).toEqual([])
  })

  it('asks before it replaces a set the clients have', async () => {
    const w = mountForm(wg({ amnezia: SET }))
    await w.get('.amnezia [data-generate]').trigger('click')
    await flushPromises()
    expect(generate).not.toHaveBeenCalled()
    expect(last(w)).toBeUndefined()
  })

  it('takes a range or a number, and flags what shoes refuses', async () => {
    const w = mountForm(wg({ amnezia: SET }))
    const h1 = w.get(`${field('protocol.amnezia.h1')} input`)
    await h1.setValue('900-950')
    expect(last(w)!.protocol.amnezia.h1).toBe('900-950')
    await h1.setValue('900')
    expect(last(w)!.protocol.amnezia.h1).toBe(900)
    await h1.setValue('350')
    expect(problems(w)).toEqual(['protocol.amnezia.h2'])
  })

  it('a save without a client goes to the name of the first one', async () => {
    const w = mountForm(wg({ amnezia: SET, peers: [] }))
    expect((w.vm as unknown as { submit: () => unknown[] }).submit()).toHaveLength(1)
    await flushPromises()
    const input = document.activeElement as HTMLElement
    expect(input.closest('[data-section="protocol.peers"]')).not.toBeNull()
    expect(input.dataset.test).toBe('client-name')
    expect(document.getElementById(input.getAttribute('aria-describedby')!.split(' ')[0])!.textContent).toBe('Add at least one peer.')
  })

  it('switching it off removes the block', async () => {
    const w = mountForm(wg({ amnezia: SET }))
    await w.get(`${field('protocol.amnezia')} input[type="checkbox"]`).setValue(false)
    expect(last(w)!.protocol).not.toHaveProperty('amnezia')
  })
})

describe("the addresses a listener's clients can't reach", () => {
  const guard = (w: W) => w.get('[data-route-guard]')
  const value = (w: W) => (guard(w).element as HTMLSelectElement).value

  it('is offered on a WireGuard listener, and keeps the routing behind it', async () => {
    const w = mountForm(wg({}, { rules: ['streaming'] }), { ruleGroups: new Map([['streaming', { rule_group: 'streaming', rules: [] }]]) })
    expect(value(w)).toBe('none')
    await guard(w).setValue('local')
    expect(last(w)!.rules).toEqual(withGuard('local', ['streaming']))
    expect((w.get('[data-route="rules"] [data-route-mode]').element as HTMLSelectElement).value).toBe('group')
    await guard(w).setValue('none')
    expect(last(w)!.rules).toEqual(['streaming'])
  })

  it('stays when the routing changes', async () => {
    const w = mountForm(wg({}, { rules: withGuard('private', undefined) }), { ruleGroups: new Map([['streaming', { rule_group: 'streaming', rules: [] }]]) })
    expect(value(w)).toBe('private')
    await w.get('[data-route="rules"] [data-route-mode]').setValue('group')
    expect(last(w)!.rules).toEqual(withGuard('private', ['streaming']))
    await w.get('[data-route="rules"] [data-route-mode]').setValue('direct')
    expect(last(w)!.rules).toEqual(withGuard('private', undefined))
  })

  it("leaves an imported server's DNS ahead of both, and says what it does", async () => {
    const dns = resolverRule(['10.13.13.1'], '1.1.1.1:53')
    const w = mountForm(wg({}, { rules: withGuard('local', undefined, dns) }), { ruleGroups: new Map([['streaming', { rule_group: 'streaming', rules: [] }]]) })
    expect(w.get('[data-route-resolver]').text()).toContain('10.13.13.1')
    await w.get('[data-route="rules"] [data-route-mode]').setValue('group')
    await guard(w).setValue('private')
    expect(last(w)!.rules).toEqual(withGuard('private', ['streaming'], dns))
    await w.get('[data-route="rules"] [data-route-mode]').setValue('custom')
    expect(w.find('[data-route-resolver]').exists()).toBe(false)
  })

  it('is not offered where a listener has none', () => {
    const w = mountForm({ address: '0.0.0.0:1080', protocol: { type: 'socks' } })
    expect(w.find('[data-route-guard]').exists()).toBe(false)
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { routeThroughChain, routeThroughExit, rulesMode } from '../RouteChoice.vue'
import { clientGroups } from '../../exits/exit-info'
import { fieldRules } from '../../../forms/rules'
import type { EntryRow } from '../../../types/hub'
import { schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>

const socks = (name: string): Entry => ({
  client_group: name,
  client_proxies: [{ name: `${name}-1`, address: '203.0.113.7:1080', protocol: { type: 'socks' } }],
})
const GROUPS = new Map<string, Entry>([
  ['a', socks('a')],
  ['b', socks('b')],
  ['c', socks('c')],
])

function mountForm(entry: Entry, groups = GROUPS) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      existingNames: [],
      usedPorts: [],
      clientGroups: groups,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}

const last = (wrapper: ReturnType<typeof mountForm>) => (wrapper.emitted('update:modelValue') as Entry[][] | undefined)?.at(-1)?.[0]
const problems = (wrapper: ReturnType<typeof mountForm>) => wrapper.emitted('problems')!.at(-1)![0] as { path: string; messageKey: string }[]
const mode = (wrapper: ReturnType<typeof mountForm>) => (wrapper.get('[data-route="rules"] [data-route-mode]').element as HTMLSelectElement).value
const listener = (rules?: unknown): Entry => ({ address: '0.0.0.0:1080', protocol: { type: 'socks' }, ...(rules === undefined ? {} : { rules }) })

describe('routing through exits', () => {
  it('writes and reopens the exit mode', async () => {
    const wrapper = mountForm(listener())
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('exit')
    expect(last(wrapper)!.rules).toEqual([{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'a' }])
    await wrapper.get('[data-route-exit]').setValue('b')
    const written = last(wrapper)!
    expect(written.rules).toEqual(routeThroughExit('b'))
    expect(problems(wrapper)).toEqual([])

    const reopened = mountForm(written)
    expect(mode(reopened)).toBe('exit')
    expect((reopened.get('[data-route-exit]').element as HTMLSelectElement).value).toBe('b')
    // The singular key and an absent action read the same.
    expect(rulesMode([{ mask: '0.0.0.0/0', client_chain: 'b' }], [])).toBe('exit')
  })

  it('writes and reopens a two-hop chain with a pool', async () => {
    const wrapper = mountForm(listener())
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('chain')
    expect(last(wrapper)!.rules).toEqual(routeThroughChain(['a']))
    await wrapper.get('[data-chain-add-pool]').trigger('click')
    await wrapper.get('[data-hop="1"] [data-pool-member]').setValue('b')
    await wrapper.get('[data-hop="1"] [data-pool-add]').trigger('click')
    await wrapper.findAll('[data-hop="1"] [data-pool-member]')[1].setValue('c')
    const written = last(wrapper)!
    expect(written.rules).toEqual([{ masks: '0.0.0.0/0', action: 'allow', client_chain: ['a', { pool: ['b', 'c'] }] }])
    expect(problems(wrapper)).toEqual([])

    const reopened = mountForm(written)
    expect(mode(reopened)).toBe('chain')
    expect((reopened.get('[data-hop="0"] [data-hop-group]').element as HTMLSelectElement).value).toBe('a')
    expect(reopened.findAll('[data-hop="1"] [data-pool-member]').map((s) => (s.element as HTMLSelectElement).value)).toEqual(['b', 'c'])
    // Hops reorder.
    await reopened.get('[data-hop="1"] [data-hop-up]').trigger('click')
    expect(last(reopened)!.rules).toEqual(routeThroughChain([{ pool: ['b', 'c'] }, 'a']))
  })

  it('a rule with another mask or with block stays custom, unchanged', () => {
    const cases: unknown[] = [
      [{ masks: '10.0.0.0/8', action: 'allow', client_chain: 'a' }],
      [{ masks: '0.0.0.0/0', action: 'block', client_chain: 'a' }],
      [{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'a', override_address: '1.1.1.1' }],
      [...routeThroughExit('a'), ...routeThroughExit('b')],
      routeThroughChain(['a', { address: '203.0.113.9:1080', protocol: { type: 'socks' } }]),
      routeThroughChain(['a', { pool: ['b'], extra: 1 }]),
    ]
    for (const rules of cases) {
      expect(rulesMode(rules, [])).toBe('custom')
      const wrapper = mountForm(listener(rules))
      expect(mode(wrapper)).toBe('custom')
      expect(wrapper.find('[data-route="rules"] textarea').exists()).toBe(true)
      expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    }
  })

  it('flags a hop-1 group whose members include direct', async () => {
    const groups = new Map(GROUPS).set('out', { client_group: 'out', client_proxies: ['direct', 'a'] })
    const wrapper = mountForm(listener(routeThroughChain(['a', 'out'])), groups)
    const flagged = problems(wrapper)
    expect(flagged).toEqual([{ path: 'rules.0.client_chain.1', messageKey: 'forms.problem.exit.directHop0' }])
    // An entry that comes with a problem shows it at once, on the hop.
    expect(wrapper.get('[data-hop="1"]').text()).toContain('Direct works only as the first hop')
    expect(wrapper.get('[data-hop="0"]').text()).not.toContain('Direct works only')
  })

  it('an exit or chain naming an unknown group opens in its own mode, flagged there', () => {
    const exit = mountForm(listener(routeThroughExit('gone')))
    expect(mode(exit)).toBe('exit')
    expect(problems(exit)).toContainEqual(expect.objectContaining({ messageKey: 'forms.problem.exit.unknownGroup' }))
    const chain = mountForm(listener(routeThroughChain(['a', 'gone'])))
    expect(mode(chain)).toBe('chain')
    expect(problems(chain)).toContainEqual(expect.objectContaining({ path: 'rules.0.client_chain.1', messageKey: 'forms.problem.exit.unknownGroup' }))
  })

  it('an empty chain opens in chain mode, flagged', () => {
    const wrapper = mountForm(listener(routeThroughChain([])))
    expect(mode(wrapper)).toBe('chain')
    expect(problems(wrapper)).toContainEqual(expect.objectContaining({ messageKey: 'forms.problem.exit.chainEmpty' }))
  })

  it("a hop's problem describes the hop's selects", () => {
    const groups = new Map(GROUPS).set('out', { client_group: 'out', client_proxies: ['direct', 'a'] })
    const wrapper = mountForm(listener(routeThroughChain(['a', { pool: ['out', 'b'] }])), groups)
    const ids = wrapper.findAll('[data-hop="1"] [data-pool-member]').map((s) => s.attributes('aria-describedby'))
    expect(ids[0]).toBeTruthy()
    expect(ids).toEqual([ids[0], ids[0]])
    expect(wrapper.get(`[id="${ids[0]}"]`).text()).toContain('Direct works only as the first hop')
    expect(wrapper.get('[data-hop="0"] [data-hop-group]').attributes('aria-describedby')).toBeUndefined()
  })

  it("checks a hop naming a main.yaml group against that group's members", () => {
    const rows: EntryRow[] = [
      { source: 'main', index: 0, kind: 'client_group', entry: { client_group: 'relay', client_proxies: { protocol: { type: 'direct' } } } },
      { source: 'panel', id: 1, index: 0, kind: 'client_group', entry: socks('a') },
    ]
    const wrapper = mountForm(listener(routeThroughChain(['a', 'relay'])), clientGroups(rows))
    expect(problems(wrapper)).toEqual([{ path: 'rules.0.client_chain.1', messageKey: 'forms.problem.exit.directHop0' }])
    const fine = mountForm(listener(routeThroughChain(['relay', 'a'])), clientGroups(rows))
    expect(problems(fine)).toEqual([])
  })

  it("WireGuard listener's exit mode still writes explicit rules", async () => {
    const entry: Entry = {
      address: '0.0.0.0:51820',
      rules: 'allow-all-direct',
      protocol: { type: 'wireguard', private_key: 'k', addresses: ['10.0.0.1/24'], peers: [{ public_key: 'p', allowed_ips: ['10.0.0.2/32'] }] },
    }
    const wrapper = mountForm(entry)
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('exit')
    const exit = last(wrapper)!
    expect(exit.rules).toEqual(routeThroughExit('a'))
    expect(fieldRules(exit).filter((p) => p.path === 'rules')).toEqual([])
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('chain')
    const chain = last(wrapper)!
    expect(chain.rules).toEqual(routeThroughChain(['a']))
    expect(fieldRules(chain).filter((p) => p.path === 'rules')).toEqual([])
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('direct')
    expect(last(wrapper)!.rules).toBe('allow-all-direct')
  })
})

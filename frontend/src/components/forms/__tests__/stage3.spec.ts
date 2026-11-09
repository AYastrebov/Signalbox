import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { field, generate, schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>
const PROBE = 'https://www.gstatic.com/generate_204'
/** Members as the form writes them (shoes 0.3.7): each its own `{chain: [m]}` alternative. */
const wrap = (...members: unknown[]) => members.map((m) => ({ chain: [m] }))
/** The hop of member `i` in an emitted entry. */
const hop = (entry: Entry | undefined, i: number) => ((entry!.client_chains as Entry[])[i].chain as unknown[])[0] as Entry

function mountGroup(entry: Entry, clientGroups = new Map<string, Entry>()) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'client' as const,
      kind: 'client_group' as const,
      existingNames: [],
      usedPorts: [],
      clientGroups,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}

const last = (wrapper: ReturnType<typeof mountGroup>) => (wrapper.emitted('update:modelValue') as Entry[][] | undefined)?.at(-1)?.[0]
const problems = (wrapper: ReturnType<typeof mountGroup>) => (wrapper.emitted('problems')!.at(-1)![0] as { path: string; messageKey: string }[])
const options = (wrapper: ReturnType<typeof mountGroup>, path: string) =>
  wrapper.get(`${field(path)} select`).findAll('option').map((o) => o.attributes('value'))

const oneServer = (): Entry => ({
  client_group: 'nl',
  client_chains: wrap({ name: 'nl-1', address: '203.0.113.7:443', protocol: { type: 'socks', username: 'u', password: 'p' } }),
})

beforeEach(() => {
  generate.mockReset()
  generate.mockImplementation(async (kind): Promise<Record<string, string>> => {
    if (kind === 'wireguard-keypair') return { private_key: 'CLIENT-PRIVATE', public_key: 'CLIENT-PUBLIC' }
    throw new Error(`unexpected ${kind}`)
  })
})

describe('the group form', () => {
  it('a one-server exit renders its client and saves the group unchanged', async () => {
    const entry = oneServer()
    const wrapper = mountGroup(entry)
    expect(wrapper.findAll('[data-member]')).toHaveLength(1)
    expect((wrapper.get(`${field('client_chains.0.chain.0.address')} input`).element as HTMLInputElement).value).toBe('203.0.113.7:443')
    expect((wrapper.get(`${field('client_chains.0.chain.0.protocol.type')} select`).element as HTMLSelectElement).value).toBe('socks')
    expect(problems(wrapper)).toEqual([])
    // An edit and its undo: the saved value is the entry as it came.
    const address = wrapper.get(`${field('client_chains.0.chain.0.address')} input`)
    await address.setValue('203.0.113.8:443')
    await address.setValue('203.0.113.7:443')
    expect(last(wrapper)).toEqual(entry)
    expect((wrapper.vm as unknown as { submit(): unknown[] }).submit()).toEqual([])
  })

  it('writes each member as its own wrapped alternative, a new one too', async () => {
    const groups = new Map<string, Entry>([
      ['de', { client_group: 'de', client_chains: wrap('direct') }],
      ['fi', { client_group: 'fi', client_chains: wrap('direct') }],
    ])
    const wrapper = mountGroup({ client_group: 'auto', client_chains: wrap('de') }, groups)
    await wrapper.get('[data-member-ref]').setValue('fi')
    expect(last(wrapper)).toEqual({ client_group: 'auto', client_chains: wrap('fi') })
    await wrapper.get('[data-member-add-client]').trigger('click')
    expect(last(wrapper)).toEqual({ client_group: 'auto', client_chains: wrap('fi', { address: '', protocol: { type: 'vless' } }) })
    await wrapper.get('[data-member-add-group]').trigger('click')
    expect((last(wrapper)!.client_chains as unknown[]).at(-1)).toEqual({ chain: ['de'] })
  })

  it('reorders and removes members', async () => {
    const wrapper = mountGroup({ client_group: 'g', client_chains: wrap('a', 'b', 'c') }, new Map([['a', {}], ['b', {}], ['c', {}]]))
    await wrapper.findAll('[data-member-down]')[0].trigger('click')
    expect(last(wrapper)!.client_chains).toEqual(wrap('b', 'a', 'c'))
    await wrapper.findAll('[data-member-remove]')[2].trigger('click')
    expect(last(wrapper)!.client_chains).toEqual(wrap('b', 'a'))
  })

  it('shows a member it cannot express as one hop as YAML, and keeps it as written', async () => {
    const groups = new Map<string, Entry>([['a', {}], ['b', {}]])
    const multi = { name: 'via', chain: ['a', 'b'] }
    const pool = { chain: [{ pool: ['a', 'b'] }] }
    const sequence = { chain: ['a', 'b'] }
    const wrapper = mountGroup({ client_group: 'g', client_chains: [multi, pool, sequence, ...wrap('a')] }, groups)
    expect(wrapper.findAll('[data-member] [data-yaml-block]')).toHaveLength(3)
    expect((wrapper.get('[data-member="0"] [data-yaml-block]').element as HTMLTextAreaElement).value).toContain('via')
    await wrapper.get('[data-member-ref]').setValue('b')
    expect(last(wrapper)!.client_chains).toEqual([multi, pool, sequence, ...wrap('b')])
    expect(problems(wrapper)).toEqual([])
    // Emptying a YAML card removes its member.
    await wrapper.get('[data-member="1"] [data-yaml-block]').setValue('')
    expect(last(wrapper)!.client_chains).toEqual([multi, sequence, ...wrap('b')])
  })

  it('checks the hops inside a YAML member: direct only at hop 0 (composition.rs:63-85 at v0.3.7)', async () => {
    const wrapper = mountGroup({ client_group: 'g', client_chains: [{ chain: ['a', 'direct'] }] }, new Map([['a', { client_group: 'a', client_chains: wrap({ name: 'x', address: 'h:1', protocol: { type: 'socks' } }) }]]))
    await flushPromises()
    expect(problems(wrapper).map((p) => `${p.path}:${p.messageKey}`)).toEqual(['client_chains.0.chain.1:forms.problem.exit.directHop0'])
  })

  it('type switch drops refused keys and restores them on switching back', async () => {
    const wrapper = mountGroup({ client_group: 'g', type: 'selector', default: 'a', client_chains: wrap('a', 'b') }, new Map([['a', {}], ['b', {}]]))
    const type = () => wrapper.get(`${field('type')} select`)
    await type().setValue('url-test')
    expect(last(wrapper)).toEqual({ client_group: 'g', type: 'url-test', client_chains: wrap('a', 'b'), url: PROBE, interval: 300 })
    await wrapper.get(`${field('url')} input`).setValue('https://example.com/ping')
    await type().setValue('selector')
    expect(last(wrapper)).toEqual({ client_group: 'g', type: 'selector', default: 'a', client_chains: wrap('a', 'b') })
    await type().setValue('url-test')
    expect(last(wrapper)).toMatchObject({ url: 'https://example.com/ping', interval: 300 })
    const back = last(wrapper)!
    expect(Object.hasOwn(back, 'default')).toBe(false)
  })

  it('reference picker lists groups from every source plus direct', () => {
    // Panel rows, YAML editor items and main.yaml groups all reach the form in one map.
    const groups = new Map<string, Entry>([
      ['panel-exit', {}],
      ['yaml-exit', {}],
      ['main-exit', {}],
    ])
    const wrapper = mountGroup({ client_group: 'g', client_chains: wrap('yaml-exit') }, groups)
    expect(wrapper.get('[data-member-ref]').findAll('option').map((o) => o.attributes('value'))).toEqual(['panel-exit', 'yaml-exit', 'main-exit', 'direct'])
  })

  it('flags a reference to an unknown group on its card', async () => {
    const wrapper = mountGroup({ client_group: 'g', client_chains: wrap('gone', 'direct') })
    await flushPromises()
    expect(wrapper.get(`${field('client_chains.0.chain.0')} .field-problem`).text()).toContain('gone')
  })

  it("flags a group named direct or a reserved controller name, and an inline client named so", async () => {
    const at = (w: ReturnType<typeof mountGroup>) => problems(w).map((p) => `${p.path}:${p.messageKey}`)
    const direct = mountGroup({ ...oneServer(), client_group: 'direct' })
    await flushPromises()
    expect(at(direct)).toContain('client_group:forms.problem.exit.directReserved')
    const reserved = mountGroup({ client_group: 'REJECT', client_chains: wrap({ ...hop(oneServer(), 0), name: 'DIRECT' }) })
    await flushPromises()
    expect(at(reserved)).toEqual(expect.arrayContaining(['client_group:forms.problem.nameReserved', 'client_chains.0.chain.0.name:forms.problem.nameReserved']))
  })

  it('client picker inside TLS has no direct or WireGuard', () => {
    const wrapper = mountGroup({
      client_group: 'g',
      client_chains: wrap({ name: 'a', address: 'example.com:443', protocol: { type: 'tls', protocol: { type: 'vless', user_id: 'u' } } }),
    })
    const top = options(wrapper, 'client_chains.0.chain.0.protocol.type')
    expect(top).toContain('direct')
    expect(top).toContain('wireguard')
    expect(top).toContain('reality')
    const inside = options(wrapper, 'client_chains.0.chain.0.protocol.protocol.type')
    expect(inside).toContain('vless')
    expect(inside).toContain('xhttp')
    expect(inside).not.toContain('direct')
    expect(inside).not.toContain('wireguard')
    // The client picker names TLS just TLS.
    const tls = wrapper.get(`${field('client_chains.0.chain.0.protocol.type')} select option[value="tls"]`)
    expect(tls.text()).toBe('TLS')
  })

  it('selector member without a name is flagged', async () => {
    const wrapper = mountGroup({ client_group: 'pick', type: 'selector', client_chains: wrap({ address: '203.0.113.7:1080', protocol: { type: 'socks' } }) })
    await flushPromises()
    expect(problems(wrapper).map((p) => p.messageKey)).toEqual(['forms.problem.exit.selectorMemberName'])
    // A member's own problems land on its card.
    expect(wrapper.get('[data-member="0"] .members-error').text()).toBe("A selector's own exits need a name, so the pick can be saved.")
  })

  it('shows each problem once', async () => {
    const wrapper = mountGroup({ client_group: 'g', client_chains: wrap({ name: 'a', protocol: { type: 'socks' } }) })
    await flushPromises()
    expect(problems(wrapper).filter((p) => p.messageKey === 'forms.problem.exit.addressRequired')).toHaveLength(1)
    expect(wrapper.findAll(`${field('client_chains.0.chain.0.address')} .field-problem`)).toHaveLength(1)
  })

  it('URL test opens with the generate_204 probe', async () => {
    const wrapper = mountGroup(oneServer())
    await wrapper.get(`${field('type')} select`).setValue('url-test')
    expect(last(wrapper)).toMatchObject({ url: PROBE, interval: 300 })
    expect((wrapper.get(`${field('url')} input`).element as HTMLInputElement).value).toBe(PROBE)
    expect(problems(wrapper)).toEqual([])
  })

  // shoes 0.3.7 removed the fallback type (groups.rs:217-233); the type picker reads the
  // schema's enum, so it doesn't offer it, and the form has no health check section.
  it('offers no fallback type', () => {
    const wrapper = mountGroup(oneServer())
    const values = wrapper.get(`${field('type')} select`).findAll('option').map((o) => o.attributes('value'))
    expect(values).toContain('url-test')
    expect(values).not.toContain('fallback')
    expect(wrapper.find('[data-section="health_check"]').exists()).toBe(false)
  })

  it('selector default picks among the member names', async () => {
    const wrapper = mountGroup({
      client_group: 'g',
      type: 'selector',
      client_chains: [...wrap({ name: 'nl-1', address: '203.0.113.7:1080', protocol: { type: 'socks' } }, 'direct'), { name: 'via', chain: ['direct'] }],
    })
    expect(options(wrapper, 'default')).toEqual(['', 'nl-1', 'direct', 'via'])
    await wrapper.get(`${field('default')} select`).setValue('direct')
    expect(last(wrapper)!.default).toBe('direct')
  })
})

describe('inline clients', () => {
  it('WireGuard client generates its own keys and shows the public half', async () => {
    const wrapper = mountGroup({
      client_group: 'wg',
      client_chains: wrap({ name: 'wg-1', address: '203.0.113.7:51820', protocol: { type: 'wireguard', public_key: 'SERVER', addresses: ['10.0.0.2/32'] } }),
    })
    await wrapper.get(`${field('client_chains.0.chain.0.protocol.private_key')} [data-generate]`).trigger('click')
    await flushPromises()
    expect(generate).toHaveBeenCalledWith('wireguard-keypair', undefined)
    const member = hop(last(wrapper), 0)
    expect((member.protocol as Entry).private_key).toBe('CLIENT-PRIVATE')
    expect(wrapper.get('[data-public-key]').text()).toContain('CLIENT-PUBLIC')
  })

  it('offers udp only for WireGuard, and keeps an adopted transport as it is', () => {
    const wrapper = mountGroup({
      client_group: 'g',
      client_chains: wrap(
        { name: 'wg', address: '203.0.113.7:51820', protocol: { type: 'wireguard' } },
        { name: 's', address: '203.0.113.7:1080', protocol: { type: 'socks' } },
        { name: 'h', address: '203.0.113.7:8080', transport: 'udp', protocol: { type: 'http' } },
      ),
    })
    expect(options(wrapper, 'client_chains.0.chain.0.transport')).toEqual(['', 'udp'])
    expect(options(wrapper, 'client_chains.1.chain.0.transport')).toEqual(['', 'tcp', 'quic'])
    expect(options(wrapper, 'client_chains.2.chain.0.transport')).toEqual(['', 'tcp', 'quic', 'udp'])
    expect(problems(wrapper).filter((p) => p.path.endsWith('transport'))).toEqual([])
  })

  it('a Hysteria2 or TUIC member runs over quic only, with Salamander and port hopping as switches (spec 28 B5)', async () => {
    const wrapper = mountGroup({
      client_group: 'g',
      client_chains: wrap(
        { name: 'hy', address: '203.0.113.7:443', protocol: { type: 'hysteria2', password: 'p' } },
        { name: 'tu', address: '203.0.113.8:443', protocol: { type: 'tuic', uuid: 'b85798ef-e9dc-46a4-9a87-8da4499d36d0', password: 'p' } },
      ),
    })
    expect(options(wrapper, 'client_chains.0.chain.0.transport')).toEqual(['', 'quic'])
    expect(wrapper.get(`${field('client_chains.0.chain.0.transport')} option`).text()).toBe('Not set (default quic)')
    expect(options(wrapper, 'client_chains.1.chain.0.transport')).toEqual(['', 'quic'])
    // quic is their default, so the QUIC settings show without it; TCP settings never do.
    expect(wrapper.find('[data-member="0"] [data-section="quic_settings"]').exists()).toBe(true)
    expect(wrapper.find(field('client_chains.0.chain.0.tcp_settings')).exists()).toBe(false)
    expect(wrapper.find('[data-member="0"] [data-note="no-udp"]').exists()).toBe(false)
    expect(problems(wrapper)).toEqual([])

    // Salamander on writes its one type; the password is the operator's.
    await wrapper.get(`${field('client_chains.0.chain.0.protocol.obfs')} input[role="switch"]`).setValue(true)
    expect(hop(last(wrapper), 0).protocol).toEqual({ type: 'hysteria2', password: 'p', obfs: { type: 'salamander' } })
    await wrapper.get(`${field('client_chains.0.chain.0.protocol.obfs.password')} input`).setValue('obfs-secret')
    expect((hop(last(wrapper), 0).protocol as Entry).obfs).toEqual({ type: 'salamander', password: 'obfs-secret' })

    await wrapper.get(`${field('client_chains.0.chain.0.protocol.hopping')} input[role="switch"]`).setValue(true)
    await wrapper.get(`${field('client_chains.0.chain.0.protocol.hopping.ports')} input`).setValue('3-1')
    expect((hop(last(wrapper), 0).protocol as Entry).hopping).toEqual({ ports: '3-1' })
    expect(problems(wrapper)).toContainEqual(expect.objectContaining({ path: 'client_chains.0.chain.0.protocol.hopping.ports', messageKey: 'forms.problem.exit.hoppingPorts' }))
  })

  it("an AnyTLS member's session reuse fields write what they show (spec 28 B7)", async () => {
    const wrapper = mountGroup({
      client_group: 'g',
      client_chains: wrap({ name: 'a', address: 'example.com:443', protocol: { type: 'tls', protocol: { type: 'anytls', password: 'p' } } }),
    })
    const at = (k: string) => field(`client_chains.0.chain.0.protocol.protocol.${k}`)
    expect((wrapper.get(`${at('idle_session_timeout_secs')} input`).element as HTMLInputElement).placeholder).toContain('30')
    await wrapper.get(`${at('idle_session_timeout_secs')} input`).setValue('60')
    await wrapper.get(`${at('min_idle_session')} input`).setValue('2')
    await wrapper.get(`${at('disable_reuse')} input[role="switch"]`).setValue(true)
    expect((hop(last(wrapper), 0).protocol as Entry).protocol).toEqual({ type: 'anytls', password: 'p', idle_session_timeout_secs: 60, min_idle_session: 2, disable_reuse: true })
    expect(problems(wrapper)).toEqual([])
  })

  it('noUdp protocols say so', async () => {
    const wrapper = mountGroup({
      client_group: 'g',
      client_chains: wrap(
        { name: 's', address: '203.0.113.7:1080', protocol: { type: 'socks' } },
        { name: 'v', address: '203.0.113.7:443', protocol: { type: 'vless', user_id: 'u' } },
        { name: 'n', address: 'example.com:443', protocol: { type: 'tls', protocol: { type: 'naiveproxy', username: 'u', password: 'p' } } },
        { name: 't', address: 'example.com:443', protocol: { type: 'tls', protocol: { type: 'trojan', password: 'p' } } },
      ),
    })
    const note = (i: number) => wrapper.find(`[data-member="${i}"] [data-note="no-udp"]`)
    expect(note(0).text()).toBe("This exit can't carry UDP: shoes' client for it is TCP only.")
    expect(note(1).exists()).toBe(false)
    expect(note(2).exists()).toBe(true)
    // Trojan carries UDP once H2mux is on.
    expect(note(3).exists()).toBe(true)
    // H2mux is a switch: on writes `h2mux: {}`, which shoes takes as on with its defaults.
    await wrapper.get(`${field('client_chains.3.chain.0.protocol.protocol.h2mux')} input[role="switch"]`).setValue(true)
    expect((hop(last(wrapper), 3).protocol as Entry).protocol).toMatchObject({ h2mux: {} })
    expect(note(3).exists()).toBe(false)
    await wrapper.get(`${field('client_chains.3.chain.0.protocol.protocol.h2mux.max_connections')} input`).setValue('8')
    expect((hop(last(wrapper), 3).protocol as Entry).protocol).toMatchObject({ h2mux: { max_connections: 8 } })
  })

  it('Reality client without short_id shows the note, not a problem', async () => {
    const wrapper = mountGroup({
      client_group: 'r',
      client_chains: wrap(
        {
          name: 'r-1',
          address: '203.0.113.7:443',
          protocol: {
            type: 'reality',
            public_key: `${'A'.repeat(42)}A`,
            sni_hostname: 'www.example.com',
            protocol: { type: 'vless', user_id: '2f6b2c4e-8a51-4c4c-9a7f-5a0f2c1d7e11' },
          },
        },
      ),
    })
    await flushPromises()
    expect(wrapper.get('[data-note="short-id"]').text()).toContain('all-zero default')
    expect(problems(wrapper)).toEqual([])
    expect(wrapper.find(`${field('client_chains.0.chain.0.protocol.short_id')} .field-problem`).exists()).toBe(false)
  })

  it('keeps unknown keys on a member in its own Other fields', () => {
    const wrapper = mountGroup({ client_group: 'g', client_chains: wrap({ name: 'a', address: 'h:1', protocol: { type: 'socks' }, future_knob: 1 }) })
    expect((wrapper.get('[data-member="0"] [data-other="client"] textarea').element as HTMLTextAreaElement).value).toContain('future_knob')
  })
})

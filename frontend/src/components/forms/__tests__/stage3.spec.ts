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
  client_proxies: [{ name: 'nl-1', address: '203.0.113.7:443', protocol: { type: 'socks', username: 'u', password: 'p' } }],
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
    expect((wrapper.get(`${field('client_proxies.0.address')} input`).element as HTMLInputElement).value).toBe('203.0.113.7:443')
    expect((wrapper.get(`${field('client_proxies.0.protocol.type')} select`).element as HTMLSelectElement).value).toBe('socks')
    expect(problems(wrapper)).toEqual([])
    // An edit and its undo: the saved value is the entry as it came.
    const address = wrapper.get(`${field('client_proxies.0.address')} input`)
    await address.setValue('203.0.113.8:443')
    await address.setValue('203.0.113.7:443')
    expect(last(wrapper)).toEqual(entry)
    expect((wrapper.vm as unknown as { submit(): unknown[] }).submit()).toEqual([])
  })

  it('keeps a single member single and the client_proxy alias until a second member is added', async () => {
    const groups = new Map<string, Entry>([
      ['de', { client_group: 'de', client_proxies: ['direct'] }],
      ['fi', { client_group: 'fi', client_proxies: ['direct'] }],
    ])
    const wrapper = mountGroup({ client_group: 'auto', client_proxy: 'de' }, groups)
    await wrapper.get('[data-member-ref]').setValue('fi')
    expect(last(wrapper)).toEqual({ client_group: 'auto', client_proxy: 'fi' })
    await wrapper.get('[data-member-add-client]').trigger('click')
    const out = last(wrapper)!
    expect(Object.hasOwn(out, 'client_proxies')).toBe(false)
    expect(out.client_proxy).toEqual(['fi', { address: '', protocol: { type: 'vless' } }])
  })

  it('reorders and removes members', async () => {
    const wrapper = mountGroup({ client_group: 'g', client_proxies: ['a', 'b', 'c'] }, new Map([['a', {}], ['b', {}], ['c', {}]]))
    await wrapper.findAll('[data-member-down]')[0].trigger('click')
    expect(last(wrapper)!.client_proxies).toEqual(['b', 'a', 'c'])
    await wrapper.findAll('[data-member-remove]')[2].trigger('click')
    expect(last(wrapper)!.client_proxies).toEqual(['b', 'a'])
  })

  it('type switch drops refused keys and restores them on switching back', async () => {
    const wrapper = mountGroup({ client_group: 'g', type: 'selector', default: 'a', client_proxies: ['a', 'b'] }, new Map([['a', {}], ['b', {}]]))
    const type = () => wrapper.get(`${field('type')} select`)
    await type().setValue('url-test')
    expect(last(wrapper)).toEqual({ client_group: 'g', type: 'url-test', client_proxies: ['a', 'b'], url: PROBE, interval: 300 })
    await wrapper.get(`${field('url')} input`).setValue('https://example.com/ping')
    await type().setValue('selector')
    expect(last(wrapper)).toEqual({ client_group: 'g', type: 'selector', default: 'a', client_proxies: ['a', 'b'] })
    await type().setValue('url-test')
    expect(last(wrapper)).toMatchObject({ url: 'https://example.com/ping', interval: 300 })
    await type().setValue('fallback')
    const fallback = last(wrapper)!
    expect(fallback.health_check).toEqual({ url: PROBE, interval_secs: 300 })
    for (const k of ['url', 'interval', 'default']) expect(Object.hasOwn(fallback, k)).toBe(false)
    await wrapper.get(`${field('health_check.interval_secs')} input`).setValue('60')
    await type().setValue('url-test')
    const back = last(wrapper)!
    expect(back).toMatchObject({ url: 'https://example.com/ping', interval: 300 })
    expect(Object.hasOwn(back, 'health_check')).toBe(false)
    await type().setValue('fallback')
    expect(last(wrapper)!.health_check).toEqual({ url: PROBE, interval_secs: 60 })
  })

  it('reference picker lists groups from every source plus direct', () => {
    // Panel rows, YAML editor items and main.yaml groups all reach the form in one map.
    const groups = new Map<string, Entry>([
      ['panel-exit', {}],
      ['yaml-exit', {}],
      ['main-exit', {}],
    ])
    const wrapper = mountGroup({ client_group: 'g', client_proxies: ['yaml-exit'] }, groups)
    expect(wrapper.get('[data-member-ref]').findAll('option').map((o) => o.attributes('value'))).toEqual(['panel-exit', 'yaml-exit', 'main-exit', 'direct'])
  })

  it('flags a reference to an unknown group on its card', async () => {
    const wrapper = mountGroup({ client_group: 'g', client_proxies: ['gone', 'direct'] })
    await flushPromises()
    expect(wrapper.get(`${field('client_proxies.0')} .field-problem`).text()).toContain('gone')
  })

  it("flags a group named direct or a reserved controller name, and an inline client named so", async () => {
    const at = (w: ReturnType<typeof mountGroup>) => problems(w).map((p) => `${p.path}:${p.messageKey}`)
    const direct = mountGroup({ ...oneServer(), client_group: 'direct' })
    await flushPromises()
    expect(at(direct)).toContain('client_group:forms.problem.exit.directReserved')
    const reserved = mountGroup({ client_group: 'REJECT', client_proxies: [{ ...(oneServer().client_proxies as Entry[])[0], name: 'DIRECT' }] })
    await flushPromises()
    expect(at(reserved)).toEqual(expect.arrayContaining(['client_group:forms.problem.nameReserved', 'client_proxies.0.name:forms.problem.nameReserved']))
  })

  it('client picker inside TLS has no direct or WireGuard', () => {
    const wrapper = mountGroup({
      client_group: 'g',
      client_proxies: [{ name: 'a', address: 'example.com:443', protocol: { type: 'tls', protocol: { type: 'vless', user_id: 'u' } } }],
    })
    const top = options(wrapper, 'client_proxies.0.protocol.type')
    expect(top).toContain('direct')
    expect(top).toContain('wireguard')
    expect(top).toContain('reality')
    const inside = options(wrapper, 'client_proxies.0.protocol.protocol.type')
    expect(inside).toContain('vless')
    expect(inside).toContain('xhttp')
    expect(inside).not.toContain('direct')
    expect(inside).not.toContain('wireguard')
    // The client picker names TLS just TLS.
    const tls = wrapper.get(`${field('client_proxies.0.protocol.type')} select option[value="tls"]`)
    expect(tls.text()).toBe('TLS')
  })

  it('selector member without a name is flagged', async () => {
    const wrapper = mountGroup({ client_group: 'pick', type: 'selector', client_proxies: [{ address: '203.0.113.7:1080', protocol: { type: 'socks' } }] })
    await flushPromises()
    expect(problems(wrapper).map((p) => p.messageKey)).toEqual(['forms.problem.exit.selectorMemberName'])
    // A single member's problems land on its card.
    expect(wrapper.get('[data-member="0"] .client-problem').text()).toBe("A selector's own exits need a name, so the pick can be saved.")
  })

  it('shows each problem once', async () => {
    const wrapper = mountGroup({ client_group: 'g', client_proxies: [{ name: 'a', protocol: { type: 'socks' } }] })
    await flushPromises()
    expect(problems(wrapper).filter((p) => p.messageKey === 'forms.problem.exit.addressRequired')).toHaveLength(1)
    expect(wrapper.findAll(`${field('client_proxies.0.address')} .field-problem`)).toHaveLength(1)
  })

  it('URL test opens with the generate_204 probe', async () => {
    const wrapper = mountGroup(oneServer())
    await wrapper.get(`${field('type')} select`).setValue('url-test')
    expect(last(wrapper)).toMatchObject({ url: PROBE, interval: 300 })
    expect((wrapper.get(`${field('url')} input`).element as HTMLInputElement).value).toBe(PROBE)
    expect(problems(wrapper)).toEqual([])
  })

  it('fallback opens with health_check { url: generate_204, interval_secs: 300 }', async () => {
    const wrapper = mountGroup(oneServer())
    await wrapper.get(`${field('type')} select`).setValue('fallback')
    expect(last(wrapper)!.health_check).toEqual({ url: PROBE, interval_secs: 300 })
    expect((wrapper.get(`${field('health_check.url')} input`).element as HTMLInputElement).value).toBe(PROBE)
    expect(problems(wrapper)).toEqual([])
  })

  it('selector default picks among the member names', async () => {
    const wrapper = mountGroup({ client_group: 'g', type: 'selector', client_proxies: [{ name: 'nl-1', address: '203.0.113.7:1080', protocol: { type: 'socks' } }, 'direct'] })
    expect(options(wrapper, 'default')).toEqual(['', 'nl-1', 'direct'])
    await wrapper.get(`${field('default')} select`).setValue('direct')
    expect(last(wrapper)!.default).toBe('direct')
  })
})

describe('inline clients', () => {
  it('WireGuard client generates its own keys and shows the public half', async () => {
    const wrapper = mountGroup({
      client_group: 'wg',
      client_proxies: [{ name: 'wg-1', address: '203.0.113.7:51820', protocol: { type: 'wireguard', public_key: 'SERVER', addresses: ['10.0.0.2/32'] } }],
    })
    await wrapper.get(`${field('client_proxies.0.protocol.private_key')} [data-generate]`).trigger('click')
    await flushPromises()
    expect(generate).toHaveBeenCalledWith('wireguard-keypair', undefined)
    const member = (last(wrapper)!.client_proxies as Entry[])[0]
    expect((member.protocol as Entry).private_key).toBe('CLIENT-PRIVATE')
    expect(wrapper.get('[data-public-key]').text()).toContain('CLIENT-PUBLIC')
  })

  it('offers udp only for WireGuard, and keeps an adopted transport as it is', () => {
    const wrapper = mountGroup({
      client_group: 'g',
      client_proxies: [
        { name: 'wg', address: '203.0.113.7:51820', protocol: { type: 'wireguard' } },
        { name: 's', address: '203.0.113.7:1080', protocol: { type: 'socks' } },
        { name: 'h', address: '203.0.113.7:8080', transport: 'udp', protocol: { type: 'http' } },
      ],
    })
    expect(options(wrapper, 'client_proxies.0.transport')).toEqual(['', 'udp'])
    expect(options(wrapper, 'client_proxies.1.transport')).toEqual(['', 'tcp', 'quic'])
    expect(options(wrapper, 'client_proxies.2.transport')).toEqual(['', 'tcp', 'quic', 'udp'])
    expect(problems(wrapper).filter((p) => p.path.endsWith('transport'))).toEqual([])
  })

  it('noUdp protocols say so', async () => {
    const wrapper = mountGroup({
      client_group: 'g',
      client_proxies: [
        { name: 's', address: '203.0.113.7:1080', protocol: { type: 'socks' } },
        { name: 'v', address: '203.0.113.7:443', protocol: { type: 'vless', user_id: 'u' } },
        { name: 'n', address: 'example.com:443', protocol: { type: 'tls', protocol: { type: 'naiveproxy', username: 'u', password: 'p' } } },
        { name: 't', address: 'example.com:443', protocol: { type: 'tls', protocol: { type: 'trojan', password: 'p' } } },
      ],
    })
    const note = (i: number) => wrapper.find(`[data-member="${i}"] [data-note="no-udp"]`)
    expect(note(0).text()).toBe("This exit can't carry UDP: shoes' client for it is TCP only.")
    expect(note(1).exists()).toBe(false)
    expect(note(2).exists()).toBe(true)
    // Trojan carries UDP once H2mux is on.
    expect(note(3).exists()).toBe(true)
    // H2mux is a switch: on writes `h2mux: {}`, which shoes takes as on with its defaults.
    await wrapper.get(`${field('client_proxies.3.protocol.protocol.h2mux')} input[role="switch"]`).setValue(true)
    expect(((last(wrapper)!.client_proxies as Entry[])[3].protocol as Entry).protocol).toMatchObject({ h2mux: {} })
    expect(note(3).exists()).toBe(false)
    await wrapper.get(`${field('client_proxies.3.protocol.protocol.h2mux.max_connections')} input`).setValue('8')
    expect(((last(wrapper)!.client_proxies as Entry[])[3].protocol as Entry).protocol).toMatchObject({ h2mux: { max_connections: 8 } })
  })

  it('Reality client without short_id shows the note, not a problem', async () => {
    const wrapper = mountGroup({
      client_group: 'r',
      client_proxies: [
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
      ],
    })
    await flushPromises()
    expect(wrapper.get('[data-note="short-id"]').text()).toContain('all-zero default')
    expect(problems(wrapper)).toEqual([])
    expect(wrapper.find(`${field('client_proxies.0.protocol.short_id')} .field-problem`).exists()).toBe(false)
  })

  it('keeps unknown keys on a member in its own Other fields', () => {
    const wrapper = mountGroup({ client_group: 'g', client_proxies: [{ name: 'a', address: 'h:1', protocol: { type: 'socks' }, future_knob: 1 }] })
    expect((wrapper.get('[data-member="0"] [data-other="client"] textarea').element as HTMLTextAreaElement).value).toContain('future_knob')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { dnsMode, rulesMode } from '../RouteChoice.vue'
import { field, generate, schema } from './helpers'

const clients = vi.hoisted(() => ({ list: vi.fn(), prepare: vi.fn() }))
vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate, clients: clients.list, prepareClient: clients.prepare }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>

function mountForm(entry: Entry, props: Partial<{ ruleGroups: Map<string, Entry>; dnsGroups: Map<string, Entry>; defaultDns: unknown }> = {}) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      existingNames: [],
      usedPorts: [],
      ...props,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}

const last = (wrapper: ReturnType<typeof mountForm>) => (wrapper.emitted('update:modelValue') as Entry[][] | undefined)?.at(-1)?.[0]
const options = (wrapper: ReturnType<typeof mountForm>, path: string) =>
  wrapper.get(`${field(path)} select`).findAll('option').map((o) => o.attributes('value'))

beforeEach(() => {
  clients.list.mockReset().mockResolvedValue({ live: 1, listeners: [] })
  clients.prepare.mockReset()
  generate.mockReset()
  generate.mockImplementation(async (kind): Promise<Record<string, string>> => {
    if (kind === 'wireguard-keypair') return { private_key: 'CLIENT-PRIVATE', public_key: 'CLIENT-PUBLIC' }
    if (kind === 'wireguard-public-key') return { public_key: 'SERVER-PUBLIC' }
    return {}
  })
})

describe('routing and DNS choices', () => {
  it('reads the mode from the value', () => {
    expect(rulesMode(undefined, [])).toBe('direct')
    expect(rulesMode('allow-all-direct', [])).toBe('direct')
    expect(rulesMode(['block-all'], [])).toBe('block')
    expect(rulesMode(['g'], ['g'])).toBe('group')
    expect(rulesMode('g', ['g'])).toBe('group')
    expect(rulesMode(['g'], [])).toBe('custom')
    expect(rulesMode([{ masks: '0.0.0.0/0' }], ['g'])).toBe('custom')
    expect(dnsMode(undefined, [])).toBe('system')
    expect(dnsMode({ servers: 'd' }, ['d'])).toBe('group')
    expect(dnsMode({ servers: 'd', fake_ip: true }, ['d'])).toBe('custom')
    expect(dnsMode({ servers: 'udp://1.1.1.1' }, ['d'])).toBe('custom')
  })

  it('writes a rule group as a one-name list, and direct as no key', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } }, {
      ruleGroups: new Map<string, Entry>([
        ['strict', { rule_group: 'strict', rules: [{ masks: 'example.com', action: 'block' }] }],
        ['lax', { rule_group: 'lax', rules: [{ masks: '0.0.0.0/0' }] }],
        // A rule-set group is only a mask: the routing choice doesn't offer it.
        ['geo', { rule_source_group: 'geo', rules: ['geosite.srs'] }],
      ]),
    })
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('group')
    expect(last(wrapper)!.rules).toEqual(['strict'])
    expect(wrapper.get('[data-route="rules"] [data-route-group]').findAll('option').map((o) => o.attributes('value'))).toEqual(['strict', 'lax'])
    await wrapper.get('[data-route="rules"] [data-route-group]').setValue('lax')
    expect(last(wrapper)!.rules).toEqual(['lax'])
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('block')
    expect(last(wrapper)!.rules).toBe('block-all')
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('direct')
    expect('rules' in last(wrapper)!).toBe(false)
  })

  it('offers no group without groups, and keeps custom rules across a switch', async () => {
    const custom = [{ masks: '10.0.0.0/8', action: 'block' }]
    const wrapper = mountForm({ address: '0.0.0.0:1', rules: custom, protocol: { type: 'socks' } })
    const group = wrapper.get('[data-route="rules"] [data-route-mode] option[value="group"]')
    expect(group.attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-route="rules"] textarea').exists()).toBe(true)
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('direct')
    expect('rules' in last(wrapper)!).toBe(false)
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('custom')
    expect(last(wrapper)!.rules).toEqual(custom)
  })

  it('writes direct out as allow-all-direct for WireGuard', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:51820', rules: 'block-all', protocol: { type: 'wireguard', private_key: 'k', addresses: ['10.0.0.1/24'], peers: [] } })
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('direct')
    expect(last(wrapper)!.rules).toBe('allow-all-direct')
  })

  it('picks a DNS group', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } }, { dnsGroups: new Map([['resolvers', { dns_group: 'resolvers', dns_servers: ['https://1.1.1.1/dns-query'] }]]) })
    await wrapper.get('[data-route="dns"] [data-route-mode]').setValue('group')
    expect(last(wrapper)!.dns).toEqual({ servers: 'resolvers' })
    await wrapper.get('[data-route="dns"] [data-route-mode]').setValue('system')
    expect('dns' in last(wrapper)!).toBe(false)
  })
})

describe('a listener under a global default DNS (spec 28 B4)', () => {
  const dnsGroups = new Map([['lan', { dns_group: 'lan', dns_servers: ['udp://192.168.1.1'] }]])
  const modes = (w: ReturnType<typeof mountForm>) =>
    w.get('[data-route="dns"] [data-route-mode]').findAll('option').map((o) => [o.attributes('value'), o.text()])

  it('no dns reads as the default, and the system resolver is written out', async () => {
    const w = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } }, { dnsGroups, defaultDns: { servers: 'lan' } })
    expect(modes(w)).toEqual([
      ['system', 'Global default (lan)'],
      ['resolver', 'System resolver'],
      ['group', 'A DNS group'],
      ['custom', 'Custom DNS (YAML)'],
    ])
    expect(w.get('[data-route="dns"]').text()).toContain('Pick System resolver to keep this listener off it.')
    await w.get('[data-route="dns"] [data-route-mode]').setValue('resolver')
    expect(last(w)!.dns).toEqual({ servers: 'system' })
    await w.get('[data-route="dns"] [data-route-mode]').setValue('system')
    expect('dns' in last(w)!).toBe(false)
  })

  it('a custom default reads as such; without one, servers: system still opens as the resolver', () => {
    const custom = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } }, { dnsGroups, defaultDns: { servers: ['udp://9.9.9.9'] } })
    expect(modes(custom)[0]).toEqual(['system', 'Global default (custom DNS)'])
    const plain = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' }, dns: { servers: 'system' } }, { dnsGroups })
    expect((plain.get('[data-route="dns"] [data-route-mode]').element as HTMLSelectElement).value).toBe('resolver')
    expect(modes(plain)[0]).toEqual(['system', 'System resolver (default)'])
  })
})

describe('wrappers', () => {
  it('offers only what may sit inside each wrapper', () => {
    const wrapper = mountForm({
      address: '0.0.0.0:443',
      protocol: { type: 'websocket', targets: [{ matching_path: '/ws', protocol: { type: 'vless', user_id: 'u' } }] },
    })
    const inside = options(wrapper, 'protocol.targets.0.protocol.type')
    expect(inside).toContain('vmess')
    expect(inside).not.toContain('xhttp')
    expect(inside).not.toContain('naiveproxy')
    expect(inside).not.toContain('wireguard')
    expect(options(wrapper, 'protocol.type')).toContain('wireguard')
  })

  it('adds and removes WebSocket targets, keeping a single target single', async () => {
    const one = { matching_path: '/a', protocol: { type: 'vless', user_id: 'u' } }
    const wrapper = mountForm({ address: '0.0.0.0:80', protocol: { type: 'ws', target: one } })
    expect(wrapper.findAll('[data-ws-target]')).toHaveLength(1)
    await wrapper.get(`${field('protocol.target.matching_path')} input`).setValue('/b')
    expect((last(wrapper)!.protocol as Entry).target).toEqual({ ...one, matching_path: '/b' })
    await wrapper.get('[data-ws-add]').trigger('click')
    const list = (last(wrapper)!.protocol as Entry).target as Entry[]
    expect(list).toHaveLength(2)
    expect(list[1]).toMatchObject({ matching_path: '/ws2', protocol: { type: 'vless' } })
    await wrapper.findAll('[data-ws-target] .ui-btn--danger')[0].trigger('click')
    expect((last(wrapper)!.protocol as Entry).target).toEqual([list[1]])
  })

  it('nests a protocol inside XHTTP', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:80', protocol: { type: 'xhttp', path: '/x', protocol: { type: 'vless', user_id: 'u' } } })
    await wrapper.get(`${field('protocol.protocol.type')} select`).setValue('trojan')
    expect((last(wrapper)!.protocol as Entry).protocol).toEqual({ type: 'trojan' })
  })

  it('adds a ShadowTLS target with a remote handshake, and switches it to a local one and back', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:443', protocol: { type: 'tls', shadowtls_targets: {} } })
    const add = wrapper.get('[data-targets="shadowtls"]')
    await add.get('input').setValue('www.example.com')
    await add.get('.targets-add-row .ui-btn').trigger('click')
    const target = () => ((last(wrapper)!.protocol as Entry).shadowtls_targets as Record<string, Entry>)['www.example.com']
    expect(target()).toEqual({ password: '', handshake: { address: 'www.example.com:443' }, protocol: { type: 'shadowsocks' } })
    const radios = wrapper.findAll('.handshake-radio')
    await radios[1].setValue(true)
    expect(target().handshake).toEqual({ cert: '', key: '' })
    await wrapper.findAll('.handshake-radio')[0].setValue(true)
    expect(target().handshake).toEqual({ address: 'www.example.com:443' })
  })
})

// validate.rs:1929-1948 and pem.rs:301-321 at v0.3.7: Vision needs VLESS inside, without native decryption.
describe('Vision', () => {
  const cert = { cert: 'test.crt', key: 'test.key' }
  const tlsWith = (target: Entry, key = 'tls_targets'): Entry => ({
    address: '0.0.0.0:443',
    protocol: { type: 'tls', [key]: key === 'default_tls_target' ? target : { localhost: target } },
  })
  const problems = (w: ReturnType<typeof mountForm>) => (w.emitted('problems')!.at(-1)![0] as { path: string; messageKey: string }[]).map((p) => `${p.path} ${p.messageKey}`)

  it('a TLS target shows the switch only with VLESS inside', async () => {
    const w = mountForm(tlsWith({ ...cert, protocol: { type: 'trojan', password: 'p' } }))
    expect(w.find(field('protocol.tls_targets.localhost.vision')).exists()).toBe(false)
    await w.get(`${field('protocol.tls_targets.localhost.protocol.type')} select`).setValue('vless')
    expect(w.find(field('protocol.tls_targets.localhost.vision')).exists()).toBe(true)
    // VLESS with native decryption refuses outer Vision too.
    const decrypting = mountForm(tlsWith({ ...cert, protocol: { type: 'vless', user_id: 'u', decryption: 'mlkem768x25519plus.native.600s.key' } }))
    expect(decrypting.find(field('protocol.tls_targets.localhost.vision')).exists()).toBe(false)
  })

  it('the default target and a Reality target follow the same rule', () => {
    const def = mountForm(tlsWith({ ...cert, protocol: { type: 'anytls', password: 'p' } }, 'default_tls_target'))
    expect(def.find(field('protocol.default_tls_target.vision')).exists()).toBe(false)
    const reality = mountForm(tlsWith({ dest: 'www.example.com:443', private_key: 'k', short_ids: ['ab'], protocol: { type: 'vless', user_id: 'u' } }, 'reality_targets'))
    expect(reality.find(field('protocol.reality_targets.localhost.vision')).exists()).toBe(true)
  })

  it('keeps an adopted vision: true on another protocol visible and flagged, and a false one out of Other fields', () => {
    const w = mountForm(tlsWith({ ...cert, vision: true, protocol: { type: 'trojan', password: 'p' } }))
    expect(w.find(field('protocol.tls_targets.localhost.vision')).exists()).toBe(true)
    expect(problems(w)).toContain('protocol.tls_targets.localhost.vision forms.problem.visionNeedsVless')
    const off = mountForm(tlsWith({ ...cert, vision: false, protocol: { type: 'trojan', password: 'p' } }))
    expect(off.find(field('protocol.tls_targets.localhost.vision')).exists()).toBe(false)
    expect(off.findAll('[data-target="localhost"] [data-other]').map((o) => o.text()).join(' ')).not.toContain('vision')
    expect(((off.props('modelValue') as Entry).protocol as Entry).tls_targets).toEqual({ localhost: { ...cert, vision: false, protocol: { type: 'trojan', password: 'p' } } })
  })
})

describe('WireGuard', () => {
  const entry = (): Entry => ({
    address: '0.0.0.0:51820',
    rules: 'allow-all-direct',
    protocol: { type: 'wireguard', private_key: `${'A'.repeat(43)}=`, addresses: ['10.0.0.1/24'], peers: [{ public_key: 'P1', allowed_ips: ['10.0.0.2/32'] }] },
  })

  it("shows the interface's public key, derived from the stored private key", async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountForm(entry())
      await vi.advanceTimersByTimeAsync(1000)
      await flushPromises()
      expect(generate).toHaveBeenCalledWith('wireguard-public-key', { private_key: `${'A'.repeat(43)}=` })
      expect(wrapper.get('[data-public-key]').text()).toContain('SERVER-PUBLIC')
    } finally {
      vi.useRealTimers()
    }
  })

  it('adds a client by name: the hub makes its peer', async () => {
    clients.list.mockResolvedValue({ live: 1, listeners: [{ source: 'panel', index: 0, clients: [{ public_key: 'P1', name: 'laptop', addresses: ['10.0.0.2/32'], has_config: true }] }] })
    const peer = { public_key: 'P2', pre_shared_key: 'PSK', allowed_ips: ['10.0.0.3/32'] }
    clients.prepare.mockImplementation(async (e: { protocol: { peers: Entry[] } }) => ({ entry: { protocol: { peers: [...e.protocol.peers, peer] } }, public_key: 'P2' }))
    const wrapper = mountForm(entry())
    await flushPromises()
    expect(wrapper.get('[data-peer="0"] legend').text()).toBe('laptop · 10.0.0.2/32')
    await wrapper.get('[data-test="add-client"]').trigger('click')
    expect(wrapper.text()).toContain('Give the client a name')
    expect(clients.prepare).not.toHaveBeenCalled()
    await wrapper.get('[data-test="client-name"]').setValue(' phone ')
    await wrapper.get('[data-test="client-name"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    // The listener's private key isn't sent for it.
    expect(JSON.stringify(clients.prepare.mock.calls[0])).not.toContain('AAAA')
    expect(clients.prepare.mock.calls[0][1]).toBe('phone')
    expect(((last(wrapper)!.protocol as Entry).peers as Entry[])[1]).toEqual(peer)
    expect(wrapper.get('[data-peer="1"] legend').text()).toBe('phone · 10.0.0.3/32')
    expect((wrapper.get('[data-test="client-name"]').element as HTMLInputElement).value).toBe('')
  })

  it('adds a peer for a client with its own key, at the next address', async () => {
    const wrapper = mountForm(entry())
    await wrapper.get('[data-test="add-peer"]').trigger('click')
    expect(((last(wrapper)!.protocol as Entry).peers as Entry[])[1]).toEqual({ public_key: '', allowed_ips: ['10.0.0.3/32'] })
  })

  it('says why the hub made no client', async () => {
    clients.prepare.mockRejectedValue(new Error("The listener's IPv4 network has no free address"))
    const wrapper = mountForm(entry())
    await wrapper.get('[data-test="client-name"]').setValue('phone')
    await wrapper.get('[data-test="add-client"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('no free address')
    expect(last(wrapper)).toBeUndefined()
  })

  it('removes a peer', async () => {
    const wrapper = mountForm(entry())
    await wrapper.get('[data-peer="0"] .ui-btn--danger').trigger('click')
    expect((last(wrapper)!.protocol as Entry).peers).toEqual([])
  })
})

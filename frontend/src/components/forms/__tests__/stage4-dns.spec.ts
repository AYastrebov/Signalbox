// Stage 4's DNS group form (specs/27-protocol-forms.md, "Stage 4", the DNS form): EntryForm with
// kind 'dns_group', its server cards and Fake IP.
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

const socks = (name: string): Entry => ({
  client_group: name,
  client_proxies: [{ name: `${name}-1`, address: '203.0.113.7:1080', protocol: { type: 'socks' } }],
})
const EXITS = new Map<string, Entry>([
  ['nl', socks('nl')],
  ['de', socks('de')],
])

function mountGroup(entry: Entry, extra: Partial<{ dnsGroups: Map<string, Entry>; tuns: Map<string, Entry>; clientGroups: Map<string, Entry>; fresh: boolean }> = {}) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      kind: 'dns_group' as const,
      existingNames: [],
      usedPorts: [],
      clientGroups: EXITS,
      ...extra,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}

type Wrapper = ReturnType<typeof mountGroup>
const last = (w: Wrapper) => (w.emitted('update:modelValue') as Entry[][] | undefined)?.at(-1)?.[0]
const problems = (w: Wrapper) => (w.emitted('problems')!.at(-1)![0] as { path: string; messageKey: string }[]).map((p) => [p.path, p.messageKey])
const optionValues = (sel: { findAll(s: string): { attributes(n: string): string | undefined }[] }) => sel.findAll('option').map((o) => o.attributes('value'))
const valueOf = (w: Wrapper, sel: string) => (w.get(sel).element as HTMLInputElement | HTMLSelectElement).value
const servers = (w: Wrapper) => last(w)!.dns_servers as unknown[]

describe('the DNS group form', () => {
  it('static hosts: a card per hostname, written back as shoes reads them (spec 28 B2)', async () => {
    const entry = { dns_group: 'lan', dns_servers: 'system', hosts: { 'nas.lan': '192.168.1.10', 'tv.lan': ['192.168.1.20'] } }
    const w = mountGroup(entry)
    expect(w.findAll('[data-section="hosts"] [data-host]')).toHaveLength(2)
    expect(valueOf(w, '[data-host="1"] [data-host-name]')).toBe('tv.lan')
    // An edit and its undo give back the entry as it came, the one-item list kept.
    const ip = w.get('[data-host="0"] [data-host-ip]')
    await ip.setValue('192.168.1.11')
    expect(last(w)!.hosts).toEqual({ 'nas.lan': '192.168.1.11', 'tv.lan': ['192.168.1.20'] })
    await ip.setValue('192.168.1.10')
    expect(last(w)).toEqual(entry)
    // A second address makes a list.
    await w.get('[data-host="0"] [data-host-ip-add]').trigger('click')
    await w.findAll('[data-host="0"] [data-host-ip]')[1].setValue('fd00::10')
    expect((last(w)!.hosts as Entry)['nas.lan']).toEqual(['192.168.1.10', 'fd00::10'])
    // A new host isn't written until it has a name; the section says so meanwhile.
    await w.get('[data-host-add]').trigger('click')
    expect(Object.keys(last(w)!.hosts as Entry)).toEqual(['nas.lan', 'tv.lan'])
    expect(problems(w)).toContainEqual(['hosts', 'forms.hosts.noName'])
    // The report sits on the unnamed card, with its name field marked.
    expect(w.get('[data-host="2"]').text()).toContain('Name this host, or remove it.')
    expect(w.get('[data-host="2"] [data-host-name]').attributes('aria-invalid')).toBe('true')
    expect(w.get('[data-section="hosts"]').text().match(/Name this host/g)).toHaveLength(1)
    await w.get('[data-host="2"] [data-host-name]').setValue('printer.lan')
    await w.get('[data-host="2"] [data-host-ip]').setValue('0.0.0.0')
    expect((last(w)!.hosts as Entry)['printer.lan']).toBe('0.0.0.0')
    expect(problems(w)).toEqual([['hosts.printer.lan', 'forms.problem.dns.hostsUnspecified']])
    expect(w.get('[data-host="2"]').text()).toContain('0.0.0.0 and :: aren’t addresses a name can resolve to.')
    // Only the address at fault is marked, not the name or the card's other fields.
    expect(w.get('[data-host="2"] [data-host-ip]').attributes('aria-invalid')).toBe('true')
    expect(w.get('[data-host="2"] [data-host-name]').attributes('aria-invalid')).toBe('false')
    expect(w.findAll('[data-host="0"] [data-host-ip]').map((x) => x.attributes('aria-invalid'))).toEqual(['false', 'false'])
    // Removing every host drops the key.
    for (let i = 0; i < 3; i++) await w.get('[data-host="0"] [data-host-remove]').trigger('click')
    expect('hosts' in last(w)!).toBe(false)
  })

  it('hosts the cards can\'t show stay YAML, unchanged', () => {
    const w = mountGroup({ dns_group: 'lan', dns_servers: 'system', hosts: { 'nas.lan': 42 } })
    expect(w.find('[data-section="hosts"]').exists()).toBe(false)
  })

  it('a URL server stays a string until an option changes', async () => {
    const entry = { dns_group: 'cf', dns_servers: ['https://1.1.1.1/dns-query', 'tls://9.9.9.9'] }
    const w = mountGroup(entry)
    expect(w.findAll('[data-dns-server]')).toHaveLength(2)
    expect(valueOf(w, '[data-dns-server="0"] [data-dns-protocol]')).toBe('https')
    expect(valueOf(w, '[data-dns-server="0"] [data-dns-host]')).toBe('1.1.1.1')
    expect(valueOf(w, '[data-dns-server="0"] [data-dns-path]')).toBe('/dns-query')
    // TLS has no path, and its port is left to the default (853).
    expect(w.find('[data-dns-server="1"] [data-dns-path]').exists()).toBe(false)
    expect(w.get('[data-dns-server="1"] [data-dns-port]').attributes('placeholder')).toBe('853')
    expect(problems(w)).toEqual([])

    const host = w.get('[data-dns-server="0"] [data-dns-host]')
    await host.setValue('1.0.0.1')
    expect(servers(w)).toEqual(['https://1.0.0.1/dns-query', 'tls://9.9.9.9'])
    await host.setValue('1.1.1.1')
    expect(last(w)).toEqual(entry)

    // An option turns the string into a server object; taking it out turns it back.
    await w.get(`${field('dns_servers.0.timeout_secs')} input`).setValue('2')
    expect(servers(w)[0]).toEqual({ url: 'https://1.1.1.1/dns-query', timeout_secs: 2 })
    await w.get(`${field('dns_servers.0.timeout_secs')} input`).setValue('')
    expect(last(w)).toEqual(entry)

    // The server name is for TLS protocols only.
    expect(w.find(field('dns_servers.0.server_name')).exists()).toBe(true)
    await w.get('[data-dns-server="1"] [data-dns-protocol]').setValue('udp')
    expect(servers(w)[1]).toBe('udp://9.9.9.9')
    expect(w.find(field('dns_servers.1.server_name')).exists()).toBe(false)

    // A new server starts as DNS over HTTPS with the usual path, its host to fill in.
    await w.get('[data-dns-server-add]').trigger('click')
    expect(servers(w)).toHaveLength(3)
    expect(valueOf(w, '[data-dns-server="2"] [data-dns-protocol]')).toBe('https')
    expect(valueOf(w, '[data-dns-server="2"] [data-dns-path]')).toBe('/dns-query')
    expect(problems(w)).toContainEqual(['dns_servers.2', 'forms.problem.required'])
    await w.get('[data-dns-server="2"] [data-dns-host]').setValue('8.8.8.8')
    expect(servers(w)[2]).toBe('https://8.8.8.8/dns-query')
  })

  it('udp offers Direct only and flags an adopted non-direct chain', async () => {
    const adopted = { url: 'udp://8.8.8.8', client_chain: 'nl' }
    const w = mountGroup({ dns_group: 'd', dns_servers: [adopted, 'udp://1.1.1.1'] })
    // The adopted chain is shown as it is, and flagged.
    expect(valueOf(w, '[data-dns-server="0"] [data-dns-route]')).toBe('exit')
    expect(optionValues(w.get('[data-dns-server="0"] [data-dns-route]'))).toEqual(['direct', 'exit'])
    expect(problems(w)).toEqual([['dns_servers.0.client_chain', 'forms.problem.dns.directOnly']])
    expect(w.get('[data-dns-server="0"]').text()).toContain('goes direct only')
    // A plain UDP server offers Direct alone.
    expect(optionValues(w.get('[data-dns-server="1"] [data-dns-route]'))).toEqual(['direct'])
    // Editing something else never rewrites the chain.
    await w.get('[data-dns-server="0"] [data-dns-host]').setValue('8.8.4.4')
    expect(servers(w)[0]).toEqual({ url: 'udp://8.8.4.4', client_chain: 'nl' })

    // TCP takes any route; switching back to UDP keeps the chain in memory, and TCP brings it back.
    await w.get('[data-dns-server="1"] [data-dns-protocol]').setValue('tcp')
    expect(optionValues(w.get('[data-dns-server="1"] [data-dns-route]'))).toEqual(['direct', 'exit', 'chain', 'one'])
    await w.get('[data-dns-server="1"] [data-dns-route]').setValue('exit')
    expect(servers(w)[1]).toEqual({ url: 'tcp://1.1.1.1', client_chain: 'nl' })
    await w.get('[data-dns-server="1"] [data-dns-route-exit]').setValue('de')
    await w.get('[data-dns-server="1"] [data-dns-protocol]').setValue('udp')
    expect(servers(w)[1]).toBe('udp://1.1.1.1')
    await w.get('[data-dns-server="1"] [data-dns-protocol]').setValue('tcp')
    expect(servers(w)[1]).toEqual({ url: 'tcp://1.1.1.1', client_chain: 'de' })

    // H3 is direct only too; Direct on the adopted server takes its chain out.
    await w.get('[data-dns-server="1"] [data-dns-protocol]').setValue('h3')
    expect(optionValues(w.get('[data-dns-server="1"] [data-dns-route]'))).toEqual(['direct'])
    await w.get('[data-dns-server="0"] [data-dns-route]').setValue('direct')
    expect(servers(w)[0]).toEqual({ url: 'udp://8.8.4.4' })
    expect(problems(w)).toEqual([])
  })

  it('system hides the route and allows native_cache_secs', async () => {
    const w = mountGroup({ dns_group: 's', dns_servers: [{ url: 'system', native_cache_secs: 30 }, 'tcp://1.1.1.1'] })
    expect(valueOf(w, '[data-dns-server="0"] [data-dns-protocol]')).toBe('system')
    expect(w.find('[data-dns-server="0"] [data-dns-route]').exists()).toBe(false)
    expect(w.find('[data-dns-server="0"] [data-dns-host]').exists()).toBe(false)
    expect(w.find('[data-dns-server="0"] [data-dns-bootstrap]').exists()).toBe(false)
    expect(w.find(field('dns_servers.0.native_cache_secs')).exists()).toBe(true)
    expect(w.find(field('dns_servers.1.native_cache_secs')).exists()).toBe(false)
    expect(problems(w)).toEqual([])
    // Another protocol drops the cache (kept in memory) and asks for a host.
    await w.get('[data-dns-server="0"] [data-dns-protocol]').setValue('udp')
    expect(servers(w)[0]).toEqual({ url: 'udp://' })
    expect(w.find(field('dns_servers.0.native_cache_secs')).exists()).toBe(false)
    expect(problems(w)).toContainEqual(['dns_servers.0.url', 'forms.problem.required'])
    await w.get('[data-dns-server="0"] [data-dns-protocol]').setValue('system')
    expect(servers(w)[0]).toEqual({ url: 'system', native_cache_secs: 30 })
    // An adopted system server with a route shows it, flagged, with Direct to take it out.
    const w2 = mountGroup({ dns_group: 's2', dns_servers: [{ url: 'system', client_chain: 'nl' }] })
    expect(problems(w2)).toEqual([['dns_servers.0.client_chain', 'forms.problem.dns.systemChain']])
    expect(optionValues(w2.get('[data-dns-server="0"] [data-dns-route]'))).toEqual(['direct', 'exit'])
    await w2.get('[data-dns-server="0"] [data-dns-route]').setValue('direct')
    expect(last(w2)!.dns_servers).toEqual([{ url: 'system' }])
    expect(w2.find('[data-dns-server="0"] [data-dns-route]').exists()).toBe(false)
  })

  it('composition lists other groups and flags a cycle', async () => {
    const dnsGroups = new Map<string, Entry>([
      ['a', { dns_group: 'a', dns_servers: ['me'] }],
      ['b', { dns_group: 'b', dns_servers: 'udp://1.1.1.1' }],
      ['me', { dns_group: 'me', dns_servers: 'system' }],
    ])
    const w = mountGroup({ dns_group: 'me', dns_servers: ['a', 'https://1.1.1.1/dns-query'] }, { dnsGroups })
    expect(valueOf(w, '[data-dns-server="0"] [data-dns-server-kind]')).toBe('group')
    expect(optionValues(w.get('[data-dns-server="0"] [data-dns-group-ref]'))).toEqual(['a', 'b'])
    expect(problems(w)).toEqual([['dns_servers.0', 'forms.problem.dns.cycle']])
    expect(w.get('[data-dns-server="0"]').text()).toContain('leads back to this group')
    await w.get('[data-dns-server="0"] [data-dns-group-ref]').setValue('b')
    expect(servers(w)).toEqual(['b', 'https://1.1.1.1/dns-query'])
    expect(problems(w)).toEqual([])
    // A server card switched to a group and back keeps its server.
    await w.get('[data-dns-server="1"] [data-dns-server-kind]').setValue('group')
    expect(servers(w)).toEqual(['b', 'a'])
    await w.get('[data-dns-server="1"] [data-dns-server-kind]').setValue('server')
    expect(servers(w)).toEqual(['b', 'https://1.1.1.1/dns-query'])
    // Cards reorder.
    await w.get('[data-dns-server="1"] [data-dns-server-up]').trigger('click')
    expect(servers(w)).toEqual(['https://1.1.1.1/dns-query', 'b'])
    await w.get('[data-dns-group-add]').trigger('click')
    expect(servers(w)).toEqual(['https://1.1.1.1/dns-query', 'b', 'a'])
  })

  it('fake IP custom flags a range with host bits and a TUN address inside it', async () => {
    const tuns = new Map<string, Entry>([['yaml:0', { name: 'tun0', device_name: 'tun0', address: '198.18.0.10', netmask: '255.255.0.0' }]])
    const w = mountGroup({ dns_group: 'f', dns_servers: ['https://1.1.1.1/dns-query'] }, { tuns })
    const mode = () => w.get('[data-fake-ip]')
    expect((mode().element as HTMLSelectElement).value).toBe('off')
    await mode().setValue('on')
    expect(last(w)!.fake_ip).toBe(true)
    expect(problems(w)).toEqual([['fake_ip', 'forms.problem.dns.tunOverlap']])
    await mode().setValue('custom')
    expect(last(w)!.fake_ip).toEqual({ ipv4_range: '198.18.0.0/15' })
    expect(w.get('[data-section="fake_ip"]').text()).toContain('TUN tun0 uses 198.18.0.10')
    await w.get(`${field('fake_ip.ipv4_range')} input`).setValue('198.18.0.1/15')
    expect(problems(w)).toEqual([['fake_ip.ipv4_range', 'forms.problem.dns.fakeIpRange']])
    expect(w.get(field('fake_ip.ipv4_range')).text()).toContain('no host bits')
    // The custom values wait in memory while On or Off is picked.
    await mode().setValue('on')
    expect(last(w)!.fake_ip).toBe(true)
    await mode().setValue('off')
    expect(Object.hasOwn(last(w)!, 'fake_ip')).toBe(false)
    await mode().setValue('custom')
    expect(last(w)!.fake_ip).toEqual({ ipv4_range: '198.18.0.1/15' })
    // An adopted fake_ip: false reads as Off and is written back as it came.
    const off = mountGroup({ dns_group: 'g', fake_ip: false, dns_servers: 'udp://1.1.1.1' })
    expect((off.get('[data-fake-ip]').element as HTMLSelectElement).value).toBe('off')
    await off.get('[data-fake-ip]').setValue('on')
    await off.get('[data-fake-ip]').setValue('off')
    expect(last(off)).toEqual({ dns_group: 'g', fake_ip: false, dns_servers: 'udp://1.1.1.1' })
  })

  it('a hostname server warns without a bootstrap and takes an IP URL or a group', async () => {
    const dnsGroups = new Map<string, Entry>([['boot', { dns_group: 'boot', dns_servers: 'udp://9.9.9.9' }]])
    const w = mountGroup({ dns_group: 'h', dns_servers: 'https://dns.google/dns-query' }, { dnsGroups })
    expect(problems(w)).toEqual([])
    expect(w.get('[data-dns-server="0"] [data-warning]').text()).toContain('Consider a bootstrap')
    const mode = () => w.get('[data-dns-server="0"] [data-dns-bootstrap]')
    expect((mode().element as HTMLSelectElement).value).toBe('none')
    await mode().setValue('group')
    expect(last(w)!.dns_servers).toEqual({ url: 'https://dns.google/dns-query', bootstrap_url: 'boot' })
    expect(w.find('[data-dns-server="0"] [data-warning]').exists()).toBe(false)
    await mode().setValue('url')
    await w.get('[data-dns-server="0"] [data-dns-bootstrap-url]').setValue('udp://dns.example')
    expect(problems(w)).toEqual([['dns_servers.bootstrap_url', 'forms.problem.dns.bootstrap']])
    await w.get('[data-dns-server="0"] [data-dns-bootstrap-url]').setValue('udp://8.8.8.8')
    expect(last(w)!.dns_servers).toEqual({ url: 'https://dns.google/dns-query', bootstrap_url: 'udp://8.8.8.8' })
    await mode().setValue('none')
    expect(last(w)!.dns_servers).toBe('https://dns.google/dns-query')
  })

  it('a route through an inline client opens as YAML and a URL the fields can’t hold stays as typed', async () => {
    const client = { address: '203.0.113.9:1080', protocol: { type: 'socks' } }
    const w = mountGroup({ dns_group: 'y', dns_servers: [{ url: 'tcp://1.1.1.1', client_chain: [client] }, 'https://1.1.1.1/dns-query?ct=x'] })
    expect(valueOf(w, '[data-dns-server="0"] [data-dns-route]')).toBe('yaml')
    expect(w.find('[data-dns-server="0"] [data-route-yaml]').exists()).toBe(true)
    expect(w.find('[data-dns-server="1"] [data-dns-protocol]').exists()).toBe(false)
    const raw = w.get('[data-dns-server="1"] [data-dns-url]')
    expect((raw.element as HTMLInputElement).value).toBe('https://1.1.1.1/dns-query?ct=x')
    await raw.setValue('https://1.1.1.1/dns-query?ct=y')
    expect(servers(w)[1]).toBe('https://1.1.1.1/dns-query?ct=y')
  })

  describe('the route, as shoes 0.3.7 reads it (spec 28, Panel → DNS)', () => {
    const tcp = (client_chain?: unknown, key = 'client_chain') => ({ dns_group: 'r', dns_servers: [{ url: 'tcp://1.1.1.1', ...(client_chain === undefined ? {} : { [key]: client_chain }) }] })
    const route = (w: Wrapper) => valueOf(w, '[data-dns-server="0"] [data-dns-route]')
    const help = (w: Wrapper) => w.get('[data-dns-server="0"] [data-dns-route]').attributes('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
    const DIRECT_EXIT = new Map<string, Entry>([...EXITS, ['dx', { client_group: 'dx', client_chains: [{ chain: [{ protocol: { type: 'direct' } }] }] }]])

    it('reads each shape as its mode, and anything else as YAML', () => {
      expect(route(mountGroup(tcp()))).toBe('direct')
      expect(route(mountGroup(tcp('nl')))).toBe('exit')
      expect(route(mountGroup(tcp(['nl', 'de'])))).toBe('chain')
      expect(route(mountGroup(tcp([{ chain: ['nl'] }, { chain: ['de'] }])))).toBe('one')
      expect(route(mountGroup(tcp([{ chain: 'nl' }])))).toBe('one')
      expect(route(mountGroup(tcp([{ chain: ['nl'] }, { chain: ['de'] }], 'client_chains')))).toBe('one')
      // A multi-hop or pooled alternative, a mix, a lone wrapper: as written, in YAML.
      expect(route(mountGroup(tcp([{ chain: ['nl', 'de'] }, { chain: ['de'] }])))).toBe('yaml')
      expect(route(mountGroup(tcp([{ chain: [{ pool: ['nl', 'de'] }] }])))).toBe('yaml')
      expect(route(mountGroup(tcp(['nl', { chain: ['de'] }])))).toBe('yaml')
      expect(route(mountGroup(tcp({ chain: ['nl'] })))).toBe('yaml')
    })

    it('Through a chain of exits writes one chain [a, b] and refuses direct past hop 0', async () => {
      const w = mountGroup(tcp(), { clientGroups: DIRECT_EXIT })
      expect(help(w)).toContain('Queries go from shoes straight to the server.')
      await w.get('[data-dns-server="0"] [data-dns-route]').setValue('chain')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: ['nl'] })
      expect(help(w)).toContain('through each exit in turn')
      await w.get('[data-dns-server="0"] [data-chain-add-hop]').trigger('click')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: ['nl', 'de'] })
      expect(problems(w)).toEqual([])
      await w.findAll('[data-dns-server="0"] [data-hop-group]')[1].setValue('dx')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: ['nl', 'dx'] })
      expect(problems(w)).toEqual([['dns_servers.0.client_chain.1', 'forms.problem.exit.directHop0']])
      expect(w.get('[data-dns-server="0"] [data-hop="1"]').text()).toContain('Direct works only as the first hop of a chain.')
      // At hop 0 it's fine.
      await w.findAll('[data-dns-server="0"] [data-hop-down]')[0].trigger('click')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: ['dx', 'nl'] })
      expect(problems(w)).toEqual([])
    })

    it('One of these exits writes and reads {chain} alternatives, and carries the pick across', async () => {
      const w = mountGroup(tcp('de'))
      expect(help(w)).toContain('Queries go through this exit.')
      await w.get('[data-dns-server="0"] [data-dns-route]').setValue('one')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: [{ chain: ['de'] }] })
      expect(help(w)).toContain('round robin')
      await w.get('[data-dns-server="0"] [data-alternative-add]').trigger('click')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: [{ chain: ['de'] }, { chain: ['nl'] }] })
      expect(w.findAll('[data-dns-server="0"] [data-alternative-exit]').map((s) => (s.element as HTMLSelectElement).value)).toEqual(['de', 'nl'])
      await w.findAll('[data-dns-server="0"] [data-alternative-exit]')[0].setValue('nl')
      await w.findAll('[data-dns-server="0"] [data-alternative-exit]')[1].setValue('de')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: [{ chain: ['nl'] }, { chain: ['de'] }] })
      await w.findAll('[data-dns-server="0"] [data-alternative-remove]')[1].trigger('click')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: [{ chain: ['nl'] }] })
      // The last one stays: an empty list would be Direct.
      expect(w.get('[data-dns-server="0"] [data-alternative-remove]').attributes('disabled')).toBeDefined()
      // To a chain and back: the first exit starts the chain, and the alternatives come back.
      await w.get('[data-dns-server="0"] [data-dns-route]').setValue('chain')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: ['nl'] })
      await w.get('[data-dns-server="0"] [data-dns-route]').setValue('one')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: [{ chain: ['nl'] }] })
      expect(problems(w)).toEqual([])
    })

    it('reads the client_chains alias, and a change writes client_chain in its place', async () => {
      const entry = { dns_group: 'r', dns_servers: [{ url: 'tcp://1.1.1.1', client_chains: [{ chain: ['nl'] }], timeout_secs: 2 }] }
      const w = mountGroup(entry)
      expect(w.findAll('[data-dns-server="0"] [data-alternative-exit]').map((s) => (s.element as HTMLSelectElement).value)).toEqual(['nl'])
      // The alias is the route's key, so it never lands in Other fields.
      expect(w.findAll('[data-dns-server="0"] [data-other]').map((o) => o.text()).join()).not.toContain('client_chains')
      await w.get('[data-dns-server="0"] [data-alternative-add]').trigger('click')
      expect(servers(w)[0]).toEqual({ url: 'tcp://1.1.1.1', client_chain: [{ chain: ['nl'] }, { chain: ['de'] }], timeout_secs: 2 })
      expect(Object.keys(servers(w)[0] as Entry)).toEqual(['url', 'client_chain', 'timeout_secs'])
    })

    it('UDP offers Direct only, and flags adopted alternatives', async () => {
      const w = mountGroup({ dns_group: 'u', dns_servers: [{ url: 'udp://9.9.9.9', client_chain: [{ chain: ['nl'] }, { chain: ['de'] }] }] })
      expect(route(w)).toBe('one')
      expect(optionValues(w.get('[data-dns-server="0"] [data-dns-route]'))).toEqual(['direct', 'one'])
      expect(problems(w)).toEqual([['dns_servers.0.client_chain', 'forms.problem.dns.directOnly']])
      await w.get('[data-dns-server="0"] [data-dns-route]').setValue('direct')
      expect(servers(w)[0]).toEqual({ url: 'udp://9.9.9.9' })
      expect(optionValues(w.get('[data-dns-server="0"] [data-dns-route]'))).toEqual(['direct'])
    })
  })

  it('a new group needs a server', () => {
    const w = mountGroup({ dns_group: '', dns_servers: [] }, { fresh: true })
    expect(problems(w)).toContainEqual(['dns_servers', 'forms.problem.dns.serversEmpty'])
    expect(w.find('[data-dns-server]').exists()).toBe(false)
    // No other group yet: nothing to compose.
    expect(w.get('[data-dns-group-add]').attributes('disabled')).toBeDefined()
  })
})

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { setLocale } from '../../../i18n'
import type { GroupProxy, Proxy } from '../../../types/api'
import type { EntryRow } from '../../../types/hub'
import ExitRow, { type ExitItem, type ExitsLive } from '../ExitRow.vue'
import type { ExitMember } from '../exit-rows'

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))

const RouterLink = { props: ['to'], template: '<a class="link-stub" :data-to="JSON.stringify(to)"><slot /></a>' }
const leaf = (name: string, over: Partial<Proxy> = {}): Proxy => ({ name, type: 'VLESS', udp: true, alive: true, history: [], ...over }) as Proxy
const group = (over: Partial<GroupProxy>): GroupProxy => ({ name: 'g', type: 'Selector', all: ['a', 'b'], now: 'a', udp: true, alive: true, history: [], ...over })
const member = (control: string, over: Partial<ExitMember> = {}): ExitMember => ({ key: control, control, name: control, what: 'VLESS', address: '203.0.113.7:443', hops: [], exit: null, ...over })
const panelRow = { source: 'panel', id: 1, enabled: true, kind: 'client_group', entry: { client_group: 'g' } } as unknown as EntryRow

const item = (over: Partial<ExitItem> = {}): ExitItem => ({
  key: 'panel:1',
  anchor: 'proxy-g',
  anchors: new Map(),
  label: 'g',
  named: true,
  row: panelRow,
  live: null,
  typeLabel: 'Selector',
  server: null,
  members: [member('a'), member('b')],
  names: ['g'],
  load: undefined,
  connections: { name: 'connections', query: { group: 'g' } },
  usedBy: [],
  unused: false,
  canUp: false,
  canDown: false,
  ...over,
})
const live = (over: Partial<ExitsLive> = {}): ExitsLive => ({
  proxies: null,
  memberLoads: new Map(),
  testing: new Set(),
  results: new Map(),
  errors: new Map(),
  switching: new Set(),
  exits: new Map(),
  kept: null,
  cacheLink: null,
  ...over,
})
const running = (g: GroupProxy, ...leaves: Proxy[]) => Object.fromEntries([g, ...(leaves.length ? leaves : [leaf('a'), leaf('b')])].map((p) => [p.name, p]))
const mountRow = (i: ExitItem, l: ExitsLive = live()) => mount(ExitRow, { props: { item: i, live: l, selected: false, arrived: false, adoptable: true, busy: false }, global: { stubs: { RouterLink } } })

describe('ExitRow', () => {
  it('lists the users with each comma against its name, read out as well', () => {
    const w = mountRow(
      item({
        usedBy: [
          { key: 'a', text: 'group auto', to: null },
          { key: 'b', text: 'listener edge', to: { name: 'listeners' } },
          { key: 'c', text: 'group yaml', to: { name: 'config' } },
        ],
      }),
    )
    const used = w.get('[data-test="exit-used-by"]')
    // One flex item per user, so the row's gap never opens before a comma.
    expect(used.findAll('[data-test="exit-use"]').map((u) => u.text())).toEqual(['group auto,', 'listener edge,', 'group yaml'])
    expect(used.find('[aria-hidden="true"]').exists()).toBe(false)
    expect(used.findAll('.link-stub').map((a) => a.text())).toEqual(['listener edge', 'group yaml'])
  })

  it('makes a selector’s members its switch', async () => {
    const g = group({})
    const w = mountRow(item({ live: g }), live({ proxies: running(g) }))
    const picks = w.findAll('button[data-test="member-pick"]')
    expect(picks.map((b) => b.attributes('aria-pressed'))).toEqual(['true', 'false'])
    expect(picks[1].attributes('aria-label')).toBe('Use b')
    await picks[1].trigger('click')
    expect(w.emitted('select')).toEqual([['b']])
    await picks[0].trigger('click') // the current one: nothing to do
    expect(w.emitted('select')).toHaveLength(1)
    await w.setProps({ live: live({ proxies: running(g), switching: new Set(['g']) }) })
    expect(picks[1].attributes('disabled')).toBeDefined()
  })

  it('says whether a selector’s choice survives a restart, and where to change that', () => {
    const g = group({})
    const note = (l: Partial<ExitsLive>) => mountRow(item({ live: g }), live({ proxies: running(g), ...l })).get('[data-test="exit-selector-note"]')
    expect(note({ kept: true }).text()).toBe('A switch affects new connections only. Kept after a restart.')
    const forgotten = note({ kept: false, cacheLink: { name: 'global' } })
    expect(forgotten.text()).toContain('Forgotten when shoes restarts.')
    expect(forgotten.get('[data-test="cache-link"]').attributes('data-to')).toBe('{"name":"global"}')
    // Direct mode can't read the config, so it says what decides.
    expect(note({ kept: null }).text()).toContain('only when shoes has a cache_file_path')
  })

  it('shows a URL test’s health, its address and its choice for UDP, in words', async () => {
    const g = group({ type: 'URLTest', udpNow: 'b', testUrl: 'https://t', health: 'dead' })
    const i = item({ live: g, typeLabel: 'URL test' })
    const w = mountRow(i, live({ proxies: running(g) }))
    expect(w.findAll('button[data-test="member-pick"]')).toHaveLength(0)
    expect(w.get('[data-test="exit-health"]').text()).toBe('Dead')
    expect(w.get('[data-test="exit-urltest-note"]').text()).toContain('testing https://t')
    const [a, b] = w.findAll('[data-test="exit-member"]')
    expect(a.text()).toContain('active')
    expect(b.get('[data-test="member-pick"]').text()).toContain('UDP')
    await setLocale('ru')
    expect(w.get('[data-test="exit-health"]').text()).toBe('Недоступен')
    expect(a.text()).toContain('активен')
  })

  it('shows one server as one line, with the newest latency of its two names', () => {
    const g = group({ type: 'LoadBalance', all: ['g-1'], now: undefined })
    const s = member('g-1')
    const proxies = running(g, leaf('g-1', { history: [{ time: '2026-12-16T10:00:00Z', delay: 62 }] }))
    const w = mountRow(item({ live: g, typeLabel: null, server: s, members: [s], names: ['g-1', 'g'], load: { count: 2, rate: 2048 } }), live({ proxies }))
    expect(w.find('[data-test="exit-member"]').exists()).toBe(false)
    expect(w.get('[data-test="exit-what"]').text()).toBe('VLESS · 203.0.113.7:443')
    expect(w.get('[data-test="exit-now"]').text()).toContain('62 ms')
    expect(w.get('[data-test="exit-load"]').text()).toBe('2.0 KiB/s · 2 open')
    expect(w.get('[data-test="exit-load"]').attributes('data-to')).toContain('"group":"g"')
  })

  it('names the server where it isn’t the exit’s own name, as Connections does', () => {
    const s = member('hk-reality')
    const what = (m: ExitMember) => mountRow(item({ typeLabel: null, server: m, members: [m] })).get('[data-test="exit-what"]').text()
    expect(what(s)).toBe('hk-reality · VLESS · 203.0.113.7:443')
    expect(what(member('g-1'))).toBe('VLESS · 203.0.113.7:443')
  })

  it('says what a member is: a chain by its hops, an unnamed server by its protocol, an exit as a link to its row', () => {
    const g = group({ all: ['chain-5-1', 'client-5-2', 'nl', 'DIRECT'], now: 'nl' })
    const members = [
      member('chain-5-1', { name: null, what: '', address: '', hops: ['nl', 'de'] }),
      member('client-5-2', { name: null }),
      member('nl', { what: '', address: '', exit: 'nl' }),
      member('DIRECT', { what: '', address: '' }),
    ]
    const proxies = running(g, ...g.all.map((n) => leaf(n)))
    const w = mountRow(item({ live: g, members }), live({ proxies, exits: new Map([['nl', { about: 'SOCKS5 · a:1', names: ['nl-1', 'nl'] }]]) }))
    const rows = w.findAll('[data-test="exit-member"]')
    expect(rows.map((r) => r.get('.name').text())).toEqual(['nl → de', 'VLESS', 'nl', 'This server'])
    expect(rows[1].get('[data-test="member-detail"]').text()).toBe('203.0.113.7:443')
    // Two VLESS servers differ by address, and so must their buttons.
    expect(rows[1].get('button[data-test="member-pick"]').attributes('aria-label')).toBe('Use VLESS, 203.0.113.7:443')
    const link = rows[2].get('[data-test="member-exit"]')
    expect(link.text()).toBe('SOCKS5 · a:1')
    expect(link.attributes('data-to')).toBe('{"hash":"#proxy-nl"}')
    expect(link.attributes('aria-label')).toBe('nl, an exit of its own: show it')
  })

  it('tests an exit and a member apart', async () => {
    const g = group({})
    const w = mountRow(item({ live: g }), live({ proxies: running(g), testing: new Set(['b']) }))
    await w.get('[data-test="exit-test"]').trigger('click')
    expect(w.emitted('test')).toHaveLength(1)
    const tests = w.findAll('[data-test="member-test"]')
    await tests[0].trigger('click')
    expect(w.emitted('testMember')).toEqual([['a']])
    expect(tests[1].attributes('disabled')).toBeDefined()
    expect(w.findAll('[data-test="exit-member"]')[1].text()).toContain('testing…')
  })

  it('offers nothing that needs shoes while it doesn’t run the exit', () => {
    const w = mountRow(item({ row: { ...panelRow, enabled: false } }))
    expect(w.find('[data-test="exit-now"]').exists()).toBe(false)
    expect(w.find('[data-test="exit-test"]').exists()).toBe(false)
    expect(w.find('[data-test="member-test"]').exists()).toBe(false)
    expect(w.find('button[data-test="member-pick"]').exists()).toBe(false)
    expect(w.find('[data-test="action-edit"]').exists()).toBe(true)
    expect(w.get('[data-test="exit-disabled"]').text()).toBe('Disabled')
  })

  it('says the source only where it isn’t the panel', () => {
    expect(mountRow(item()).find('[data-test="exit-source"]').exists()).toBe(false)
    const custom = mountRow(item({ row: { ...panelRow, source: 'custom' } }))
    expect(custom.get('[data-test="exit-source"]').text()).toBe('YAML editor')
    expect(custom.find('[data-test="action-adopt"]').exists()).toBe(true)
  })
})

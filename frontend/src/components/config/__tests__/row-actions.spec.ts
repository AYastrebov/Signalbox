// The entries pages' row actions (specs/27-protocol-forms.md, "Pages"): a row keeps its primary
// action in sight (Edit on a panel row, Adopt on a YAML editor row, nothing on a main.yaml row)
// and puts the rest behind one More menu, the same on every page and at every width.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Component } from 'vue'
import ListenerRow, { type ListenerItem } from '../../listeners/ListenerRow.vue'
import ExitRow, { type ExitItem, type ExitsLive } from '../../exits/ExitRow.vue'
import RoutingRow, { type RoutingItem } from '../../routing/RoutingRow.vue'
import CertificateRow, { type CertificateItem } from '../../certificates/CertificateRow.vue'
import GlobalRow, { type GlobalItem } from '../../global/GlobalRow.vue'
import type { EntryRow } from '../../../types/hub'

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))

const RouterLink = { props: ['to'], template: '<a class="link-stub"><slot /></a>' }

type Source = EntryRow['source']
const rowOf = (source: Source, kind: string, entry: Record<string, unknown>, enabled = true): EntryRow =>
  ({ source, kind, entry, enabled, index: 0, ...(source === 'panel' ? { id: 1 } : {}) }) as EntryRow

function mountRow(component: Component, item: unknown, extra: Record<string, unknown> = {}) {
  return mount(component, {
    props: { item, selected: false, adoptable: true, busy: false, ...extra },
    attachTo: document.body,
    global: { stubs: { RouterLink } },
  }) as VueWrapper
}

/** The buttons in the row itself (the menu's items are not in the page until it opens). */
const inline = (w: VueWrapper) =>
  w
    .findAll('button.ui-btn')
    .filter((b) => !b.element.closest('[role="menu"]') && !b.element.closest('[data-test="row-draft"]'))
    .map((b) => b.text())

async function menuItems(w: VueWrapper) {
  await w.get('[data-test="row-menu"]').trigger('click')
  return w.findAll('[role="menuitem"]').map((i) => (i.attributes('aria-disabled') === 'true' ? `(${i.text()})` : i.text()))
}

const listener = (source: Source, enabled = true, at: Partial<ListenerItem> = {}): ListenerItem => ({
  key: `${source}:0`,
  row: rowOf(source, 'server', { name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' } }, enabled),
  label: 'edge',
  named: true,
  layers: 'SOCKS5',
  address: '0.0.0.0:1080',
  connections: 0,
  canUp: false,
  canDown: true,
  ...at,
})

const exit = (source: Source): ExitItem => ({
  key: `${source}:0`,
  anchor: 'proxy-nl',
  anchors: new Map(),
  row: rowOf(source, 'client_group', { client_group: 'nl', client_proxies: ['direct'] }),
  live: null,
  label: 'nl',
  named: true,
  typeLabel: 'Round robin',
  server: null,
  members: [],
  names: [],
  load: undefined,
  connections: null,
  usedBy: [],
  unused: false,
  canUp: true,
  canDown: false,
})
/** A page with no controller to ask. */
const live: ExitsLive = { proxies: null, memberLoads: new Map(), testing: new Set(), results: new Map(), errors: new Map(), switching: new Set(), exits: new Map(), kept: null, cacheLink: null }

const routing = (source: Source, reload: boolean, enabled = true): RoutingItem => ({
  key: `${source}:0`,
  row: rowOf(source, 'rule_group', { rule_group: 'ads', rules: [] }, enabled),
  label: 'ads',
  named: true,
  kindLabel: reload ? 'Rule-set files' : 'Rules',
  summary: '',
  usedBy: [],
  reload,
})

const certificate = (source: Source, reload: boolean): CertificateItem => ({
  key: `${source}:0`,
  row: rowOf(source, reload ? 'pem' : 'certificate_source', reload ? { pem: 'ca', path: 'ca.pem' } : { certificate_source: 'edge' }),
  label: reload ? 'ca' : 'edge',
  named: true,
  kindLabel: reload ? 'PEM' : 'ACME',
  summary: '',
  usedBy: [],
  reload,
  logs: null,
})

const global = (source: Source, editable: boolean): GlobalItem => ({
  key: `${source}:0`,
  row: rowOf(source, editable ? 'global_settings' : 'cache_file', editable ? { global_settings: {} } : { cache_file_path: '/x' }),
  label: editable ? 'Global limits' : 'Selection cache',
  named: true,
  summary: '',
  lines: [],
  editable,
})

describe('the entries pages’ rows', () => {
  it('Listeners: Edit in sight, the rest in the menu; Move up unavailable on the first row', async () => {
    const w = mountRow(ListenerRow, listener('panel'))
    expect(inline(w)).toEqual(['Edit', 'More'])
    expect(w.get('[data-test="row-menu"]').attributes('aria-label')).toBe('More actions for edge')
    expect(await menuItems(w)).toEqual(['Disable', '(Move up)', 'Move down', 'Edit as YAML', 'Delete'])
    expect(w.get('[data-test="action-delete"]').classes()).toContain('action-menu-item--danger')
  })

  it('Listeners: a disabled row offers Enable, and Edit as YAML says why it is unavailable', async () => {
    const w = mountRow(ListenerRow, listener('panel', false))
    expect(w.find('[data-test="listener-disabled"]').exists()).toBe(true)
    expect(await menuItems(w)).toEqual(['Enable', '(Move up)', 'Move down', '(Edit as YAML)', 'Delete'])
    const toYaml = w.get('[data-test="action-to-yaml"]')
    expect(w.get(`#${toYaml.attributes('aria-describedby')}`).text()).toContain('Enable it first')
  })

  it('Listeners: a YAML editor row offers Adopt and no menu; a main.yaml row nothing', () => {
    const custom = mountRow(ListenerRow, listener('custom'))
    expect(inline(custom)).toEqual(['Adopt'])
    expect(custom.find('[data-test="row-menu"]').exists()).toBe(false)
    const main = mountRow(ListenerRow, listener('main'))
    expect(inline(main)).toEqual([])
    expect(main.find('[data-test="row-menu"]').exists()).toBe(false)
    expect(main.text()).toContain('Read-only')
  })

  it('Listeners: the menu is disabled while the page works, as the buttons were', () => {
    const w = mountRow(ListenerRow, listener('panel'), { busy: true })
    expect(w.get('[data-test="row-menu"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-test="action-edit"]').attributes('disabled')).toBeDefined()
  })

  it('Exits: the same, Move down unavailable on the last row', async () => {
    const w = mountRow(ExitRow, exit('panel'), { live, arrived: false })
    expect(inline(w)).toEqual(['Edit', 'More'])
    expect(await menuItems(w)).toEqual(['Disable', 'Move up', '(Move down)', 'Edit as YAML', 'Delete'])
    expect(inline(mountRow(ExitRow, exit('custom'), { live, arrived: false }))).toEqual(['Adopt'])
    expect(inline(mountRow(ExitRow, exit('main'), { live, arrived: false }))).toEqual([])
  })

  it('Routing: no moves; Reload shoes in the menu of a rule-set files row, inline on the other sources', async () => {
    const rules = mountRow(RoutingRow, routing('panel', false))
    expect(inline(rules)).toEqual(['Edit', 'More'])
    expect(await menuItems(rules)).toEqual(['Disable', 'Edit as YAML', 'Delete'])

    const files = mountRow(RoutingRow, routing('panel', true))
    expect(await menuItems(files)).toEqual(['Disable', 'Reload shoes', 'Edit as YAML', 'Delete'])
    // Off, shoes doesn't read its files: no reload.
    const off = mountRow(RoutingRow, routing('panel', true, false))
    expect(await menuItems(off)).toEqual(['Enable', '(Edit as YAML)', 'Delete'])

    const custom = mountRow(RoutingRow, routing('custom', true))
    expect(inline(custom)).toEqual(['Adopt', 'Reload shoes'])
    expect(custom.find('[data-test="row-menu"]').exists()).toBe(false)
    expect(custom.get('[data-test="action-reload"]').attributes('aria-label')).toBe('Reload shoes to read the files of ads again')
    expect(inline(mountRow(RoutingRow, routing('main', true)))).toEqual(['Reload shoes'])
    expect(inline(mountRow(RoutingRow, routing('main', false)))).toEqual([])
  })

  it('Certificates: Reload shoes only for a PEM file', async () => {
    const pem = mountRow(CertificateRow, certificate('panel', true))
    expect(inline(pem)).toEqual(['Edit', 'More'])
    expect(await menuItems(pem)).toEqual(['Disable', 'Reload shoes', 'Edit as YAML', 'Delete'])
    expect(await menuItems(mountRow(CertificateRow, certificate('panel', false)))).toEqual(['Disable', 'Edit as YAML', 'Delete'])
    expect(inline(mountRow(CertificateRow, certificate('custom', true)))).toEqual(['Adopt', 'Reload shoes'])
    expect(inline(mountRow(CertificateRow, certificate('main', true)))).toEqual(['Reload shoes'])
    expect(inline(mountRow(CertificateRow, certificate('main', false)))).toEqual([])
  })

  it('Global: Edit and the menu on the panel’s limits; the cache row is its switch; Adopt on a YAML editor row', async () => {
    const limits = mountRow(GlobalRow, global('panel', true))
    expect(inline(limits)).toEqual(['Edit', 'More'])
    expect(limits.get('[data-test="row-menu"]').attributes('aria-label')).toBe('More actions for Global limits')
    expect(await menuItems(limits)).toEqual(['Disable', 'Edit as YAML', 'Delete'])
    const cache = mountRow(GlobalRow, global('panel', false))
    expect(inline(cache)).toEqual([])
    expect(cache.find('[data-test="row-menu"]').exists()).toBe(false)
    expect(inline(mountRow(GlobalRow, global('custom', true)))).toEqual(['Adopt'])
    expect(inline(mountRow(GlobalRow, global('main', true)))).toEqual([])
  })

  it('emits the chosen action, with focus on the row’s menu button', async () => {
    const w = mountRow(ListenerRow, listener('panel'))
    await w.get('[data-test="row-menu"]').trigger('click')
    await w.get('[data-test="action-delete"]').trigger('click')
    expect(w.emitted('action')).toEqual([['delete']])
    expect(document.activeElement).toBe(w.get('[data-test="row-menu"]').element)
    // Unavailable items emit nothing.
    await w.get('[data-test="row-menu"]').trigger('click')
    await w.get('[data-test="action-up"]').trigger('click')
    expect(w.emitted('action')).toHaveLength(1)
  })
})

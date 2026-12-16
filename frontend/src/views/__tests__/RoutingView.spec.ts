import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Connection, Rule } from '../../types/api'
import type { EntriesView } from '../../types/hub'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

const frame = shallowRef<{ connections: Partial<Connection>[] } | null>(null)
const ctl = vi.hoisted(() => ({ fetchRules: vi.fn(), fetchProxies: vi.fn(), mode: 'hub' }))
vi.mock('../../composables/useApi', () => ({ useApi: () => ctl }))
vi.mock('../../composables/streams', () => ({ useConnections: () => ({ state: frame }) }))
vi.mock('../../lib/app-mode', async (orig) => ({ ...(await orig<typeof import('../../lib/app-mode')>()), getAppMode: () => ctl.mode }))

// CodeMirror's diff can't lay out in jsdom.
vi.mock('../../components/config/DiffView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: { base: String, next: String, label: String }, setup: (p) => () => h('pre', { class: 'diff-stub' }, `${p.base}=>${p.next}`) }) }
})

import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { useSessionStore } from '../../stores/session'
import { forgetHubHealth, noteHubHealth } from '../../lib/hub-health'
// The page loads these when a form opens: here they're in the cache by then.
import '../../components/routing/AddRoutingDialog.vue'
import '../../components/forms/EntryForm.vue'
import ListenersView from '../ListenersView.vue'
import RoutingView from '../RoutingView.vue'
import { chooseRowAction, expectRowDraft, expectSaveFocusReturn, expectStaleSave, rowMenu } from './review-focus'

enableAutoUnmount(afterEach)

type W = VueWrapper
type Obj = Record<string, unknown>
const $ = (w: W, test: string) => w.find(`[data-test="${test}"]`)
const rowsIn = (w: W, section: string) => w.findAll(`[data-test="${section}"] [data-test="routing-row"]`)
const rowNamed = (w: W, name: string) => w.findAll('[data-test="routing-row"]').find((r) => r.find('.routing-name').text() === name)!

/** RouterLink as a plain link that shows where it goes. */
const RouterLink = {
  props: ['to'],
  template: `<a class="link-stub" :data-to="typeof to === 'string' ? to : to.name" :data-link="JSON.stringify(to)"><slot /></a>`,
}

async function hubWrite(path: string, method: string, body: unknown) {
  const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live ?? 0
  return mockHubFetch(path, { method, headers: { 'If-Match': `"${live}"`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

async function setCustom(yaml: string) {
  const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live ?? 0
  await mockHubFetch('/config', { method: 'PUT', headers: { 'If-Match': `"${live}"` }, body: JSON.stringify({ custom_yaml: yaml }) })
}

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}

const FEATURES = ['forms-listeners', 'forms-exits', 'forms-routing', 'forms-adopt']

async function mountView(features = FEATURES) {
  useSessionStore().features = features
  useSessionStore().username = 'admin'
  const w = mount(RoutingView, { attachTo: document.body, global: { stubs: { RouterLink } } })
  await settle()
  return w
}

async function confirmReview(w: W) {
  expect(w.find('.review-dialog [data-test="confirm"]').exists()).toBe(true)
  await w.find('.review-dialog [data-test="confirm"]').trigger('click')
  await settle()
}

const posted = () => hub.fetch.mock.calls.filter(([p, i]) => p === '/entries' && i?.method === 'POST').map(([, i]) => JSON.parse(i.body).entry as Obj)
const history = async () => JSON.stringify(await (await mockHubFetch('/config/revisions')).json())

const strict: Obj = { rule_group: 'strict', rules: [{ masks: { rule_source_group: 'ads' }, action: 'block' }, { masks: { domain_suffix: ['example.com'] }, action: 'allow' }] }
const ads: Obj = { rule_source_group: 'ads', rules: [{ path: 'geosite.dat', format: 'geosite_dat', code: 'category-ads-all' }, 'extra.srs'] }
const edge: Obj = { name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' }, rules: ['strict'], dns: { servers: 'cloudflare' } }

beforeEach(async () => {
  setActivePinia(createPinia())
  resetMockHub()
  localStorage.clear()
  frame.value = null
  ctl.mode = 'hub'
  ctl.fetchRules.mockReset().mockResolvedValue([])
  ctl.fetchProxies.mockReset().mockResolvedValue({})
  forgetHubHealth()
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

afterEach(() => {
  localStorage.clear()
})

describe('RoutingView', () => {
  it('lists rule groups and rule-set groups in one section, DNS groups in another, from every source', async () => {
    await hubWrite('/entries', 'POST', { entry: ads })
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: edge })
    await setCustom('- dns_group: cloudflare\n  fake_ip: true\n  dns_servers:\n    - https://1.1.1.1/dns-query\n    - https://1.0.0.1/dns-query\n')
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
      const res = await mockHubFetch(p, i)
      if (p !== '/entries' || (i?.method ?? 'GET') !== 'GET') return res
      const view = (await res.json()) as EntriesView
      view.rows.push({ source: 'main', index: 1, kind: 'dns_group', name: 'sys', entry: { dns_group: 'sys', dns_servers: ['cloudflare'] } })
      return new Response(JSON.stringify(view), { status: 200 })
    })
    const w = await mountView()
    expect(rowsIn(w, 'rule-groups').map((r) => r.get('.routing-name').text())).toEqual(['ads', 'strict'])
    expect(rowsIn(w, 'dns-groups').map((r) => r.get('.routing-name').text())).toEqual(['sys', 'cloudflare'])
    expect(rowsIn(w, 'dns-groups').map((r) => r.get('[data-test="routing-source"]').text())).toEqual(['main.yaml', 'YAML editor'])
    // The panel's own says nothing: most are.
    expect(rowNamed(w, 'ads').find('[data-test="routing-source"]').exists()).toBe(false)
    expect(rowNamed(w, 'ads').get('[data-test="routing-kind"]').text()).toBe('Rule-set group')
    expect(rowNamed(w, 'strict').get('[data-test="routing-kind"]').text()).toBe('Rules')
    expect(rowNamed(w, 'cloudflare').get('[data-test="routing-kind"]').text()).toBe('DNS')
    expect(rowNamed(w, 'ads').get('[data-test="routing-summary"]').text()).toBe('2 files · geosite · srs')
    expect(rowNamed(w, 'strict').get('[data-test="routing-summary"]').text()).toBe('2 rules · 1 blocked')
    expect(rowNamed(w, 'cloudflare').get('[data-test="routing-summary"]').text()).toBe('https://1.1.1.1/dns-query +1 · fake IP')
    // Uses, found by shape: a mask, a listener's rules, a listener's DNS, a DNS group's member.
    expect(rowNamed(w, 'ads').get('[data-test="routing-used-by"]').text()).toContain('rule group strict')
    expect(rowNamed(w, 'strict').get('[data-test="routing-used-by"]').text()).toContain('listener edge')
    const dnsUses = rowNamed(w, 'cloudflare').get('[data-test="routing-used-by"]')
    expect(dnsUses.text()).toContain('listener edge')
    expect(dnsUses.text()).toContain('DNS group sys')
    // main.yaml is read-only, the YAML editor's offers Adopt, the panel's open their form.
    expect(rowNamed(w, 'sys').text()).toContain('Read-only')
    expect(rowNamed(w, 'sys').find('button').exists()).toBe(false)
    expect(rowNamed(w, 'cloudflare').find('[data-test="action-adopt"]').exists()).toBe(true)
    expect(rowNamed(w, 'strict').find('[data-test="action-edit"]').exists()).toBe(true)
    // Only a rule-set group offers a reload, in a panel row's More menu.
    expect(await rowMenu(rowNamed(w, 'ads'))).toEqual(['toggle', 'reload', 'to-yaml', 'delete'])
    expect(await rowMenu(rowNamed(w, 'strict'))).toEqual(['toggle', 'to-yaml', 'delete'])
    expect(rowNamed(w, 'ads').find('[data-test="row-menu-list"]').exists()).toBe(false)
  })

  it('adds a rule group and a DNS group from a preset through the review dialog', async () => {
    const w = await mountView()
    await $(w, 'add-routing').trigger('click')
    await settle()
    await $(w, 'add-name').setValue('ads')
    await w.find('.add-routing').trigger('submit')
    await settle()
    expect($(w, 'routing-form').exists()).toBe(true)
    await w.get('[data-rule="0"] [data-condition-value]').setValue('ads.example')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add rule group ads')
    await w.get('.review-dialog [data-test="message"]').setValue('Block the ad hosts')
    await confirmReview(w)
    expect($(w, 'routing-form').exists()).toBe(false)
    expect(posted()).toEqual([{ rule_group: 'ads', rules: [{ masks: { domain_suffix: ['ads.example'] }, action: 'allow' }] }])
    expect(await history()).toContain('Block the ad hosts')

    await $(w, 'add-dns').trigger('click')
    await settle()
    await $(w, 'preset-quad9').setValue(true)
    await w.find('.add-routing').trigger('submit')
    await settle()
    expect(w.get('#routing-form-title').text()).toBe('New DNS group')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add DNS group quad9')
    await confirmReview(w)
    expect(posted().at(-1)).toEqual({ dns_group: 'quad9', dns_servers: ['https://9.9.9.9/dns-query'] })
    // Without a message, the hub names the entry.
    expect(await history()).toContain('Add DNS group quad9')
    expect(rowsIn(w, 'dns-groups').map((r) => r.get('.routing-name').text())).toEqual(['quad9'])
  })

  it('adds a rule-set group from Rule-set files, writes rule_source_group, and a rule names it with {rule_source_group}', async () => {
    const w = await mountView()
    await $(w, 'add-routing').trigger('click')
    await settle()
    await $(w, 'start-files').setValue(true)
    await $(w, 'add-name').setValue('lists')
    await w.find('.add-routing').trigger('submit')
    await settle()
    expect(w.get('#routing-form-title').text()).toBe('New rule-set group')
    // A rule-set group's form is its files: no rule cards, no type switch.
    expect(w.find('[data-rule-group-type]').exists()).toBe(false)
    expect(w.find('[data-rule]').exists()).toBe(false)
    await w.get('[data-source="0"] [data-source-path]').setValue('files/ads.srs')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add rule-set group lists')
    await confirmReview(w)
    expect(posted()).toEqual([{ rule_source_group: 'lists', rules: ['files/ads.srs'] }])
    expect(rowNamed(w, 'lists').get('[data-test="routing-kind"]').text()).toBe('Rule-set group')
    expect(await rowMenu(rowNamed(w, 'lists'))).toEqual(['toggle', 'reload', 'to-yaml', 'delete'])

    // A new rule group's rule picks it in the rule-set group condition.
    await $(w, 'add-routing').trigger('click')
    await settle()
    await $(w, 'add-name').setValue('block-lists')
    await w.find('.add-routing').trigger('submit')
    await settle()
    await w.get('[data-rule="0"] [data-condition-type]').setValue('rule_source_group')
    expect(w.get('[data-rule="0"] [data-condition-group]').findAll('option').map((o) => o.attributes('value'))).toEqual(['lists'])
    await w.get('[data-rule="0"] [data-rule-action]').setValue('block')
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    expect(posted().at(-1)).toEqual({ rule_group: 'block-lists', rules: [{ masks: { rule_source_group: 'lists' }, action: 'block' }] })
    expect(rowNamed(w, 'lists').get('[data-test="routing-used-by"]').text()).toContain('rule group block-lists')
  })

  it('a rule-set group from the YAML editor offers Reload shoes and Adopt', async () => {
    await setCustom('- rule_source_group: geo\n  rules:\n    - geosite.srs\n')
    const w = await mountView()
    const row = rowNamed(w, 'geo')
    expect(row.get('[data-test="routing-kind"]').text()).toBe('Rule-set group')
    expect(row.find('[data-test="action-adopt"]').exists()).toBe(true)
    expect(row.find('[data-test="action-reload"]').exists()).toBe(true)
  })

  it("the DNS groups card has its own Add, which offers DNS alone and returns focus to it", async () => {
    const w = await mountView()
    expect(w.find('[data-test="rule-groups"] [data-test="add-routing"]').exists()).toBe(true)
    const add = w.get('[data-test="dns-groups"] [data-test="add-dns"]')
    expect(add.text()).toBe('Add DNS group')
    await add.trigger('click')
    await settle()
    expect(w.find('[data-test="start-rules"]').exists()).toBe(false)
    expect(w.find('[data-test="preset-none"]').exists()).toBe(true)
    await $(w, 'add-cancel').trigger('click')
    await settle()
    // The rules card's Add still opens on Rules.
    await $(w, 'add-routing').trigger('click')
    await settle()
    expect((w.get('[data-test="start-rules"]').element as HTMLInputElement).checked).toBe(true)
    await $(w, 'add-cancel').trigger('click')
    await settle()
    await w.get('[data-test="add-dns"]').trigger('click')
    await settle()
    await w.find('.add-routing').trigger('submit')
    await settle()
    expect(w.get('#routing-form-title').text()).toBe('New DNS group')
    await $(w, 'form-close').trigger('click')
    await settle()
    expect(document.activeElement).toBe(w.get('[data-test="add-dns"]').element)
  })

  it('names an unnamed listener in "used by" by its address and protocol, not inbound-N', async () => {
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: { address: '0.0.0.0:1080', protocol: { type: 'socks' }, rules: ['strict'] } })
    const w = await mountView()
    const uses = rowNamed(w, 'strict').get('[data-test="routing-used-by"]').text()
    expect(uses).toContain('listener 0.0.0.0:1080 · SOCKS5')
    expect(uses).not.toContain('inbound-')
  })

  it('warns before deleting a rule group a listener uses', async () => {
    await hubWrite('/entries', 'POST', { entry: ads })
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: { ...edge, dns: undefined } })
    await hubWrite('/entries', 'POST', { entry: { rule_group: 'spare', rules: [{ masks: { any_destination: true }, action: 'block' }] } })
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'strict'), 'delete')
    await settle()
    expect(w.find('.review-title').text()).toBe('Delete rule group strict')
    const warning = w.get('.review-dialog [data-test="exit-warning"]')
    expect(warning.text()).toContain('strict is in use, and shoes refuses this change while these entries name it. Change them first, then delete strict')
    expect(warning.text()).toContain('listener edge (Panel)')
    expect(warning.get('.link-stub').attributes('data-to')).toBe('listeners')
    await w.get('.review-dialog [data-test="cancel"]').trigger('click')
    await settle()
    // A rule-set group a mask names warns too, when turned off.
    await chooseRowAction(rowNamed(w, 'ads'), 'toggle')
    await settle()
    expect(w.find('.review-title').text()).toBe('Disable rule-set group ads')
    expect(w.get('.review-dialog [data-test="exit-warning"]').text()).toContain('rule group strict (Panel)')
    await w.get('.review-dialog [data-test="cancel"]').trigger('click')
    await settle()
    // A group nothing uses deletes without one.
    await chooseRowAction(rowNamed(w, 'spare'), 'delete')
    await settle()
    expect(w.find('.review-title').text()).toBe('Delete rule group spare')
    expect(w.find('.review-dialog [data-test="exit-warning"]').exists()).toBe(false)
  })

  it('warns before deleting a DNS group a listener uses', async () => {
    await hubWrite('/entries', 'POST', { entry: { dns_group: 'cloudflare', dns_servers: ['https://1.1.1.1/dns-query'] } })
    await hubWrite('/entries', 'POST', { entry: { ...edge, rules: undefined } })
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'cloudflare'), 'delete')
    await settle()
    expect(w.find('.review-title').text()).toBe('Delete DNS group cloudflare')
    expect(w.get('.review-dialog [data-test="exit-warning"]').text()).toContain('listener edge (Panel)')
  })

  it('warns on renaming a group in use, in the form pane', async () => {
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: { ...edge, dns: undefined } })
    const w = await mountView()
    await rowNamed(w, 'strict').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="rule_group"] input').setValue('strict2')
    await $(w, 'form-save').trigger('click')
    await settle()
    const warning = $(w, 'form-rename-warning')
    expect(warning.text()).toContain('add the group again as strict2, move these entries to strict2, then delete strict')
    expect(warning.text()).toContain('listener edge (Panel)')
  })

  it('flags a rename to another rule group or rule-set group (one namespace), not its own name or a DNS group', async () => {
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: ads })
    await hubWrite('/entries', 'POST', { entry: { rule_group: 'lax', rules: [{ masks: '0.0.0.0/0', action: 'allow' }] } })
    // A DNS group named like a rule group: separate namespaces.
    await hubWrite('/entries', 'POST', { entry: { dns_group: 'other', dns_servers: ['https://9.9.9.9/dns-query'] } })
    const w = await mountView()
    await rowNamed(w, 'strict').get('[data-test="action-edit"]').trigger('click')
    await settle()
    const name = () => w.get('[data-field="rule_group"]')
    const input = name().get('input')
    await input.trigger('blur')
    expect(name().find('.field-problem').exists()).toBe(false)
    await input.setValue('ads')
    expect(name().get('.field-problem').text()).toBe('Another entry is already named ads.')
    await input.setValue('other')
    expect(name().find('.field-problem').exists()).toBe(false)
    // Back to its own old name: the edited row isn't another entry.
    await input.setValue('strict')
    expect(name().find('.field-problem').exists()).toBe(false)
    // A rule-set group can't take a rule group's name either.
    await $(w, 'form-close').trigger('click')
    await settle()
    await rowNamed(w, 'ads').get('[data-test="action-edit"]').trigger('click')
    await settle()
    const sourceName = () => w.get('[data-field="rule_source_group"]')
    await sourceName().get('input').setValue('lax')
    expect(sourceName().get('.field-problem').text()).toBe('Another entry is already named lax.')
    await sourceName().get('input').setValue('other')
    expect(sourceName().find('.field-problem').exists()).toBe(false)
  })

  it("the listener's rule-group picker lists policy groups only", async () => {
    await hubWrite('/entries', 'POST', { entry: ads })
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: { ...edge, dns: undefined } })
    useSessionStore().features = FEATURES
    useSessionStore().username = 'admin'
    const w = mount(ListenersView, { attachTo: document.body, global: { stubs: { RouterLink } } })
    await settle()
    const row = w.findAll('[data-test="listener-row"]').find((r) => r.text().includes('edge'))!
    await row.get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-test="form-all"]').trigger('click')
    await settle()
    const rules = w.get('[data-route="rules"]')
    expect((rules.get('[data-route-mode]').element as HTMLSelectElement).value).toBe('group')
    expect(rules.get('[data-route-group]').findAll('option').map((o) => o.attributes('value'))).toEqual(['strict'])
    // Both choices link to the Routing page, where the groups live.
    expect(rules.get('[data-route-manage]').attributes('data-to')).toBe('routing')
    expect(w.get('[data-route="dns"] [data-route-manage]').attributes('data-to')).toBe('routing')
  })

  it('reload shoes confirms and shows the outcome', async () => {
    await hubWrite('/entries', 'POST', { entry: ads })
    const before = await history()
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'ads'), 'reload')
    await settle()
    expect(w.find('.review-title').text()).toBe('Reload shoes')
    // A confirm step with no diff and no message: nothing in the config changes.
    expect(w.find('.review-dialog .review-diff').exists()).toBe(false)
    expect(w.find('.review-dialog [data-test="message"]').exists()).toBe(false)
    expect(w.get('.review-dialog [data-test="reload-note"]').text()).toContain('reads every rule-set file again, including the ones in ads')
    await confirmReview(w)
    expect(hub.fetch.mock.calls.some(([p, i]) => p === '/config/reload' && i?.method === 'POST')).toBe(true)
    expect(w.get('.review-dialog [data-test="outcome-applied"]').text()).toBe('shoes reloaded the live config and confirmed it. No revision was made.')
    expect(await history()).toBe(before)
    await w.get('.review-dialog [data-test="close"]').trigger('click')
    await settle()

    // shoes stays silent: unconfirmed, with the way to Logs.
    await setCustom('# mock: silent\n')
    await chooseRowAction(rowNamed(w, 'ads'), 'reload')
    await settle()
    await confirmReview(w)
    // The editor's apply moved the live revision under the page: the hub answers 412.
    expect(w.find('.review-dialog [data-test="outcome-stale"]').exists()).toBe(true)
    await w.get('.review-dialog [data-test="load-live"]').trigger('click')
    await settle()
    await chooseRowAction(rowNamed(w, 'ads'), 'reload')
    await settle()
    await confirmReview(w)
    expect(w.find('.review-dialog [data-test="outcome-unconfirmed"]').exists()).toBe(true)
    expect(w.find('.review-dialog [data-test="open-logs"]').exists()).toBe(true)
  })
})

const rule = (index: number, inbound: string, criteria: unknown, proxy: string, scope = 'root', inherited?: true): Rule => ({
  index,
  type: 'Shoes',
  payload: `${inbound} (${scope}): ${typeof criteria === 'string' ? criteria : JSON.stringify(criteria)}`,
  proxy,
  size: -1,
  shoes: { inbound, scope, ...(inherited ? { inherited } : {}) },
})
const conn = (id: string, r: Rule): Partial<Connection> => ({ id, chains: [r.proxy], rulePayload: r.payload, shoesGeneration: 1, metadata: { inboundName: r.shoes.inbound } as Connection['metadata'], upload: 0, download: 0 })
const routesIn = (w: W) => w.findAll('[data-test="listener-route"]')
const route = (w: W, name: string) => routesIn(w).find((r) => r.get('.route-name').text() === name)!
const lines = (r: { findAll: W['findAll'] }) => r.findAll('[data-test="rule-line"]').map((l) => [l.get('.rule-n').text(), l.get('.rule-text').text(), l.get('[data-test="rule-target"]').text(), l.find('[data-test="rule-hits"]').exists() ? l.get('[data-test="rule-hits"]').text() : null])
async function openRoute(w: W, name: string) {
  await route(w, name).get('[data-test="route-toggle"]').trigger('click')
  return route(w, name)
}

describe('RoutingView: where each listener’s traffic goes', () => {
  const main: Obj = { rule_group: 'main', rules: [{ masks: ['openai.com'], action: 'allow', client_chain: 'nl' }, { masks: '10.0.0.0/8', action: 'block' }] }
  const vless = { type: 'vless', user_id: 'b0e80a62-8a51-47f0-91f1-f0f7faf8d9d4' }
  const target = (extra: Obj = {}) => ({ cert: 'a.pem', key: 'a.key', protocol: vless, ...extra })
  const door: Obj = {
    name: 'door',
    address: '0.0.0.0:443',
    protocol: { type: 'tls', tls_targets: { 'a.example': target(), 'own.example': target({ override_rules: [{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'nl' }] }) } },
    rules: [{ masks: 'x.com', action: 'block' }, 'main'],
  }
  const AI = { masks: ['openai.com'] }
  const NET = { masks: '10.0.0.0/8' }
  const ANY = { masks: '0.0.0.0/0' }
  // As shoes lists them: the listener's, then each layer's.
  const doorRules = [
    rule(0, 'door', { masks: 'x.com' }, 'REJECT'),
    rule(1, 'door', AI, 'nl'),
    rule(2, 'door', NET, 'REJECT'),
    rule(3, 'door', { masks: 'x.com' }, 'REJECT', 'root/tls/a.example', true),
    rule(4, 'door', AI, 'nl', 'root/tls/a.example', true),
    rule(5, 'door', NET, 'REJECT', 'root/tls/a.example', true),
    rule(6, 'door', ANY, 'nl', 'root/tls/own.example'),
  ]
  const socks = (name: string, rules?: unknown): Obj => ({ name, address: '127.0.0.1:1080', protocol: { type: 'socks' }, ...(rules ? { rules } : {}) })

  async function setup() {
    await hubWrite('/entries', 'POST', { entry: { client_group: 'nl', client_chains: [{ chain: [{ name: 'nl-1', address: '203.0.113.7:1080', protocol: { type: 'socks' } }] }] } })
    await hubWrite('/entries', 'POST', { entry: main })
    await hubWrite('/entries', 'POST', { entry: { rule_group: 'spare', rules: [{ masks: 'y.com', action: 'block' }] } })
    await hubWrite('/entries', 'POST', { entry: door })
    await hubWrite('/entries', 'POST', { entry: socks('local', 'main') })
    ctl.fetchRules.mockResolvedValue([...doorRules, rule(7, 'local', AI, 'nl'), rule(8, 'local', NET, 'REJECT')])
  }

  it('a line per listener with its routing in words, traffic now and Change', async () => {
    await setup()
    const w = await mountView()
    frame.value = { connections: [conn('1', doorRules[4]), conn('2', doorRules[6])] }
    await settle()
    const of = (name: string) => [route(w, name).get('[data-test="route-way"]').text(), route(w, name).get('[data-test="route-now"]').text()]
    expect(of('door')).toEqual(['1 rule of its own · rule group main · 1 target has its own', '0 B/s · 2 open'])
    expect(of('local')).toEqual(['rule group main', 'idle'])
    expect(w.findAll('[data-test="rule-line"]')).toHaveLength(0)
    const rows = ((await (await mockHubFetch('/entries')).json()) as EntriesView).rows
    expect(JSON.parse(route(w, 'door').get('[data-test="route-change"]').attributes('data-link')!)).toEqual({ name: 'listeners', query: { edit: String(rows.find((r) => r.entry?.name === 'door')!.id) } })
    expect(route(w, 'door').get('[data-test="route-change"]').attributes('aria-label')).toBe('Change where the traffic of door goes')
    expect(JSON.parse(route(w, 'door').get('.route-load').attributes('data-link')!)).toEqual({ name: 'connections', query: { inbound: 'door' } })
  })

  it('says where a listener with one rule for everything leads, with or without the config', async () => {
    const ways = (w: W) => ['plain', 'shut', 'part'].map((n) => route(w, n).get('[data-test="route-way"]').text())
    await hubWrite('/entries', 'POST', { entry: socks('plain') })
    await hubWrite('/entries', 'POST', { entry: socks('shut', [{ masks: '0.0.0.0/0', action: 'block' }]) })
    await hubWrite('/entries', 'POST', { entry: socks('part', [{ masks: 'x.com', action: 'block' }]) })
    ctl.fetchRules.mockResolvedValue([rule(1, 'plain', ANY, 'DIRECT'), rule(2, 'shut', ANY, 'REJECT'), rule(3, 'part', { masks: 'x.com' }, 'REJECT')])
    const w = await mountView()
    expect(ways(w)).toEqual(['This server', 'Blocked', '1 rule of its own'])
    w.unmount()
    ctl.mode = 'direct'
    expect(ways(await mountView())).toEqual(['This server', 'Blocked', '1 rule'])
  })

  it('opens to each rule once, under its group, with the hits of its copies', async () => {
    await setup()
    const w = await mountView()
    // A connection carries the payload of the innermost layer.
    frame.value = { connections: [conn('1', doorRules[4]), conn('2', doorRules[4]), conn('3', doorRules[6])] }
    const r = await openRoute(w, 'door')
    expect(r.get('[data-test="route-toggle"]').attributes('aria-expanded')).toBe('true')
    expect(lines(r)).toEqual([
      ['1', 'x.com', 'Blocked', 'idle'],
      ['2', 'openai.com', 'nl', '0 B/s · 2 open'],
      ['3', '10.0.0.0/8', 'Blocked', 'idle'],
      ['1', 'Everything', 'nl', '0 B/s · 1 open'],
    ])
    expect(r.findAll('[data-test="route-part"]').map((p) => p.text())).toEqual(['For own.example'])
    expect(r.findAll('[data-test="rule-run"]').map((x) => x.findAll('[data-test="rule-line"]').length)).toEqual([1, 2, 1])
    const group = r.get('[data-test="rule-group-name"]')
    expect(group.text()).toBe('From the rule group main')
    expect(JSON.parse(group.get('a').attributes('data-link')!).name).toBe('routing')
    expect(JSON.parse(r.get('a[data-test="rule-target"]').attributes('data-link')!)).toEqual({ name: 'exits', hash: '#proxy-nl' })
  })

  it('a rule group opens to its rules, with the hits from every listener together', async () => {
    await setup()
    const w = await mountView()
    frame.value = { connections: [conn('1', doorRules[4]), conn('2', rule(7, 'local', AI, 'nl'))] }
    await settle()
    const row = rowNamed(w, 'main')
    expect(lines(row)).toEqual([])
    await row.get('[data-test="routing-summary"]').trigger('click')
    expect(lines(row)).toEqual([
      ['1', 'openai.com', 'nl', '0 B/s · 2 open'],
      ['2', '10.0.0.0/8', 'Blocked', 'idle'],
    ])
    // A group nothing uses says so, and says nothing of traffic.
    const spare = rowNamed(w, 'spare')
    expect(spare.get('[data-test="routing-unused"]').text()).toBe('Not used')
    await spare.get('[data-test="routing-summary"]').trigger('click')
    expect(lines(spare)).toEqual([['1', 'y.com', 'Blocked', null]])
  })

  it('names no group, and counts no hits for one, when what runs isn’t what the config says', async () => {
    await setup()
    ctl.fetchRules.mockResolvedValue([rule(0, 'local', AI, 'DIRECT'), rule(1, 'local', NET, 'REJECT')])
    const w = await mountView()
    expect(route(w, 'local').get('[data-test="route-way"]').text()).toBe('2 rules')
    const r = await openRoute(w, 'local')
    expect(r.find('[data-test="route-disagrees"]').exists()).toBe(true)
    expect(r.find('[data-test="rule-group-name"]').exists()).toBe(false)
    const row = rowNamed(w, 'main')
    await row.get('[data-test="routing-summary"]').trigger('click')
    expect(lines(row).map((l) => l[3])).toEqual([null, null])
    // In the config, and not in shoes.
    expect(route(w, 'door').get('[data-test="route-now"]').text()).toBe('Not running')
  })

  it('searches listeners, conditions, targets and groups, and opens what it finds', async () => {
    await setup()
    const w = await mountView()
    const find = async (q: string) => {
      await $(w, 'routes-search').setValue(q)
      return routesIn(w).map((r) => [r.get('.route-name').text(), lines(r).length])
    }
    expect(await find('openai')).toEqual([['door', 1], ['local', 1]])
    expect(await find('local')).toEqual([['local', 2]])
    expect(await find('own.example')).toEqual([['door', 1]])
    expect(await find('REJECT')).toEqual([['door', 2], ['local', 1]])
    expect(await find('main')).toEqual([['door', 4], ['local', 2]])
    expect(await find('nope')).toEqual([])
    expect($(w, 'routes-none').text()).toBe('Nothing matches “nope”.')
    // A line can be closed while the search holds it open; the next search opens it again.
    await find('openai')
    await openRoute(w, 'door')
    expect(lines(route(w, 'door'))).toEqual([])
    expect((await find('')).slice(0, 2)).toEqual([['door', 0], ['local', 0]])
  })

  it('keeps the config’s listeners and rules while shoes is down, and says nothing of traffic', async () => {
    await setup()
    const w = await mountView()
    frame.value = { connections: [conn('1', doorRules[4])] }
    noteHubHealth({ shoes: { state: 'failed', restarts: 3 } } as never)
    await settle()
    expect(route(w, 'door').get('[data-test="route-way"]').text()).toBe('1 rule of its own · rule group main · 1 target has its own')
    expect(route(w, 'door').get('[data-test="route-now"]').text()).toBe('')
    expect(lines(await openRoute(w, 'door'))).toEqual([
      ['1', 'x.com', 'Blocked', null],
      ['2', 'openai.com', 'nl', null],
      ['3', '10.0.0.0/8', 'Blocked', null],
      ['1', 'Everything', 'nl', null],
    ])
  })

  it('shows what runs when the config can’t be read, and the config when the rules can’t', async () => {
    await setup()
    hub.fetch.mockImplementation((p: string, i?: RequestInit) => (p === '/entries' ? Promise.resolve(new Response('{"message":"disk"}', { status: 500 })) : mockHubFetch(p, i)))
    const w = await mountView()
    expect($(w, 'config-error').text()).toContain('shows only what shoes runs')
    // Not "No rule groups yet": nobody knows.
    expect($(w, 'rule-groups').exists()).toBe(false)
    expect(routesIn(w).map((r) => [r.get('.route-name').text(), r.get('[data-test="route-way"]').text()])).toEqual([['door', '3 rules · 1 target has its own'], ['local', '2 rules']])
    w.unmount()

    hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
    ctl.fetchRules.mockRejectedValue(new Error('HTTP 502'))
    const v = await mountView()
    expect($(v, 'live-error').text()).toContain('HTTP 502')
    expect(route(v, 'local').get('[data-test="route-way"]').text()).toBe('rule group main')
    // Connections that start to arrive ask again.
    ctl.fetchRules.mockResolvedValue(doorRules)
    frame.value = { connections: [conn('1', doorRules[0])] }
    await settle()
    expect($(v, 'live-error').exists()).toBe(false)
  })

  it('is the live part alone in direct mode, and on a hub that can’t write groups', async () => {
    const leaf = (name: string, type: string) => ({ name, type, udp: true, alive: true, history: [] })
    ctl.fetchProxies.mockResolvedValue({ 'client-5-1': leaf('client-5-1', 'Direct') })
    ctl.fetchRules.mockResolvedValue([rule(0, 'ss', ANY, 'client-5-1'), rule(1, 'hop', ANY, 'chain[hk -> eu]'), rule(2, 'shut', 'match all', 'REJECT'), ...doorRules.map((r) => ({ ...r, index: r.index + 3 }))])
    for (const [mode, features] of [['direct', FEATURES], ['hub', []]] as const) {
      ctl.mode = mode
      hub.fetch.mockClear()
      const w = await mountView([...features])
      expect(routesIn(w).map((r) => [r.get('.route-name').text(), r.get('[data-test="route-way"]').text()])).toEqual([
        ['ss', 'This server'],
        ['hop', 'through hk → eu'],
        ['shut', 'Blocked'],
        ['door', '3 rules · 1 target has its own'],
      ])
      expect(hub.fetch).not.toHaveBeenCalled()
      for (const test of ['rule-groups', 'dns-groups', 'route-change', 'route-disagrees', 'add-routing']) expect($(w, test).exists()).toBe(false)
      w.unmount()
    }
  })

  it('is at /routing in every mode, and /rules leads there', async () => {
    const { default: router } = await import('../../router')
    const at = router.getRoutes().find((r) => r.name === 'routing')!
    expect(at.path).toBe('/routing')
    expect(at.meta.feature).toBeUndefined()
    expect(router.getRoutes().find((r) => r.path === '/rules')!.redirect).toEqual({ name: 'routing' })
  })
})

describe('RoutingView: stale saves and focus after review', () => {
  const plain = (name: string): Obj => ({ rule_group: name, rules: [{ masks: { domain_suffix: ['example.com'] }, action: 'allow' }] })

  it('names the row in a stale save when the newer revision changed it', async () => {
    await hubWrite('/entries', 'POST', { entry: plain('plain') })
    const w = await mountView()
    await rowNamed(w, 'plain').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="rule_group"] input').setValue('plain2')
    await hubWrite('/entries/1', 'PUT', { entry: plain('theirs') })
    await expectStaleSave(w, true)
  })

  it('returns focus to Save after Escape or Cancel, and to the row after Apply', async () => {
    await hubWrite('/entries', 'POST', { entry: plain('plain') })
    const w = await mountView()
    const edit = () => w.findAll('[data-test="routing-row"]')[0].get('[data-test="action-edit"]').element
    ;(edit() as HTMLElement).focus()
    await rowNamed(w, 'plain').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="rule_group"] input').setValue('plain2')
    await expectSaveFocusReturn(w, edit)
  })
})

describe('RoutingView: apply results and changes to a group in use', () => {
  const plain = (name: string): Obj => ({ rule_group: name, rules: [{ masks: { domain_suffix: ['example.com'] }, action: 'allow' }] })
  const status = (w: W) => w.get('[data-test="apply-status-text"]').text()

  it('says on the page which revision applied, until the next edit', async () => {
    await hubWrite('/entries', 'POST', { entry: plain('plain') })
    const w = await mountView()
    await rowNamed(w, 'plain').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="rule_group"] input').setValue('plain2')
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    expect(w.find('dialog.review-dialog[open]').exists()).toBe(false)
    const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live
    expect(status(w)).toBe(`Applied revision ${live}. shoes confirmed it.`)
    // Opening another edit clears it.
    await rowNamed(w, 'plain2').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect(status(w)).toBe('')
  })

  it('asks for a second confirmation before deleting or turning off a group in use', async () => {
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: { ...edge, dns: undefined } })
    await hubWrite('/entries', 'POST', { entry: plain('spare') })
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'strict'), 'delete')
    await settle()
    const ack = w.get('.review-dialog [data-test="acknowledge"]')
    expect(ack.text()).toBe('I understand 1 entry uses strict.')
    expect(w.get('.review-dialog [data-test="confirm"]').attributes('disabled')).toBeDefined()
    await ack.get('input').setValue(true)
    expect(w.get('.review-dialog [data-test="confirm"]').attributes('disabled')).toBeUndefined()
    await w.get('.review-dialog [data-test="cancel"]').trigger('click')
    await settle()
    await chooseRowAction(rowNamed(w, 'strict'), 'toggle')
    await settle()
    expect(w.get('.review-dialog [data-test="acknowledge"]').text()).toBe('I understand 1 entry uses strict.')
    expect(w.get('.review-dialog [data-test="confirm"]').attributes('disabled')).toBeDefined()
    await w.get('.review-dialog [data-test="cancel"]').trigger('click')
    await settle()
    // A group nothing uses applies in one click.
    await chooseRowAction(rowNamed(w, 'spare'), 'delete')
    await settle()
    expect(w.find('.review-dialog [data-test="acknowledge"]').exists()).toBe(false)
    expect(w.get('.review-dialog [data-test="confirm"]').attributes('disabled')).toBeUndefined()
  })

  it("offers no Apply when the hub's check already refuses the delete", async () => {
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: { ...edge, dns: undefined } })
    const problems = [{ source: 'shoes', message: 'unknown rule group strict', line: null }]
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) =>
      p === '/entries/check' ? new Response(JSON.stringify({ ok: false, problems, impact: null, certificates: [] }), { status: 200 }) : mockHubFetch(p, i),
    )
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'strict'), 'delete')
    await settle()
    expect(w.get('dialog.review-dialog[open]').text()).toContain('shoes refuses this change while these entries name it')
    expect(w.find('.review-dialog [data-test="confirm"]').exists()).toBe(false)
  })

  it("keeps the entries that use a group beside shoes' refusal, on the page too", async () => {
    await hubWrite('/entries', 'POST', { entry: strict })
    await hubWrite('/entries', 'POST', { entry: { ...edge, dns: undefined } })
    // shoes refuses the reload, naming the hub's temp file by its absolute path.
    const msg = 'Reload rejected: unknown rule group strict in /var/lib/shoes-admin/tmp/check-7f3a9c1e2b4d/panel.shoes.yaml'
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) =>
      i?.method === 'DELETE' && p === '/entries/1'
        ? new Response(JSON.stringify({ outcome: 'rejected', revision: null, problems: [], shoes_message: msg }), { status: 409 })
        : mockHubFetch(p, i),
    )
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'strict'), 'delete')
    await settle()
    await w.get('.review-dialog [data-test="acknowledge"] input').setValue(true)
    await confirmReview(w)
    const dialog = w.get('dialog.review-dialog[open]')
    expect(dialog.get('[data-test="outcome-rejected"]').text()).toContain(msg)
    expect(dialog.get('[data-test="exit-warning"]').text()).toContain('listener edge (Panel)')
    await dialog.get('[data-test="close"]').trigger('click')
    await settle()
    expect(status(w)).toContain(`shoes refused the reload: ${msg}.`)
    expect(w.get('[data-test="apply-status"]').classes()).toContain('entry-apply-status--failed')
  })
})

describe('RoutingView: an edited row\'s draft', () => {
  it('shows in the list after a reload, with Resume and Discard', async () => {
    await hubWrite('/entries', 'POST', { entry: strict })
    await expectRowDraft({ page: 'routing', id: 1, mount: () => mountView(), row: (w) => rowNamed(w, 'strict') })
  })
})

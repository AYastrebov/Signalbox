import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { Connection, GroupProxy, Proxy, Rule } from '../../types/api'
import type { EntriesView } from '../../types/hub'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

const proxies = shallowRef<Record<string, Proxy> | null>(null)
const liveError = shallowRef<string | null>(null)
const frame = shallowRef<{ connections: Partial<Connection>[] } | null>(null)
const ctl = vi.hoisted(() => ({ test: vi.fn(), testGroup: vi.fn(), testAll: vi.fn(), select: vi.fn(), load: vi.fn(), fetchRules: vi.fn(), mode: 'hub' }))
vi.mock('../../composables/useProxies', async () => {
  const { shallowRef: ref } = await import('vue')
  return {
    useProxies: () => ({ proxies, error: liveError, testing: ref(new Set()), results: ref(new Map()), groupErrors: ref(new Map()), switching: ref(new Set()), testingAll: ref(false), ...ctl }),
  }
})
vi.mock('../../composables/useApi', () => ({ useApi: () => ({ fetchRules: ctl.fetchRules }) }))
vi.mock('../../composables/streams', () => ({ useConnections: () => ({ state: frame }) }))
vi.mock('../../lib/app-mode', async (orig) => ({ ...(await orig<typeof import('../../lib/app-mode')>()), getAppMode: () => ctl.mode }))

// CodeMirror's diff can't lay out in jsdom.
vi.mock('../../components/config/DiffView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: { base: String, next: String, label: String }, setup: (p) => () => h('pre', { class: 'diff-stub' }, `${p.base}=>${p.next}`) }) }
})

import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { useSessionStore } from '../../stores/session'
import { useSettingsStore } from '../../stores/settings'
import { forgetHubHealth, noteHubHealth } from '../../lib/hub-health'
// The page loads these when a form opens: here they're in the cache by then.
import '../../components/exits/AddExitDialog.vue'
import '../../components/forms/EntryForm.vue'
import ExitsView from '../ExitsView.vue'
import { chooseRowAction, expectRowDraft, expectSaveFocusReturn, expectStaleSave, rowMenu } from './review-focus'
import { showChanges } from '../../components/config/__tests__/show-changes'

enableAutoUnmount(afterEach)

type W = VueWrapper
type Obj = Record<string, unknown>
const $ = (w: W, test: string) => w.find(`[data-test="${test}"]`)
const rowsOf = (w: W) => w.findAll('[data-test="exit-row"]').filter((r) => r.get('.exit-name').text() !== 'This server')
const membersOf = (r: ReturnType<typeof rowNamed>) => r.findAll('[data-test="exit-member"]').map((m) => [m.get('.name').text(), m.find('.detail').text()].filter(Boolean).join(' · '))
const rowNamed = (w: W, name: string) => rowsOf(w).find((r) => r.find('.exit-name').text() === name)!
const PROBE = 'https://www.gstatic.com/generate_204'

/** RouterLink as a plain link that shows where it goes. */
const RouterLink = {
  props: ['to'],
  template: `<a class="link-stub" :data-to="to.name" :data-link="JSON.stringify(to)"><slot /></a>`,
}

async function hubWrite(path: string, method: string, body: unknown) {
  const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live ?? 0
  return mockHubFetch(path, { method, headers: { 'If-Match': `"${live}"`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

async function setCustom(yaml: string) {
  const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live ?? 0
  await mockHubFetch('/config', { method: 'PUT', headers: { 'If-Match': `"${live}"` }, body: JSON.stringify({ custom_yaml: yaml }) })
}

const reality = (name: string) => ({
  name,
  address: '203.0.113.7:443',
  protocol: { type: 'reality', public_key: 'K'.repeat(43), short_id: '00', sni_hostname: 'www.example.com', protocol: { type: 'vless', user_id: 'b0e80a62-8a51-47f0-91f1-f0f7faf8d9d4' } },
})
const exit = (name: string): Obj => ({ client_group: name, client_chains: [{ chain: [{ ...reality(`${name}-1`) }] }] })
const wrap = (...members: unknown[]) => members.map((m) => ({ chain: [m] }))

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}

let router: ReturnType<typeof createRouter>
async function mountView(features = ['forms-listeners', 'forms-exits', 'forms-adopt'], at = '/') {
  useSessionStore().features = features
  useSessionStore().username = 'admin'
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: ExitsView }] })
  await router.push(at)
  const w = mount(ExitsView, { attachTo: document.body, global: { plugins: [router], stubs: { RouterLink } } })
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

beforeEach(async () => {
  setActivePinia(createPinia())
  resetMockHub()
  localStorage.clear()
  proxies.value = null
  liveError.value = null
  frame.value = null
  ctl.mode = 'hub'
  for (const f of Object.values(ctl)) if (typeof f === 'function') f.mockReset()
  ctl.fetchRules.mockResolvedValue([])
  forgetHubHealth()
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

afterEach(() => {
  localStorage.clear()
})

describe('ExitsView', () => {
  it('lists client groups from every source in render order with their members', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await setCustom('- client_group: auto\n  type: url-test\n  url: https://www.gstatic.com/generate_204\n  client_proxies:\n    - nl\n    - direct\n')
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
      const res = await mockHubFetch(p, i)
      if (p !== '/entries' || (i?.method ?? 'GET') !== 'GET') return res
      const view = (await res.json()) as EntriesView
      view.rows.push({ source: 'main', index: 1, kind: 'client_group', name: 'ops', entry: { client_group: 'ops', type: 'selector', client_proxies: ['direct'] } })
      return new Response(JSON.stringify(view), { status: 200 })
    })
    const w = await mountView()
    const rows = rowsOf(w)
    expect(rows.map((r) => r.get('.exit-name').text())).toEqual(['ops', 'nl', 'auto'])
    // The panel's own says nothing: most are.
    const texts = (test: string) => rows.map((r) => (r.find(`[data-test="${test}"]`).exists() ? r.get(`[data-test="${test}"]`).text() : null))
    expect(texts('exit-source')).toEqual(['main.yaml', null, 'YAML editor'])
    // One server is a line of its own, with no type and no list.
    expect(texts('exit-type')).toEqual(['Selector', null, 'URL test'])
    expect(rowNamed(w, 'nl').get('[data-test="exit-what"]').text()).toBe('VLESS · Reality · 203.0.113.7:443')
    expect(membersOf(rowNamed(w, 'nl'))).toEqual([])
    expect(membersOf(rowNamed(w, 'auto'))).toEqual(['nl · VLESS · Reality · 203.0.113.7:443', 'This server'])
    // nl is used by the YAML editor's group: the link goes to the editor.
    const used = rowNamed(w, 'nl').get('[data-test="exit-used-by"]')
    expect(used.text()).toContain('group auto')
    expect(used.get('.link-stub').attributes('data-to')).toBe('config')
    // main.yaml is read-only, the YAML editor's offers Adopt.
    expect(rows[0].text()).toContain('Read-only')
    expect(rows[0].find('button').exists()).toBe(false)
    expect(rows[2].find('[data-test="action-adopt"]').exists()).toBe(true)
    expect(rows[2].find('[data-test="row-menu"]').exists()).toBe(false)
    // The panel's shows Edit, the rest in its More menu; the only panel row moves neither way.
    expect(rowNamed(w, 'nl').find('[data-test="action-edit"]').exists()).toBe(true)
    // The row actions wait for the schema, as the buttons did.
    await settle()
    expect(await rowMenu(rowNamed(w, 'nl'))).toEqual(['toggle', '(up)', '(down)', 'to-yaml', 'delete'])
  })

  it('adds a one-server exit named <group>-1 and saves through the review dialog', async () => {
    const w = await mountView()
    await $(w, 'add-exit').trigger('click')
    await settle()
    await $(w, 'add-name').setValue('nl')
    await $(w, 'start-one').setValue(true)
    await $(w, 'add-protocol').setValue('socks')
    await w.find('.add-exit').trigger('submit')
    await settle()
    expect($(w, 'exit-form').exists()).toBe(true)
    await w.get('[data-field="client_chains.0.chain.0.address"] input').setValue('203.0.113.7:1080')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add exit nl')
    await confirmReview(w)
    expect($(w, 'exit-form').exists()).toBe(false)
    expect(posted()).toEqual([{ client_group: 'nl', client_chains: wrap({ name: 'nl-1', address: '203.0.113.7:1080', protocol: { type: 'socks' } }) }])
    expect(await history()).toContain('Add exit nl')
    expect(rowNamed(w, 'nl').find('[data-test="exit-source"]').exists()).toBe(false)
  })

  it('adds a URL test group of existing exits', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: exit('de') })
    const w = await mountView()
    await $(w, 'add-exit').trigger('click')
    await settle()
    await $(w, 'add-name').setValue('auto')
    await $(w, 'start-group').setValue(true)
    await $(w, 'type-url-test').setValue(true)
    await $(w, 'member-nl').setValue(true)
    await $(w, 'member-de').setValue(true)
    await w.find('.add-exit').trigger('submit')
    await settle()
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add exit auto')
    await confirmReview(w)
    expect(posted()).toEqual([{ client_group: 'auto', type: 'url-test', client_chains: wrap('nl', 'de'), url: PROBE, interval: 300 }])
    expect(rowNamed(w, 'auto').get('[data-test="exit-type"]').text()).toBe('URL test')
  })

  it('opens a client_proxies group in the form and saves it as client_chains, each member its own alternative', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'old', type: 'selector', client_proxies: ['nl', 'direct'] } })
    const w = await mountView()
    expect(membersOf(rowNamed(w, 'old'))).toEqual(['nl · VLESS · Reality · 203.0.113.7:443', 'This server'])
    await rowNamed(w, 'old').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect(w.findAll('[data-member-ref]').map((s) => (s.element as HTMLSelectElement).value)).toEqual(['nl', 'direct'])
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Save exit old')
    // The review diff shows the respelling.
    await showChanges(w)
    const [base, next] = w.get('.review-dialog .diff-stub').text().split('=>')
    expect(base).toContain('client_proxies')
    expect(next).toContain('client_chains')
    expect(next).not.toContain('client_proxies')
    await confirmReview(w)
    const put = hub.fetch.mock.calls.filter(([p, i]) => p === '/entries/2' && i?.method === 'PUT').map(([, i]) => JSON.parse(i.body).entry as Obj)
    expect(put).toEqual([{ client_group: 'old', type: 'selector', client_chains: wrap('nl', 'direct') }])
  })

  it('adopts a client group from the YAML editor and moves it back', async () => {
    await setCustom('# Exits\n- client_group: de\n  client_proxies:\n    - direct\n')
    const w = await mountView()
    await rowNamed(w, 'de').get('[data-test="action-adopt"]').trigger('click')
    await settle()
    expect(w.get('dialog.review-dialog[open] .review-title').text()).toBe('Adopt exit de')
    await confirmReview(w)
    expect(rowNamed(w, 'de').find('[data-test="exit-source"]').exists()).toBe(false)
    // Named, so no form opens after Adopt.
    expect($(w, 'exit-form').exists()).toBe(false)
    await chooseRowAction(rowNamed(w, 'de'), 'to-yaml')
    await settle()
    expect(w.find('.review-title').text()).toBe('Move exit de to the YAML editor')
    await confirmReview(w)
    expect(rowNamed(w, 'de').get('[data-test="exit-source"]').text()).toBe('YAML editor')
  })

  it('warns before deleting a group a listener uses, naming it', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', {
      entry: { name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' }, rules: [{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'nl' }] },
    })
    await hubWrite('/entries', 'POST', { entry: exit('de') })
    const w = await mountView()
    expect(rowNamed(w, 'nl').get('[data-test="exit-used-by"]').text()).toContain('listener edge')
    await chooseRowAction(rowNamed(w, 'nl'), 'delete')
    await settle()
    expect(w.find('.review-title').text()).toBe('Delete exit nl')
    const warning = w.get('.review-dialog [data-test="exit-warning"]')
    expect(warning.text()).toContain('nl is in use, and shoes refuses this change while these entries name it. Change them first, then delete nl')
    expect(warning.text()).toContain('listener edge (Panel)')
    expect(warning.get('.link-stub').attributes('data-to')).toBe('listeners')
    expect(warning.text()).not.toContain('selector')
    // A group nothing uses deletes without one.
    await w.get('.review-dialog [data-test="cancel"]').trigger('click')
    await settle()
    await chooseRowAction(rowNamed(w, 'de'), 'delete')
    await settle()
    expect(w.find('.review-title').text()).toBe('Delete exit de')
    expect(w.find('.review-dialog [data-test="exit-warning"]').exists()).toBe(false)
  })

  it('warns before disabling a group in use, as before deleting it (a disabled group is not rendered)', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'auto', type: 'url-test', client_proxies: ['nl'], url: 'https://www.gstatic.com/generate_204' } })
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'nl'), 'toggle')
    await settle()
    expect(w.find('.review-title').text()).toBe('Disable exit nl')
    const warning = w.get('.review-dialog [data-test="exit-warning"]')
    expect(warning.text()).toContain('shoes refuses this change while these entries name it. Change them first, then turn nl off')
    expect(warning.text()).toContain('group auto (Panel)')
    // auto itself is used by nothing: disabling it needs no warning.
    await w.get('.review-dialog [data-test="cancel"]').trigger('click')
    await settle()
    await chooseRowAction(rowNamed(w, 'auto'), 'toggle')
    await settle()
    expect(w.find('.review-title').text()).toBe('Disable exit auto')
    expect(w.find('.review-dialog [data-test="exit-warning"]').exists()).toBe(false)
  })

  it('warns on renaming a group in use in the form pane, beside the refusal the hub check gives', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'sel', type: 'selector', client_proxies: ['nl', 'direct'] } })
    const w = await mountView()
    await rowNamed(w, 'nl').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="client_group"] input').setValue('nl2')
    await $(w, 'form-save').trigger('click')
    await settle()
    // shoes refuses it while sel names nl, so no review dialog opens.
    expect(w.find('.review-title').exists()).toBe(false)
    expect($(w, 'form-refused').text()).toContain("Client group 'sel' references unknown group 'nl'")
    const warning = $(w, 'form-rename-warning')
    expect(warning.text()).toContain('nl is in use under that name, and shoes refuses the rename')
    expect(warning.text()).toContain('add the exit again as nl2, move these entries to nl2, then delete nl')
    expect(warning.text()).toContain('group sel (Panel)')
    expect(warning.get('[data-test="exit-warning-selector"]').text()).toContain('saves its pick by name')
    // The warning sits right after the refusal.
    expect($(w, 'form-refused').element.nextElementSibling).toBe(warning.element)
    // Closing the form takes it along; opening another row doesn't bring it back.
    await $(w, 'form-close').trigger('click')
    await settle()
    await rowNamed(w, 'sel').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect($(w, 'form-rename-warning').exists()).toBe(false)
  })

  it('shows a passing rename warning in the form pane and in the review dialog', async () => {
    // A selector renamed: nothing names it, so the check passes, but its saved pick goes.
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'sel', type: 'selector', client_proxies: ['nl', 'direct'] } })
    const w = await mountView()
    await rowNamed(w, 'sel').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="client_group"] input').setValue('pick')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Save exit pick')
    expect(w.get('.review-dialog [data-test="exit-warning-selector"]').text()).toContain('saves its pick by name')
    expect($(w, 'form-rename-warning').find('[data-test="exit-warning-selector"]').exists()).toBe(true)
    expect($(w, 'form-refused').exists()).toBe(false)
  })

  it('stands without forms-exits too, and takes in the Proxies page’s links', async () => {
    const { default: appRouter } = await import('../../router')
    const route = appRouter.getRoutes().find((r) => r.name === 'exits')!
    expect(route.path).toBe('/exits')
    expect(route.meta.feature).toBeUndefined()
    const old = appRouter.getRoutes().find((r) => r.path === '/proxies')!
    expect((old.redirect as (to: unknown) => unknown)({ hash: '#proxy-auto' })).toEqual({ name: 'exits', hash: '#proxy-auto' })
  })
})

// ── The controller's part (spec 37) ──
const leaf = (name: string, type = 'VLESS', history: Proxy['history'] = []): Proxy => ({ name, type, udp: true, alive: true, history }) as Proxy
const group = (name: string, type: GroupProxy['type'], all: string[], over: Partial<GroupProxy> = {}): GroupProxy => ({ name, type, all, udp: true, alive: true, history: [], ...over })
const listed = (...p: Proxy[]) => Object.fromEntries([leaf('DIRECT', 'Direct'), { ...leaf('REJECT', 'Reject'), udp: false } as Proxy, ...p].map((x) => [x.name, x]))
const rule = (inbound: string, proxy: string): Rule => ({ index: 0, type: 'Shoes', payload: `${inbound} (root): match all`, proxy, size: 0, shoes: { inbound, scope: 'root' } })
const direct = (w: W) => w.get('[id="proxy-DIRECT"]')
const selectorEntry = { client_group: 'pick', type: 'selector', client_chains: wrap('nl', 'direct') }
const conn = (id: string, chains: string[]) => ({ id, chains, upload: 0, download: 0, shoesGeneration: 1, metadata: {} }) as unknown as Connection

describe('ExitsView: what runs', () => {
  it('shows each exit once, with its latency, and switches and tests from its row', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: selectorEntry })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'fast', type: 'url-test', url: 'https://fast.test/', client_chains: wrap('nl', 'pick') } })
    proxies.value = listed(
      leaf('nl-1', 'VLESS', [{ time: '2026-12-16T10:00:00Z', delay: 120 }]),
      group('nl', 'LoadBalance', ['nl-1']),
      group('pick', 'Selector', ['nl', 'DIRECT'], { now: 'nl' }),
      group('fast', 'URLTest', ['nl', 'pick'], { now: 'nl', testUrl: 'https://fast.test/', health: 'healthy' }),
    )
    frame.value = { connections: [conn('1', ['nl-1', 'nl', 'pick']), conn('2', ['DIRECT'])] }
    const w = await mountView()
    expect(rowsOf(w).map((r) => r.get('.exit-name').text())).toEqual(['nl', 'pick', 'fast'])
    // nl-1 is nl: no row of its own, and both have the latency of the server.
    expect(w.text()).not.toContain('nl-1')
    expect(rowNamed(w, 'nl').get('[data-test="exit-now"]').text()).toContain('120 ms')
    const pick = rowNamed(w, 'pick')
    expect(pick.findAll('[data-test="exit-member"]')[0].text()).toContain('120 ms')
    expect(pick.get('[data-test="exit-load"]').attributes('data-link')).toBe('{"name":"connections","query":{"group":"pick"}}')
    await pick.findAll('[data-test="member-pick"]')[1].trigger('click')
    expect(ctl.select).toHaveBeenCalledWith('pick', 'DIRECT')

    const probe = useSettingsStore().probeUrl
    await rowNamed(w, 'nl').get('[data-test="exit-test"]').trigger('click')
    expect(ctl.test).toHaveBeenLastCalledWith('nl-1', probe)
    await pick.get('[data-test="exit-test"]').trigger('click')
    expect(ctl.testGroup).toHaveBeenLastCalledWith('pick', probe)
    // A URL test is tested on its own address, its members too.
    await rowNamed(w, 'fast').get('[data-test="exit-test"]').trigger('click')
    expect(ctl.testGroup).toHaveBeenLastCalledWith('fast', 'https://fast.test/')
    await rowNamed(w, 'fast').get('[data-test="member-test"]').trigger('click')
    expect(ctl.test).toHaveBeenLastCalledWith('nl', 'https://fast.test/')
    await $(w, 'test-all').trigger('click')
    expect(ctl.testAll).toHaveBeenLastCalledWith(probe)
  })

  it('gathers DIRECT and every default route in This server, with the listeners linked to their forms', async () => {
    await hubWrite('/entries', 'POST', { entry: { name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' } } })
    proxies.value = listed(leaf('client-1-1', 'Direct'))
    ctl.fetchRules.mockResolvedValue([rule('edge', 'client-1-1'), rule('old', 'DIRECT'), rule('shut', 'REJECT')])
    frame.value = { connections: [conn('1', ['client-1-1']), conn('2', ['DIRECT'])] }
    const w = await mountView()
    expect(direct(w).get('[data-test="exit-load"]').text()).toContain('2 open')
    const uses = direct(w).findAll('[data-test="exit-use"]')
    expect(uses.map((u) => u.text())).toEqual(['listener edge,', 'listener old'])
    expect(uses[0].get('a').attributes('data-link')).toBe('{"name":"listeners","query":{"edit":"1"}}')
    expect(uses[1].find('a').exists()).toBe(false)
    expect(w.text()).not.toContain('client-1-1')
    expect($(w, 'exits-empty').text()).toContain('add an exit and choose it in a listener’s routing'.replace('’', "'"))
  })

  it('lists a server a rule names itself, and where it is written', async () => {
    const hop = { name: 'hop', address: '203.0.113.9:1080', protocol: { type: 'socks' } }
    await hubWrite('/entries', 'POST', { entry: { name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' }, rules: [{ masks: '0.0.0.0/0', action: 'allow', client_chain: hop }] } })
    proxies.value = listed(leaf('hop', 'Socks5'))
    const w = await mountView()
    const row = $(w, 'exits-inline').get('[id="proxy-hop"]')
    expect(row.get('[data-test="exit-what"]').text()).toBe('SOCKS5 · 203.0.113.9:1080')
    expect(row.get('[data-test="exit-used-by"]').text()).toContain('listener edge')
    expect(row.find('[data-test="action-edit"]').exists()).toBe(false)
  })

  it('says Not used only of an exit nothing names, and only where every entry can be read', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: exit('dns') })
    await hubWrite('/entries', 'POST', { entry: exit('spare') })
    await hubWrite('/entries', 'POST', { entry: selectorEntry })
    await hubWrite('/entries', 'POST', { entry: { global_settings: { default_dns: { servers: [{ url: 'tls://1.1.1.1', client_chain: 'dns' }] } } } })
    const unused = (w: W) => rowsOf(w).filter((r) => r.find('[data-test="exit-unused"]').exists()).map((r) => r.get('.exit-name').text())
    const w = await mountView()
    expect(unused(w)).toEqual(['spare', 'pick'])
    expect(rowNamed(w, 'dns').get('[data-test="exit-used-by"]').text()).toContain('the default DNS')
    w.unmount()
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
      const res = await mockHubFetch(p, i)
      if (p !== '/entries' || (i?.method ?? 'GET') !== 'GET') return res
      const view = (await res.json()) as EntriesView
      view.rows.push({ source: 'custom', index: 9, kind: 'unknown', name: null, entry: null } as unknown as EntriesView['rows'][number])
      return new Response(JSON.stringify(view), { status: 200 })
    })
    expect(unused(await mountView())).toEqual([])
  })

  it('says whether a selector’s choice is kept, from the config', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: selectorEntry })
    proxies.value = listed(leaf('nl-1'), group('nl', 'LoadBalance', ['nl-1']), group('pick', 'Selector', ['nl', 'DIRECT'], { now: 'nl' }))
    const note = (w: W) => rowNamed(w, 'pick').get('[data-test="exit-selector-note"]').text()
    const w = await mountView()
    expect(note(w)).toContain('Forgotten when shoes restarts')
    w.unmount()
    await hubWrite('/entries', 'POST', { entry: { cache_file_path: '/var/lib/shoes/selections.json' } })
    expect(note(await mountView())).toContain('Kept after a restart')
  })

  it('keeps the exits without their live part while shoes is down', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    proxies.value = listed(leaf('nl-1', 'VLESS', [{ time: '2026-12-16T10:00:00Z', delay: 120 }]), group('nl', 'LoadBalance', ['nl-1']))
    const w = await mountView()
    expect(rowNamed(w, 'nl').text()).toContain('120 ms')
    noteHubHealth({ shoes: { restarts: 2, state: 'exited' } as never })
    liveError.value = 'HTTP 502'
    await settle()
    const row = rowNamed(w, 'nl')
    expect(row.find('[data-test="exit-now"]').exists()).toBe(false)
    expect(row.find('[data-test="exit-test"]').exists()).toBe(false)
    expect(row.find('[data-test="action-edit"]').exists()).toBe(true)
    // The line above every page says that shoes stopped: not again here.
    expect($(w, 'live-error').exists()).toBe(false)
  })

  it('lists what runs when the config can’t be read, and says so', async () => {
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => (p === '/entries' ? new Response(JSON.stringify({ error: 'disk' }), { status: 500 }) : mockHubFetch(p, i)))
    proxies.value = listed(leaf('nl-1'), group('nl', 'LoadBalance', ['nl-1']), group('pick', 'Selector', ['nl'], { now: 'nl' }))
    ctl.fetchRules.mockResolvedValue([rule('edge', 'chain[nl -> de]')])
    const w = await mountView()
    expect($(w, 'config-error').text()).toContain('shows only what shoes runs')
    expect(rowsOf(w).map((r) => r.get('.exit-name').text())).toEqual(['nl', 'pick'])
    expect(rowNamed(w, 'nl').findAll('[data-test="exit-use"]').map((u) => u.text())).toEqual(['group pick,', 'listener edge'])
    expect(w.find('[data-test="exit-unused"]').exists()).toBe(false)
    // With nothing from shoes either, there's no list to speak of.
    proxies.value = null
    await flushPromises()
    expect($(w, 'config-error').text()).toMatch(/^Couldn't read the config: /)
  })
})

describe('ExitsView: direct mode', () => {
  it('shows what runs, asks the hub nothing, and offers nothing that needs it', async () => {
    ctl.mode = 'direct'
    proxies.value = listed(leaf('nl-1'), group('nl', 'LoadBalance', ['nl-1']), group('pick', 'Selector', ['nl', 'DIRECT'], { now: 'nl' }))
    const w = await mountView([])
    expect(hub.fetch).not.toHaveBeenCalled()
    expect(rowsOf(w).map((r) => r.get('.exit-name').text())).toEqual(['nl', 'pick'])
    expect($(w, 'add-exit').exists()).toBe(false)
    expect(w.find('[data-test="action-edit"]').exists()).toBe(false)
    expect($(w, 'test-all').exists()).toBe(true)
    expect(rowNamed(w, 'pick').get('[data-test="exit-selector-note"]').text()).toContain('cache_file_path')
    proxies.value = listed()
    await settle()
    expect($(w, 'exits-empty').text()).toContain("add a client group to shoes' config")
  })
})

describe('ExitsView: links that arrive', () => {
  const scrolled: string[] = []
  beforeEach(() => {
    scrolled.length = 0
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this.id)
    }
  })
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView
  })

  it('lands on an exit, on a member’s row, and on This server for a default route', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'auto', type: 'url-test', url: PROBE, client_chains: wrap('nl', reality('de')) } })
    proxies.value = listed(leaf('nl-1'), leaf('de'), leaf('client-9-1', 'Direct'), group('nl', 'LoadBalance', ['nl-1']), group('auto', 'URLTest', ['nl', 'de']))
    const w = await mountView(undefined, '/#proxy-auto')
    expect(scrolled).toEqual(['proxy-auto'])
    expect(rowNamed(w, 'auto').classes()).toContain('exit--arrived')
    for (const [hash, id] of [['de', 'proxy-de'], ['nl-1', 'proxy-nl-1'], ['client-9-1', 'proxy-DIRECT']]) {
      scrolled.length = 0
      await router.push(`/#proxy-${hash}`)
      await settle()
      expect(scrolled).toEqual([id])
    }
  })

  it('opens the form of the row in ?edit=, and takes it off the address', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    const w = await mountView(undefined, '/?edit=1')
    expect($(w, 'exit-form').exists()).toBe(true)
    expect(w.get('#exit-form-title').text()).toBe('Edit nl')
    expect(document.activeElement).toBe(w.get('#exit-form-title').element)
    expect(router.currentRoute.value.fullPath).toBe('/')
    await $(w, 'form-close').trigger('click')
    await settle()
    // A row that's gone: the list, and the plain address.
    await router.push('/?edit=99')
    await settle()
    expect($(w, 'exit-form').exists()).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe('/')
  })
})

describe('ExitsView: stale saves and focus after review', () => {
  it('names the row in a stale save when the newer revision changed it', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    const w = await mountView()
    await rowNamed(w, 'nl').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="client_group"] input').setValue('nl2')
    await hubWrite('/entries/1', 'PUT', { entry: exit('nl-theirs') })
    await expectStaleSave(w, true)
  })

  it('returns focus to Save after Escape or Cancel, and to the row after Apply', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    const w = await mountView()
    const edit = () => rowsOf(w)[0].get('[data-test="action-edit"]').element
    ;(edit() as HTMLElement).focus()
    await rowNamed(w, 'nl').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="client_group"] input').setValue('nl2')
    await expectSaveFocusReturn(w, edit)
  })
})

describe('ExitsView: an edited row\'s draft', () => {
  it('shows in the list after a reload, with Resume and Discard', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await expectRowDraft({ page: 'exits', id: 1, mount: () => mountView(), row: (w) => rowNamed(w, 'nl') })
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Proxy } from '../../types/api'
import type { EntriesView } from '../../types/hub'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

const proxies = shallowRef<Record<string, Proxy> | null>(null)
vi.mock('../../composables/useProxies', () => ({ useProxies: () => ({ proxies, load: async () => {} }) }))

// CodeMirror's diff can't lay out in jsdom.
vi.mock('../../components/config/DiffView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: { base: String, next: String, label: String }, setup: (p) => () => h('pre', { class: 'diff-stub' }, `${p.base}=>${p.next}`) }) }
})

import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { useSessionStore } from '../../stores/session'
import ExitsView from '../ExitsView.vue'
import { chooseRowAction, expectRowDraft, expectSaveFocusReturn, expectStaleSave, rowMenu } from './review-focus'
import { showChanges } from '../../components/config/__tests__/show-changes'

enableAutoUnmount(afterEach)

type W = VueWrapper
type Obj = Record<string, unknown>
const $ = (w: W, test: string) => w.find(`[data-test="${test}"]`)
const rowsOf = (w: W) => w.findAll('[data-test="exit-row"]')
const rowNamed = (w: W, name: string) => rowsOf(w).find((r) => r.find('.exit-name').text() === name)!
const PROBE = 'https://www.gstatic.com/generate_204'

/** RouterLink as a plain link that shows where it goes. */
const RouterLink = {
  props: ['to'],
  template: `<a class="link-stub" :data-to="typeof to === 'string' ? to : to.name"><slot /></a>`,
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

async function mountView(features = ['forms-listeners', 'forms-exits', 'forms-adopt']) {
  useSessionStore().features = features
  useSessionStore().username = 'admin'
  const w = mount(ExitsView, { attachTo: document.body, global: { stubs: { RouterLink } } })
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
    expect(rows.map((r) => r.get('[data-test="exit-source"]').text())).toEqual(['main.yaml', 'Panel', 'YAML editor'])
    expect(rows.map((r) => r.get('[data-test="exit-type"]').text())).toEqual(['Selector', 'Round robin', 'URL test'])
    expect(rowNamed(w, 'nl').findAll('[data-test="exit-member"]').map((m) => m.text())).toEqual(['nl-1 · VLESS · Reality · 203.0.113.7:443'])
    expect(rowNamed(w, 'auto').findAll('[data-test="exit-member"]').map((m) => m.text())).toEqual(['nl', 'direct'])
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

  it('shows the selector pick from /proxies with a link to the Proxies page', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'pick', type: 'selector', client_proxies: ['nl', 'direct'] } })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'fast', type: 'url-test', url: PROBE, client_proxies: ['nl', 'direct'] } })
    proxies.value = {
      pick: { name: 'pick', type: 'Selector', all: ['nl', 'DIRECT'], now: 'nl', udp: true, alive: true, history: [] },
      fast: { name: 'fast', type: 'URLTest', all: ['nl', 'DIRECT'], now: 'nl', udp: true, alive: true, history: [] },
      nl: { name: 'nl', type: 'LoadBalance', all: ['nl-1'], now: undefined, udp: true, alive: true, history: [{ time: '2026-11-06T10:00:00Z', delay: 120 }] },
    } as Record<string, Proxy>
    const w = await mountView()
    const pick = rowNamed(w, 'pick').get('[data-test="exit-pick"]')
    expect(pick.text()).toContain('Picked nl')
    expect(pick.get('.link-stub').attributes('data-to')).toBe('/proxies#proxy-pick')
    expect(rowNamed(w, 'fast').get('[data-test="exit-pick"]').text()).toContain('Fastest nl, 120 ms')
    // The sentence is the panel's words; the pick itself is what the controller reports (mono).
    expect(pick.get('.pick-name').text()).toBe('nl')
    expect(rowNamed(w, 'fast').get('[data-test="exit-pick"] .pick-name').text()).toBe('nl, 120 ms')
    // A round robin has no pick, and a group the controller doesn't list shows none.
    expect(rowNamed(w, 'nl').find('[data-test="exit-pick"]').exists()).toBe(false)
    proxies.value = {}
    await settle()
    expect(rowNamed(w, 'pick').find('[data-test="exit-pick"]').exists()).toBe(false)
  })

  it('shows a picked Relay (a multi-hop member, shoes 0.3.7) with its hops', async () => {
    await hubWrite('/entries', 'POST', { entry: exit('nl') })
    await hubWrite('/entries', 'POST', { entry: exit('de') })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'pick', type: 'selector', default: 'via-nl', client_chains: [{ name: 'via-nl', chain: ['nl', 'de'] }, { chain: ['direct'] }] } })
    await hubWrite('/entries', 'POST', { entry: { client_group: 'fast', type: 'url-test', url: PROBE, client_chains: [{ chain: ['nl', 'de'] }, { chain: ['de'] }] } })
    proxies.value = {
      pick: { name: 'pick', type: 'Selector', all: ['via-nl', 'DIRECT'], now: 'via-nl', udp: false, alive: true, history: [] },
      fast: { name: 'fast', type: 'URLTest', all: ['chain-4-1', 'de'], now: 'chain-4-1', udp: false, alive: true, history: [] },
      'via-nl': { name: 'via-nl', type: 'Relay', all: ['nl', 'de'], udp: false, alive: true, history: [] },
      'chain-4-1': { name: 'chain-4-1', type: 'Relay', all: ['nl', 'de'], udp: false, alive: true, history: [{ time: '2026-11-08T16:45:48Z', delay: 62 }] },
    } as Record<string, Proxy>
    const w = await mountView()
    expect(rowNamed(w, 'pick').get('[data-test="exit-pick"] .pick-name').text()).toBe('via-nl (nl → de)')
    expect(rowNamed(w, 'fast').get('[data-test="exit-pick"] .pick-name').text()).toBe('chain-4-1 (nl → de), 62 ms')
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
    expect(rowNamed(w, 'nl').get('[data-test="exit-source"]').text()).toBe('Panel')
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
    expect(rowNamed(w, 'old').findAll('[data-test="exit-member"]').map((m) => m.text())).toEqual(['nl', 'direct'])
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
    expect(rowNamed(w, 'de').get('[data-test="exit-source"]').text()).toBe('Panel')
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

  it('hides the page without forms-exits', async () => {
    const { default: router } = await import('../../router')
    const route = router.getRoutes().find((r) => r.name === 'exits')!
    expect(route.path).toBe('/exits')
    expect(route.meta.feature).toBe('forms-exits')
    expect(typeof route.components?.default).toBe('function')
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

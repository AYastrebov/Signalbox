import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { PeerTotals } from '../../types/api'
import type { EntriesView, UserList } from '../../types/hub'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

const frame = shallowRef<{ connections: { metadata: { inboundName: string } }[]; shoesPeerTotals?: PeerTotals[] } | null>(null)
vi.mock('../../composables/streams', () => ({ useConnections: () => ({ state: frame }) }))

// CodeMirror's diff can't lay out in jsdom.
vi.mock('../../components/config/DiffView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: { base: String, next: String, label: String }, setup: (p) => () => h('pre', { class: 'diff-stub' }, `${p.base}=>${p.next}`) }) }
})

import { LAPTOP, PHONE, SERVER_CONF } from '../../forms/__tests__/wireguard-confs'
import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { useSessionStore } from '../../stores/session'
import { useEntryDraft } from '../../composables/useEntryDraft'
import ListenersView from '../ListenersView.vue'
import { chooseRowAction, expectRowDraft, expectSaveFocusReturn, expectStaleSave, rowMenu } from './review-focus'
import { showChanges } from '../../components/config/__tests__/show-changes'

enableAutoUnmount(afterEach)

type W = VueWrapper
const $ = (w: W, test: string) => w.find(`[data-test="${test}"]`)
const rowsOf = (w: W) => w.findAll('[data-test="listener-row"]')
/** Where a row comes from: one of the panel's own, which most are, doesn't say. */
const sourceOf = (r: ReturnType<typeof rowsOf>[number]) => {
  const said = r.find('[data-test="listener-source"]')
  return said.exists() ? said.text() : 'Panel'
}
const rowNamed = (w: W, name: string) => rowsOf(w).find((r) => r.find('.listener-name').text() === name)!

/** A write from someone else, straight to the mock hub. */
async function hubWrite(path: string, method: string, body: unknown) {
  const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live ?? 0
  return mockHubFetch(path, { method, headers: { 'If-Match': `"${live}"`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

const socks = (name: string, port: number) => ({ name, address: `0.0.0.0:${port}`, protocol: { type: 'socks', username: 'u', password: 'p' } })

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}

async function mountView(features = ['forms-listeners', 'forms-adopt']) {
  useSessionStore().features = features
  useSessionStore().username = 'admin'
  const w = mount(ListenersView, { attachTo: document.body, global: { stubs: { RouterLink: true } } })
  await settle()
  return w
}

/** Confirms the open review dialog and waits for the hub. */
async function confirmReview(w: W) {
  expect(w.find('.review-dialog [data-test="confirm"]').exists()).toBe(true)
  await w.find('.review-dialog [data-test="confirm"]').trigger('click')
  await settle()
}

async function addFromPreset(w: W, preset: string, route = 'route-direct') {
  await $(w, 'add-listener').trigger('click')
  await settle()
  await $(w, `preset-${preset}`).setValue(true)
  // Routing is asked only when there is a rule group or an exit: without one, it's direct.
  if (route !== 'route-direct' || $(w, 'add-routing').exists()) await $(w, route).setValue(true)
  await w.find('.add').trigger('submit')
  await settle()
}

beforeEach(async () => {
  setActivePinia(createPinia())
  resetMockHub()
  localStorage.clear()
  frame.value = null
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

afterEach(() => {
  localStorage.clear()
})

describe('ListenersView', () => {
  it('says how many clients need a new config when the listener of them changes', async () => {
    const peer = (n: number) => ({ public_key: btoa('0123456789abcdef0123456789abcde' + n), allowed_ips: [`10.77.0.${n}/32`] })
    const protocol = { type: 'wireguard', wireguard_name: 'awg', private_key: btoa('0123456789abcdef0123456789abcdef'), addresses: ['10.77.0.1/24'], mtu: 1280, peers: [peer(2), peer(3)] }
    await hubWrite('/entries', 'POST', { entry: { name: 'awg', address: '0.0.0.0:51820', protocol, rules: ['allow-all-direct'] } })
    const w = await mountView()
    // The first test of the file loads the schema; until it has, a row's buttons are disabled.
    await vi.waitFor(() => expect(rowNamed(w, 'awg').get('[data-test="action-edit"]').attributes('disabled')).toBeUndefined())
    await rowNamed(w, 'awg').find('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.find('[data-field="name"] input').setValue('awg-2')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect($(w, 'new-configs').exists()).toBe(false)
    await w.get('dialog.review-dialog[open]').trigger('cancel')
    await settle()
    await $(w, 'form-all').trigger('click')
    await settle()
    await w.find('[data-field="protocol.mtu"] input').setValue('1300')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect($(w, 'new-configs').text()).toContain('2')
  })

  it('lists panel, YAML editor and main.yaml rows with labels, layers and connections', async () => {
    await hubWrite('/entries', 'POST', {
      entry: {
        name: 'edge',
        address: '0.0.0.0:443',
        protocol: {
          type: 'tls',
          reality_targets: { 'www.example.com': { dest: 'www.example.com:443', private_key: `${'A'.repeat(42)}A`, short_ids: ['00'], vision: true, protocol: { type: 'vless', user_id: 'x' } } },
        },
      },
    })
    // main.yaml holds only the controller in the mock: add a read-only listener there.
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
      const res = await mockHubFetch(p, i)
      if (p !== '/entries' || (i?.method ?? 'GET') !== 'GET') return res
      const view = (await res.json()) as EntriesView
      view.rows.push({ source: 'main', index: 1, kind: 'server', type: 'socks', name: 'ops', entry: socks('ops', 1080) })
      return new Response(JSON.stringify(view), { status: 200 })
    })
    frame.value = {
      connections: [{ metadata: { inboundName: 'edge' } }, { metadata: { inboundName: 'edge' } }, { metadata: { inboundName: 'inbound-4' } }],
    }
    const w = await mountView()
    const rows = rowsOf(w)
    // Render order: main.yaml, panel, YAML editor.
    expect(rows.map((r) => sourceOf(r))).toEqual(['main.yaml', 'Panel', 'YAML editor'])
    expect(rowNamed(w, 'edge').get('[data-test="listener-layers"]').text()).toBe('VLESS · Reality · Vision')
    expect(rowNamed(w, 'edge').text()).toContain('2 connections')
    expect(rows[0].text()).toContain('Read-only')
    expect(rows[0].find('button').exists()).toBe(false)
    // The unnamed custom listener is named as every page names it, by where it listens and its layers,
    // not the controller's `inbound-4`; its connections still count under that name (fourth entry).
    const unnamed = rows[2].get('.listener-name').text()
    expect(unnamed).toMatch(/^0\.0\.0\.0:\d+ · /)
    expect(rows[2].text()).not.toContain('inbound-4')
    expect(rows[2].find('[data-test="listener-layers"]').exists()).toBe(false)
    expect(rows[2].text()).toContain('1 connection')
    expect(rows[2].find('[data-test="action-adopt"]').exists()).toBe(true)
  })

  it('shows an entry JSON cannot hold without Adopt', async () => {
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
      const res = await mockHubFetch(p, i)
      if (p !== '/entries' || (i?.method ?? 'GET') !== 'GET') return res
      const view = (await res.json()) as EntriesView
      view.rows.push({ source: 'custom', index: 1, kind: 'unknown', entry: null })
      return new Response(JSON.stringify(view), { status: 200 })
    })
    const w = await mountView()
    const odd = rowsOf(w).find((r) => r.text().includes("can't read"))!
    expect(odd.find('[data-test="action-adopt"]').exists()).toBe(false)
  })

  it('adds from a preset through the review dialog, then shows the row', async () => {
    const w = await mountView()
    await addFromPreset(w, 'socks5')
    expect($(w, 'listener-form').exists()).toBe(true)
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add socks5')
    await confirmReview(w)
    expect($(w, 'listener-form').exists()).toBe(false)
    const row = rowNamed(w, 'socks5')
    expect(sourceOf(row)).toBe('Panel')
    const sent = hub.fetch.mock.calls.filter(([p, i]) => p === '/entries' && i?.method === 'POST')
    const entry = JSON.parse(sent[0][1].body).entry
    // Sorted in schema order, on the first free port, direct (no rules).
    expect(Object.keys(entry)).toEqual(['name', 'address', 'protocol'])
    expect(entry.address).toBe('0.0.0.0:20000')
    expect(entry.rules).toBeUndefined()
    // The draft went with the save.
    expect(useEntryDraft('new').load()).toBeNull()
  })

  it("opens a preset in its short form, applies what was typed there, and keeps the operator's choice of form", async () => {
    const w = await mountView()
    await addFromPreset(w, 'vless-reality-vision')
    expect($(w, 'quick-fields').exists()).toBe(true)
    expect(w.find('[data-field="protocol.type"]').exists()).toBe(false)
    await $(w, 'quick-port').setValue('8443')
    await $(w, 'quick-site').setValue('www.example.org')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Add vless-reality')
    await confirmReview(w)
    const sent = hub.fetch.mock.calls.filter(([p, i]) => p === '/entries' && i?.method === 'POST')
    const entry = JSON.parse(sent[0][1].body).entry
    expect(entry.address).toBe('0.0.0.0:8443')
    expect(Object.keys(entry.protocol.reality_targets)).toEqual(['www.example.org'])
    expect(entry.protocol.reality_targets['www.example.org']).toMatchObject({ dest: 'www.example.org:443', vision: true })

    // The next preset opens short again, whatever the last one was left on.
    await addFromPreset(w, 'http')
    await $(w, 'form-all').trigger('click')
    await settle()
    expect($(w, 'quick-fields').exists()).toBe(false)
    await $(w, 'form-discard').trigger('click')
    await settle()
    await addFromPreset(w, 'socks5')
    expect($(w, 'quick-fields').exists()).toBe(true)
    // A listener that's already there opens short too, with its routing, and names what else it sets.
    await $(w, 'form-discard').trigger('click')
    await settle()
    await rowNamed(w, 'vless-reality').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect((w.get('[data-test="quick-site"]').element as HTMLInputElement).value).toBe('www.example.org')
    expect(w.find('[data-test="quick-fields"] [data-route="rules"]').exists()).toBe(true)
    expect($(w, 'form-besides').text()).toBe('Also set: Private key, Short IDs, Vision, User ID.')
    // All settings is the choice for this one only.
    await $(w, 'form-all').trigger('click')
    await settle()
    expect(w.find('[data-field="protocol.type"]').exists()).toBe(true)
    await $(w, 'form-close').trigger('click')
    await settle()
    await rowNamed(w, 'vless-reality').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect($(w, 'quick-fields').exists()).toBe(true)
  })

  it('opens every field of a listener with no short form, and of one with a draft', async () => {
    await hubWrite('/entries', 'POST', { entry: { ...socks('many', 1001), address: ['0.0.0.0:1001', '0.0.0.0:1002'] } })
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1003) })
    const w = await mountView()
    const open = async (name: string) => {
      await rowNamed(w, name).get('[data-test="action-edit"]').trigger('click')
      await settle()
    }
    await open('many')
    expect($(w, 'quick-fields').exists()).toBe(false)
    expect($(w, 'form-fewer').exists()).toBe(false)
    await open('edge')
    expect($(w, 'quick-fields').exists()).toBe(true)
    expect($(w, 'form-besides').text()).toBe('Also set: Username, Password.')
    // What a draft changed may be on a field the short form doesn't show.
    await w.get('[data-field="name"] input').setValue('edge-2')
    await $(w, 'form-close').trigger('click')
    await settle()
    await open('edge')
    expect($(w, 'form-draft').exists()).toBe(true)
    expect($(w, 'quick-fields').exists()).toBe(false)
    await $(w, 'form-fewer').trigger('click')
    await settle()
    expect($(w, 'quick-fields').exists()).toBe(true)
  })

  it('changes the routing from the short form', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-test="quick-fields"] [data-route-mode]').setValue('block')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.get('.review-dialog [data-test="summary"]').text()).toBe('Changes: Routing.')
    await confirmReview(w)
    const put = hub.fetch.mock.calls.find(([p, i]) => p === '/entries/1' && i?.method === 'PUT')!
    expect(JSON.parse(put[1].body).entry).toEqual({ ...socks('edge', 1001), rules: 'block-all' })
  })

  it('has nothing to review when a save changes nothing', async () => {
    // Keys in another order than the schema's: written again, it would be the same entry.
    const peer = { allowed_ips: ['10.77.0.2/32'], public_key: btoa('0123456789abcdef0123456789abcde2') }
    const protocol = { peers: [peer], type: 'wireguard', private_key: btoa('0123456789abcdef0123456789abcdef'), addresses: ['10.77.0.1/24'] }
    await hubWrite('/entries', 'POST', { entry: { rules: ['allow-all-direct'], protocol, address: '0.0.0.0:51820', name: 'awg' } })
    const w = await mountView()
    const edit = () => rowNamed(w, 'awg').get('[data-test="action-edit"]')
    await edit().trigger('click')
    await settle()
    await w.get('[data-field="name"] input').setValue('awg-2')
    await w.get('[data-field="name"] input').setValue('awg')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('dialog.review-dialog[open]').exists()).toBe(false)
    expect($(w, 'listener-form').exists()).toBe(false)
    expect($(w, 'apply-status-text').text()).toBe('No changes to save in awg.')
    expect(document.activeElement).toBe(edit().element)
    expect(hub.fetch.mock.calls.some(([p]) => p === '/entries/check')).toBe(false)
    expect(useEntryDraft('1', 'admin').load()).toBeNull()
    // It goes when the next form opens.
    await edit().trigger('click')
    await settle()
    expect($(w, 'apply-status-text').text()).toBe('')
  })

  it('a listener form reads the global default DNS from whichever source holds the settings (spec 28 B4)', async () => {
    const yaml = `- dns_group: lan\n  dns_servers: udp://192.168.1.1\n- global_settings:\n    default_dns:\n      servers: lan\n`
    await mockHubFetch('/config', { method: 'PUT', headers: { 'If-Match': '"0"' }, body: JSON.stringify({ custom_yaml: yaml }) })
    const w = await mountView()
    await addFromPreset(w, 'http')
    await $(w, 'form-all').trigger('click')
    await settle()
    const system = w.get('[data-route="dns"] [data-route-mode] option[value="system"]')
    expect(system.text()).toBe('Global default (lan)')
    expect(w.find('[data-route="dns"] [data-route-mode] option[value="resolver"]').exists()).toBe(true)
  })

  it('offers existing policy rule groups from GET entries as routing', async () => {
    const yaml = `- rule_group: streaming\n  rules:\n    - masks: example.com\n      action: allow\n- rule_source_group: files\n  rules:\n    - geo.srs\n`
    await mockHubFetch('/config', { method: 'PUT', headers: { 'If-Match': '"0"' }, body: JSON.stringify({ custom_yaml: yaml }) })
    const w = await mountView()
    await $(w, 'add-listener').trigger('click')
    await settle()
    expect($(w, 'route-streaming').exists()).toBe(true)
    // A rule-set group is used through a mask, never by name.
    expect($(w, 'route-files').exists()).toBe(false)
    await $(w, 'preset-http').setValue(true)
    await $(w, 'route-streaming').setValue(true)
    await w.find('.add').trigger('submit')
    await settle()
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    const sent = hub.fetch.mock.calls.filter(([p, i]) => p === '/entries' && i?.method === 'POST')
    expect(JSON.parse(sent[0][1].body).entry.rules).toEqual(['streaming'])
  })

  it("doesn't offer a disabled policy group", async () => {
    const group = (name: string) => ({ rule_group: name, rules: [{ masks: 'example.com', action: 'allow' }] })
    await hubWrite('/entries', 'POST', { entry: group('on') })
    await hubWrite('/entries', 'POST', { entry: group('off') })
    await hubWrite('/entries/2', 'PUT', { entry: group('off'), enabled: false })
    const w = await mountView()
    await $(w, 'add-listener').trigger('click')
    await settle()
    expect($(w, 'route-on').exists()).toBe(true)
    // shoes never sees a disabled row, so a listener naming it would be refused.
    expect($(w, 'route-off').exists()).toBe(false)
  })

  it('opens a certificate preset with the identity flagged and refuses to save it', async () => {
    const w = await mountView()
    await addFromPreset(w, 'trojan-tls')
    expect($(w, 'form-certificate').exists()).toBe(true)
    expect(w.find('[data-test="listener-form"] [aria-invalid="true"]').exists()).toBe(true)
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-dialog .review').exists()).toBe(false)
    expect(hub.fetch.mock.calls.some(([p]) => p === '/entries/check')).toBe(false)
  })

  it('disables, enables, moves and deletes through the review dialog', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('a', 1001) })
    await hubWrite('/entries', 'POST', { entry: socks('b', 1002) })
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'a'), 'toggle')
    await settle()
    expect(w.find('.review-title').text()).toBe('Disable a')
    await confirmReview(w)
    expect(rowNamed(w, 'a').find('[data-test="listener-disabled"]').exists()).toBe(true)
    // A disabled row can't go to YAML: the menu keeps the item, unavailable, and says why.
    expect(await rowMenu(rowNamed(w, 'a'))).toEqual(['toggle', '(up)', 'down', '(to-yaml)', 'delete'])
    await rowNamed(w, 'a').get('[data-test="row-menu"]').trigger('click')
    const toYaml = rowNamed(w, 'a').get('[data-test="action-to-yaml"]')
    expect(toYaml.attributes('aria-disabled')).toBe('true')
    expect(rowNamed(w, 'a').get(`#${toYaml.attributes('aria-describedby')}`).text()).toContain('Enable it first')
    await toYaml.trigger('click')
    await settle()
    expect(w.find('dialog.review-dialog[open]').exists()).toBe(false)
    await rowNamed(w, 'a').get('[role="menu"]').trigger('keydown', { key: 'Escape' })

    await chooseRowAction(rowNamed(w, 'a'), 'toggle')
    await settle()
    await confirmReview(w)
    expect(rowNamed(w, 'a').find('[data-test="listener-disabled"]').exists()).toBe(false)

    await chooseRowAction(rowNamed(w, 'b'), 'up')
    await settle()
    expect(w.find('.review-title').text()).toBe('Move b')
    await confirmReview(w)
    const panel = () => rowsOf(w).filter((r) => sourceOf(r) === 'Panel').map((r) => r.get('.listener-name').text())
    expect(panel()).toEqual(['b', 'a'])

    await chooseRowAction(rowNamed(w, 'a'), 'delete')
    await settle()
    expect(w.find('.review-title').text()).toBe('Delete a')
    await confirmReview(w)
    expect(panel()).toHaveLength(1)
    const revs = (await (await mockHubFetch('/config/revisions')).json()) as { message: string }[]
    expect(revs.map((r) => r.message).slice(0, 4)).toEqual(['Delete listener a', 'Move listener b', 'Enable listener a', 'Disable listener a'])
  })

  it('adds a TUN device through its own form when the hub has TUN forms', async () => {
    const old = await mountView()
    await $(old, 'add-listener').trigger('click')
    await settle()
    expect($(old, 'start-tun').exists()).toBe(false)
    old.unmount()

    const w = await mountView(['forms-listeners', 'forms-adopt', 'forms-server-all'])
    await $(w, 'add-listener').trigger('click')
    await settle()
    await $(w, 'start-tun').setValue(true)
    await w.find('.add').trigger('submit')
    await settle()
    const form = $(w, 'listener-form')
    expect(form.find('[data-field="device_name"] input').element).toHaveProperty('value', 'tun0')
    expect(form.find('[data-field="protocol.type"]').exists()).toBe(false)
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    const row = rowNamed(w, 'tun')
    expect(sourceOf(row)).toBe('Panel')
    const view = (await (await mockHubFetch('/entries')).json()) as EntriesView
    expect(view.rows.find((r) => r.name === 'tun')?.kind).toBe('tun')
    // It opens in the TUN form again.
    await row.get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect($(w, 'listener-form').find('[data-field="device_name"]').exists()).toBe(true)
  })

  it('adopts with the custom diff and the comments note, then sends it back with Edit as YAML', async () => {
    const w = await mountView()
    const custom = rowsOf(w).find((r) => sourceOf(r) === 'YAML editor')!
    await custom.get('[data-test="action-adopt"]').trigger('click')
    await settle()
    const dialog = w.get('.review-dialog')
    // The hub removes them: a panel entry has nowhere to keep comments.
    expect(dialog.get('[data-test="adopt-comments"]').text()).toContain('removed from the YAML text')
    // The first item: the comments at the top of the text are removed too.
    expect(dialog.get('[data-test="adopt-comments"]').text()).toContain("keep them. It is the first entry, so the comments at the top of the YAML are removed")
    // Unnamed: its default name follows its position.
    expect(dialog.get('[data-test="adopt-unnamed"]').text()).toContain('inbound-2')
    // The custom diff: the comment and the item leave the custom text.
    await showChanges(dialog)
    const diff = dialog.get('.diff-stub').text()
    const [before, after] = diff.split('=>')
    expect(before).toContain('# Custom entries')
    expect(after).not.toContain('# Custom entries')
    expect(after).toContain('# managed: 1')
    await confirmReview(w)
    const adopted = rowsOf(w).find((r) => sourceOf(r) === 'Panel')!
    expect(adopted.text()).toContain('Shadowsocks')
    expect(rowsOf(w).some((r) => sourceOf(r) === 'YAML editor')).toBe(false)
    // Unnamed: its form opens, to give it a name.
    expect($(w, 'listener-form').exists()).toBe(true)
    await $(w, 'form-close').trigger('click')
    await settle()

    await chooseRowAction(rowsOf(w)[0], 'to-yaml')
    await settle()
    expect(w.find('.review-title').text()).toContain('to the YAML editor')
    await confirmReview(w)
    expect(rowsOf(w).map((r) => sourceOf(r))).toEqual(['YAML editor'])
  })

  it('opens the adopt dialog, and a row review after it', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    const w = await mountView()
    const isOpen = () => w.findAll('dialog.review-dialog').filter((d) => (d.element as HTMLDialogElement).open).map((d) => d.find('.review-title').text())
    const custom = rowsOf(w).find((r) => sourceOf(r) === 'YAML editor')!
    await custom.get('[data-test="action-adopt"]').trigger('click')
    await settle()
    expect(isOpen()).toEqual([expect.stringContaining('Adopt')])
    // Behind a panel row, its default name doesn't change: the note says so instead of "X becomes X".
    expect(w.get('[data-test="adopt-unnamed"]').text()).toContain('which adopting keeps')
    await w.get('dialog.review-dialog[open] [data-test="cancel"]').trigger('click')
    await settle()
    expect(isOpen()).toEqual([])
    await chooseRowAction(rowNamed(w, 'edge'), 'toggle')
    await settle()
    expect(isOpen()).toEqual([expect.stringContaining('Disable edge')])
  })

  it('keeps the form on 412', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    const name = w.get('[data-test="listener-form"] [data-field="name"] input')
    await name.setValue('edge-2')
    // Someone else applies meanwhile.
    await hubWrite('/entries', 'POST', { entry: socks('other', 1002) })

    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    // The form stays open with the operator's values and says someone else applied.
    expect($(w, 'listener-form').exists()).toBe(true)
    expect((w.get('[data-test="listener-form"] [data-field="name"] input').element as HTMLInputElement).value).toBe('edge-2')
    expect($(w, 'form-stale').text()).toContain('revision 2')
    expect(w.find('.review-dialog .review').exists()).toBe(false)
    // The list reloads on request.
    await $(w, 'form-reload').trigger('click')
    await settle()
    expect(rowNamed(w, 'other')).toBeDefined()

    // The next save uses the fresh revision.
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    expect($(w, 'listener-form').exists()).toBe(false)
    expect(rowNamed(w, 'edge-2')).toBeDefined()
    const puts = hub.fetch.mock.calls.filter(([p, i]) => p === '/entries/1' && i?.method === 'PUT')
    expect(puts.map(([, i]) => i.headers['If-Match'])).toEqual(['"1"', '"2"'])
  })

  it('keeps an unsaved edit as a draft, restores it and clears it on discard', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-test="listener-form"] [data-field="name"] input').setValue('edge-draft')
    await $(w, 'form-close').trigger('click')
    await settle()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect($(w, 'form-draft').exists()).toBe(true)
    expect((w.get('[data-test="listener-form"] [data-field="name"] input').element as HTMLInputElement).value).toBe('edge-draft')
    await $(w, 'form-discard').trigger('click')
    await settle()
    expect(useEntryDraft('1', 'admin').load()).toBeNull()
  })

  it("survives a 412 and a page reload, and offers a draft whose row changed since", async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-test="listener-form"] [data-field="name"] input').setValue('mine')
    // Someone else edits this very row, then the save is a 412.
    await hubWrite('/entries/1', 'PUT', { entry: socks('theirs', 1001) })
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    expect($(w, 'form-stale').text()).toContain('over it. This entry was changed in that revision too')
    w.unmount()

    // A reload finds the draft under the row id, and doesn't apply it over their change.
    const again = await mountView()
    await rowNamed(again, 'theirs').get('[data-test="action-edit"]').trigger('click')
    await settle()
    const input = () => (again.get('[data-test="listener-form"] [data-field="name"] input').element as HTMLInputElement).value
    expect($(again, 'form-draft-conflict').exists()).toBe(true)
    expect(input()).toBe('theirs')
    await $(again, 'use-draft').trigger('click')
    await settle()
    expect(input()).toBe('mine')
    expect($(again, 'form-draft-conflict').exists()).toBe(false)
    // Kept, now based on the row as it is: the next open restores it silently.
    await $(again, 'form-close').trigger('click')
    await settle()
    await rowNamed(again, 'theirs').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect($(again, 'form-draft-conflict').exists()).toBe(false)
    expect($(again, 'form-draft').exists()).toBe(true)
    expect(input()).toBe('mine')
  })

  it('holds the form read-only until the operator chooses what to do with a conflicting draft', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    useEntryDraft('1', 'admin').save({ base: { live: 0, entry: socks('old', 1) }, entry: socks('mine', 1001) })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    // The warning names the listener the draft was written for, beside the current one.
    expect($(w, 'form-draft-conflict').text()).toContain('old')
    expect($(w, 'form-draft-conflict').text()).toContain('edge')
    const body = w.get('[data-test="form-body"]')
    expect(body.attributes('inert')).toBeDefined()
    expect(body.attributes('aria-describedby')).toBe('form-draft-conflict')
    expect($(w, 'form-save').attributes('disabled')).toBeDefined()
    // The Save at the form's end waits for the same choice.
    expect($(w, 'form-save-end').attributes('disabled')).toBeDefined()
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-dialog .review').exists()).toBe(false)
    expect(useEntryDraft('1', 'admin').load()).not.toBeNull()
    await $(w, 'use-draft').trigger('click')
    await settle()
    expect(w.get('[data-test="form-body"]').attributes('inert')).toBeUndefined()
    expect($(w, 'form-save').attributes('disabled')).toBeUndefined()
    expect($(w, 'form-save-end').attributes('disabled')).toBeUndefined()
  })

  it('returns focus only when the review dialog closes, after an unconfirmed save', async () => {
    await mockHubFetch('/config', { method: 'PUT', headers: { 'If-Match': '"0"' }, body: JSON.stringify({ custom_yaml: '# mock: silent\n' }) })
    const w = await mountView()
    ;($(w, 'add-listener').element as HTMLElement).focus()
    await addFromPreset(w, 'http')
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    // 202: the dialog stays open on its outcome; focus mustn't go behind the modal.
    expect(w.find('[data-test="outcome-unconfirmed"]').exists()).toBe(true)
    expect(document.activeElement).not.toBe($(w, 'add-listener').element)
    await w.get('.review-dialog [data-test="close"]').trigger('click')
    await settle()
    expect(document.activeElement).toBe($(w, 'add-listener').element)
  })

  it('drops a conflicting draft on request', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    useEntryDraft('1', 'admin').save({ base: { live: 0, entry: socks('old', 1) }, entry: socks('mine', 1001) })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await $(w, 'drop-draft').trigger('click')
    await settle()
    expect(useEntryDraft('1', 'admin').load()).toBeNull()
  })

  it('drops drafts older than 24 hours when the list loads', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'))
    useEntryDraft('1', 'admin').save({ base: { live: 1, entry: socks('edge', 1001) }, entry: socks('stale', 1001) })
    vi.setSystemTime(new Date('2026-11-02T00:00:01Z'))
    await mountView()
    vi.useRealTimers()
    expect(localStorage.length).toBe(0)
  })

  it("drops drafts whose row is gone when the list loads, and never shows another user's", async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    useEntryDraft('9', 'admin').save({ base: null, entry: { password: 'secret' } })
    useEntryDraft('1', 'admin').save({ base: { live: 1, entry: socks('edge', 1001) }, entry: socks('edge-x', 1001) })
    useEntryDraft('new', 'bob').save({ base: null, entry: socks('bobs', 1) })
    const w = await mountView()
    expect(useEntryDraft('9', 'admin').load()).toBeNull()
    expect(useEntryDraft('1', 'admin').load()).not.toBeNull()
    expect($(w, 'new-draft').exists()).toBe(false)
  })

  it('moves focus to the form heading on open and back to the opener on close', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    await hubWrite('/entries', 'POST', { entry: socks('gone', 1002) })
    const w = await mountView()
    const edit = rowNamed(w, 'edge').get('[data-test="action-edit"]')
    ;(edit.element as HTMLElement).focus()
    await edit.trigger('click')
    await settle()
    expect(document.activeElement?.id).toBe('listener-form-title')
    await $(w, 'form-close').trigger('click')
    await settle()
    expect(document.activeElement).toBe(rowNamed(w, 'edge').get('[data-test="action-edit"]').element)

    // Add listener gets focus back after a new listener's form closes.
    await addFromPreset(w, 'http')
    expect(document.activeElement?.id).toBe('listener-form-title')
    await $(w, 'form-close').trigger('click')
    await settle()
    expect(document.activeElement).toBe($(w, 'add-listener').element)

    // Deleted while its form is open: the form closes and focus goes to the list heading.
    const gone = rowNamed(w, 'gone').get('[data-test="action-edit"]')
    ;(gone.element as HTMLElement).focus()
    await gone.trigger('click')
    await settle()
    await chooseRowAction(rowNamed(w, 'gone'), 'delete')
    await settle()
    await confirmReview(w)
    expect($(w, 'listener-form').exists()).toBe(false)
    expect(document.activeElement?.classList.contains('card-title')).toBe(true)
  })

  it('counts a port range whole, and notes the borrowed Reality dest', async () => {
    await hubWrite('/entries', 'POST', { entry: { name: 'wide', address: '0.0.0.0:10000-30000', protocol: { type: 'socks' } } })
    const w = await mountView()
    await addFromPreset(w, 'vless-reality-vision')
    // The short form says it under the site; the full form keeps the preset's note.
    expect(($(w, 'quick-site').element as HTMLInputElement).value).toBe('www.google.com')
    expect($(w, 'form-preset-note').exists()).toBe(false)
    await $(w, 'form-all').trigger('click')
    await settle()
    expect($(w, 'form-preset-note').text()).toContain('www.google.com')
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    const sent = hub.fetch.mock.calls.filter(([p, i]) => p === '/entries' && i?.method === 'POST')
    expect(JSON.parse(sent[0][1].body).entry.address).toBe('0.0.0.0:30001')
  })

  it('is a lazy route behind forms-listeners', async () => {
    const { default: router } = await import('../../router')
    const route = router.getRoutes().find((r) => r.name === 'listeners')!
    expect(route.path).toBe('/listeners')
    expect(route.meta.feature).toBe('forms-listeners')
    expect(typeof route.components?.default).toBe('function')
  })
})

describe('ListenersView: stale saves and focus after review', () => {
  it('names the row in a stale save when the newer revision changed it, and only then', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    const w = await mountView()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-test="listener-form"] [data-field="name"] input').setValue('edge-2')
    await hubWrite('/entries', 'POST', { entry: socks('other', 1002) })
    await expectStaleSave(w, false)
    await $(w, 'form-reload').trigger('click')
    await settle()
    await hubWrite('/entries/1', 'PUT', { entry: socks('theirs', 1001) })
    await expectStaleSave(w, true)
  })

  it('returns focus to Save after Escape or Cancel, and to the row after Apply', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    const w = await mountView()
    const edit = () => rowsOf(w).find((r) => r.find('[data-test="action-edit"]').exists())!.get('[data-test="action-edit"]').element
    ;(edit() as HTMLElement).focus()
    await rowNamed(w, 'edge').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-test="listener-form"] [data-field="name"] input').setValue('edge-2')
    await expectSaveFocusReturn(w, edit)
  })

  it('returns focus to a row\'s menu button after an action from its menu, or to the list heading once its row is gone', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    await hubWrite('/entries', 'POST', { entry: socks('gone', 1002) })
    const w = await mountView()
    const menuButton = (name: string) => rowNamed(w, name).get('[data-test="row-menu"]').element
    await chooseRowAction(rowNamed(w, 'edge'), 'toggle')
    await settle()
    await w.get('dialog.review-dialog[open]').trigger('cancel')
    await settle()
    // The menu's items are gone; its button opened the review.
    expect(document.activeElement).toBe(menuButton('edge'))

    await chooseRowAction(rowNamed(w, 'gone'), 'delete')
    await settle()
    await confirmReview(w)
    expect(rowNamed(w, 'gone')).toBeUndefined()
    expect(document.activeElement?.classList.contains('card-title')).toBe(true)
  })

  it('keyboard only: opens a row\'s menu, chooses Delete, and Escape puts focus back on the menu button', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('edge', 1001) })
    const w = await mountView()
    const button = rowNamed(w, 'edge').get('[data-test="row-menu"]')
    ;(button.element as HTMLElement).focus()
    // ArrowUp opens the menu on its last item, Delete.
    await button.trigger('keydown', { key: 'ArrowUp' })
    await settle()
    expect(document.activeElement).toBe(rowNamed(w, 'edge').get('[data-test="action-delete"]').element)
    await rowNamed(w, 'edge').get('[data-test="action-delete"]').trigger('keydown', { key: 'Enter' })
    await settle()
    expect(w.find('.review-title').text()).toBe('Delete edge')
    await w.get('dialog.review-dialog[open]').trigger('cancel')
    await settle()
    expect(document.activeElement).toBe(rowNamed(w, 'edge').get('[data-test="row-menu"]').element)
  })

  it('keeps focus on a moved row\'s menu button', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('a', 1001) })
    await hubWrite('/entries', 'POST', { entry: socks('b', 1002) })
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'b'), 'up')
    await settle()
    expect(w.find('.review-title').text()).toBe('Move b')
    await confirmReview(w)
    const panel = rowsOf(w).filter((r) => sourceOf(r) === 'Panel').map((r) => r.get('.listener-name').text())
    expect(panel).toEqual(['b', 'a'])
    // The same row, now first: its Move up is unavailable, and focus is on its menu button.
    expect(document.activeElement).toBe(rowNamed(w, 'b').get('[data-test="row-menu"]').element)
    expect(await rowMenu(rowNamed(w, 'b'))).toEqual(['toggle', '(up)', 'down', 'to-yaml', 'delete'])
  })
})

describe('ListenersView: apply results', () => {
  const status = (w: W) => w.get('[data-test="apply-status-text"]').text()
  const liveId = async () => ((await (await mockHubFetch('/entries')).json()) as EntriesView).live

  it('shows the revision and the outcome after a form apply, without taking focus', async () => {
    const w = await mountView()
    expect(status(w)).toBe('')
    const add = $(w, 'add-listener').element as HTMLElement
    add.focus()
    await addFromPreset(w, 'socks5')
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    // A new listener says what runs (spec 35); any other change says the revision.
    expect(status(w)).toBe('socks5 is running on 0.0.0.0:20000.')
    expect(w.get('[data-test="apply-status-text"]').attributes('role')).toBe('status')
    // Focus went where the review sends it, not to the status.
    expect(document.activeElement).toBe($(w, 'add-listener').element)
    // Dismissed, focus lands on the page heading rather than on nothing.
    await $(w, 'apply-status-dismiss').trigger('click')
    await settle()
    expect(status(w)).toBe('')
    expect(document.activeElement?.classList.contains('card-title') || document.activeElement?.classList.contains('page-title')).toBe(true)
  })

  it('shows it after a row action too, and clears it when the next review opens', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('a', 1001) })
    const w = await mountView()
    await chooseRowAction(rowNamed(w, 'a'), 'toggle')
    await settle()
    await confirmReview(w)
    expect(status(w)).toBe(`Applied revision ${await liveId()}. shoes confirmed it.`)
    // A new review clears the old result.
    await chooseRowAction(rowNamed(w, 'a'), 'delete')
    await settle()
    expect(status(w)).toBe('')
    await confirmReview(w)
    expect(status(w)).toBe(`Applied revision ${await liveId()}. shoes confirmed it.`)
  })

  it('says a new listener in words in the review, and the settings an edit changes', async () => {
    const w = await mountView()
    await addFromPreset(w, 'vless-reality-vision')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.get('.review-dialog [data-test="summary"]').text()).toBe('VLESS · Reality · Vision, listening on 0.0.0.0:20000.')
    // The YAML waits behind Show changes.
    expect(w.find('.review-dialog .diff-stub').exists()).toBe(false)
    await confirmReview(w)

    await rowNamed(w, 'vless-reality').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.get('[data-field="name"] input').setValue('edge')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-title').text()).toBe('Save edge')
    expect(w.get('.review-dialog [data-test="summary"]').text()).toBe('Changes: Name.')
    await confirmReview(w)
    // An edit says the revision, and offers nothing next.
    expect(status(w)).toBe(`Applied revision ${await liveId()}. shoes confirmed it.`)
    expect($(w, 'next-share').exists()).toBe(false)
  })

  it("offers a new listener's link and QR code from the status line, and sharing it with users", async () => {
    const w = await mountView(['forms-listeners', 'forms-adopt', 'share-links', 'users'])
    await addFromPreset(w, 'socks5')
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    expect(status(w)).toBe('socks5 is running on 0.0.0.0:20000.')
    expect($(w, 'next-share').text()).toBe('Show link and QR code…')
    expect($(w, 'next-users').text()).toBe('Share with users…')
    expect($(w, 'next-clients').exists()).toBe(false)

    await $(w, 'next-share').trigger('click')
    await settle()
    await vi.dynamicImportSettled()
    await settle()
    expect(w.get('.share-dialog #share-title').text()).toBe('Link and QR code for socks5')
    // With users on, the single link says what it is (spec 35).
    expect(w.get('.share-dialog [data-test="share-own"]').text()).toContain("This is the listener's own password")
    await w.get('.share-dialog [data-test="share-close"]').trigger('click')
    await settle()

    await $(w, 'next-users').trigger('click')
    await settle()
    expect(w.get('.lu-dialog').text()).toContain('Share socks5 with users')
    await w.get('.lu-dialog [data-test="lu-share"]').trigger('click')
    await settle()

    // Dismissed, the offer goes with it.
    await $(w, 'apply-status-dismiss').trigger('click')
    await settle()
    expect($(w, 'next-share').exists()).toBe(false)
  })

  it('offers only what the hub can do, and nothing after a failed apply', async () => {
    const w = await mountView()
    await addFromPreset(w, 'socks5')
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    // No share links and no users on this hub: the line says what runs, with no buttons.
    expect(status(w)).toBe('socks5 is running on 0.0.0.0:20000.')
    expect(w.find('[data-test="apply-status"] .status-actions').exists()).toBe(false)
  })

  it("offers an AmneziaWG listener's configs and QR codes", async () => {
    const w = await mountView(['forms-listeners', 'forms-adopt', 'share-links', 'wireguard-clients'])
    await addFromPreset(w, 'amneziawg')
    await $(w, 'client-name').setValue('phone')
    await $(w, 'add-client').trigger('click')
    await settle()
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    expect(status(w)).toMatch(/^amneziawg is running on 0\.0\.0\.0:\d+\.$/)
    expect($(w, 'next-clients').text()).toBe('Configs and QR codes')
    expect($(w, 'next-share').exists()).toBe(false)
    await $(w, 'next-clients').trigger('click')
    await settle()
    await vi.dynamicImportSettled()
    await settle()
    expect(w.find('.clients-dialog').exists()).toBe(true)
  })
})

describe('ListenersView: sharing with users from the row', () => {
  const FEATURES = ['forms-listeners', 'share-links', 'users', 'wireguard-clients']
  const wide = (matches: boolean) => vi.stubGlobal('matchMedia', () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }))
  const buttons = (w: W, name: string) => rowNamed(w, name).findAll('.listener-actions > button').map((b) => b.attributes('data-test'))
  const awg = {
    name: 'awg',
    address: '0.0.0.0:51820',
    protocol: { type: 'wireguard', private_key: btoa('0123456789abcdef0123456789abcdef'), addresses: ['10.77.0.1/24'], peers: [] },
    rules: ['allow-all-direct'],
  }
  afterEach(() => vi.unstubAllGlobals())

  it('is a button in a wide list, and in the menu in a narrow one or beside the form', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('a', 20001) })
    wide(true)
    const w = await mountView(FEATURES)
    expect(buttons(w, 'a')).toEqual(['action-share', 'action-users', 'action-edit'])
    expect(rowNamed(w, 'a').get('[data-test="action-users"]').text()).toBe('Share with users…')
    expect(await rowMenu(rowNamed(w, 'a'))).not.toContain('users')
    await rowNamed(w, 'a').get('[data-test="action-users"]').trigger('click')
    await settle()
    expect(w.get('.lu-title').text()).toBe('Share a with users')
    expect(document.activeElement).not.toBe(document.body)
    await w.get('.lu-actions .ui-btn').trigger('click')
    await rowNamed(w, 'a').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect(buttons(w, 'a')).toEqual(['action-share', 'action-edit'])
    expect(await rowMenu(rowNamed(w, 'a'))).toContain('users')
    w.unmount()

    wide(false)
    const phone = await mountView(FEATURES)
    expect(buttons(phone, 'a')).toEqual(['action-share', 'action-edit'])
    expect(await rowMenu(rowNamed(phone, 'a'))).toContain('users')
  })

  it('is Users… on one that is shared, beside Clients only where there is room', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('a', 20001) })
    await hubWrite('/entries', 'POST', { entry: awg })
    await hubWrite('/entries/1/users', 'POST', { shared: true, ports: { first: 21000, last: 21009 } })
    await hubWrite('/entries/2/users', 'POST', { shared: true })
    wide(true)
    const w = await mountView(FEATURES)
    expect(buttons(w, 'a')).toEqual(['action-users', 'action-edit'])
    expect(rowNamed(w, 'a').get('[data-test="action-users"]').text()).toBe('Users…')
    expect(buttons(w, 'awg')).toEqual(['action-clients', 'action-users', 'action-edit'])
    w.unmount()
    wide(false)
    const phone = await mountView(FEATURES)
    expect(buttons(phone, 'a')).toEqual(['action-users', 'action-edit'])
    expect(buttons(phone, 'awg')).toEqual(['action-clients', 'action-edit'])
    expect(await rowMenu(rowNamed(phone, 'awg'))).toContain('users')
  })
})

describe('ListenersView: an edited row\'s draft', () => {
  it('shows in the list after a reload, with Resume and Discard', async () => {
    await hubWrite('/entries', 'POST', { entry: { name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' } } })
    await expectRowDraft({ page: 'listeners', id: 1, mount: () => mountView(), row: (w) => rowNamed(w, 'edge') })
  })
})

// spec 29: a listener's share links, from the hub, as QR codes and masked links.
describe('ListenersView: share', () => {
  const FEATURES = ['forms-listeners', 'forms-adopt', 'share-links']
  const dialog = (w: W) => w.find('.share-dialog')
  async function openShare(w: W, name: string) {
    await rowNamed(w, name).get('[data-test="action-share"]').trigger('click')
    // The dialog's chunk loads on the first Share.
    for (let i = 0; i < 4; i++) await settle()
    await vi.dynamicImportSettled()
    await settle()
  }
  const shareCalls = () => hub.fetch.mock.calls.filter(([p]) => String(p).endsWith('/share'))

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true
    }
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false
    }
  })

  it('offers Share only when the hub makes links, and not for a disabled listener', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('a', 20001) })
    const without = await mountView()
    expect(rowNamed(without, 'a').find('[data-test="action-share"]').exists()).toBe(false)
    expect(await rowMenu(rowNamed(without, 'a'))).not.toContain('share')
    without.unmount()

    // A button on the row, so it isn't in the menu as well.
    const on = await mountView(FEATURES)
    expect(rowNamed(on, 'a').get('[data-test="action-share"]').text()).toBe('Show link and QR code…')
    expect(await rowMenu(rowNamed(on, 'a'))).toEqual(['toggle', '(up)', '(down)', 'to-yaml', 'delete'])
    on.unmount()

    // Disabled, it's in the menu, with the reason.
    await hubWrite('/entries/1', 'PUT', { entry: socks('a', 20001), enabled: false })
    const w = await mountView(FEATURES)
    expect(await rowMenu(rowNamed(w, 'a'))).toEqual(['toggle', '(up)', '(down)', '(share)', '(to-yaml)', 'delete'])
    await rowNamed(w, 'a').get('[data-test="row-menu"]').trigger('click')
    const item = rowNamed(w, 'a').get('[data-test="action-share"]')
    expect(rowNamed(w, 'a').get(`#${item.attributes('aria-describedby')}`).text()).toContain('Enable the listener first')
  })

  it('asks for the address, then shows a QR code and a masked link per credential', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('a', 20001) })
    const w = await mountView(FEATURES)
    await openShare(w, 'a')
    expect(dialog(w).get('#share-title').text()).toBe('Link and QR code for a')
    // No users on this hub: nothing to say about them.
    expect(w.find('[data-test="share-own"]').exists()).toBe(false)
    // jsdom's page is on localhost: no address to start from, and no request yet.
    expect((dialog(w).get('[data-test="share-host"]').element as HTMLInputElement).value).toBe('')
    expect(dialog(w).find('[data-test="share-need-host"]').exists()).toBe(true)
    expect(shareCalls()).toHaveLength(0)

    // The typed address waits a moment before it is sent. Real time, not fake timers: Vue ignores
    // an event older than its listener, and fake time would date the links' listeners wrongly.
    await dialog(w).get('[data-test="share-host"]').setValue('vpn.example.com')
    expect(shareCalls()).toHaveLength(0)
    await new Promise((r) => setTimeout(r, 350))
    await settle()
    expect(JSON.parse(String(shareCalls()[0][1]!.body))).toEqual({ host: 'vpn.example.com' })
    const link = dialog(w).get('[data-test="share-link"]')
    const qr = link.get('[data-test="share-qr"]')
    expect(qr.attributes('role')).toBe('img')
    // The code's name says whose it is, never the link.
    expect(qr.attributes('aria-label')).toBe('QR code to connect to a')
    const uri = link.get('[data-test="share-uri"]')
    expect((uri.element as HTMLInputElement).value).toBe('socks://u:p@vpn.example.com:20001#a')
    expect(uri.attributes('type')).toBe('password')
    await dialog(w).get('[data-test="share-show"]').trigger('click')
    await settle()
    expect(dialog(w).get('[data-test="share-uri"]').attributes('type')).toBe('text')
    // SOCKS has no certificate: no self-signed switch.
    expect(dialog(w).find('[data-test="share-insecure"]').exists()).toBe(false)
    // The address is remembered in this browser; the link is not.
    expect(localStorage.getItem('shoes-panel:share-host')).toBe('vpn.example.com')
    expect(JSON.stringify({ ...localStorage })).not.toContain('socks://')

    // Close: the links are dropped and focus is back on the row's button.
    await dialog(w).get('[data-test="share-close"]').trigger('click')
    await settle()
    expect(dialog(w).find('[data-test="share-link"]').exists()).toBe(false)
    expect(document.activeElement).toBe(rowNamed(w, 'a').get('[data-test="action-share"]').element)

    // Opened again: the remembered address, fetched at once, masked again.
    await openShare(w, 'a')
    expect((dialog(w).get('[data-test="share-host"]').element as HTMLInputElement).value).toBe('vpn.example.com')
    expect(dialog(w).get('[data-test="share-uri"]').attributes('type')).toBe('password')
  })

  it('offers the self-signed switch for a TLS listener, names what was assumed and what has no link', async () => {
    localStorage.setItem('shoes-panel:share-host', 'vpn.example.com')
    const trojan = { name: 't', address: '0.0.0.0:20002', protocol: { type: 'tls', default_tls_target: { cert: 'c.crt', key: 'c.key', protocol: { type: 'trojan', password: 'pw' } } } }
    await hubWrite('/entries', 'POST', { entry: trojan })
    await hubWrite('/entries', 'POST', { entry: { name: 's', address: '0.0.0.0:20003', protocol: { type: 'snell', password: 'pw' } } })
    const w = await mountView(FEATURES)
    await openShare(w, 't')
    expect((dialog(w).get('[data-test="share-uri"]').element as HTMLInputElement).value).toContain('security=tls&sni=vpn.example.com&fp=chrome&type=tcp')
    expect(dialog(w).findAll('[data-test="share-assumed"]').map((p) => p.text().slice(0, 24))).toEqual(['The listener names no se', 'The link asks the client'])
    await dialog(w).get('[data-test="share-insecure"]').setValue(true)
    await settle()
    expect((dialog(w).get('[data-test="share-uri"]').element as HTMLInputElement).value).toContain('allowInsecure=1')
    // A bad port asks for nothing and says so.
    await dialog(w).get('[data-test="share-port"]').setValue('99999')
    expect(dialog(w).get('#share-port-help').text()).toBe('Use a port from 1 to 65535.')
    await dialog(w).get('[data-test="share-close"]').trigger('click')
    await settle()

    await openShare(w, 's')
    expect(dialog(w).find('[data-test="share-link"]').exists()).toBe(false)
    expect(dialog(w).get('[data-test="share-unsupported"]').text()).toContain('snell has no share link that client apps agree on')
  })

  it('shares a YAML editor listener without adopting it', async () => {
    localStorage.setItem('shoes-panel:share-host', 'vpn.example.com')
    const custom = '- name: edge\n  address: 0.0.0.0:2083\n  protocol:\n    type: socks\n    username: u\n    password: p\n'
    await hubWrite('/config', 'PUT', { custom_yaml: custom, message: 'hand-written' })
    const w = await mountView(FEATURES)
    const row = rowNamed(w, 'edge')
    expect(sourceOf(row)).toBe('YAML editor')
    // Beside Adopt, since the row has no More menu.
    expect(row.find('[data-test="action-adopt"]').exists()).toBe(true)
    await row.get('[data-test="action-share"]').trigger('click')
    for (let i = 0; i < 4; i++) await settle()
    await vi.dynamicImportSettled()
    await settle()
    const [path, init] = shareCalls()[0]
    expect(path).toBe('/entries/share')
    expect(JSON.parse(String(init!.body))).toEqual({ index: 0, host: 'vpn.example.com' })
    expect(new Headers(init!.headers).get('If-Match')).toMatch(/^"\d+"$/)
    expect((dialog(w).get('[data-test="share-uri"]').element as HTMLInputElement).value).toBe('socks://u:p@vpn.example.com:2083#edge')
    // Without the feature the row offers Adopt only.
    w.unmount()
    const plain = await mountView()
    expect(rowNamed(plain, 'edge').find('[data-test="action-share"]').exists()).toBe(false)
  })

  it('shows the hub’s refusal of an address', async () => {
    localStorage.setItem('shoes-panel:share-host', 'not a host')
    await hubWrite('/entries', 'POST', { entry: socks('a', 20001) })
    const w = await mountView(FEATURES)
    await openShare(w, 'a')
    expect(dialog(w).get('[data-test="share-error"]').text()).toContain('host must be a hostname or an IP address')
    expect(dialog(w).find('[data-test="share-link"]').exists()).toBe(false)
  })
})

// spec 32, stage 2: a WireGuard listener's clients.
describe('ListenersView: WireGuard clients', () => {
  const FEATURES = ['forms-listeners', 'forms-adopt', 'share-links', 'wireguard-clients']
  const listener = { name: 'awg', address: '0.0.0.0:51820', protocol: { type: 'wireguard', private_key: btoa('0123456789abcdef0123456789abcdef'), addresses: ['10.77.0.1/24'], peers: [] }, rules: ['allow-all-direct'] }
  const dialog = (w: W) => w.find('.clients-dialog')
  const clientRows = (w: W) => dialog(w).findAll('[data-test="client"]')
  const labels = (w: W) => clientRows(w).map((r) => r.get('[data-test="client-label"]').text())
  const entriesNow = async () => ((await (await mockHubFetch('/entries')).json()) as EntriesView).rows
  const peersNow = async () => ((await entriesNow())[0].entry!.protocol as { peers: { public_key: string }[] }).peers

  /** A listener with clients of these names, as the hub makes them. */
  async function seed(...names: string[]) {
    let entry: object = listener
    for (const name of names) {
      const res = await mockHubFetch('/wireguard-clients', { method: 'POST', body: JSON.stringify({ entry, name }) })
      entry = ((await res.json()) as { entry: object }).entry
    }
    await hubWrite('/entries', 'POST', { entry })
  }
  async function chunks() {
    for (let i = 0; i < 4; i++) await settle()
    await vi.dynamicImportSettled()
    await settle()
  }
  async function openClients(w: W, name = 'awg') {
    const button = rowNamed(w, name).get('[data-test="action-clients"]')
    ;(button.element as HTMLElement).focus()
    await button.trigger('click')
    await chunks()
  }

  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true
    }
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false
    }
    localStorage.setItem('shoes-panel:share-host', 'vpn.example.com')
  })

  it('are on a WireGuard listener only, in place of Share', async () => {
    await seed('phone')
    await hubWrite('/entries', 'POST', { entry: socks('a', 20001) })
    const w = await mountView(FEATURES)
    expect(rowNamed(w, 'a').find('[data-test="action-clients"]').exists()).toBe(false)
    expect(rowNamed(w, 'a').find('[data-test="action-share"]').exists()).toBe(true)
    expect(rowNamed(w, 'awg').find('[data-test="action-share"]').exists()).toBe(false)
    expect(await rowMenu(rowNamed(w, 'awg'))).not.toContain('share')
    await openClients(w)
    expect(dialog(w).get('#clients-title').text()).toBe('Clients of awg')
    expect(labels(w)).toEqual(['phone'])
    expect(clientRows(w)[0].text()).toContain('10.77.0.2/32')
    await dialog(w).get('[data-test="clients-close"]').trigger('click')
    await settle()
    expect(dialog(w).find('.clients').exists()).toBe(false)
    expect(document.activeElement).toBe(rowNamed(w, 'awg').get('[data-test="action-clients"]').element)
    w.unmount()
    const without = await mountView(['forms-listeners', 'share-links'])
    expect(rowNamed(without, 'awg').find('[data-test="action-clients"]').exists()).toBe(false)
  })

  it('come with an imported server, by name', async () => {
    const w = await mountView(FEATURES)
    await w.get('[data-test="add-listener"]').trigger('click')
    await settle()
    await w.get('[data-test="start-import"]').setValue(true)
    await w.get('[data-test="conf-text"]').setValue(SERVER_CONF)
    await w.get('.add').trigger('submit')
    await chunks()
    expect(w.get('[data-test="form-import-notes"]').text()).toContain('PostUp, PostDown')
    await w.get('[data-test="form-save"]').trigger('click')
    await chunks()
    await w.get('.review-dialog [data-test="confirm"]').trigger('click')
    await chunks()
    await openClients(w, 'amneziawg')
    expect(labels(w)).toEqual(['phone', 'peer2'])
    expect((await peersNow()).map((p) => p.public_key)).toEqual([PHONE.public, LAPTOP.public])
  })

  it('shows one client’s config: a code, and the text only when asked for', async () => {
    await seed('phone', 'laptop')
    const w = await mountView(FEATURES)
    await openClients(w)
    await clientRows(w)[1].get('[data-test="client-show"]').trigger('click')
    await chunks()
    const share = w.get('.share-dialog')
    expect(share.get('#share-title').text()).toBe('Config for laptop')
    const call = hub.fetch.mock.calls.find(([p]) => String(p).endsWith('/share'))!
    expect(JSON.parse(String(call[1]!.body))).toEqual({ host: 'vpn.example.com', client: (await peersNow())[1].public_key })
    expect(share.findAll('[data-test="share-config"]')).toHaveLength(1)
    expect(share.get('[data-test="share-qr"]').attributes('aria-label')).toBe('QR code to connect to awg, laptop')
    expect(share.text()).not.toContain('PrivateKey')
    await share.get('[data-test="share-show"]').trigger('click')
    await settle()
    expect(share.get('[data-test="share-conf"]').text()).toContain('Address = 10.77.0.3/32')

    const saved: string[] = []
    const make = vi.fn(() => 'blob:x')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: make, revokeObjectURL: vi.fn() }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download)
    })
    await share.get('[data-test="share-download"]').trigger('click')
    expect(saved).toEqual(['laptop.conf'])
    expect(make).toHaveBeenCalledTimes(1)
    click.mockRestore()
    vi.unstubAllGlobals()

    // Closed: the config is gone from the page, and Clients is still open beneath.
    await share.get('[data-test="share-close"]').trigger('click')
    await settle()
    expect(w.find('[data-test="share-config"]').exists()).toBe(false)
    expect(labels(w)).toEqual(['phone', 'laptop'])
  })

  it('adds one through the review, then shows its config', async () => {
    await seed('phone')
    const w = await mountView(FEATURES)
    await openClients(w)
    await dialog(w).get('[data-test="client-name"]').setValue('tablet')
    await dialog(w).get('[data-test="clients-add"]').trigger('submit')
    await settle()
    // Nothing is applied before the review is confirmed.
    expect(await peersNow()).toHaveLength(1)
    expect(dialog(w).find('.clients').exists()).toBe(false)
    expect(w.get('.review-dialog[open]').text()).toContain('Add client tablet to awg')
    await confirmReview(w)
    await chunks()
    const peers = await peersNow()
    expect(peers).toHaveLength(2)
    expect(w.get('#share-title').text()).toBe('Config for tablet')
    expect(w.find('[data-test="share-config"]').exists()).toBe(true)
    const put = hub.fetch.mock.calls.find(([, i]) => i?.method === 'PUT')!
    expect(JSON.parse(String(put[1]!.body)).message).toBe('Add client tablet to awg')
  })

  it('takes a client’s own key, and says why the hub refuses one', async () => {
    await seed('phone')
    const w = await mountView(FEATURES)
    await openClients(w)
    await dialog(w).get('[data-test="client-name"]').setValue('router')
    await dialog(w).get('[data-test="client-own-key"]').setValue(true)
    await dialog(w).get('[data-test="client-key"]').setValue('short')
    await dialog(w).get('[data-test="clients-add"]').trigger('submit')
    await settle()
    expect(dialog(w).get('[data-test="client-error"]').text()).toContain('32 bytes')
    expect(dialog(w).get('[data-test="client-key"]').attributes('aria-invalid')).toBe('true')
    expect(dialog(w).get('[data-test="client-name"]').attributes('aria-invalid')).toBe('false')
    const key = btoa('0123456789abcdef0123456789abcdef')
    await dialog(w).get('[data-test="client-key"]').setValue(key)
    await dialog(w).get('[data-test="clients-add"]').trigger('submit')
    await settle()
    await confirmReview(w)
    await chunks()
    expect((await peersNow())[1]).toEqual({ public_key: key, allowed_ips: ['10.77.0.3/32'] })
    // No config of it to show.
    expect(w.find('.share').exists()).toBe(false)
    await openClients(w)
    expect(clientRows(w)[1].find('[data-test="client-show"]').exists()).toBe(false)
    expect(clientRows(w)[1].text()).toContain('No config to show')
  })

  it('says when a name is another client’s, and shows which field is wrong', async () => {
    await seed('phone', 'laptop')
    const w = await mountView(FEATURES)
    await openClients(w)
    await dialog(w).get('[data-test="client-own-key"]').setValue(true)
    await dialog(w).get('[data-test="client-name"]').setValue('Phone')
    await dialog(w).get('[data-test="client-key"]').setValue(btoa('0123456789abcdef0123456789abcdef'))
    await dialog(w).get('[data-test="clients-add"]').trigger('submit')
    await settle()
    expect(dialog(w).get('[data-test="client-error"]').text()).toBe('The listener has a client called phone')
    expect(dialog(w).get('[data-test="client-name"]').attributes('aria-invalid')).toBe('true')
    expect(dialog(w).get('[data-test="client-key"]').attributes('aria-invalid')).toBe('false')

    const renameTo = async (i: number, name: string) => {
      await clientRows(w)[i].get('[data-test="client-rename-name"]').setValue(name)
      await clientRows(w)[i].get('form').trigger('submit')
      await settle()
    }
    await clientRows(w)[1].get('[data-test="client-rename"]').trigger('click')
    await renameTo(1, 'phone')
    expect(clientRows(w)[1].text()).toContain('The listener has a client called phone')
    await renameTo(1, 'Laptop')
    expect(labels(w)).toEqual(['phone', 'Laptop'])
  })

  it('renames one without a revision', async () => {
    await seed('phone')
    const w = await mountView(FEATURES)
    const live = ((await (await mockHubFetch('/entries')).json()) as EntriesView).live
    await openClients(w)
    await clientRows(w)[0].get('[data-test="client-rename"]').trigger('click')
    await settle()
    const input = clientRows(w)[0].get('[data-test="client-rename-name"]')
    expect(document.activeElement).toBe(input.element)
    await input.setValue('  ')
    await clientRows(w)[0].get('form').trigger('submit')
    await settle()
    expect(clientRows(w)[0].text()).toContain('Give the client a name')
    await clientRows(w)[0].get('[data-test="client-rename-name"]').setValue('tablet')
    await clientRows(w)[0].get('form').trigger('submit')
    await settle()
    expect(labels(w)).toEqual(['tablet'])
    expect(document.activeElement).toBe(clientRows(w)[0].get('[data-test="client-rename"]').element)
    expect(((await (await mockHubFetch('/entries')).json()) as EntriesView).live).toBe(live)
  })

  it('removes one through the review, and closes a form that still has it', async () => {
    await seed('phone', 'laptop')
    const w = await mountView(FEATURES)
    await rowNamed(w, 'awg').get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect($(w, 'listener-form').exists()).toBe(true)
    await openClients(w)
    const [, laptop] = await peersNow()
    await clientRows(w)[0].get('[data-test="client-remove"]').trigger('click')
    await settle()
    expect(w.get('.review-dialog[open]').text()).toContain('Remove client phone from awg')
    await confirmReview(w)
    expect(await peersNow()).toEqual([laptop])
    expect($(w, 'listener-form').exists()).toBe(false)
  })

  it('offers to disable the listener in place of removing its last client', async () => {
    await seed('phone')
    const w = await mountView(FEATURES)
    await openClients(w)
    await clientRows(w)[0].get('[data-test="client-remove"]').trigger('click')
    await settle()
    expect(clientRows(w)[0].get('[data-test="client-last"]').text()).toContain('Disable the listener instead?')
    await clientRows(w)[0].get('[data-test="client-keep"]').trigger('click')
    await settle()
    expect(document.activeElement).toBe(clientRows(w)[0].get('[data-test="client-remove"]').element)
    await clientRows(w)[0].get('[data-test="client-remove"]').trigger('click')
    await settle()
    await clientRows(w)[0].get('[data-test="client-disable"]').trigger('click')
    await settle()
    expect(w.get('.review-dialog[open]').text()).toContain('Disable awg')
    await confirmReview(w)
    expect((await entriesNow())[0].enabled).toBe(false)
    // Disabled, it shows its clients and no configs.
    await openClients(w)
    expect(dialog(w).find('[data-test="clients-off"]').exists()).toBe(true)
    expect((clientRows(w)[0].get('[data-test="client-show"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('show their traffic and when they were last seen', async () => {
    await seed('phone', 'laptop', 'tablet', 'router')
    const [phone, laptop, tablet] = (await peersNow()).map((p) => p.public_key)
    const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString()
    const w = await mountView(FEATURES)
    await openClients(w)
    const activity = () => clientRows(w).map((r) => r.find('[data-test="client-activity"]')).map((a) => (a.exists() ? a.text() : null))
    // A shoes without the counts.
    frame.value = { connections: [] }
    await settle()
    expect(activity()).toEqual([null, null, null, null])
    expect(dialog(w).find('[data-test="clients-counted"]').exists()).toBe(false)

    frame.value = {
      connections: [],
      shoesPeerTotals: [
        { inbound: 'awg', publicKey: phone, upload: 1024, download: 3 * 1024 * 1024, lastHandshake: ago(100) },
        { inbound: 'awg', publicKey: laptop, upload: 0, download: 0, lastHandshake: ago(7230) },
        // The same key on another listener.
        { inbound: 'other', publicKey: tablet, upload: 5, download: 5, lastHandshake: ago(1) },
      ],
    }
    await settle()
    const [a, b, c, d] = activity()
    expect(a).toMatch(/^Connected.*Download 3\.0 MiB.*Upload 1\.0 KiB$/s)
    expect(b).toMatch(/^Seen 2h 0m ago/)
    expect(c).toBe('Not seen since shoes started')
    expect(d).toBe('Not seen since shoes started')
    expect(dialog(w).find('[data-test="clients-counted"]').exists()).toBe(true)
  })

  it('shows a YAML editor listener’s clients, to rename and not to change', async () => {
    await seed('phone')
    await hubWrite('/entries/1/to-yaml', 'POST', {})
    const w = await mountView(FEATURES)
    await openClients(w)
    expect(labels(w)).toEqual(['phone'])
    expect(dialog(w).find('[data-test="client-remove"]').exists()).toBe(false)
    expect(dialog(w).find('[data-test="clients-add"]').exists()).toBe(false)
    expect(dialog(w).text()).toContain('Adopt this listener')
    await clientRows(w)[0].get('[data-test="client-show"]').trigger('click')
    await chunks()
    expect(w.find('[data-test="share-config"]').exists()).toBe(true)
  })

  // ── Users (spec 31) ──
  const WITH_USERS = [...FEATURES, 'users']
  const usersDialog = (w: W) => w.get('.lu-dialog')
  async function openUsers(w: W) {
    await chooseRowAction(rowNamed(w, 'awg'), 'users')
    await chunks()
  }
  const usersNow = async () => ((await (await mockHubFetch('/users')).json()) as UserList).users
  const menuItem = async (w: W, test: string) => {
    await rowNamed(w, 'awg').get('[data-test="row-menu"]').trigger('click')
    await settle()
    return rowNamed(w, 'awg').get(`[data-test="${test}"]`)
  }

  it('share a listener with users, and become users who keep their configs', async () => {
    await seed('phone', 'laptop')
    const [phone, laptop] = await peersNow()
    const w = await mountView(WITH_USERS)
    expect(rowNamed(w, 'awg').find('[data-test="listener-users"]').exists()).toBe(false)
    await openUsers(w)
    expect(usersDialog(w).text()).toContain('Share awg with users')
    await usersDialog(w).get('[data-test="lu-convert"]').setValue(true)
    await usersDialog(w).get('form').trigger('submit')
    await chunks()
    expect(usersDialog(w).find('.lu').exists()).toBe(false)
    expect((await usersNow()).map((u) => [u.name, u.listeners[0].public_key])).toEqual([
      ['phone', phone.public_key],
      ['laptop', laptop.public_key],
    ])
    const [row, global] = await entriesNow()
    expect((row.entry!.protocol as { peers: unknown[] }).peers).toEqual([])
    // The reload grace was offered, and taken.
    expect(global.entry).toEqual({ global_settings: { reload_grace_secs: 86400 } })
    expect(rowNamed(w, 'awg').get('[data-test="listener-users"]').text()).toBe('2 users')
    expect(w.text()).toContain('Applied revision 2')

    // Its form needs no clients of its own now, and it stays out of YAML.
    await rowNamed(w, 'awg').get('[data-test="action-edit"]').trigger('click')
    await settle()
    await w.find('[data-field="name"] input').setValue('awg-2')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('.review-dialog[open]').exists()).toBe(true)
    await w.get('.review-dialog').trigger('cancel')
    await settle()
    expect((await menuItem(w, 'action-to-yaml')).attributes('aria-disabled')).toBe('true')
    await rowNamed(w, 'awg').get('[data-test="action-users"]').trigger('click')
    await chunks()
    expect(usersDialog(w).text()).toContain('2 people have access')
    // Without a client of its own it can't stop.
    expect(usersDialog(w).find('[data-test="lu-stop"]').exists()).toBe(false)
    expect(usersDialog(w).text()).toContain("can't stop being shared")
  })

  it('become users one by one, and the rest can still go', async () => {
    await seed('phone', 'laptop')
    const [, laptop] = await peersNow()
    const w = await mountView(WITH_USERS)
    await openClients(w)
    expect(dialog(w).find('[data-test="client-user"]').exists()).toBe(false)
    await dialog(w).get('[data-test="clients-close"]').trigger('click')
    await settle()
    await openUsers(w)
    await usersDialog(w).get('[data-test="lu-grace"]').setValue(false)
    await usersDialog(w).get('form').trigger('submit')
    await chunks()
    expect(await usersNow()).toEqual([])
    expect((await entriesNow()).some((r) => r.kind === 'global_settings')).toBe(false)

    await openClients(w)
    expect(dialog(w).find('[data-test="clients-shared"]').exists()).toBe(true)
    await clientRows(w)[0].get('[data-test="client-user"]').trigger('click')
    await settle()
    expect(await usersNow()).toEqual([])
    await clientRows(w)[0].get('[data-test="client-user-confirm"]').trigger('click')
    await chunks()
    expect(labels(w)).toEqual(['laptop'])
    expect((await usersNow()).map((u) => u.name)).toEqual(['phone'])
    // Adding a client now doesn't bring the user back as one.
    await dialog(w).get('[data-test="client-name"]').setValue('tablet')
    await dialog(w).get('[data-test="clients-add"]').trigger('submit')
    await settle()
    await confirmReview(w)
    await chunks()
    expect((await peersNow()).map((p) => p.public_key)).toEqual([laptop.public_key, expect.any(String)])
    await w.get('.share-dialog [data-test="share-close"]').trigger('click')
    // The last of its own clients can go: the users keep it running.
    for (const left of [1, 0]) {
      await openClients(w)
      await clientRows(w)[0].get('[data-test="client-remove"]').trigger('click')
      await settle()
      await confirmReview(w)
      expect(await peersNow()).toHaveLength(left)
    }
  })

  it('stop being shared only when asked twice, and say why when it fails', async () => {
    await seed('phone')
    await hubWrite('/entries/1/users', 'POST', { shared: true })
    const w = await mountView(WITH_USERS)
    await openUsers(w)
    const stop = () => usersDialog(w).get('[data-test="lu-stop"]')
    await stop().trigger('click')
    await settle()
    expect((await entriesNow())[0].users).toBe(0)
    // Someone else got in first.
    await hubWrite('/entries', 'POST', { entry: socks('a', 20001) })
    await stop().trigger('click')
    await chunks()
    expect(usersDialog(w).get('[data-test="lu-error"]').text()).toContain('revision 3')
    expect((await entriesNow())[0].users).toBe(0)
    await stop().trigger('click')
    await chunks()
    expect((await entriesNow())[0].users).toBeUndefined()
    expect(usersDialog(w).find('.lu').exists()).toBe(false)
  })

  it('are not shared with users on a hub without them', async () => {
    await seed('phone')
    const w = await mountView(FEATURES)
    expect(await rowMenu(rowNamed(w, 'awg'))).not.toContain('users')
  })
})

describe('A listener whose users have copies of it (spec 31)', () => {
  const WITH_USERS = ['forms-listeners', 'forms-adopt', 'share-links', 'users']
  const dialog = (w: W) => w.get('.lu-dialog')
  const chunks = async () => {
    await settle()
    await vi.dynamicImportSettled()
    await settle()
  }
  async function openUsers(w: W, name: string) {
    await chooseRowAction(rowNamed(w, name), 'users')
    await chunks()
  }
  const entriesNow = async () => ((await (await mockHubFetch('/entries')).json()) as EntriesView).rows
  const value = (w: W, test: string) => (dialog(w).get(`[data-test="${test}"]`).element as HTMLInputElement).value

  it('is shared on ports of their own, moved to others and stopped', async () => {
    await hubWrite('/entries', 'POST', { entry: socks('a', 20001) })
    await hubWrite('/entries', 'POST', { entry: socks('b', 1080) })
    await mockHubFetch('/users', { method: 'POST', body: JSON.stringify({ name: 'anna' }) })
    frame.value = { connections: [{ metadata: { inboundName: 'a' } }, { metadata: { inboundName: 'b' } }] }
    const w = await mountView(WITH_USERS)
    await openUsers(w, 'a')
    // Short (spec 35): what users get, what stops, the ports to open, and the choices folded away.
    expect(dialog(w).get('[data-test="lu-about"]').text()).toContain('their own link to this listener')
    expect(dialog(w).get('[data-test="lu-own"]').text()).toBe("The links you've already given out for it stop working.")
    expect(dialog(w).get('[data-test="lu-ports-line"]').text()).toBe("Each person gets a port from 20000–20099. Open them for TCP in the server's firewall.")
    const more = () => (dialog(w).get('[data-test="lu-more"]').element as HTMLDetailsElement).open
    expect(more()).toBe(false)
    const before = dialog(w).get('form').element.cloneNode(true) as HTMLElement
    before.querySelector('[data-test="lu-more"] .more-body')?.remove()
    expect(before.textContent!.trim().split(/\s+/).length).toBeLessThanOrEqual(60)
    expect(dialog(w).find('[data-test="lu-quic"]').exists()).toBe(false)
    expect(dialog(w).find('[data-test="lu-convert"]').exists()).toBe(false)
    // Its own port is among the first hundred, but won't be in use.
    expect([value(w, 'lu-first'), value(w, 'lu-last')]).toEqual(['20000', '20099'])
    expect(dialog(w).get('[data-test="lu-ports-help"]').text()).toBe("Room for 100 users. Open these ports for TCP in the server's firewall.")

    const share = async () => {
      await dialog(w).get('form').trigger('submit')
      await chunks()
    }
    await dialog(w).get('[data-test="lu-last"]').setValue('1')
    // A range that can't be sent opens them, and the line that named the ports goes.
    expect(more()).toBe(true)
    expect(dialog(w).find('[data-test="lu-ports-line"]').exists()).toBe(false)
    expect(dialog(w).get('[data-test="lu-ports-help"]').text()).toContain('the lower one first')
    expect(dialog(w).get('[data-test="lu-share"]').attributes('aria-disabled')).toBe('true')
    await share()
    expect((await entriesNow())[0].users).toBeUndefined()
    await dialog(w).get('[data-test="lu-last"]').setValue('20009')
    await share()
    expect(dialog(w).find('.lu').exists()).toBe(false)
    expect((await entriesNow())[0]).toMatchObject({ users: 1, user_ports: { first: 20000, last: 20009 } })

    const row = rowNamed(w, 'a')
    expect(row.get('[data-test="listener-ports"]').text()).toBe('ports 20000–20009')
    expect(row.get('[data-test="listener-users"]').text()).toBe('1 user')
    expect(row.text()).not.toContain('0.0.0.0:20001')
    expect(row.text()).toContain('1 connection')
    // There is a link for each user, and none for the listener.
    expect(await rowMenu(row)).not.toContain('share')
    await row.get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect(w.get('[data-test="form-shared"]').text()).toContain("aren't used")

    // The next one's ports are after these.
    await openUsers(w, 'b')
    expect([value(w, 'lu-first'), value(w, 'lu-last')]).toEqual(['20100', '20199'])
    await dialog(w).trigger('cancel')
    await settle()

    await openUsers(w, 'a')
    expect(dialog(w).get('[data-test="lu-ports"]').attributes('aria-disabled')).toBe('true')
    await dialog(w).get('[data-test="lu-first"]').setValue('30000')
    await dialog(w).get('[data-test="lu-last"]').setValue('30009')
    expect(dialog(w).text()).toContain('need a new link')
    await share()
    expect((await entriesNow())[0]).toMatchObject({ users: 1, user_ports: { first: 30000, last: 30009 } })

    await openUsers(w, 'a')
    for (let i = 0; i < 2; i++) {
      await dialog(w).get('[data-test="lu-stop"]').trigger('click')
      await chunks()
    }
    expect((await entriesNow())[0].users).toBeUndefined()
    expect(rowNamed(w, 'a').text()).toContain('0.0.0.0:20001')
  })

  describe('with a WebSocket', () => {
    const PATHS = [...WITH_USERS, 'user-paths']
    const cdn = { name: 'cdn', address: '0.0.0.0:8080', protocol: { type: 'websocket', targets: [{ matching_path: '/in', protocol: { type: 'vless', user_id: 'x' } }] } }
    const share = async (w: W) => {
      await dialog(w).get('form').trigger('submit')
      await chunks()
    }
    beforeEach(async () => {
      await hubWrite('/entries', 'POST', { entry: cdn })
      await mockHubFetch('/users', { method: 'POST', body: JSON.stringify({ name: 'anna' }) })
    })

    it('gives each user a path, unless told to give them a port', async () => {
      const w = await mountView(PATHS)
      await openUsers(w, 'cdn')
      expect((dialog(w).get('[data-test="lu-way-path"]').element as HTMLInputElement).checked).toBe(true)
      expect(dialog(w).get('[data-test="lu-own"]').text()).toContain('stop working')
      expect(dialog(w).find('[data-test="lu-first"]').exists()).toBe(false)
      expect(dialog(w).find('[data-test="lu-ports-line"]').exists()).toBe(false)
      await dialog(w).get('[data-test="lu-way-port"]').setValue()
      expect(dialog(w).get('[data-test="lu-own"]').text()).toContain('stop working')
      expect(dialog(w).get('[data-test="lu-ports-line"]').text()).toContain('Each person gets a port')
      expect(dialog(w).find('[data-test="lu-first"]').exists()).toBe(true)
      await dialog(w).get('[data-test="lu-way-path"]').setValue()
      await share(w)
      const now = (await entriesNow())[0]
      expect([now.users, now.user_ports]).toEqual([1, undefined])

      const row = rowNamed(w, 'cdn')
      expect(row.text()).toContain('0.0.0.0:8080')
      expect(row.get('[data-test="listener-users"]').text()).toBe('1 user')
      expect(await rowMenu(row)).not.toContain('share')
      await row.get('[data-test="action-edit"]').trigger('click')
      await settle()
      expect(w.get('[data-test="form-shared"]').text()).toContain('starts with the path here')

      await openUsers(w, 'cdn')
      expect(dialog(w).get('[data-test="lu-paths"]').text()).toContain('a path of their own')
      expect(dialog(w).find('[data-test="lu-ports"]').exists()).toBe(false)
      for (let i = 0; i < 2; i++) {
        await dialog(w).get('[data-test="lu-stop"]').trigger('click')
        await chunks()
      }
      expect((await entriesNow())[0].users).toBeUndefined()
    })

    it('gives them ports if asked, or where the hub knows no paths', async () => {
      const w = await mountView(PATHS)
      await openUsers(w, 'cdn')
      await dialog(w).get('[data-test="lu-way-port"]').setValue()
      await share(w)
      expect((await entriesNow())[0]).toMatchObject({ users: 1, user_ports: { first: 20000 } })
      await openUsers(w, 'cdn')
      expect(dialog(w).find('[data-test="lu-paths"]').exists()).toBe(false)
      expect(dialog(w).find('[data-test="lu-ports"]').exists()).toBe(true)
      w.unmount()

      await hubWrite('/entries/1/users', 'POST', { shared: false })
      const old = await mountView(WITH_USERS)
      await openUsers(old, 'cdn')
      expect(dialog(old).find('[data-test="lu-way-path"]').exists()).toBe(false)
      expect(dialog(old).find('[data-test="lu-first"]').exists()).toBe(true)
    })
  })

  it('says what QUIC means for its users', async () => {
    await hubWrite('/entries', 'POST', { entry: { name: 'hy', address: '0.0.0.0:443', protocol: { type: 'hysteria2', password: 'p' } } })
    const w = await mountView(WITH_USERS)
    await openUsers(w, 'hy')
    expect(dialog(w).find('[data-test="lu-quic"]').exists()).toBe(true)
    expect(dialog(w).get('[data-test="lu-ports-help"]').text()).toContain('for UDP')
  })

  it('isn’t one the hub can’t share', async () => {
    await hubWrite('/entries', 'POST', { entry: { name: 'mix', address: '0.0.0.0:1080', protocol: { type: 'mixed' } } })
    const w = await mountView(WITH_USERS)
    expect(await rowMenu(rowNamed(w, 'mix'))).not.toContain('users')
  })
})

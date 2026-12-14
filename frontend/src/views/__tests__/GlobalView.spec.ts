import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { EntriesView } from '../../types/hub'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

// CodeMirror's diff can't lay out in jsdom.
vi.mock('../../components/config/DiffView.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({ props: { base: String, next: String, label: String }, setup: (p) => () => h('pre', { class: 'diff-stub' }, `${p.base}=>${p.next}`) }) }
})

import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { useSessionStore } from '../../stores/session'
import GlobalView from '../GlobalView.vue'
import { chooseRowAction, expectRowDraft, expectSaveFocusReturn, expectStaleSave, rowMenu } from './review-focus'
import { showChanges } from '../../components/config/__tests__/show-changes'

enableAutoUnmount(afterEach)

type W = VueWrapper
type Obj = Record<string, unknown>
const $ = (w: W, test: string) => w.find(`[data-test="${test}"]`)
const field = (key: string) => `[data-field="global_settings.${key}"]`
const valueOf = (w: W, sel: string) => (w.get(sel).element as HTMLInputElement | HTMLSelectElement).value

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

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}

/** Typing: `input` only (setValue fires `change` too). */
async function type(w: W, sel: string, text: string) {
  const el = w.get(sel)
  ;(el.element as HTMLInputElement).value = text
  await el.trigger('input')
}

const FEATURES = ['forms-listeners', 'forms-global', 'forms-adopt']
const DIRS = { config: '/etc/shoes', data: '/var/lib/shoes-admin' }

async function mountView(features = FEATURES) {
  const session = useSessionStore()
  session.features = features
  session.username = 'admin'
  session.dirs = DIRS
  const w = mount(GlobalView, { attachTo: document.body, global: { stubs: { RouterLink } } })
  await settle()
  // The schema loads with a dynamic import: the page is busy until it's in.
  for (let i = 0; i < 50 && w.get('.global-view').attributes('aria-busy') !== 'false'; i++) await new Promise((r) => setTimeout(r, 10))
  await settle()
  return w
}

async function confirmReview(w: W) {
  expect(w.find('dialog[open] [data-test="confirm"]').exists()).toBe(true)
  await w.find('dialog[open] [data-test="confirm"]').trigger('click')
  await settle()
}

const calls = (method: string, path: (p: string) => boolean) =>
  hub.fetch.mock.calls.filter(([p, i]) => path(p) && (i?.method ?? 'GET') === method).map(([, i]) => (i?.body ? (JSON.parse(i.body) as Obj) : {}))
const posted = () => calls('POST', (p) => p === '/entries').map((b) => b.entry as Obj)
const replaced = () => calls('PUT', (p) => /^\/entries\/\d+$/.test(p)).map((b) => b.entry as Obj)
const history = async () => JSON.stringify(await (await mockHubFetch('/config/revisions')).json())

beforeEach(async () => {
  setActivePinia(createPinia())
  resetMockHub()
  localStorage.clear()
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
})

afterEach(() => {
  localStorage.clear()
})

describe('GlobalView', () => {
  it('edits limits and writes bytes', async () => {
    const w = await mountView()
    expect($(w, 'limits').text()).toContain('No limits set')
    await $(w, 'limits-add').trigger('click')
    await settle()
    expect(w.get('#global-form-title').text()).toBe('New global limits')
    // Defaults as placeholders: unlimited caps, shoes' sizes in the unit that reads best.
    expect(w.get(`${field('max_connections')} input`).attributes('placeholder')).toBe('Unlimited')
    expect(w.get(`${field('reload_grace_secs')} input`).attributes('placeholder')).toBe('300')
    expect(w.get(`${field('quic_receive_window')} input`).attributes('placeholder')).toBe('2')
    expect(valueOf(w, `${field('quic_receive_window')} select`)).toBe('mib')
    expect(valueOf(w, `${field('quic_stream_window')} select`)).toBe('kib')
    expect(w.get(`${field('quic_stream_window')} input`).attributes('placeholder')).toBe('256')

    await type(w, `${field('max_connections')} input`, '1000')
    // The unsaved form is a draft in the page's own namespace.
    expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).some((k) => k?.includes('global:new'))).toBe(true)
    await type(w, `${field('quic_receive_window')} input`, '4')
    // Switching the unit keeps what's typed as a size: the text follows, the bytes don't move.
    await type(w, `${field('quic_stream_window')} input`, '512')
    await w.get(`${field('quic_stream_window')} select`).setValue('mib')
    expect(valueOf(w, `${field('quic_stream_window')} input`)).toBe('0.5')
    expect(w.get(`${field('quic_stream_window')} input`).attributes('placeholder')).toBe('0.25')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('dialog[open] .review-title').text()).toBe('Add global limits')
    await confirmReview(w)
    expect(posted()).toEqual([{ global_settings: { max_connections: 1000, quic_receive_window: 4 * 1024 * 1024, quic_stream_window: 512 * 1024 } }])
    expect(await history()).toContain('Add global settings')

    // The panel row now, with what it sets; no second form on offer.
    expect($(w, 'limits-add').exists()).toBe(false)
    const row = w.get('[data-test="limits"] [data-test="global-row"]')
    expect(row.get('[data-test="global-source"]').text()).toBe('Panel')
    expect(row.get('[data-test="global-summary"]').text()).toContain('Connections 1,000')
    expect(row.get('[data-test="global-summary"]').text()).toContain('QUIC receive window 4 MiB')
    // Edit in sight, the rest in the More menu; one of a kind, so no moves.
    expect(await rowMenu(row)).toEqual(['toggle', 'to-yaml', 'delete'])
    await row.get('[data-test="action-edit"]').trigger('click')
    await settle()
    expect(w.get('#global-form-title').text()).toBe('Edit global limits')
    expect(valueOf(w, `${field('quic_receive_window')} input`)).toBe('4')
    expect(valueOf(w, `${field('quic_receive_window')} select`)).toBe('mib')
    expect(valueOf(w, `${field('quic_stream_window')} input`)).toBe('512')
    expect(valueOf(w, `${field('quic_stream_window')} select`)).toBe('kib')
  })

  it('the rule cache folder and the NTP server, under More options (spec 28 B3)', async () => {
    const w = await mountView()
    await $(w, 'limits-add').trigger('click')
    await settle()
    // The folder offers the hub's data dir while it's empty, and says where a relative one lands.
    expect(w.get('[data-rule-cache-dir]').attributes('placeholder')).toBe('/var/lib/shoes-admin/rule-cache')
    await w.get('[data-rule-cache-use]').trigger('click')
    expect(valueOf(w, '[data-rule-cache-dir]')).toBe('/var/lib/shoes-admin/rule-cache')
    expect(w.find('[data-rule-cache-use]').exists()).toBe(false)
    await type(w, '[data-rule-cache-dir]', 'cache/rules')
    expect(w.get('[data-rule-cache-resolved]').text()).toBe('Resolves to /etc/shoes/cache/rules')
    await type(w, '[data-rule-cache-dir]', '../rules')
    expect(w.get(field('rule_cache_dir')).text()).toContain('Use a folder path without ..')
    await type(w, '[data-rule-cache-dir]', '/var/lib/shoes-admin/rule-cache')
    // NTP is off until switched on; on, it asks for a server with its port.
    const ntp = '[data-subgroup="global_settings.ntp"]'
    await w.get(`${ntp} input[type="checkbox"]`).setValue(true)
    await type(w, `${field('ntp.server')} input`, 'time.cloudflare.com')
    expect(w.get(field('ntp.server')).text()).toContain('Write host:port, with the port.')
    await type(w, `${field('ntp.server')} input`, 'time.cloudflare.com:123')
    await $(w, 'form-save').trigger('click')
    await settle()
    // A new cache folder restarts shoes.
    expect(w.get('dialog[open] [data-test="impact"]').text()).toContain('full restart')
    await confirmReview(w)
    expect(posted()).toEqual([{ global_settings: { rule_cache_dir: '/var/lib/shoes-admin/rule-cache', ntp: { server: 'time.cloudflare.com:123' } } }])
    expect(w.get('[data-test="limits"] [data-test="global-summary"]').text()).toBe('NTP server time.cloudflare.com:123 · Rule cache folder /var/lib/shoes-admin/rule-cache')
  })

  it('the default DNS: no default, or a DNS group every listener without dns inherits (spec 28 B4)', async () => {
    await setCustom('- dns_group: lan\n  dns_servers: udp://192.168.1.1\n')
    const w = await mountView()
    await $(w, 'limits-add').trigger('click')
    await settle()
    const mode = `${field('default_dns')} [data-route-mode]`
    expect(valueOf(w, mode)).toBe('system')
    expect(w.get(`${mode} option[value="system"]`).text()).toBe('No default (system resolver)')
    expect(w.get(field('default_dns')).text()).toContain('The DNS every listener and TUN uses when it has none of its own.')
    await w.get(mode).setValue('group')
    expect(valueOf(w, `${field('default_dns')} [data-route-group]`)).toBe('lan')
    await $(w, 'form-save').trigger('click')
    await settle()
    await confirmReview(w)
    expect(posted()).toEqual([{ global_settings: { default_dns: { servers: 'lan' } } }])
    expect(w.get('[data-test="limits"] [data-test="global-summary"]').text()).toBe('Default DNS lan')
  })

  it('an empty limit removes the key', async () => {
    await hubWrite('/entries', 'POST', { entry: { global_settings: { max_connections: 100, quic_send_window: 1024 * 1024 } } })
    const w = await mountView()
    await w.get('[data-test="limits"] [data-test="action-edit"]').trigger('click')
    await settle()
    expect(valueOf(w, `${field('quic_send_window')} input`)).toBe('1')
    expect(valueOf(w, `${field('quic_send_window')} select`)).toBe('mib')
    // 0 isn't unlimited to shoes: it's refused, with the way to say unlimited.
    await type(w, `${field('max_connections')} input`, '0')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('dialog[open]').exists()).toBe(false)
    expect(w.get(field('max_connections')).text()).toContain("0 isn't allowed: leave it empty for unlimited.")
    await type(w, `${field('max_connections')} input`, '')
    await $(w, 'form-save').trigger('click')
    await settle()
    expect(w.find('dialog[open] .review-title').text()).toBe('Save global limits')
    await confirmReview(w)
    expect(replaced()).toEqual([{ global_settings: { quic_send_window: 1024 * 1024 } }])
  })

  it("limit problems read in the panel's words and the operator's unit (#70)", async () => {
    const w = await mountView()
    await $(w, 'limits-add').trigger('click')
    await settle()
    const problems = (key: string) => w.get(field(key)).findAll('.field-problem').map((p) => p.text())
    // Not a number: the panel's message, not ajv's type list.
    await type(w, `${field('max_connections')} input`, 'abc')
    expect(problems('max_connections')).toEqual(['Enter a whole number.'])
    // A size may have decimals: it asks for a number.
    await type(w, `${field('quic_memory_bytes')} input`, 'abc')
    expect(problems('quic_memory_bytes')).toEqual(['Enter a number.'])
    // 0: the field rule alone, not the schema's minimum beside it.
    await type(w, `${field('max_connections')} input`, '0')
    expect(problems('max_connections')).toEqual(["0 isn't allowed: leave it empty for unlimited."])
    // A size range in the unit being typed.
    expect(valueOf(w, `${field('quic_stream_window')} select`)).toBe('kib')
    await type(w, `${field('quic_stream_window')} input`, '8')
    expect(problems('quic_stream_window')).toEqual(['Use 16 to 65536 KiB.'])
    await w.get(`${field('quic_stream_window')} select`).setValue('mib')
    expect(problems('quic_stream_window')).toEqual(['Use 16 KiB to 64 MiB.'])
    await type(w, `${field('quic_stream_window')} input`, '100')
    expect(problems('quic_stream_window')).toEqual(['Use 16 KiB to 64 MiB.'])
    // A count's range stays a count.
    await type(w, `${field('max_streams_per_connection')} input`, '70000')
    expect(problems('max_streams_per_connection')).toEqual(['Use 1 to 65535.'])
  })

  it('a custom global_limits is shown with Adopt and no second form', async () => {
    await setCustom('- global_limits:\n    max_streams: 4\n')
    const w = await mountView()
    const row = w.get('[data-test="limits"] [data-test="global-row"]')
    expect(row.get('[data-test="global-source"]').text()).toBe('YAML editor')
    expect(row.get('[data-test="global-summary"]').text()).toContain('Multiplexed streams 4')
    expect($(w, 'limits-add').exists()).toBe(false)
    expect(row.find('[data-test="action-edit"]').exists()).toBe(false)
    await row.get('[data-test="action-adopt"]').trigger('click')
    await settle()
    expect(w.get('dialog[open] .review-title').text()).toBe('Adopt global limits')
    // The hub writes it under the current name, and the review says so; the diff shows it too.
    expect(w.get('dialog[open] [data-test="adopt-renamed-key"]').text()).toBe('Its key global_limits is written global_settings, the name shoes 0.3.7 reads; its values stay.')
    await showChanges(w)
    expect(w.get('dialog[open] .diff-stub').text()).toContain('- global_settings:')
    await confirmReview(w)
    expect(w.get('[data-test="limits"] [data-test="global-source"]').text()).toBe('Panel')
    expect(w.get('[data-test="limits"] [data-test="global-summary"]').text()).toContain('Multiplexed streams 4')
    const adopted = JSON.parse(await (await mockHubFetch('/config')).text()).managed.map((m: { entry: Obj }) => m.entry)
    expect(adopted).toEqual([{ global_settings: { max_streams: 4 } }])
    expect(await history()).toContain('renaming global_limits to global_settings')
    // A singleton has nothing to name, so no form opens after Adopt.
    expect($(w, 'global-form').exists()).toBe(false)
    expect(await history()).toContain('Adopt')

    // main.yaml's are read-only: no Adopt, no form, and the cache switch stands down too.
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
      const res = await mockHubFetch(p, i)
      if (p !== '/entries' || (i?.method ?? 'GET') !== 'GET') return res
      const view = (await res.json()) as EntriesView
      view.rows = view.rows.filter((r) => r.kind !== 'global_settings')
      // An old main.yaml still written `global_limits`: the hub's kind is global_settings.
      view.rows.push({ source: 'main', index: 1, kind: 'global_settings', entry: { global_limits: { max_connections: 50 } } })
      view.rows.push({ source: 'main', index: 2, kind: 'cache_file', entry: { cache_file_path: 'state/picks.json' } })
      return new Response(JSON.stringify(view), { status: 200 })
    })
    const m = await mountView()
    const main = m.get('[data-test="limits"] [data-test="global-row"]')
    expect(main.get('[data-test="global-source"]').text()).toBe('main.yaml')
    expect(main.text()).toContain('Read-only')
    expect(main.find('button').exists()).toBe(false)
    expect($(m, 'limits-add').exists()).toBe(false)
    expect($(m, 'cache-switch').exists()).toBe(false)
    expect(m.get('[data-test="cache"] [data-test="global-summary"]').text()).toBe('state/picks.json → /etc/shoes/state/picks.json')
    expect(main.get('[data-test="global-summary"]').text()).toContain('Connections 50')
  })

  // A panel row saved before shoes 0.3.7 is still written `global_limits`, which the hub now
  // refuses to write: the page reads it, and every write sends it as `global_settings`.
  describe('a panel row still written global_limits', () => {
    beforeEach(async () => {
      await hubWrite('/entries', 'POST', { entry: { global_settings: { max_connections: 100 } } })
      hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
        const res = await mockHubFetch(p, i)
        if (p !== '/entries' || (i?.method ?? 'GET') !== 'GET') return res
        const view = (await res.json()) as EntriesView
        for (const r of view.rows) {
          if (r.source === 'panel' && r.entry && 'global_settings' in r.entry) r.entry = { global_limits: r.entry.global_settings }
        }
        return new Response(JSON.stringify(view), { status: 200 })
      })
    })

    it('opens in the form, unchanged, and saving writes global_settings', async () => {
      const w = await mountView()
      expect(w.get('[data-test="limits"] [data-test="global-summary"]').text()).toContain('Connections 100')
      await w.get('[data-test="limits"] [data-test="action-edit"]').trigger('click')
      await settle()
      expect(valueOf(w, `${field('max_connections')} input`)).toBe('100')
      // Opening it under the current name isn't an edit: no draft.
      expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).some((k) => k?.includes('global:1'))).toBe(false)
      await type(w, `${field('max_connections')} input`, '200')
      await $(w, 'form-save').trigger('click')
      await settle()
      await confirmReview(w)
      expect(replaced()).toEqual([{ global_settings: { max_connections: 200 } }])
      expect(await history()).toContain('Change global settings')
    })

    it('toggling it checks and writes global_settings, never a 422', async () => {
      const w = await mountView()
      await chooseRowAction(w.get('[data-test="limits"]'), 'toggle')
      await settle()
      expect(w.find('dialog[open] .review-title').text()).toBe('Disable global limits')
      expect(calls('POST', (p) => p === '/entries/check').at(-1)).toEqual({ entry: { global_settings: { max_connections: 100 } }, id: 1, enabled: false })
      expect(w.get('dialog[open] [data-test="impact"]').text()).toContain('reloads shoes')
      await confirmReview(w)
      expect(replaced()).toEqual([{ global_settings: { max_connections: 100 } }])
      expect(await history()).toContain('Disable global settings')
      expect(w.find('[role="alert"]').exists()).toBe(false)
    })
  })

  it('focus goes back to the cache switch after its review, though it disabled itself while the hub checked', async () => {
    const w = await mountView()
    const sw = () => w.get('[data-test="cache-switch"]').element as HTMLElement
    for (const close of ['cancel', 'confirm'] as const) {
      sw().focus()
      // A browser blurs the switch once it disables itself during the hub's check: before the
      // check answers, so in the same task as the click.
      sw().click()
      sw().blur()
      await settle()
      expect(w.find('dialog[open]').exists()).toBe(true)
      await w.get(`dialog[open] [data-test="${close}"]`).trigger('click')
      await settle()
      expect(w.find('dialog[open]').exists()).toBe(false)
      expect(document.activeElement).toBe(sw())
    }
    expect(w.get('[data-test="cache-switch"]').attributes('aria-checked')).toBe('true')
  })

  it('turning on the cache is reviewed as a restart', async () => {
    const w = await mountView()
    const sw = () => w.get('[data-test="cache-switch"]')
    expect(sw().attributes('aria-checked')).toBe('false')
    expect(w.get('[data-test="cache"]').text()).toContain('/var/lib/shoes-admin/selections.json')
    await sw().trigger('click')
    await settle()
    expect(w.get('dialog[open] .review-title').text()).toBe('Turn on the selection cache')
    expect(w.get('dialog[open] [data-test="impact"]').text()).toContain('full restart')
    await confirmReview(w)
    expect(posted()).toEqual([{ cache_file_path: '/var/lib/shoes-admin/selections.json' }])
    expect(await history()).toContain('Add selection cache')
    expect(sw().attributes('aria-checked')).toBe('true')

    // A path of its own, under More options: kept, and changing it is a restart too.
    // The same disclosure as every form's More options, chevron and all.
    expect(w.get('[data-test="cache-more"]').classes()).toContain('more')
    expect(w.get('[data-test="cache-more"] summary').classes()).toContain('more-summary')
    await w.get('[data-test="cache-more"] summary').trigger('click')
    await type(w, '[data-test="cache-path"]', 'picks.lock')
    expect(w.get('[data-test="cache"]').text()).toContain('The .lock suffix is reserved.')
    expect($(w, 'cache-save').attributes('disabled')).toBeDefined()
    await type(w, '[data-test="cache-path"]', 'state/picks.json')
    expect(w.get('[data-test="cache"]').text()).toContain('/etc/shoes/state/picks.json')
    await $(w, 'cache-save').trigger('click')
    await settle()
    expect(w.get('dialog[open] .review-title').text()).toBe('Change the selection cache file')
    expect(w.get('dialog[open] [data-test="impact"]').text()).toContain('full restart')
    await confirmReview(w)
    expect(replaced()).toEqual([{ cache_file_path: 'state/picks.json' }])
    expect(valueOf(w, '[data-test="cache-path"]')).toBe('state/picks.json')

    // Off is no entry: a delete, reviewed as a restart.
    await sw().trigger('click')
    await settle()
    expect(w.get('dialog[open] .review-title').text()).toBe('Turn off the selection cache')
    expect(w.get('dialog[open] [data-test="impact"]').text()).toContain('full restart')
    await confirmReview(w)
    expect(calls('DELETE', (p) => /^\/entries\/\d+$/.test(p))).toHaveLength(1)
    expect(sw().attributes('aria-checked')).toBe('false')
  })

  it('hides the page without forms-global', async () => {
    const { default: router } = await import('../../router')
    const route = router.getRoutes().find((r) => r.name === 'global')!
    expect(route.path).toBe('/global')
    expect(route.meta.feature).toBe('forms-global')
    expect(typeof route.components?.default).toBe('function')
  })
})

describe('GlobalView: stale saves and focus after review', () => {
  it('names the row in a stale save when the newer revision changed it', async () => {
    await hubWrite('/entries', 'POST', { entry: { global_settings: { max_connections: 100 } } })
    const w = await mountView()
    await w.get('[data-test="limits"] [data-test="action-edit"]').trigger('click')
    await settle()
    await type(w, `${field('max_connections')} input`, '200')
    await hubWrite('/entries/1', 'PUT', { entry: { global_settings: { max_connections: 300 } } })
    await expectStaleSave(w, true)
  })

  it('returns focus to Save after Escape or Cancel, and to the row after Apply', async () => {
    await hubWrite('/entries', 'POST', { entry: { global_settings: { max_connections: 100 } } })
    const w = await mountView()
    const edit = () => w.get('[data-test="limits"] [data-test="action-edit"]').element
    ;(edit() as HTMLElement).focus()
    await w.get('[data-test="limits"] [data-test="action-edit"]').trigger('click')
    await settle()
    await type(w, `${field('max_connections')} input`, '200')
    await expectSaveFocusReturn(w, edit)
  })
})

describe('GlobalView: the impact of turning a row off or on', () => {
  const checks = () => calls('POST', (p) => p === '/entries/check')

  it('shows reload or restart in the Disable and Enable reviews, from the hub check', async () => {
    await hubWrite('/entries', 'POST', { entry: { global_settings: { max_connections: 100 } } })
    // The hub answers for the row turned off: a restart here, to tell it from the default.
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => {
      if (p === '/entries/check' && JSON.parse(String(i?.body)).enabled === false)
        return new Response(JSON.stringify({ ok: true, problems: [], impact: { kind: 'restart', dropped: ['quic-in'] } }), { status: 200 })
      return mockHubFetch(p, i)
    })
    const w = await mountView()
    await chooseRowAction(w.get('[data-test="limits"]'), 'toggle')
    await settle()
    expect(w.find('dialog[open] .review-title').text()).toBe('Disable global limits')
    expect(checks().at(-1)).toEqual({ entry: { global_settings: { max_connections: 100 } }, id: 1, enabled: false })
    const impact = w.get('dialog[open] [data-test="impact"]').text()
    expect(impact).toContain('This change needs a full restart of shoes; every connection drops.')
    expect(impact).toContain('Sessions on these listeners drop: quic-in')
    await confirmReview(w)
    await chooseRowAction(w.get('[data-test="limits"]'), 'toggle')
    await settle()
    expect(w.find('dialog[open] .review-title').text()).toBe('Enable global limits')
    expect(checks().at(-1)).toEqual({ entry: { global_settings: { max_connections: 100 } }, id: 1, enabled: true })
    expect(w.get('dialog[open] [data-test="impact"]').text()).toBe('Applying reloads shoes. TCP and WireGuard listeners on unchanged addresses keep their connections.')
  })

  it('opens the review without an impact when the check fails', async () => {
    await hubWrite('/entries', 'POST', { entry: { global_settings: { max_connections: 100 } } })
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) =>
      p === '/entries/check' ? new Response(JSON.stringify({ message: 'down' }), { status: 500 }) : mockHubFetch(p, i),
    )
    const w = await mountView()
    await chooseRowAction(w.get('[data-test="limits"]'), 'toggle')
    await settle()
    expect(w.find('dialog[open] .review-title').text()).toBe('Disable global limits')
    expect(w.find('dialog[open] [data-test="impact"]').exists()).toBe(false)
  })
})

describe('GlobalView: an edited row\'s draft', () => {
  it('shows in the list after a reload, with Resume and Discard', async () => {
    await hubWrite('/entries', 'POST', { entry: { global_settings: { max_connections: 1000 } } })
    await expectRowDraft({ page: 'global', id: 1, mount: () => mountView(), row: (w) => w.get('[data-test="limits"] [data-test="global-row"]') })
  })
})

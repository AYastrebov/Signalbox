import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import type { ConnectionsResponse } from '../../types/api'
import { searchText } from '../../utils/connections'
import { conn } from '../../utils/__tests__/fixtures'

const frame = shallowRef<ConnectionsResponse | null>(null)
const status = shallowRef('open')
const error = shallowRef<string | null>(null)
vi.mock('../../composables/streams', () => ({
  useConnections: () => ({ state: frame, status, error, connected: shallowRef(true) }),
}))
const api = vi.hoisted(() => ({
  closeConnection: vi.fn(async () => {}),
  closeAllConnections: vi.fn(async () => {}),
  fetchProxies: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
}))
vi.mock('../../composables/useApi', () => ({ useApi: () => api }))
const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string) => hub.fetch(p) }))

import ConnectionsView from '../ConnectionsView.vue'
import { useSessionStore } from '../../stores/session'
import { underListeners } from '../../utils/user-listeners'

// Unmount every wrapper after each test, so watchers on the shared frame and
// useNow's interval don't leak into the next one.
enableAutoUnmount(afterEach)

const a = conn({ id: 'a', metadata: { host: 'alpha.example' } })
const b = conn({ id: 'b', metadata: { host: 'beta.example' } })
const push = (...list: ReturnType<typeof conn>[]) => {
  frame.value = { downloadTotal: 0, uploadTotal: 0, memory: 0, connections: list }
}

async function setup(path = '/connections') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/connections', component: ConnectionsView }],
  })
  await router.push(path)
  const w = mount(ConnectionsView, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  return w
}

beforeEach(() => {
  setActivePinia(createPinia())
  frame.value = null
  hub.fetch.mockReset()
  api.closeConnection.mockClear()
  api.closeAllConnections.mockClear()
  // jsdom lacks <dialog> methods used by ConfirmDestructive.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false
  }
})

afterEach(() => {
  document.body.innerHTML = ''
})

const hosts = (w: Awaited<ReturnType<typeof setup>>) => w.findAll('.cbody .dest').map((d) => d.text())

describe('ConnectionsView', () => {
  it('waits for the first snapshot, then lists connections', async () => {
    const w = await setup()
    expect(w.text()).toContain('Waiting for the first snapshot')
    push(a, b)
    await flushPromises()
    expect(hosts(w).sort()).toEqual(['alpha.example:443', 'beta.example:443'])
    expect(w.find('.page-subtitle').text()).toContain('2 open')
  })

  it('tags a flow shoes sniffed as STUN or DTLS (spec 28 B9)', async () => {
    const w = await setup()
    const call = conn({ id: 'c', metadata: { host: 'call.example', network: 'udp', sniffProtocol: 'dtls' } })
    push(a, call)
    await flushPromises()
    const rows = w.findAll('.cbody')
    expect(rows.find((r) => r.text().includes('call.example'))!.get('[data-test="sniff"]').text()).toBe('dtls')
    expect(rows.find((r) => r.text().includes('alpha'))!.find('[data-test="sniff"]').exists()).toBe(false)
    // The search box finds it by that word.
    expect(searchText(call)).toContain('dtls')
    expect(searchText(a)).not.toContain('dtls')
  })

  it('greys a closed row until a frame drops it', async () => {
    const w = await setup()
    push(a, b)
    await flushPromises()
    await w.findAll('.cbody').find((r) => r.text().includes('alpha'))!.trigger('click')
    await w.find('.drawer-foot .ui-btn--destructive').trigger('click')
    await flushPromises()
    expect(api.closeConnection).toHaveBeenCalledWith('a')
    expect(w.find('.cbody.closing').text()).toContain('alpha')

    push(b)
    await flushPromises()
    expect(w.find('.cbody.closing').exists()).toBe(false)
    expect(hosts(w)).toEqual(['beta.example:443'])
    // The drawer stays open on the last snapshot, marked closed.
    expect(w.find('.drawer .state.closed').exists()).toBe(true)
  })

  it('opens the drawer as a modal dialog and returns focus to the row', async () => {
    const w = await setup()
    push(a, b)
    await flushPromises()
    const row = w.findAll('.cbody').find((r) => r.text().includes('alpha'))!
    ;(row.element as HTMLElement).focus()
    await row.trigger('click')
    await flushPromises()
    const dialog = w.find('dialog.drawer')
    expect((dialog.element as HTMLDialogElement).open).toBe(true)
    await w.find('.drawer .icon-btn').trigger('click')
    await flushPromises()
    expect(w.find('dialog.drawer').exists()).toBe(false)
    expect(document.activeElement).toBe(row.element)
  })

  it('a pending search keystroke cannot undo Clear filters', async () => {
    vi.useFakeTimers()
    try {
      const w = await setup()
      push(a, b)
      await flushPromises()
      const input = w.find('.search input')
      await input.setValue('alp')
      await vi.advanceTimersByTimeAsync(200)
      await flushPromises()
      expect(hosts(w)).toEqual(['alpha.example:443'])
      await input.setValue('alph') // typed, debounce pending…
      await w.findAll('.ui-btn--ghost').find((x) => x.text() === 'Clear filters')!.trigger('click')
      await vi.advanceTimersByTimeAsync(200)
      await flushPromises()
      expect((input.element as HTMLInputElement).value).toBe('')
      expect(hosts(w)).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('pause freezes the table and counts updates', async () => {
    const w = await setup()
    push(a)
    await flushPromises()
    const pauseBtn = w.findAll('.toolbar .ui-btn').find((x) => x.text().includes('Pause'))!
    await pauseBtn.trigger('click')
    push(a, b)
    await flushPromises()
    push(a, b)
    await flushPromises()
    expect(hosts(w)).toEqual(['alpha.example:443'])
    expect(w.find('.updates').text()).toContain('2 updates')
    await w.find('.updates').trigger('click')
    expect(hosts(w)).toHaveLength(2)
  })

  it('close all needs the typed confirmation', async () => {
    const w = await setup()
    push(a, b)
    await flushPromises()
    await w.findAll('.toolbar .ui-btn').find((x) => x.text().includes('Close all'))!.trigger('click')
    const submit = w.find('.confirm-dialog .ui-btn--destructive')
    expect(submit.attributes('disabled')).toBeDefined()
    await w.find('.confirm-dialog input').setValue('close all')
    await w.find('.confirm-dialog form').trigger('submit')
    await flushPromises()
    expect(api.closeAllConnections).toHaveBeenCalledOnce()
    expect(w.findAll('.cbody.closing')).toHaveLength(2)
  })

  it("shows listeners' default routes as This server: one exit to filter by, and shoes' name in the raw JSON", async () => {
    const leaf = (name: string, type: string) => ({ name, type, udp: true, alive: true, history: [] })
    api.fetchProxies.mockResolvedValueOnce({ DIRECT: leaf('DIRECT', 'Direct'), 'client-5-1': leaf('client-5-1', 'Direct'), 'client-6-1': leaf('client-6-1', 'Direct') })
    const w = await setup()
    const everything = (inbound: string) => `${inbound} (root): {"masks":"0.0.0.0/0"}`
    push(
      conn({ id: 'x', chains: ['client-5-1'], rulePayload: everything('ss'), metadata: { inboundName: 'ss' } }),
      conn({ id: 'y', chains: ['client-6-1'], rulePayload: everything('hy2'), metadata: { inboundName: 'hy2' } }),
    )
    await flushPromises()
    expect(w.findAll('.cbody .c-route [title]').map((c) => c.attributes('title'))).toEqual(['Everything → This server', 'Everything → This server'])
    const [, exits, rules] = w.findAll('.facet select')
    expect(exits.findAll('option').map((o) => o.text())).toEqual(['All', 'This server (2)'])
    expect(rules.findAll('option').map((o) => o.text())).toEqual(['All', 'hy2: Everything (1)', 'ss: Everything (1)'])

    await w.findAll('.cbody').find((r) => r.text().includes('hy2'))!.trigger('click')
    expect(w.get('.drawer .kv').text()).toContain('Everything')
    expect(w.get('.drawer .kv').text()).not.toContain('client-6-1')
    expect(w.get('.drawer .json').text()).toContain('client-6-1')
  })

  it('says an exit of one server once, over the rule that chose it, and knows it by its server in a link', async () => {
    const leaf = (name: string) => ({ name, type: 'Trojan', udp: true, alive: true, history: [] })
    api.fetchProxies.mockResolvedValue({ 'hk-1': leaf('hk-1'), hk: { ...leaf('hk'), type: 'LoadBalance', all: ['hk-1'] } })
    const w = await setup('/connections?exit=hk-1')
    push(conn({ id: 'h', chains: ['hk-1', 'hk', 'proxy'] }), b)
    await flushPromises()
    expect(w.findAll('.cbody')).toHaveLength(1)
    const route = w.get('.cbody .c-route')
    expect(route.get('.crumbs').text()).toBe('proxy→hk')
    expect(route.get('[data-test="rule"]').text()).toBe('openai.com')
    expect(route.get('[title]').attributes('title')).toBe('openai.com → proxy → hk')
    api.fetchProxies.mockResolvedValue({})
  })
})

describe('whose each connection is (spec 31)', () => {
  const ANNA = '0123456789abcdef'
  const BORIS = 'fedcba9876543210'
  const CLARA = 'aaaaaaaaaaaaaaaa'
  const user = (id: string, name: string) => ({ id, name, note: '', enabled: true, expires_at: null, quota: null, created_at: 0, access: null, listeners: [] })
  const answer = (...users: object[]) => hub.fetch.mockImplementation(async () => new Response(JSON.stringify({ apply: { state: 'done', message: null }, listeners: [], users })))
  const of = (id: string, owner: string, host: string) => underListeners([conn({ id, rulePayload: `hy.${owner}.12345678 (root): x`, metadata: { host, inboundName: `hy.${owner}.12345678` } })])[0]
  const anna = of('1', ANNA, 'anna.example')
  const boris = of('2', BORIS, 'boris.example')
  const signIn = () => (useSessionStore().features = ['users'])

  it('names the user in the row, the search and the filter', async () => {
    signIn()
    answer(user(ANNA, 'Anna'), user(BORIS, 'Boris'))
    push(a, anna, boris)
    const w = await setup()
    const row = w.findAll('.cbody').find((r) => r.text().includes('anna.example'))!
    expect(row.get('[data-test="conn-user"]').text()).toBe('Anna')
    expect(row.get('.inbound').text()).toBe('hy')
    expect(w.findAll('[data-test="conn-user"]')).toHaveLength(2)
    const select = w.get('.facet select')
    expect(select.findAll('option').map((o) => o.text())).toEqual(['All', 'Anna (1)', 'Boris (1)'])
    await select.setValue(BORIS)
    await flushPromises()
    expect(hosts(w)).toEqual(['boris.example:443'])
    expect(w.vm.$route.query).toEqual({ user: BORIS })
  })

  it('opens on one user from a link, and says when they have nothing open', async () => {
    signIn()
    answer(user(ANNA, 'Anna'), user(CLARA, 'Clara'))
    push(a, anna)
    const w = await setup(`/connections?user=${ANNA}`)
    expect(hosts(w)).toEqual(['anna.example:443'])
    await w.get('.facet select').setValue('')
    await w.vm.$router.replace(`/connections?user=${CLARA}`)
    await flushPromises()
    expect(w.get('.empty').text()).toContain('Clara has no open connections.')
    expect(w.get('.facet select').text()).toContain('Clara (0)')
    await w.vm.$router.replace('/connections?user=gone')
    await flushPromises()
    expect(w.get('.empty').text()).toContain('No connections match')
    expect(w.get('.facet select').text()).toContain('Deleted user (0)')
  })

  it('waits for the users before it says that nothing matches', async () => {
    signIn()
    hub.fetch.mockImplementation(() => new Promise(() => {}))
    push(anna)
    const w = await setup(`/connections?user=${ANNA}`)
    expect(w.get('.empty').text()).toContain('Waiting for the first snapshot')
  })

  it('says when the hub can’t tell the users', async () => {
    signIn()
    hub.fetch.mockImplementation(async () => new Response('{"message":"down"}', { status: 500 }))
    push(anna)
    const w = await setup(`/connections?user=${ANNA}`)
    expect(w.get('[role="alert"]').text()).toContain('down')
  })

  it('shows the user in the details, with the rest of theirs a click away', async () => {
    signIn()
    answer(user(ANNA, 'Anna'))
    push(a, anna)
    const w = await setup()
    await w.findAll('.cbody').find((r) => r.text().includes('anna.example'))!.trigger('click')
    expect(w.get('[data-test="drawer-user"]').text()).toContain('Anna')
    // What shoes sent has neither.
    expect(w.get('.json').text()).not.toMatch(/"(user|seat)"/)
    await w.get('[data-test="drawer-show-user"]').trigger('click')
    await flushPromises()
    expect(w.find('.drawer').exists()).toBe(false)
    expect(hosts(w)).toEqual(['anna.example:443'])
    await w.get('.cbody').trigger('click')
    expect(w.find('[data-test="drawer-show-user"]').exists()).toBe(false)
  })

  it('reads the users again for someone it doesn’t know, once', async () => {
    signIn()
    answer(user(ANNA, 'Anna'))
    push(anna)
    const w = await setup()
    expect(hub.fetch).toHaveBeenCalledTimes(1)
    answer(user(ANNA, 'Anna'), user(BORIS, 'Boris'))
    push(anna, boris)
    await flushPromises()
    expect(hub.fetch).toHaveBeenCalledTimes(2)
    expect(w.text()).toContain('Boris')
    const gone = of('3', CLARA, 'clara.example')
    push(anna, gone)
    await flushPromises()
    push(anna, gone)
    await flushPromises()
    expect(hub.fetch).toHaveBeenCalledTimes(3)
  })

  it('asks nothing and shows nothing new without the hub’s users', async () => {
    push(a, anna)
    const w = await setup()
    expect(hub.fetch).not.toHaveBeenCalled()
    expect(w.find('[data-test="conn-user"]').exists()).toBe(false)
    expect(w.findAll('.facet')).toHaveLength(3)
  })
})

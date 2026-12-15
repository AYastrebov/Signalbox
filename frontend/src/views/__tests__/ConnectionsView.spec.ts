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

import ConnectionsView from '../ConnectionsView.vue'

// Unmount every wrapper after each test, so watchers on the shared frame and
// useNow's interval don't leak into the next one.
enableAutoUnmount(afterEach)

const a = conn({ id: 'a', metadata: { host: 'alpha.example' } })
const b = conn({ id: 'b', metadata: { host: 'beta.example' } })
const push = (...list: ReturnType<typeof conn>[]) => {
  frame.value = { downloadTotal: 0, uploadTotal: 0, memory: 0, connections: list }
}

async function setup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/connections', component: ConnectionsView }],
  })
  await router.push('/connections')
  const w = mount(ConnectionsView, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  return w
}

beforeEach(() => {
  setActivePinia(createPinia())
  frame.value = null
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
    expect(w.findAll('.cbody .crumbs').map((c) => c.text())).toEqual(['Everything→This server', 'Everything→This server'])
    const [, exits, rules] = w.findAll('.facet select')
    expect(exits.findAll('option').map((o) => o.text())).toEqual(['All', 'This server (2)'])
    expect(rules.findAll('option').map((o) => o.text())).toEqual(['All', 'hy2: Everything (1)', 'ss: Everything (1)'])

    await w.findAll('.cbody').find((r) => r.text().includes('hy2'))!.trigger('click')
    expect(w.get('.drawer .kv').text()).toContain('Everything')
    expect(w.get('.drawer .kv').text()).not.toContain('client-6-1')
    expect(w.get('.drawer .json').text()).toContain('client-6-1')
  })
})

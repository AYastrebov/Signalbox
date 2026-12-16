import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { routerKey } from 'vue-router'
import type { QuotaLimit, Sharing, User, UserList } from '../../types/hub'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
const push = vi.fn()
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

import { fromDateInput } from '../../components/users/expiry'
import { loadAreas } from '../../i18n'
import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { useSessionStore } from '../../stores/session'
import UsersView from '../UsersView.vue'
import { chooseRowAction } from './review-focus'

enableAutoUnmount(afterEach)

type W = VueWrapper
const rows = (w: W) => w.findAll('[data-test="user-row"]')
const rowOf = (w: W, name: string) => rows(w).find((r) => r.get('.user-name').text() === name)!
/** Why a person's Send access is greyed, as a screen reader gets it; null when it isn't. */
const whyNot = (w: W, name: string) => {
  const button = rowOf(w, name).get('[data-test="user-show"]')
  return button.attributes('aria-disabled') === 'true' ? rowOf(w, name).get(`[id="${button.attributes('aria-describedby')}"]`).text() : null
}
const call = async (path: string, method = 'GET', body?: unknown, headers = {}) => mockHubFetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
const now = async () => (await (await call('/users')).json()) as UserList
const userNamed = async (name: string) => (await now()).users.find((u) => u.name === name)!

const listener = (name: string, net: number) => ({
  name,
  address: `0.0.0.0:518${net}`,
  protocol: { type: 'wireguard', private_key: btoa('0123456789abcdef0123456789abcdef'), addresses: [`10.${net}.0.1/24`], peers: [] },
  rules: ['allow-all-direct'],
})
const socks = (name: string, port: number) => ({ name, address: `0.0.0.0:${port}`, protocol: { type: 'socks', username: 'u', password: 'p' } })
let live = 0
/** A listener shared with users; its row's id. */
const shared = (name: string, net: number) => share(listener(name, net), { shared: true })
async function share(entry: { name: string }, sharing: Sharing): Promise<number> {
  const name = entry.name
  const added = await call('/entries', 'POST', { entry }, { 'If-Match': `"${live}"` })
  live = (await added.json()).revision.id
  const list = await (await call('/entries')).json()
  const id = list.rows.find((r: { name?: string }) => r.name === name).id
  const res = await call(`/entries/${id}/users`, 'POST', sharing, { 'If-Match': `"${live}"` })
  live = (await res.json()).revision.id
  return id
}
const person = async (name: string, more: Partial<Omit<User, 'quota'>> & { quota?: QuotaLimit } = {}) => (await call('/users', 'POST', { name, ...more })).json() as Promise<User>

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
  await vi.dynamicImportSettled()
  await flushPromises()
}
async function mountView() {
  useSessionStore().features = ['forms-listeners', 'users', 'user-usage', 'user-limits']
  const w = mount(UsersView, { attachTo: document.body, global: { provide: { [routerKey as symbol]: { push } }, stubs: { RouterLink: { props: ['to'], template: '<a :data-to="to.name"><slot /></a>' } } } })
  await settle()
  return w
}
async function fill(w: W, fields: Record<string, string>) {
  for (const [k, v] of Object.entries(fields)) await w.get(`dialog [data-test="${k}"]`).setValue(v)
  await w.get('.user-form').trigger('submit')
  await settle()
}

beforeEach(async () => {
  await loadAreas(['listeners', 'users'])
  setActivePinia(createPinia())
  resetMockHub()
  live = 0
  localStorage.clear()
  localStorage.setItem('shoes-panel:share-host', 'vpn.example.com')
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false
  }
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await call('/auth/login', 'POST', { username: 'admin', password: 'admin' })
})
afterEach(() => vi.useRealTimers())

describe('UsersView', () => {
  it('sends to Listeners when there is no listener to share', async () => {
    const w = await mountView()
    expect(w.get('[data-test="users-start"]').text()).toContain('there is no listener to share')
    expect(w.get('[data-test="users-shared"] a').attributes('data-to')).toBe('listeners')
    expect(w.find('[data-test="share-candidates"]').exists()).toBe(false)
    expect(w.find('[data-test="users-empty"]').exists()).toBe(true)
  })

  describe('sharing a listener from here (spec 35)', () => {
    const add = async (entry: object) => {
      const res = await call('/entries', 'POST', { entry }, { 'If-Match': `"${live}"` })
      live = (await res.json()).revision.id
    }
    const candidates = (w: W) => w.findAll('[data-test="share-candidate"]')
    const sharedNames = (w: W) => w.findAll('[data-test="shared-listener"]').map((b) => b.text())
    const lu = (w: W) => w.get('.lu-dialog')

    it('starts with the listeners that can be shared, and shares one without leaving the page', async () => {
      await add(socks('proxy', 1080))
      await add(listener('awg', 20))
      // A TUN device is nobody's way in.
      await add({ device_name: 'tun0', address: '10.9.0.1', mtu: 1400 })
      const w = await mountView()
      expect(w.get('[data-test="users-start"]').text()).toContain('Choose one to share')
      expect(candidates(w).map((c) => c.text())).toEqual(['proxySOCKS5', 'awgWireGuard'])
      expect(candidates(w)[0].attributes('aria-label')).toBe('Share proxy with users')
      // No directions to another page, and no link to it.
      expect(w.find('[data-test="users-shared"] a').exists()).toBe(false)

      await candidates(w)[0].trigger('click')
      await settle()
      expect(lu(w).get('.lu-title').text()).toBe('Share proxy with users')
      await lu(w).get('form').trigger('submit')
      await settle()
      expect(lu(w).find('.lu').exists()).toBe(false)
      expect((await now()).listeners.map((l) => l.name)).toEqual(['proxy'])
      // The page shows it at once, with the rest one click away.
      expect(w.find('[data-test="users-start"]').exists()).toBe(false)
      expect(sharedNames(w)).toEqual(['proxy'])
      expect(w.find('[data-test="share-candidates"]').exists()).toBe(false)
      expect(document.activeElement).toBe(w.get('[data-test="share-listener"]').element)

      const pick = w.get('[data-test="share-listener"]')
      expect(pick.attributes('aria-expanded')).toBe('false')
      await pick.trigger('click')
      expect(pick.attributes('aria-expanded')).toBe('true')
      expect(candidates(w).map((c) => c.text())).toEqual(['awgWireGuard'])
      // Cancelled, the list is still there, and focus is back on the listener asked about.
      await candidates(w)[0].trigger('click')
      await settle()
      await lu(w).get('.lu-actions .ui-btn').trigger('click')
      await settle()
      expect(candidates(w).map((c) => c.text())).toEqual(['awgWireGuard'])
      expect(document.activeElement).toBe(candidates(w)[0].element)
      await candidates(w)[0].trigger('click')
      await settle()
      await lu(w).get('form').trigger('submit')
      await settle()
      expect(sharedNames(w)).toEqual(['proxy', 'awg'])
      // Nothing left to share: no button for it.
      expect(w.find('[data-test="share-listener"]').exists()).toBe(false)

      // And the first person's access opens as soon as they are added.
      await w.get('[data-test="users-add"]').trigger('click')
      await settle()
      await fill(w, { 'user-name': 'anna' })
      expect(w.get('.share-title').text()).toBe('Link for anna')
    })

    it('manages a shared listener: its users, and stopping', async () => {
      await share(socks('proxy', 1080), { shared: true, ports: { first: 21000, last: 21009 } })
      await person('anna')
      const w = await mountView()
      const name = w.get('[data-test="shared-listener"]')
      expect(name.attributes('aria-label')).toBe('Sharing of proxy')
      await name.trigger('click')
      await settle()
      expect(lu(w).get('.lu-title').text()).toBe('Users of proxy')
      expect(lu(w).text()).toContain('1 person has access through this listener.')
      // It is opened on the Users page: no link to it.
      expect(lu(w).find('a').exists()).toBe(false)
      for (let i = 0; i < 2; i++) {
        await lu(w).get('[data-test="lu-stop"]').trigger('click')
        await settle()
      }
      expect((await now()).listeners).toEqual([])
      expect(w.get('[data-test="users-start"]').text()).toContain('Choose one to share')
      // The name that opened it is gone: focus goes to the line's heading.
      expect(document.activeElement).toBe(w.get('#users-shared-title').element)
      expect(rowOf(w, 'anna').find('[data-test="user-show"]').exists()).toBe(false)
    })

    it('says what the hub refuses and keeps the dialog', async () => {
      await add(socks('proxy', 1080))
      const w = await mountView()
      await candidates(w)[0].trigger('click')
      await settle()
      hub.fetch.mockImplementation((p: string, i?: RequestInit) => (p.endsWith('/users') && i?.method === 'POST' && p.startsWith('/entries/') ? Promise.resolve(new Response(JSON.stringify({ message: 'the ports are taken' }), { status: 422 })) : mockHubFetch(p, i)))
      await lu(w).get('form').trigger('submit')
      await settle()
      expect(lu(w).get('[data-test="lu-error"]').text()).toContain('the ports are taken')
      // The ports are what it most often refuses: they are in view now.
      expect((lu(w).get('[data-test="lu-more"]').element as HTMLDetailsElement).open).toBe(true)
    })

    it('says so when the listeners can’t be read, and not that there are none', async () => {
      hub.fetch.mockImplementation((p: string, i?: RequestInit) => (p === '/entries' ? Promise.resolve(new Response(JSON.stringify({ message: 'the hub is busy' }), { status: 503 })) : mockHubFetch(p, i)))
      const w = await mountView()
      expect(w.get('[data-test="users-entries-error"]').text()).toContain('the hub is busy')
      expect(w.get('[data-test="users-start"]').text()).toBe('No listener is shared with users yet, so nobody here can connect.')
      expect(w.find('[data-test="users-shared"] a').exists()).toBe(false)
    })

    it('only names the shared listeners for a hub without the listener forms', async () => {
      await shared('awg', 20)
      useSessionStore().features = ['users']
      const w = mount(UsersView, { attachTo: document.body, global: { provide: { [routerKey as symbol]: { push } }, stubs: { RouterLink: true } } })
      await settle()
      expect(w.get('[data-test="shared-listener"]').element.tagName).toBe('SPAN')
      expect(w.get('[data-test="shared-listener"]').text()).toBe('awg')
      expect(w.find('[data-test="share-listener"]').exists()).toBe(false)
      expect(hub.fetch.mock.calls.some(([p]) => p === '/entries')).toBe(false)
    })
  })

  it('adds a user and shows their config', async () => {
    const id = await shared('awg', 20)
    const w = await mountView()
    expect(w.find('[data-test="users-start"]').exists()).toBe(false)
    await w.get('[data-test="users-add"]').trigger('click')
    await settle()
    expect(document.activeElement).toBe(w.get('[data-test="user-name"]').element)
    await fill(w, { 'user-name': ' Anna ', 'user-until': '2099-03-31', 'user-note': 'flat 4' })
    expect(await userNamed('Anna')).toMatchObject({ note: 'flat 4', enabled: true, expires_at: fromDateInput('2099-03-31') })
    expect(rowOf(w, 'Anna').text()).toContain('Until Mar 31, 2099')
    expect(rowOf(w, 'Anna').text()).toContain('flat 4')
    expect(w.find('.user-form').exists()).toBe(false)
    const anna = await userNamed('Anna')
    const share = hub.fetch.mock.calls.find(([p]) => p === `/entries/${id}/share`)!
    expect(JSON.parse(share[1].body)).toEqual({ host: 'vpn.example.com', user: anna.id })
    expect(w.get('#share-title').text()).toBe('Config for Anna')
    expect(w.findAll('[data-test="share-config"]')).toHaveLength(1)
    expect(w.get('.share').text()).toContain('A second device needs a user of its own')
  })

  it('keeps the dialog and what was typed when the hub refuses', async () => {
    await shared('awg', 20)
    await person('Anna')
    const w = await mountView()
    await w.get('[data-test="users-add"]').trigger('click')
    await settle()
    await fill(w, { 'user-name': 'Anna', 'user-note': 'another one' })
    expect(w.get('[data-test="user-error"]').text()).toBe('There is a user with this name')
    expect((w.get('dialog [data-test="user-note"]').element as HTMLTextAreaElement).value).toBe('another one')
    expect(rows(w)).toHaveLength(1)
  })

  it('has one access button whatever the number of listeners, and opens the first for a new user', async () => {
    const a = await shared('awg', 20)
    const b = await shared('awg2', 30)
    const w = await mountView()
    await w.get('[data-test="users-add"]').trigger('click')
    await settle()
    await fill(w, { 'user-name': 'Anna' })
    const asked = (id: number) => hub.fetch.mock.calls.filter(([p]) => p === `/entries/${id}/share`).length
    // The new person's config is up at once, on the first listener, with the other one click away.
    expect(w.get('#share-title').text()).toBe('Config for Anna')
    expect([asked(a), asked(b)]).toEqual([1, 0])
    const choices = () => w.findAll('[data-test="share-choice"]')
    expect(choices().map((c) => [c.text(), c.attributes('aria-pressed')])).toEqual([['awg', 'true'], ['awg2', 'false']])
    await choices()[1].trigger('click')
    await settle()
    expect([asked(a), asked(b)]).toEqual([1, 1])
    expect(choices().map((c) => c.attributes('aria-pressed'))).toEqual(['false', 'true'])
    expect(JSON.parse(hub.fetch.mock.calls.find(([p]) => p === `/entries/${b}/share`)![1].body)).toMatchObject({ host: 'vpn.example.com' })
    // The one shown isn't asked for again.
    await choices()[1].trigger('click')
    await settle()
    expect(asked(b)).toBe(1)
    await w.get('[data-test="share-close"]').trigger('click')
    await settle()

    const buttons = rowOf(w, 'Anna').findAll('[data-test="user-show"]')
    expect(buttons.map((x) => [x.text(), x.attributes('aria-label')])).toEqual([['Send access', 'Send access to Anna']])
  })

  it('lists a listener that is off without offering it, and opens on one that runs', async () => {
    await shared('awg', 20)
    const b = await shared('awg2', 30)
    await person('Anna')
    const anna = await userNamed('Anna')
    const listeners = (await now()).listeners.map((l) => ({ ...l, enabled: l.id === b }))
    hub.fetch.mockImplementation(async (p: string, i?: RequestInit) => (p === '/users' ? new Response(JSON.stringify({ apply: { state: 'done', message: null }, listeners, users: [anna] })) : mockHubFetch(p, i)))
    const w = await mountView()
    await rowOf(w, 'Anna').get('[data-test="user-show"]').trigger('click')
    await settle()
    expect(hub.fetch.mock.calls.some(([p]) => p === `/entries/${b}/share`)).toBe(true)
    const choices = w.findAll('[data-test="share-choice"]')
    expect(choices.map((c) => [c.text(), c.attributes('disabled') !== undefined, c.attributes('aria-pressed')])).toEqual([['awg (not running)', true, 'false'], ['awg2', false, 'true']])
  })

  it('disables and enables, keeping the rest', async () => {
    await shared('awg', 20)
    await person('Anna', { note: 'flat 4', expires_at: 4102444800 })
    const w = await mountView()
    await chooseRowAction(rowOf(w, 'Anna'), 'toggle')
    await settle()
    expect(await userNamed('Anna')).toMatchObject({ enabled: false, disabled: 'admin', note: 'flat 4', expires_at: 4102444800 })
    expect(rowOf(w, 'Anna').get('[data-test="user-state"]').text()).toBe('Disabled')
    expect(whyNot(w, 'Anna')).toBe('Enable them to send access.')
    // Greyed, the button does nothing.
    await rowOf(w, 'Anna').get('[data-test="user-show"]').trigger('click')
    await settle()
    expect(w.find('.share').exists()).toBe(false)
    await chooseRowAction(rowOf(w, 'Anna'), 'toggle')
    await settle()
    expect((await userNamed('Anna')).enabled).toBe(true)
    expect(rowOf(w, 'Anna').find('[data-test="user-state"]').exists()).toBe(false)
    expect(whyNot(w, 'Anna')).toBeNull()
  })

  it('says why there is no access to send', async () => {
    await shared('awg', 20)
    await person('Anna')
    const anna = await userNamed('Anna')
    const quota = { bytes: 1, used: 2, reset: 'monthly' as const, resets_at: 4102444800 }
    const off = (name: string, more: Partial<User>) => ({ ...anna, id: name, name, enabled: false, ...more })
    const users = [off('Admin', { disabled: 'admin' }), off('Past', { disabled: 'expired', expires_at: 1 }), off('Over', { disabled: 'quota', quota }), off('Once', { disabled: 'quota', quota: { ...quota, resets_at: null } })]
    hub.fetch.mockImplementation(async () => new Response(JSON.stringify({ apply: { state: 'done', message: null }, listeners: [{ id: anna.listeners[0].id, name: 'awg', enabled: true }], users })))
    const w = await mountView()
    expect(['Admin', 'Past', 'Over', 'Once'].map((n) => whyNot(w, n))).toEqual([
      'Enable them to send access.',
      'Give them a later last day to send access.',
      'Give them more quota to send access, or wait until it starts again.',
      'Give them more quota to send access.',
    ])
  })

  it('marks access that ends within a week', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 16, 12) })
    await shared('awg', 20)
    const until = (day: string) => fromDateInput(day)
    for (const [name, day] of [['Today', '2026-12-16'], ['One', '2026-12-17'], ['Week', '2026-12-23'], ['Later', '2026-12-24']]) await person(name, { expires_at: until(day) })
    const w = await mountView()
    const at = (name: string) => rowOf(w, name).get('[data-test="user-until"]')
    expect(['Today', 'One', 'Week', 'Later'].map((n) => at(n).text())).toEqual(['Until today', 'Until Dec 17, 2026, 1 day left', 'Until Dec 23, 2026, 7 days left', 'Until Dec 24, 2026'])
    // A shape beside the words, not the colour alone.
    expect(['Today', 'One', 'Week', 'Later'].map((n) => at(n).find('.soon-shape').exists())).toEqual([true, true, true, false])
  })

  describe('a search', () => {
    const names = (w: W) => rows(w).map((r) => r.get('.user-name').text())
    const search = (w: W) => w.get('[data-test="users-search"]')
    const people = async (n: number) => {
      await shared('awg', 20)
      for (const name of ['Anna', 'Boris', 'Clara', 'Dmitri', 'Elif', 'Farid'].slice(0, n)) await person(name, { note: name === 'Farid' ? 'Anna’s brother' : '' })
    }

    it('is there once the list is long', async () => {
      await people(5)
      const w = await mountView()
      expect(w.find('[data-test="users-search"]').exists()).toBe(false)
    })

    it('finds by name and note, and says when nobody matches', async () => {
      await people(6)
      const w = await mountView()
      expect(w.get('[data-test="users-search-count"]').text()).toBe('')
      await search(w).setValue(' anna ')
      expect(names(w)).toEqual(['Anna', 'Farid'])
      expect(w.get('[data-test="users-search-count"]').text()).toBe('2 of 6 shown')
      await search(w).setValue('zoe')
      expect(rows(w)).toHaveLength(0)
      expect(w.get('[data-test="users-no-match"]').text()).toBe('No user matches “zoe”.')
      // Someone added is in view, whatever was searched for.
      await w.get('[data-test="users-add"]').trigger('click')
      await settle()
      await fill(w, { 'user-name': 'Greta' })
      expect(names(w)).toHaveLength(7)
    })

    it('selects among those found, and keeps who was selected before', async () => {
      await people(6)
      const w = await mountView()
      await w.get('[data-test="users-select"]').trigger('click')
      await rowOf(w, 'Boris').get('[data-test="user-select"]').setValue(true)
      await search(w).setValue('anna')
      const status = () => w.get('[data-test="bulk-status"]').text()
      const all = () => w.get('[data-test="bulk-all"]')
      expect((all().element as HTMLInputElement).checked).toBe(false)
      await all().setValue(true)
      expect(status()).toBe('3 selected')
      expect((all().element as HTMLInputElement).checked).toBe(true)
      await all().setValue(false)
      expect(status()).toBe('1 selected')
      await search(w).setValue('')
      expect((rowOf(w, 'Boris').get('[data-test="user-select"]').element as HTMLInputElement).checked).toBe(true)
    })
  })

  it('lets someone expired back in with a later date', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 8, 12) })
    await shared('awg', 20)
    await person('Anna', { expires_at: fromDateInput('2026-12-09') })
    vi.setSystemTime(new Date(2026, 11, 20, 12))
    const w = await mountView()
    expect(rowOf(w, 'Anna').get('[data-test="user-state"]').text()).toBe('Expired')
    expect(rowOf(w, 'Anna').text()).toContain('Ended Dec 9, 2026')
    await chooseRowAction(rowOf(w, 'Anna'), 'toggle')
    await settle()
    expect(w.get('.user-form').text()).toContain('lets them back in')
    // The same date only saves the rest.
    await fill(w, { 'user-note': 'asked' })
    expect(await userNamed('Anna')).toMatchObject({ enabled: false, disabled: 'expired', note: 'asked' })
    await chooseRowAction(rowOf(w, 'Anna'), 'toggle')
    await settle()
    await fill(w, { 'user-until': '2026-12-31' })
    expect(await userNamed('Anna')).toMatchObject({ enabled: true, expires_at: fromDateInput('2026-12-31') })
  })

  it('keeps a moment set elsewhere when the date isn’t touched', async () => {
    await person('Anna', { expires_at: 4102444801 })
    const w = await mountView()
    await rowOf(w, 'Anna').get('[data-test="user-edit"]').trigger('click')
    await settle()
    await fill(w, { 'user-name': 'Ann' })
    expect(await userNamed('Ann')).toMatchObject({ expires_at: 4102444801 })
  })

  it('makes new keys and deletes only once the name is typed', async () => {
    await shared('awg', 20)
    await person('Anna')
    const before = (await userNamed('Anna')).listeners[0].public_key
    const w = await mountView()
    const confirm = async (typed: string) => {
      await w.get('.confirm-dialog input').setValue(typed)
      await w.get('.confirm-dialog form').trigger('submit')
      await settle()
    }
    await chooseRowAction(rowOf(w, 'Anna'), 'rotate')
    await settle()
    expect(w.get('.confirm-dialog').text()).toContain('stop working at once')
    await confirm('Bob')
    expect((await userNamed('Anna')).listeners[0].public_key).toBe(before)
    await confirm('Anna')
    expect((await userNamed('Anna')).listeners[0].public_key).not.toBe(before)
    await chooseRowAction(rowOf(w, 'Anna'), 'delete')
    await settle()
    await confirm('Anna')
    expect((await now()).users).toEqual([])
    expect(w.find('[data-test="users-empty"]').exists()).toBe(true)
  })

  it('follows a change until shoes runs it, and says when it doesn’t', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const list = (state: string, message: string | null = null) => new Response(JSON.stringify({ apply: { state, message }, listeners: [], users: [] }))
    const answers = [list('pending'), list('pending'), list('failed', 'panel.shoes.yaml was changed'), list('done')]
    hub.fetch.mockImplementation(async () => answers.shift() ?? list('done'))
    const w = mount(UsersView, { attachTo: document.body, global: { provide: { [routerKey as symbol]: { push } }, stubs: { RouterLink: true } } })
    await flushPromises()
    expect(w.get('[data-test="users-pending"]').text()).toBe('Applying the change…')
    await vi.advanceTimersByTimeAsync(2000)
    expect(hub.fetch).toHaveBeenCalledTimes(3)
    expect(w.get('[data-test="users-pending"]').text()).toBe('')
    expect(w.get('[data-test="users-apply-failed"]').text()).toContain('panel.shoes.yaml was changed')
    await vi.advanceTimersByTimeAsync(29_000)
    expect(hub.fetch).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1000)
    expect(w.find('[data-test="users-apply-failed"]').exists()).toBe(false)
    w.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(hub.fetch).toHaveBeenCalledTimes(4)
  })

  it('shows no config of a listener that is off, or of a key the hub doesn’t have', async () => {
    await shared('awg', 20)
    await person('Anna')
    const anna = await userNamed('Anna')
    const l = anna.listeners[0]
    const users = [anna, { ...anna, id: 'b', name: 'Bob', listeners: [{ ...l, has_config: false }] }]
    hub.fetch.mockImplementation(async () => new Response(JSON.stringify({ apply: { state: 'done', message: null }, listeners: [{ id: l.id, name: 'awg', enabled: false }], users })))
    const w = await mountView()
    expect(whyNot(w, 'Anna')).toBe('Their listeners are disabled: enable one to send access.')
    expect(rowOf(w, 'Bob').find('[data-test="user-show"]').exists()).toBe(false)
    expect(rowOf(w, 'Bob').text()).toContain('the hub doesn’t have their key'.replace('’', "'"))
  })

  it('shows a link where each user has a port of their own', async () => {
    await share(socks('proxy', 1080), { shared: true, ports: { first: 21000, last: 21001 } })
    const w = await mountView()
    await w.get('[data-test="users-add"]').trigger('click')
    await settle()
    await fill(w, { 'user-name': 'anna' })
    const uri = () => (w.get('[data-test="share-uri"]').element as HTMLInputElement).value
    expect(w.get('.share-title').text()).toBe('Link for anna')
    expect(w.get('.share-note').text()).toContain('as this user')
    expect(uri()).toContain('@vpn.example.com:21000')
    expect(uri()).not.toContain(':p@')
    // No certificate, so nothing to skip the check of.
    expect(w.find('[data-test="share-insecure"]').exists()).toBe(false)
    // One listener: nothing to switch between.
    expect(w.find('[data-test="share-choices"]').exists()).toBe(false)
    await w.get('[data-test="share-close"]').trigger('click')
    expect(rowOf(w, 'anna').get('[data-test="user-show"]').text()).toBe('Send access')
    const was = (await userNamed('anna')).listeners[0]
    expect(was).toMatchObject({ port: 21000, has_config: true })

    // The ports run out.
    await person('boris')
    await person('vera')
    const again = await mountView()
    expect(again.get('[data-test="users-left-out"]').text()).toContain('1 user has no access through proxy: it has no ports left')
    expect(rowOf(again, 'vera').find('[data-test="user-show"]').exists()).toBe(false)
  })

  it('shows a link with the user’s own path', async () => {
    const target = { matching_path: '/in', protocol: { type: 'vless', user_id: 'listeners' } }
    const cdn = { name: 'cdn', address: '0.0.0.0:8080', protocol: { type: 'websocket', targets: [target] } }
    await share(cdn, { shared: true })
    const anna = await person('anna')
    expect(anna.listeners[0]).toMatchObject({ name: 'cdn', has_config: true })
    expect(anna.listeners[0].port).toBeUndefined()
    const w = await mountView()
    const show = rowOf(w, 'anna').get('[data-test="user-show"]')
    expect(show.text()).toBe('Send access')
    await show.trigger('click')
    await settle()
    const uri = (w.get('[data-test="share-uri"]').element as HTMLInputElement).value
    expect(uri).toContain('@vpn.example.com:8080')
    expect(uri).toMatch(/path=%2Fin%2F\w/)
    expect(uri).not.toContain('listeners')
  })

  it('offers to skip the check of a self-signed certificate in a link', async () => {
    const tls = { name: 'trojan', address: '0.0.0.0:443', protocol: { type: 'tls', default_tls_target: { cert: 'c', key: 'k', protocol: { type: 'trojan', password: 'p' } } } }
    await share(tls, { shared: true, ports: { first: 21000, last: 21009 } })
    await person('anna')
    const w = await mountView()
    await rowOf(w, 'anna').get('[data-test="user-show"]').trigger('click')
    await settle()
    expect(w.find('[data-test="share-insecure"]').exists()).toBe(true)
  })

  it('narrows a user to some listeners, and keeps that through other changes', async () => {
    const home = await shared('home', 20)
    const work = await share(socks('work', 1080), { shared: true, ports: { first: 21000, last: 21009 } })
    await person('anna')
    const w = await mountView()
    /** The listeners their access dialog offers; none to switch between when there is one. */
    const names = async () => {
      await rowOf(w, 'anna').get('[data-test="user-show"]').trigger('click')
      await settle()
      const out = [w.get('#share-title').text(), ...w.findAll('[data-test="share-choice"]').map((b) => b.text())]
      await w.get('[data-test="share-close"]').trigger('click')
      await settle()
      return out
    }
    expect(await names()).toEqual(['Config for anna', 'home', 'work'])
    expect(rowOf(w, 'anna').find('[data-test="user-access"]').exists()).toBe(false)

    const edit = async () => {
      await rowOf(w, 'anna').get('[data-test="user-edit"]').trigger('click')
      await settle()
    }
    await edit()
    expect((w.get('[data-test="user-everywhere"]').element as HTMLInputElement).checked).toBe(true)
    expect(w.find('[data-test="user-listener"]').exists()).toBe(false)
    await w.get('[data-test="user-narrowed"]').setValue(true)
    const boxes = w.findAll('[data-test="user-listener"]')
    expect(boxes.map((b) => (b.element as HTMLInputElement).checked)).toEqual([true, true])
    await boxes[0].setValue(false)
    await fill(w, {})
    expect((await userNamed('anna')).access).toEqual([work])
    expect(await names()).toEqual(['Link for anna'])
    expect(rowOf(w, 'anna').get('[data-test="user-access"]').text()).toBe('Only through work')

    await chooseRowAction(rowOf(w, 'anna'), 'toggle')
    await settle()
    expect(await userNamed('anna')).toMatchObject({ access: [work], enabled: false })

    await edit()
    await w.get('[data-test="user-everywhere"]').setValue(true)
    await fill(w, {})
    expect((await userNamed('anna')).access).toBeNull()
    expect((await userNamed('anna')).listeners.map((l) => l.id)).toEqual([home, work])
  })

  it('asks about listeners only when there are several', async () => {
    await shared('home', 20)
    const w = await mountView()
    await w.get('[data-test="users-add"]').trigger('click')
    await settle()
    expect(w.find('[data-test="user-everywhere"]').exists()).toBe(false)
  })

  describe('quotas', () => {
    const GIB = 2 ** 30
    // The mock hub says that everyone used 3 GB of theirs.
    const over = { bytes: 2 * GIB, reset: 'monthly' as const }

    it('gives one, and shows what is used of it', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 8, 12) })
      const w = await mountView()
      await w.get('[data-test="users-add"]').trigger('click')
      await settle()
      expect(w.find('[data-test="user-reset"]').exists()).toBe(false)
      await w.get('[data-test="quota-size"]').setValue('1.5')
      expect((w.get('[data-test="user-reset"]').element as HTMLSelectElement).value).toBe('monthly')
      expect(w.get('.user-form').text()).toContain('midnight UTC')
      await fill(w, { 'user-name': 'Anna' })
      expect((await userNamed('Anna')).quota).toMatchObject({ bytes: 1.5 * GIB, reset: 'monthly' })
      const day = new Date(Date.UTC(2027, 0, 1)).toLocaleDateString('en', { month: 'short', day: 'numeric' })
      expect(rowOf(w, 'Anna').get('[data-test="user-quota"]').text()).toBe(`2.8 GiB of 1.5 GiB used, starts again ${day}`)
    })

    it('lets someone back in with more of it, and keeps it through other changes', async () => {
      await person('Anna', { quota: over })
      const w = await mountView()
      expect(rowOf(w, 'Anna').get('[data-test="user-state"]').text()).toBe('Over quota')
      const edit = async () => {
        await rowOf(w, 'Anna').get('[data-test="user-edit"]').trigger('click')
        await settle()
      }
      await edit()
      expect(w.get('.user-form').text()).toContain('lets them back in')
      await fill(w, { 'user-note': 'asked' })
      expect(await userNamed('Anna')).toMatchObject({ note: 'asked', disabled: 'quota', quota: over })
      await edit()
      await fill(w, { 'quota-size': '5', 'user-reset': 'never' })
      expect(await userNamed('Anna')).toMatchObject({ enabled: true, quota: { bytes: 5 * GIB, reset: null } })
      expect(rowOf(w, 'Anna').get('[data-test="user-quota"]').text()).toBe('2.8 GiB of 5.0 GiB used')
      await edit()
      await fill(w, { 'quota-size': '' })
      expect((await userNamed('Anna')).quota).toBeNull()
      expect(rowOf(w, 'Anna').find('[data-test="user-quota"]').exists()).toBe(false)
    })

    it('starts one again, and turns off someone who is over', async () => {
      await person('Anna', { quota: over })
      const w = await mountView()
      const toggle = () => chooseRowAction(rowOf(w, 'Anna'), 'toggle').then(settle)
      await toggle()
      expect((await userNamed('Anna')).disabled).toBe('admin')
      // Enabled, but still over.
      await toggle()
      expect((await userNamed('Anna')).disabled).toBe('quota')
      await chooseRowAction(rowOf(w, 'Anna'), 'restart')
      await settle()
      expect(await userNamed('Anna')).toMatchObject({ enabled: true, quota: { used: 0 } })
    })

    it('keeps the bytes of a size that isn’t touched', async () => {
      await person('Anna', { quota: { bytes: 5_000_000_001 } })
      const w = await mountView()
      await rowOf(w, 'Anna').get('[data-test="user-edit"]').trigger('click')
      await settle()
      await fill(w, { 'user-name': 'Ann' })
      expect((await userNamed('Ann')).quota).toMatchObject({ bytes: 5_000_000_001, reset: null })
    })

    it('are not offered by a hub that has none', async () => {
      await person('Anna')
      await person('Boris')
      const w = await mountView()
      useSessionStore().features = ['users']
      await settle()
      expect(w.find('[data-test="users-select"]').exists()).toBe(false)
      await w.get('[data-test="users-add"]').trigger('click')
      await settle()
      expect(w.find('[data-test="quota-size"]').exists()).toBe(false)
    })
  })

  describe('several at once', () => {
    const at = (w: W, test: string) => w.get(`[data-test="${test}"]`)
    const pick = async (w: W, ...names: string[]) => {
      for (const n of names) await rowOf(w, n).get('[data-test="user-select"]').setValue(true)
    }
    async function selecting() {
      const w = await mountView()
      await at(w, 'users-select').trigger('click')
      return w
    }

    it('adds days', async () => {
      await person('Anna', { expires_at: 4102444800 })
      await person('Boris')
      await person('Vera', { expires_at: 4102444800 })
      const w = await selecting()
      expect(rowOf(w, 'Anna').find('[data-test="user-edit"]').exists()).toBe(false)
      expect(at(w, 'bulk-status').text()).toBe('None selected')
      expect(at(w, 'bulk-days').attributes('disabled')).toBeDefined()
      await pick(w, 'Anna', 'Boris')
      expect(at(w, 'bulk-status').text()).toBe('2 selected')
      await at(w, 'bulk-days').trigger('click')
      await settle()
      expect(w.get('.bulk-dialog h2').text()).toBe('Add days to 2 users')
      await at(w, 'bulk-n').setValue('7')
      await w.get('.bulk-form').trigger('submit')
      await settle()
      expect(w.find('.bulk-form').exists()).toBe(false)
      expect(at(w, 'bulk-status').text()).toBe('Changed 1 of 2.')
      expect((await now()).users.map((u) => u.expires_at)).toEqual([4102444800 + 7 * 86400, null, 4102444800])
      await at(w, 'users-select').trigger('click')
      expect(w.find('[data-test="bulk"]').exists()).toBe(false)
      expect(rowOf(w, 'Anna').find('[data-test="user-edit"]').exists()).toBe(true)
    })

    it('adds to quotas, and starts them again', async () => {
      await person('Anna', { quota: { bytes: 2 ** 30 } })
      await person('Boris', { quota: { bytes: 2 ** 30 } })
      const w = await selecting()
      expect(at(w, 'bulk-over').text()).toBe('Over quota (2)')
      await at(w, 'bulk-all').setValue(true)
      await at(w, 'bulk-quota').trigger('click')
      await settle()
      await w.get('.bulk-dialog [data-test="quota-size"]').setValue('1')
      await w.get('.bulk-form').trigger('submit')
      await settle()
      expect((await now()).users.map((u) => u.quota?.bytes)).toEqual([2 ** 31, 2 ** 31])
      await at(w, 'bulk-restart').trigger('click')
      await settle()
      expect((await now()).users.every((u) => u.enabled && u.quota?.used === 0)).toBe(true)
      expect(w.find('[data-test="bulk-over"]').exists()).toBe(false)
    })

    it('deletes those who have expired', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 8, 12) })
      await person('Anna', { expires_at: fromDateInput('2026-12-09') })
      await person('Boris')
      await person('Vera', { expires_at: fromDateInput('2026-12-09') })
      vi.setSystemTime(new Date(2026, 11, 20, 12))
      const w = await selecting()
      await at(w, 'bulk-expired').trigger('click')
      await at(w, 'bulk-delete').trigger('click')
      await settle()
      const dialog = w.findAll('.confirm-dialog').find((d) => d.text().includes('Anna, Vera'))!
      await dialog.get('input').setValue('3')
      await dialog.get('form').trigger('submit')
      await settle()
      expect((await now()).users).toHaveLength(3)
      await dialog.get('input').setValue('2')
      await dialog.get('form').trigger('submit')
      await settle()
      expect((await now()).users.map((u) => u.name)).toEqual(['Boris'])
      expect(at(w, 'bulk-status').text()).toBe('Deleted 2.')
      expect(at(w, 'bulk-delete').attributes('disabled')).toBeDefined()
    })

    it('says what the hub refuses', async () => {
      await person('Anna')
      await person('Boris')
      const w = await selecting()
      await pick(w, 'Anna')
      hub.fetch.mockImplementation((p: string, i?: RequestInit) => (p === '/users/bulk' ? Promise.resolve(new Response('{"message":"No"}', { status: 422 })) : mockHubFetch(p, i)))
      await at(w, 'bulk-restart').trigger('click')
      await settle()
      expect(at(w, 'users-failed').text()).toContain('No')
      await at(w, 'bulk-days').trigger('click')
      await settle()
      await w.get('.bulk-form').trigger('submit')
      await settle()
      expect(at(w, 'bulk-error').text()).toBe('No')
      expect(at(w, 'bulk-status').text()).toBe('1 selected')
    })
  })

  describe('usage', () => {
    const traffic = (download: number) => ({ upload: download / 10, download })
    /** The hub's answers to `/usage`, by the number of points asked for. */
    const answer = (users: (points: number, user: string | null) => unknown[], counted = true) =>
      hub.fetch.mockImplementation((p: string, i?: RequestInit) => {
        if (!p.startsWith('/usage?')) return mockHubFetch(p, i)
        const q = new URLSearchParams(p.slice(7))
        return Promise.resolve(new Response(JSON.stringify({ counted, from: Number(q.get('from')), step: Number(q.get('step')), users: users(Number(q.get('points')), q.get('user')) })))
      })
    const moved = (id: string, points: number, total = 5 * 1024 ** 3) => ({
      id,
      name: 'Anna',
      total: traffic(total),
      points: Array.from({ length: points }, (_, i) => traffic(i === points - 1 ? total : 0)),
      listeners: [
        { id: 1, name: 'home', traffic: traffic(total) },
        { traffic: traffic(0) },
      ],
    })

    it('shows what each user moved in 30 days', async () => {
      await shared('home', 30)
      const anna = await person('Anna')
      await person('Boris')
      answer((points) => [moved(anna.id, points)])
      const w = await mountView()
      const of = rowOf(w, 'Anna').get('[data-test="user-usage"]')
      expect(of.text()).toContain('5.0 GiB')
      expect(of.text()).toContain('512.0 MiB')
      expect(of.attributes('aria-label')).toBe('Usage of Anna, 30 days: 5.0 GiB downloaded, 512.0 MiB uploaded')
      expect(rowOf(w, 'Boris').get('[data-test="user-usage"]').text()).toBe('No traffic in 30 days')
    })

    it('shows one user’s over time and by listener', async () => {
      await shared('home', 30)
      const anna = await person('Anna')
      answer((points, user) => (user && points === 24 ? [] : [moved(anna.id, points)]))
      const w = await mountView()
      await rowOf(w, 'Anna').get('[data-test="user-usage"]').trigger('click')
      await settle()
      const dialog = w.get('.usage-dialog')
      expect(dialog.get('h2').text()).toBe('Usage of Anna')
      expect(dialog.get('[data-test="usage-download"]').text()).toBe('5.0 GiB')
      expect(dialog.findAll('[data-test="usage-listener"]').map((l) => l.get('span').text())).toEqual(['home', 'No longer shared'])
      expect(hub.fetch.mock.lastCall![0]).toContain(`&points=30&user=${anna.id}`)

      // A point of the chart, by keys.
      const chart = dialog.get('[data-test="usage-chart"]')
      expect(chart.attributes('aria-valuetext')).toBe('30 days: 5.0 GiB downloaded, 512.0 MiB uploaded')
      await chart.trigger('keydown', { key: 'End' })
      expect(chart.attributes('aria-valuenow')).toBe('29')
      const today = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', weekday: 'short' }).format(new Date())
      expect(dialog.get('[data-test="usage-readout"]').text()).toContain(today)
      await chart.trigger('keydown', { key: 'ArrowLeft' })
      expect(dialog.get('[data-test="usage-readout"]').text()).toContain('0 B')
      await chart.trigger('keydown', { key: 'Escape' })
      expect(dialog.get('[data-test="usage-readout"]').text()).toBe('Peak 5.0 GiB')

      // Another period, with nothing in it.
      await dialog.get('[data-test="usage-day"]').trigger('click')
      await settle()
      expect(dialog.get('[data-test="usage-day"]').attributes('aria-pressed')).toBe('true')
      expect(dialog.get('[data-test="usage-download"]').text()).toBe('0 B')
      expect(dialog.get('[data-test="usage-readout"]').text()).toBe('No traffic')
      expect(dialog.find('[data-test="usage-listener"]').exists()).toBe(false)
    })

    it('says so when shoes doesn’t count, and asks nothing of a hub that can’t say', async () => {
      await shared('home', 30)
      await person('Anna')
      answer(() => [], false)
      const w = await mountView()
      expect(w.find('[data-test="users-uncounted"]').exists()).toBe(true)
      expect(w.find('[data-test="user-usage"]').exists()).toBe(false)
      w.unmount()
      hub.fetch.mockClear()
      useSessionStore().features = ['users']
      mount(UsersView, { global: { provide: { [routerKey as symbol]: { push } }, stubs: { RouterLink: true } } })
      await settle()
      expect(hub.fetch.mock.calls.some(([p]) => p.startsWith('/usage'))).toBe(false)
    })

    it('has the mock hub’s numbers', async () => {
      await shared('home', 30)
      await person('Anna')
      const w = await mountView()
      expect(rowOf(w, 'Anna').get('[data-test="user-usage"]').text()).toMatch(/GiB|MiB/)
    })
  })

  it('links to what someone has open, while they are on', async () => {
    await shared('awg', 20)
    await person('anna')
    await person('boris', { enabled: false })
    const w = await mountView()
    const link = rowOf(w, 'anna').get('[data-test="user-connections"]')
    expect(link.attributes('data-to')).toBe('connections')
    expect(link.attributes('aria-label')).toBe("anna's connections")
    expect(rowOf(w, 'boris').find('[data-test="user-connections"]').exists()).toBe(false)
  })

  it('has that link in the menu on a phone', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    try {
      await shared('awg', 20)
      const { id } = await person('anna')
      const w = await mountView()
      expect(w.find('[data-test="user-connections"]').exists()).toBe(false)
      await chooseRowAction(rowOf(w, 'anna'), 'connections')
      expect(push).toHaveBeenCalledWith({ name: 'connections', query: { user: id } })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

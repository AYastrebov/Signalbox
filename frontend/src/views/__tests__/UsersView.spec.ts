import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { User, UserList } from '../../types/hub'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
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
const call = async (path: string, method = 'GET', body?: unknown, headers = {}) => mockHubFetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
const now = async () => (await (await call('/users')).json()) as UserList
const userNamed = async (name: string) => (await now()).users.find((u) => u.name === name)!

const listener = (name: string, net: number) => ({
  name,
  address: `0.0.0.0:518${net}`,
  protocol: { type: 'wireguard', private_key: btoa('0123456789abcdef0123456789abcdef'), addresses: [`10.${net}.0.1/24`], peers: [] },
  rules: ['allow-all-direct'],
})
let live = 0
/** A listener shared with users; its row's id. */
async function shared(name: string, net: number): Promise<number> {
  const added = await call('/entries', 'POST', { entry: listener(name, net) }, { 'If-Match': `"${live}"` })
  live = (await added.json()).revision.id
  const list = await (await call('/entries')).json()
  const id = list.rows.find((r: { name?: string }) => r.name === name).id
  const res = await call(`/entries/${id}/users`, 'POST', { shared: true }, { 'If-Match': `"${live}"` })
  live = (await res.json()).revision.id
  return id
}
const person = async (name: string, more: Partial<User> = {}) => (await call('/users', 'POST', { name, ...more })).json() as Promise<User>

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
  await vi.dynamicImportSettled()
  await flushPromises()
}
async function mountView() {
  useSessionStore().features = ['forms-listeners', 'users']
  const w = mount(UsersView, { attachTo: document.body, global: { stubs: { RouterLink: { props: ['to'], template: '<a :data-to="to.name"><slot /></a>' } } } })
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
  it('says how to share a listener when none is', async () => {
    const w = await mountView()
    expect(w.get('[data-test="users-start"]').text()).toContain('Share with users')
    expect(w.get('[data-test="users-start"] a').attributes('data-to')).toBe('listeners')
    expect(w.find('[data-test="users-empty"]').exists()).toBe(true)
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

  it('has a config button for each listener of several, and opens none by itself', async () => {
    const a = await shared('awg', 20)
    const b = await shared('awg2', 30)
    const w = await mountView()
    await w.get('[data-test="users-add"]').trigger('click')
    await settle()
    await fill(w, { 'user-name': 'Anna' })
    expect(w.find('.share').exists()).toBe(false)
    const buttons = rowOf(w, 'Anna').findAll('[data-test="user-show"]')
    expect(buttons.map((x) => x.text())).toEqual(['Config for awg', 'Config for awg2'])
    await buttons[1].trigger('click')
    await settle()
    expect(hub.fetch.mock.calls.some(([p]) => p === `/entries/${b}/share`)).toBe(true)
    expect(hub.fetch.mock.calls.some(([p]) => p === `/entries/${a}/share`)).toBe(false)
  })

  it('disables and enables, keeping the rest', async () => {
    await shared('awg', 20)
    await person('Anna', { note: 'flat 4', expires_at: 4102444800 })
    const w = await mountView()
    await chooseRowAction(rowOf(w, 'Anna'), 'toggle')
    await settle()
    expect(await userNamed('Anna')).toMatchObject({ enabled: false, disabled: 'admin', note: 'flat 4', expires_at: 4102444800 })
    expect(rowOf(w, 'Anna').get('[data-test="user-state"]').text()).toBe('Disabled')
    expect(rowOf(w, 'Anna').get('[data-test="user-show"]').attributes('disabled')).toBeDefined()
    await chooseRowAction(rowOf(w, 'Anna'), 'toggle')
    await settle()
    expect((await userNamed('Anna')).enabled).toBe(true)
    expect(rowOf(w, 'Anna').find('[data-test="user-state"]').exists()).toBe(false)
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
    expect(w.get('.confirm-dialog').text()).toContain('stops working at once')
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
    const w = mount(UsersView, { attachTo: document.body, global: { stubs: { RouterLink: true } } })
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
    expect(rowOf(w, 'Anna').get('[data-test="user-show"]').attributes('disabled')).toBeDefined()
    expect(rowOf(w, 'Bob').find('[data-test="user-show"]').exists()).toBe(false)
    expect(rowOf(w, 'Bob').text()).toContain('the hub doesn’t have their key'.replace('’', "'"))
  })
})

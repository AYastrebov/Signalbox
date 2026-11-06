import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const hub = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../lib/hub-api', () => ({ hubFetch: (p: string, i?: RequestInit) => hub.fetch(p, i) }))

import { mockHubFetch, resetMockHub } from '../../mock/hub'
import { appBasePath } from '../../lib/app-mode'
import { useSessionStore } from '../../stores/session'
import type { EntryKind } from '../../forms/validate'
import { useEntryDraft } from '../useEntryDraft'
import { useEntriesPage } from '../useEntriesPage'

enableAutoUnmount(afterEach)

type Page = ReturnType<typeof useEntriesPage>

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}

const LISTENERS = { page: 'listeners' as const, kinds: ['server', 'tun'] as EntryKind[], noun: () => 'listener' }
const EXITS = { page: 'exits' as const, kinds: ['client_group'] as EntryKind[], noun: () => 'exit' }

async function mountPage(opts: Parameters<typeof useEntriesPage>[0]): Promise<Page> {
  let page: Page | null = null
  mount(
    defineComponent({
      setup() {
        page = useEntriesPage(opts)
        return () => h('div')
      },
    }),
  )
  await settle()
  return page!
}

const socks = { name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' } }
const group = { client_group: 'nl', client_proxies: ['direct'] }
const NEW = { certificate: false }

beforeEach(async () => {
  setActivePinia(createPinia())
  resetMockHub()
  localStorage.clear()
  hub.fetch.mockReset()
  hub.fetch.mockImplementation((p: string, i?: RequestInit) => mockHubFetch(p, i))
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
  useSessionStore().features = ['forms-listeners', 'forms-exits']
  useSessionStore().username = 'admin'
})

afterEach(() => localStorage.clear())

describe('useEntriesPage', () => {
  it("exit and listener new drafts don't collide", async () => {
    const listeners = await mountPage(LISTENERS)
    listeners.openNew(socks, NEW)
    listeners.formValue.value = { ...socks, name: 'edge-draft' }
    await nextTick()

    const exits = await mountPage(EXITS)
    expect(exits.newDraft.value).toBeNull()
    exits.openNew(group, { ...NEW, kind: 'client_group' })
    exits.formValue.value = { ...group, client_group: 'nl-draft' }
    await nextTick()

    expect(useEntryDraft('listeners:new', 'admin').load()).toEqual({ base: null, entry: { ...socks, name: 'edge-draft' } })
    expect(useEntryDraft('exits:new', 'admin').load()).toEqual({ base: null, entry: { ...group, client_group: 'nl-draft' } })
    // A fresh Listeners page offers its own new draft, not the exit's.
    const again = await mountPage(LISTENERS)
    expect(again.newDraft.value).toEqual({ ...socks, name: 'edge-draft' })
    // Discarding one leaves the other.
    exits.discardNew()
    expect(useEntryDraft('exits:new', 'admin').load()).toBeNull()
    expect(useEntryDraft('listeners:new', 'admin').load()).not.toBeNull()
  })

  it('the listeners page keeps exit drafts', async () => {
    // No row 9 exists: the Listeners page drops its own draft for it, never the exit's.
    useEntryDraft('exits:9', 'admin').save({ base: null, entry: group })
    useEntryDraft('exits:new', 'admin').save({ base: null, entry: group })
    useEntryDraft('listeners:9', 'admin').save({ base: null, entry: socks })
    await mountPage(LISTENERS)
    expect(useEntryDraft('listeners:9', 'admin').load()).toBeNull()
    expect(useEntryDraft('exits:9', 'admin').load()).not.toBeNull()
    expect(useEntryDraft('exits:new', 'admin').load()).not.toBeNull()
    // And the other way round.
    useEntryDraft('listeners:9', 'admin').save({ base: null, entry: socks })
    await mountPage(EXITS)
    expect(useEntryDraft('exits:9', 'admin').load()).toBeNull()
    expect(useEntryDraft('listeners:9', 'admin').load()).not.toBeNull()
  })

  it('an old unprefixed new draft opens on the Listeners page', async () => {
    const prefix = `panel.entryDraft.v1:${appBasePath()}:admin:`
    localStorage.setItem(`${prefix}new`, JSON.stringify({ savedAt: Date.now(), draft: { base: null, entry: socks } }))
    const exits = await mountPage(EXITS)
    expect(exits.newDraft.value).toBeNull()
    const listeners = await mountPage(LISTENERS)
    expect(listeners.newDraft.value).toEqual(socks)
    // Moved to its namespaced key, once.
    expect(localStorage.getItem(`${prefix}new`)).toBeNull()
    expect(localStorage.getItem(`${prefix}listeners:new`)).not.toBeNull()
    listeners.resumeNew()
    await nextTick()
    expect(listeners.editing.value?.kind).toBe('server')
    expect(listeners.formValue.value).toEqual(socks)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, toRef } from 'vue'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const store = vi.hoisted(() => ({
  servers: [{ id: 's1', name: 'Oracle', url: 'https://ctl.example:9090', token: 'CIPHERTEXT' }],
  activeServerId: 's1',
  getResolvedToken: vi.fn(async () => 'plain-secret'),
  updateServerAsync: vi.fn(async () => {}),
  addServer: vi.fn(),
  addServerAsync: vi.fn(async () => 's2'),
  removeServer: vi.fn(),
  setActive: vi.fn(),
}))
vi.mock('../../../stores/server', () => ({ useServerStore: () => reactiveStore }))
const reactiveStore = reactive(store)
vi.mock('pinia', async (orig) => ({
  ...(await orig<typeof import('pinia')>()),
  storeToRefs: (s: typeof store) => ({ servers: toRef(s, 'servers'), activeServerId: toRef(s, 'activeServerId') }),
}))

vi.mock('../../../composables/useApi', () => ({
  testConnection: async () => ({ ok: true, message: 'Connected — shoes 0.3.7' }),
}))

import SettingsServers from '../SettingsServers.vue'

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  store.getResolvedToken.mockClear()
  store.updateServerAsync.mockClear()
  store.addServerAsync.mockClear()
})

describe('SettingsServers', () => {
  it('edits with the decrypted secret, never the stored ciphertext', async () => {
    const w = mount(SettingsServers)
    await w.find('button[title="Edit"]').trigger('click')
    await flushPromises()
    expect(store.getResolvedToken).toHaveBeenCalledWith('s1')
    const secret = w.find('.server-form input[type="password"]').element as HTMLInputElement
    expect(secret.value).toBe('plain-secret')
    await w.find('.server-form').trigger('submit')
    await flushPromises()
    expect(store.updateServerAsync).toHaveBeenCalledWith('s1', expect.objectContaining({ token: 'plain-secret' }))
  })

  it('gives the add and edit forms distinct test-result ids', async () => {
    const w = mount(SettingsServers)
    await w.find('button[title="Edit"]').trigger('click')
    await flushPromises()
    await w.find('.add-btn').trigger('click')
    const forms = w.findAll('.server-form')
    expect(forms).toHaveLength(2)
    await forms[1].find('input[placeholder="http://127.0.0.1:9090"]').setValue('http://other:9090')
    for (const f of forms) {
      await f.find('.conn-test .ui-btn').trigger('click')
    }
    await flushPromises()
    const ids = w.findAll('.test-result').map((r) => r.attributes('id'))
    expect(ids).toEqual(['server-edit-s1-test-result', 'server-add-test-result'])
    const described = w.findAll('.conn-test .ui-btn').map((b) => b.attributes('aria-describedby'))
    expect(described).toEqual(ids)
  })

  it('shows an error instead of a form when the secret cannot be decrypted', async () => {
    store.getResolvedToken.mockRejectedValueOnce(new Error('Panel is locked'))
    const w = mount(SettingsServers)
    await w.find('button[title="Edit"]').trigger('click')
    await flushPromises()
    expect(w.find('.server-form').exists()).toBe(false)
    expect(w.find('.edit-error').text()).toContain('Panel is locked')
  })
})

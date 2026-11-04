import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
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
  storeToRefs: (s: typeof store) => {
    const { toRef } = require('vue') as typeof import('vue')
    return { servers: toRef(s, 'servers'), activeServerId: toRef(s, 'activeServerId') }
  },
}))

import SettingsServers from '../SettingsServers.vue'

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

  it('shows an error instead of a form when the secret cannot be decrypted', async () => {
    store.getResolvedToken.mockRejectedValueOnce(new Error('Panel is locked'))
    const w = mount(SettingsServers)
    await w.find('button[title="Edit"]').trigger('click')
    await flushPromises()
    expect(w.find('.server-form').exists()).toBe(false)
    expect(w.find('.edit-error').text()).toContain('Panel is locked')
  })
})

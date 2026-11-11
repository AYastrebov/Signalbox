import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const api = vi.hoisted(() => ({ getMcp: vi.fn(), setMcp: vi.fn() }))
vi.mock('../../../lib/hub-tokens', () => api)
vi.mock('../../../lib/session-expiry', () => ({ confirmSignedOut: vi.fn(async () => false) }))
const copyText = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../../lib/clipboard', () => ({ copyText }))

import SettingsMcp from '../SettingsMcp.vue'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

describe('SettingsMcp', () => {
  it('is off until switched on, then shows the endpoint and a config without a token', async () => {
    api.getMcp.mockResolvedValue({ enabled: false, path: '/p4th/mcp' })
    api.setMcp.mockResolvedValue({ enabled: true, path: '/p4th/mcp' })
    const w = mount(SettingsMcp)
    await flushPromises()
    expect(w.find('[data-test=mcp-details]').exists()).toBe(false)
    await w.find('[data-test=mcp-switch]').setValue(true)
    await flushPromises()
    expect(api.setMcp).toHaveBeenCalledWith(true)
    expect(w.find('[data-test=mcp-url]').text()).toBe(`${window.location.origin}/p4th/mcp`)
    const snippet = JSON.parse(w.find('[data-test=mcp-snippet]').text())
    expect(snippet.mcpServers.shoes.headers.Authorization).toBe('Bearer <API token>')
    await w.findAll('button').find((b) => b.text() === 'Copy')!.trigger('click')
    await flushPromises()
    expect(copyText).toHaveBeenCalledWith(w.find('[data-test=mcp-snippet]').text())
  })
})

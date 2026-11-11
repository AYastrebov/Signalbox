import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { ApiToken } from '../../../lib/hub-tokens'
import { ApiRequestError } from '../../../lib/api-error'

const api = vi.hoisted(() => ({
  listTokens: vi.fn(),
  createToken: vi.fn(),
  revokeToken: vi.fn(),
}))
vi.mock('../../../lib/hub-tokens', () => api)
vi.mock('../../../lib/session-expiry', () => ({ confirmSignedOut: vi.fn(async () => false) }))
const copyText = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../../lib/clipboard', () => ({ copyText }))

import SettingsTokens from '../SettingsTokens.vue'

const row = (id: number, name: string, scope: ApiToken['scope'], last: number | null = null): ApiToken => ({
  id,
  name,
  scope,
  created_at: 1_700_000_000,
  last_used_at: last,
})

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

async function setup(rows: ApiToken[]) {
  api.listTokens.mockResolvedValue(rows)
  const w = mount(SettingsTokens, { attachTo: document.body })
  await flushPromises()
  return w
}

describe('SettingsTokens', () => {
  it('lists tokens with their access and last use, never their text', async () => {
    const w = await setup([row(1, 'backup', 'read'), row(2, 'agent', 'admin', Math.floor(Date.now() / 1000) - 120)])
    const rows = w.findAll('[data-test=token-row]')
    expect(rows.map((r) => r.find('.token-name').text())).toEqual(['backup', 'agent'])
    expect(rows[0].text()).toContain('Read only')
    expect(rows[0].text()).toContain('Never used')
    expect(rows[1].text()).toContain('Admin')
    expect(rows[1].text()).toMatch(/Used 2m \d+s ago/)
    w.unmount()
  })

  it('shows a new token once, copies it, and forgets it on Done', async () => {
    const w = await setup([])
    expect(w.text()).toContain('No tokens yet.')
    api.createToken.mockResolvedValue({ token: 'shp_secret', row: row(3, 'ci', 'admin') })
    await w.find('[data-test=name]').setValue('  ci ')
    await w.find('[data-test=scope-admin]').setValue(true)
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(api.createToken).toHaveBeenCalledWith('ci', 'admin')
    expect(w.find('[data-test=token]').text()).toBe('shp_secret')
    expect(w.findAll('[data-test=token-row]')).toHaveLength(1)
    await w.findAll('button').find((b) => b.text() === 'Copy')!.trigger('click')
    await flushPromises()
    expect(copyText).toHaveBeenCalledWith('shp_secret')
    expect(w.text()).toContain('Copied')
    await w.findAll('button').find((b) => b.text() === 'Done')!.trigger('click')
    expect(w.find('[data-test=made]').exists()).toBe(false)
    expect(w.html()).not.toContain('shp_secret')
    w.unmount()
  })

  it('asks for a name and shows the hub’s refusal', async () => {
    const w = await setup([])
    await w.find('form').trigger('submit')
    expect(w.find('[role=alert]').text()).toBe('Give the token a name')
    expect(api.createToken).not.toHaveBeenCalled()
    api.createToken.mockRejectedValue(new ApiRequestError('A token with that name exists', 409))
    await w.find('[data-test=name]').setValue('ci')
    await w.find('form').trigger('submit')
    await flushPromises()
    expect(w.find('[role=alert]').text()).toBe('A token with that name exists')
    w.unmount()
  })

  it('revokes a token once its name is typed', async () => {
    const w = await setup([row(1, 'backup', 'read')])
    api.revokeToken.mockResolvedValue(undefined)
    await w.find('[aria-label="Revoke token backup"]').trigger('click')
    await flushPromises()
    const dialog = w.find('dialog')
    expect(dialog.attributes('open')).toBeDefined()
    await dialog.find('input').setValue('backup')
    await dialog.find('form').trigger('submit')
    await flushPromises()
    expect(api.revokeToken).toHaveBeenCalledWith(1)
    expect(w.findAll('[data-test=token-row]')).toHaveLength(0)
    w.unmount()
  })
})

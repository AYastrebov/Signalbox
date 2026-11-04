import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ApiRequestError } from '../../../lib/api-error'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('../../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode: 'hub' }) }))

import SettingsAccount from '../SettingsAccount.vue'
import { useSessionStore } from '../../../stores/session'

function setup() {
  setActivePinia(createPinia())
  const session = useSessionStore()
  session.username = 'admin'
  const logout = vi.spyOn(session, 'logout').mockResolvedValue()
  const changePassword = vi.spyOn(session, 'changePassword').mockResolvedValue()
  const wrapper = mount(SettingsAccount)
  return { wrapper, logout, changePassword }
}

async function fill(wrapper: ReturnType<typeof setup>['wrapper'], cur: string, next: string, confirm: string) {
  await wrapper.find('[data-test=current]').setValue(cur)
  await wrapper.find('[data-test=new]').setValue(next)
  await wrapper.find('[data-test=confirm]').setValue(confirm)
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

describe('SettingsAccount', () => {
  beforeEach(() => push.mockReset())
  afterEach(() => vi.restoreAllMocks())

  it('shows username and signs out', async () => {
    const { wrapper, logout } = setup()
    expect(wrapper.text()).toContain('admin')
    await wrapper.find('[data-test=sign-out]').trigger('click')
    await flushPromises()
    expect(logout).toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith({ name: 'login' })
  })

  it('rejects mismatched confirmation before calling the API', async () => {
    const { wrapper, changePassword } = setup()
    await fill(wrapper, 'old', 'a-long-new-password', 'different-password')
    expect(changePassword).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain("Passwords don't match")
  })

  it('rejects short passwords client-side', async () => {
    const { wrapper, changePassword } = setup()
    await fill(wrapper, 'old', 'short', 'short')
    expect(changePassword).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('New password must be at least 12 characters')
  })

  it('shows server error on wrong current password', async () => {
    const { wrapper, changePassword } = setup()
    changePassword.mockRejectedValueOnce(new ApiRequestError('Current password is wrong', 401))
    await fill(wrapper, 'wrong', 'a-long-new-password', 'a-long-new-password')
    expect(changePassword).toHaveBeenCalledWith('wrong', 'a-long-new-password')
    expect(wrapper.text()).toContain('Current password is wrong')
  })

  it('shows success and clears fields', async () => {
    const { wrapper } = setup()
    await fill(wrapper, 'old', 'a-long-new-password', 'a-long-new-password')
    expect(wrapper.text()).toContain('Password changed. Other sessions were signed out.')
    expect((wrapper.find('[data-test=current]').element as HTMLInputElement).value).toBe('')
  })

  it('ties each password input to its label', () => {
    const { wrapper } = setup()
    for (const [dt, text] of [
      ['current', 'Current password'],
      ['new', 'New password'],
      ['confirm', 'Confirm new password'],
    ]) {
      const input = wrapper.find(`[data-test=${dt}]`)
      const id = input.attributes('id')
      expect(id).toBeTruthy()
      const label = wrapper.find(`label[for="${id}"]`)
      expect(label.exists()).toBe(true)
      expect(label.text()).toBe(text)
    }
  })
})

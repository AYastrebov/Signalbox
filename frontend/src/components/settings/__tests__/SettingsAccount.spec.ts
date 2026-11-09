import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ApiRequestError } from '../../../lib/api-error'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('../../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode: 'hub' }) }))
// The app router, as used by lib/session-expiry's confirmSignedOut().
const appPush = vi.fn()
vi.mock('../../../router', () => ({
  default: {
    currentRoute: { value: { name: 'settings', fullPath: '/settings?tab=account' } },
    push: (...args: unknown[]) => appPush(...args),
  },
}))

import SettingsAccount from '../SettingsAccount.vue'
import { useSessionStore } from '../../../stores/session'

function setup() {
  setActivePinia(createPinia())
  const session = useSessionStore()
  session.username = 'admin'
  const logout = vi.spyOn(session, 'logout').mockResolvedValue(true)
  const changePassword = vi.spyOn(session, 'changePassword').mockResolvedValue()
  const refresh = vi.spyOn(session, 'refresh').mockResolvedValue(true)
  const wrapper = mount(SettingsAccount)
  return { wrapper, logout, changePassword, refresh }
}

async function fill(wrapper: ReturnType<typeof setup>['wrapper'], cur: string, next: string, confirm: string) {
  await wrapper.find('[data-test=current]').setValue(cur)
  await wrapper.find('[data-test=new]').setValue(next)
  await wrapper.find('[data-test=confirm]').setValue(confirm)
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

describe('SettingsAccount', () => {
  beforeEach(() => {
    push.mockReset()
    appPush.mockReset()
  })
  afterEach(() => vi.restoreAllMocks())

  it('shows username and signs out', async () => {
    const { wrapper, logout } = setup()
    expect(wrapper.text()).toContain('admin')
    await wrapper.find('[data-test=sign-out]').trigger('click')
    await flushPromises()
    expect(logout).toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith({ name: 'login' })
  })

  it('goes to login when the hub did not confirm the sign-out', async () => {
    const { wrapper, logout } = setup()
    logout.mockResolvedValueOnce(false)
    await wrapper.find('[data-test=sign-out]').trigger('click')
    await flushPromises()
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

  it('shows server error on wrong current password (session still valid)', async () => {
    const { wrapper, changePassword, refresh } = setup()
    changePassword.mockRejectedValueOnce(new ApiRequestError('Current password is wrong', 401))
    await fill(wrapper, 'wrong', 'a-long-new-password', 'a-long-new-password')
    expect(changePassword).toHaveBeenCalledWith('wrong', 'a-long-new-password')
    expect(refresh).toHaveBeenCalled()
    expect(wrapper.text()).toContain('Current password is wrong')
    expect(appPush).not.toHaveBeenCalled()
  })

  it('redirects to login with a way back on a 401 when the session is gone', async () => {
    const { wrapper, changePassword, refresh } = setup()
    changePassword.mockRejectedValueOnce(new ApiRequestError('Not signed in', 401))
    refresh.mockResolvedValueOnce(false)
    await fill(wrapper, 'old-password', 'a-long-new-password', 'a-long-new-password')
    expect(refresh).toHaveBeenCalled()
    expect(appPush).toHaveBeenCalledWith({
      name: 'login',
      query: { redirect: '/settings?tab=account' },
    })
    expect(wrapper.find('[role=alert]').exists()).toBe(false)
  })

  it('shows success and clears fields', async () => {
    const { wrapper } = setup()
    await fill(wrapper, 'old', 'a-long-new-password', 'a-long-new-password')
    expect(wrapper.text()).toContain('Password changed. Other sessions were signed out.')
    expect((wrapper.find('[data-test=current]').element as HTMLInputElement).value).toBe('')
  })

  it('clears the success line once the user types again', async () => {
    const { wrapper } = setup()
    await fill(wrapper, 'old', 'a-long-new-password', 'a-long-new-password')
    expect(wrapper.find('[role=status]').exists()).toBe(true)
    await wrapper.find('[data-test=current]').setValue('a')
    expect(wrapper.find('[role=status]').exists()).toBe(false)
  })

  it('a second submit while the first is in flight sends nothing', async () => {
    const { wrapper, changePassword } = setup()
    let finish!: () => void
    changePassword.mockReturnValueOnce(new Promise<void>((r) => (finish = r)))
    await wrapper.find('[data-test=current]').setValue('old')
    await wrapper.find('[data-test=new]').setValue('a-long-new-password')
    await wrapper.find('[data-test=confirm]').setValue('a-long-new-password')
    await wrapper.find('form').trigger('submit')
    await wrapper.find('form').trigger('submit') // Enter again in a field
    finish()
    await flushPromises()
    expect(changePassword).toHaveBeenCalledTimes(1)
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

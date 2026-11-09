import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { setLocale } from '../../i18n'
import { ApiRequestError } from '../../lib/api-error'

const push = vi.fn()
const route = { query: {} as Record<string, unknown> }
vi.mock('vue-router', () => ({ useRouter: () => ({ push }), useRoute: () => route }))
vi.mock('../../lib/runtime-config', () => ({ getRuntimeConfig: () => ({ mode: 'hub' }) }))

import LoginView from '../LoginView.vue'
import { useSessionStore } from '../../stores/session'

function setup(unreachable = false) {
  setActivePinia(createPinia())
  const session = useSessionStore()
  session.unreachable = unreachable
  const login = vi.spyOn(session, 'login').mockResolvedValue()
  const refresh = vi.spyOn(session, 'refresh').mockResolvedValue(false)
  const wrapper = mount(LoginView)
  return { wrapper, session, login, refresh }
}

async function signIn(wrapper: ReturnType<typeof setup>['wrapper']) {
  await wrapper.find('#login-user').setValue('admin')
  await wrapper.find('#login-pass').setValue('pw')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
}

describe('LoginView', () => {
  beforeEach(() => {
    push.mockReset()
    route.query = {}
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await setLocale('en')
  })

  it('says the hub is unreachable when the page-load check got no answer, and Try again rechecks', async () => {
    const { wrapper, session, refresh } = setup(true)
    const banner = wrapper.find('[data-test=unreachable]')
    expect(banner.attributes('role')).toBe('alert')
    expect(banner.text()).toContain("Can't reach shoes-admin")

    // Still down: the message stays and the button comes back.
    refresh.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await wrapper.find('[data-test=retry]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test=unreachable]').exists()).toBe(true)
    expect(wrapper.find('[data-test=retry]').attributes('disabled')).toBeUndefined()

    // Back, signed out: the message goes and the form is ready.
    refresh.mockImplementationOnce(async () => {
      session.unreachable = false
      return false
    })
    await wrapper.find('[data-test=retry]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test=unreachable]').exists()).toBe(false)
    expect(push).not.toHaveBeenCalled()
  })

  it('Try again goes on to the page asked for when the cookie is still good', async () => {
    route.query = { redirect: '/settings' }
    const { wrapper, refresh } = setup(true)
    refresh.mockResolvedValueOnce(true)
    await wrapper.find('[data-test=retry]').trigger('click')
    await flushPromises()
    expect(push).toHaveBeenCalledWith('/settings')
  })

  it('a sign-in with no answer shows the unreachable message, not the network error', async () => {
    const { wrapper, login } = setup()
    login.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await signIn(wrapper)
    expect(wrapper.find('[data-test=unreachable]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Failed to fetch')

    login.mockRejectedValueOnce(new ApiRequestError('Bad gateway', 502))
    await signIn(wrapper)
    expect(wrapper.find('[data-test=unreachable]').exists()).toBe(true)
  })

  it('a wrong password shows the hub\'s message and clears the unreachable one', async () => {
    const { wrapper, login } = setup(true)
    login.mockRejectedValueOnce(new ApiRequestError('Invalid username or password', 401))
    await signIn(wrapper)
    expect(wrapper.find('[data-test=unreachable]').exists()).toBe(false)
    expect(wrapper.find('[role=alert]').text()).toBe('Invalid username or password')
  })

  it('follows only a safe redirect after signing in', async () => {
    route.query = { redirect: '//evil.example' }
    const { wrapper } = setup()
    await signIn(wrapper)
    expect(push).toHaveBeenCalledWith('/')
  })

  it('has the message in Russian', async () => {
    await setLocale('ru')
    const { wrapper } = setup(true)
    expect(wrapper.find('[data-test=unreachable]').text()).toContain('Не удаётся связаться с shoes-admin')
    expect(wrapper.find('[data-test=retry]').text()).toBe('Повторить')
  })
})

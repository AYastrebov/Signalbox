import { defineStore } from 'pinia'
import { shallowRef } from 'vue'
import { fetchHubStatus, hubFetch } from '../lib/hub-api'
import { ApiRequestError } from '../lib/api-error'
import type { SessionState } from '../types/hub.generated'
import { clearEntryDrafts } from '../composables/useEntryDraft'
import { noteHubStatus } from '../lib/app-update'
import { t } from '../i18n'
import type { HubDirs } from '../types/hub'

/** Plain fetch against the sidecar's /auth routes. Deliberately not `useApi`: its 401 handling would loop. */
async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await hubFetch(path, {
    ...init,
    headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
  })
  if (!res.ok) {
    const wait = res.status === 429 ? Number(res.headers.get('Retry-After')) : 0
    if (wait > 0) {
      const n = Math.ceil(wait / 60)
      throw new ApiRequestError(t('auth.login.tooMany', { n }, n), 429)
    }
    const body = await res.json().catch(() => null)
    throw new ApiRequestError(body?.message || `HTTP ${res.status}`, res.status)
  }
  return res
}

/** Hub-mode sign-in state. Only meaningful when `getAppMode() === 'hub'`. */
export const useSessionStore = defineStore('session', () => {
  const username = shallowRef<string | null>(null)
  const checked = shallowRef(false)
  const features = shallowRef<string[]>([])
  /** Where the hub keeps shoes' config and its data (`/status` `dirs`): the forms resolve relative paths against it. */
  const dirs = shallowRef<HubDirs | null>(null)
  /** The last session check couldn't tell (a network error, or an answer other than 200 or 401): the login view says so. */
  const unreachable = shallowRef(false)

  /** Feature flags and dirs from /status. A failure leaves them empty: gated UI stays hidden. */
  async function loadFeatures(): Promise<void> {
    try {
      const status = await fetchHubStatus()
      // The first reply is this tab's baseline; a later sign-in or re-check compares against it.
      noteHubStatus(status)
      features.value = status.features ?? []
      dirs.value = status.dirs ?? null
    } catch {
      features.value = []
      dirs.value = null
    }
  }

  /**
   * Ask the sidecar who we are. Resolves true when signed in, false when not.
   * Rejects on network failure or other errors, leaving state untouched, so
   * callers can tell "signed out" from "hub unreachable".
   *
   * Concurrent callers (several 401s or dropped sockets at once) share one
   * in-flight check instead of each asking `/auth/session`.
   */
  let refreshing: Promise<boolean> | null = null
  function refresh(): Promise<boolean> {
    if (!refreshing) {
      refreshing = checkSession().finally(() => {
        refreshing = null
      })
    }
    return refreshing
  }

  /**
   * `/auth/session` answers 200 signed in or not (`username` null when not), so a signed-out
   * load leaves no 401 in the browser's console; anything else means the hub couldn't tell.
   */
  async function checkSession(): Promise<boolean> {
    try {
      const res = await authFetch('/auth/session')
      const who = ((await res.json()) as SessionState).username
      username.value = who
      checked.value = true
      unreachable.value = false
      if (who === null) return false
      await loadFeatures()
      return true
    } catch (e) {
      unreachable.value = true
      throw e
    }
  }

  async function login(user: string, password: string): Promise<void> {
    await authFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: user, password }),
    })
    username.value = user
    checked.value = true
    unreachable.value = false
    await loadFeatures()
  }

  /**
   * Sign out. Never rejects: this tab's session state goes even if the hub doesn't
   * answer, since the operator is leaving, and the guard must not bounce them back.
   * Resolves false when the hub didn't confirm (its cookie may outlive the tab's state).
   */
  async function logout(): Promise<boolean> {
    // Unsaved entry forms hold passwords and keys in plain text: they go too.
    clearEntryDrafts()
    try {
      await authFetch('/auth/logout', { method: 'POST' })
      return true
    } catch (e) {
      console.warn('Sign-out request failed; signed out in this tab only', e)
      return false
    } finally {
      username.value = null
      features.value = []
      dirs.value = null
    }
  }

  async function changePassword(current: string, next: string): Promise<void> {
    await authFetch('/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current, new: next }),
    })
  }

  return { username, checked, features, dirs, unreachable, refresh, login, logout, changePassword }
})

import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { useServerStore } from '../stores/server'
import { appBasePath, getAppMode } from '../lib/app-mode'
import { useSessionStore } from '../stores/session'
import { safeRedirect } from '../lib/safe-redirect'
import { getRuntimeApiUrl } from '../lib/runtime-config'
import { loadAreas, t, type LazyArea } from '../i18n'
import { chunkFailed, forgetLoadFailure, isChunkLoadError } from '../lib/app-update'

// The pages that edit shoes' config load their strings with their view, in parallel, and the route
// renders once both are in. The Routing, Certificates and Global pages use the Listeners and Exits
// pages' row and dialog strings too. On Exits and Routing the forms, and their strings, load when
// one opens (lib/lazy-form.ts).
const FORMS_AREAS: readonly LazyArea[] = ['forms', 'listeners', 'exits']
const EXITS_AREAS: readonly LazyArea[] = ['exits', 'listeners']
const ROUTING_AREAS: readonly LazyArea[] = [...EXITS_AREAS, 'routing']
const CERTIFICATES_AREAS: readonly LazyArea[] = [...FORMS_AREAS, 'certificates']
const GLOBAL_AREAS: readonly LazyArea[] = [...FORMS_AREAS, 'global']
// Share, on the Users page too, is the Listeners page's.
const USERS_AREAS: readonly LazyArea[] = ['listeners', 'users']
function withAreas<T>(names: readonly LazyArea[], view: () => Promise<T>): () => Promise<T> {
  return () => Promise.all([view(), loadAreas(names)]).then(([m]) => m)
}

const router = createRouter({
  history: createWebHistory(appBasePath()),
  routes: [
    {
      path: '/',
      name: 'dashboard',
      component: () => import('../views/DashboardView.vue'),
    },
    {
      path: '/connections',
      name: 'connections',
      component: () => import('../views/ConnectionsView.vue'),
    },
    {
      path: '/exits',
      name: 'exits',
      // In direct mode too, where it shows what runs.
      component: withAreas(EXITS_AREAS, () => import('../views/ExitsView.vue')),
    },
    // The page before spec 37: old links keep their `#proxy-…`.
    { path: '/proxies', redirect: (to) => ({ name: 'exits', hash: to.hash }) },
    {
      path: '/routing',
      name: 'routing',
      // In direct mode too, as Exits.
      component: withAreas(ROUTING_AREAS, () => import('../views/RoutingView.vue')),
    },
    { path: '/rules', redirect: { name: 'routing' } },
    {
      path: '/logs',
      name: 'logs',
      component: () => import('../views/LogsView.vue'),
    },
    {
      path: '/listeners',
      name: 'listeners',
      // Lazy: the forms (and ajv, and their strings) load with this route, never with the entry.
      component: withAreas(FORMS_AREAS, () => import('../views/ListenersView.vue')),
      meta: { feature: 'forms-listeners' },
    },
    {
      path: '/users',
      name: 'users',
      component: withAreas(USERS_AREAS, () => import('../views/UsersView.vue')),
      meta: { feature: 'users' },
    },
    {
      path: '/certificates',
      name: 'certificates',
      // Lazy, as the Listeners page: the forms load with this route.
      component: withAreas(CERTIFICATES_AREAS, () => import('../views/CertificatesView.vue')),
      meta: { feature: 'forms-certificates' },
    },
    {
      path: '/global',
      name: 'global',
      // Lazy, as the Listeners page: the limits form loads with this route.
      component: withAreas(GLOBAL_AREAS, () => import('../views/GlobalView.vue')),
      meta: { feature: 'forms-global' },
    },
    {
      path: '/config',
      name: 'config',
      component: () => import('../views/ConfigView.vue'),
      meta: { feature: 'config-apply' },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('../views/LoginView.vue'),
      meta: { blank: true },
    },
    {
      path: '/welcome',
      name: 'welcome',
      component: () => import('../views/WelcomeView.vue'),
      meta: { blank: true },
    },
    {
      path: '/unlock',
      name: 'unlock',
      component: () => import('../views/UnlockView.vue'),
      meta: { blank: true },
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('../views/SettingsView.vue'),
      meta: { requiresUnlock: true },
    },
    // An address the panel has no page for (an old bookmark, a typo) goes home rather than to an empty page.
    { path: '/:unknown(.*)*', redirect: '/' },
  ],
})

router.beforeEach(async (to) => {
  if (getAppMode() === 'hub') {
    // Hub mode: the sidecar owns auth. No vault, welcome or unlock.
    const session = useSessionStore()
    if (!session.checked) {
      try {
        await session.refresh()
      } catch {
        // Hub unreachable: treat as signed out. The store records it (`unreachable`), so the
        // login view says so and offers Try again; the next navigation asks again too.
      }
    }
    if (!session.username) {
      if (to.name !== 'login') return { name: 'login', query: { redirect: to.fullPath } }
      return
    }
    if (to.name === 'login') {
      return safeRedirect(to.query.redirect)
    }
    if (to.name === 'welcome' || to.name === 'unlock') return { path: '/' }
    // Feature-gated routes: an older hub doesn't offer them.
    if (typeof to.meta.feature === 'string' && !session.features.includes(to.meta.feature)) return { path: '/' }
    return
  }

  // Feature-gated routes need the hub; direct mode has no features.
  if (to.meta.feature) return { path: '/' }

  const auth = useAuthStore()
  const server = useServerStore()

  // Ensure stores are initialized
  if (auth.mode === undefined) {
    auth.initFromStorage()
    server.initFromVault()
  }

  // Compat: auto-create server from VITE_API_TOKEN if vault is empty
  const compatToken = import.meta.env.VITE_API_TOKEN
  const compatUrl = getRuntimeApiUrl()
  if (compatToken && !server.hasServers()) {
    await server.addServerAsync({
      name: t('errors.defaultServerName'),
      url: compatUrl || window.location.origin,
      token: compatToken,
    })
  }

  // If mode is not set, force welcome
  if (auth.mode === undefined && to.name !== 'welcome') {
    return { name: 'welcome' }
  }

  // If locked and not on an auth page, redirect to unlock
  if (!auth.isReady && to.meta.blank !== true) {
    return { name: 'unlock', query: { redirect: to.fullPath } }
  }

  // If ready but no servers, redirect to welcome to add a server
  // (skip in mock mode)
  const useMock = import.meta.env.VITE_MOCK === 'true'
  if (auth.isReady && !server.hasServers() && !useMock && to.name !== 'welcome') {
    return { name: 'welcome' }
  }

  // If on welcome/unlock but already ready, redirect home
  if (auth.isReady && to.meta.blank === true && to.name !== 'welcome') {
    return { path: '/' }
  }

  // Settings requires unlock
  if (to.meta.requiresUnlock && !auth.isReady) {
    return { name: 'unlock', query: { redirect: to.fullPath } }
  }
})

// A lazy view whose chunk is gone (the hub or the image was upgraded under this tab): the
// navigation stops where it was and the shell offers a reload that opens the page asked for, or,
// when the server doesn't answer, says so.
// Registering a handler silences vue-router's own logging, so anything else is logged here.
router.onError((error, to) => {
  if (isChunkLoadError(error)) void chunkFailed(to.fullPath)
  else console.error(error)
})
router.afterEach((_to, _from, failure) => {
  if (!failure) forgetLoadFailure()
})

export default router

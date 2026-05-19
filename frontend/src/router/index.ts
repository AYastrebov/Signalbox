import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { useServerStore } from '../stores/server'
import { getRuntimeApiUrl } from '../lib/runtime-config'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      name: 'dashboard',
      component: () => import('../views/DashboardView.vue'),
    },
    {
      path: '/peers',
      name: 'peers',
      component: () => import('../views/PeersView.vue'),
    },
    {
      path: '/peers/:id',
      name: 'peer-detail',
      component: () => import('../views/PeerDetailView.vue'),
      props: true,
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
  ],
})

router.beforeEach(async (to) => {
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
      name: 'Default Server',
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

export default router

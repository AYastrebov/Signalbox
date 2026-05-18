import { createRouter, createWebHistory } from 'vue-router'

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
  ],
})

export default router

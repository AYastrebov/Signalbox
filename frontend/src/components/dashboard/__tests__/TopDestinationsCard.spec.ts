import { afterEach, beforeEach, expect, it } from 'vitest'
import { enableAutoUnmount, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { setLocale } from '../../../i18n'
import { conn } from '../../../utils/__tests__/fixtures'
import TopDestinationsCard from '../TopDestinationsCard.vue'

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => setLocale('en'))

it('says where each destination leaves, the server itself included', async () => {
  const w = mount(TopDestinationsCard, {
    props: {
      connections: [conn({ chains: ['DIRECT'], upload: 9, metadata: { host: 'a.com' } }), conn({ chains: ['nl', 'pick'], metadata: { host: 'b.com' } })],
      rates: new Map(),
    },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  expect(w.findAll('.exit').map((e) => e.text())).toEqual(['straight from this server', 'via nl'])
  await setLocale('ru')
  await w.vm.$nextTick()
  expect(w.findAll('.exit').map((e) => e.text())).toEqual(['прямо с этого сервера', 'через nl'])
})

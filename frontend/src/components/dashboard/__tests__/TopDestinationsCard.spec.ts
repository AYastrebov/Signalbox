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

it("doesn't call a destination direct when part of it goes through exits", () => {
  const to = (chains: string[], upload: number, host = 'a.com') => conn({ id: `${host}-${chains}`, chains, upload, metadata: { host } })
  const w = mount(TopDestinationsCard, {
    props: { connections: [to(['DIRECT'], 900), to(['nl'], 5), to(['nl'], 9, 'b.com'), to(['de'], 2, 'b.com'), to(['DIRECT'], 1, 'b.com')], rates: new Map() },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  expect(w.findAll('.exit').map((e) => e.text())).toEqual(['mostly straight from this server, and by 1 more exit', 'mostly via nl, and by 2 more exits'])
})

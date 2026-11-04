import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import GroupCard from '../GroupCard.vue'
import { setLocale } from '../../../i18n'
import type { GroupProxy, Proxy } from '../../../types/api'

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))

const leaf = (name: string): Proxy => ({ name, type: 'VLESS', udp: true, alive: true, history: [] })
const proxies = { a: leaf('a'), b: leaf('b') }

function mountCard(group: GroupProxy) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }, { path: '/c', name: 'connections', component: { render: () => null } }] })
  return mount(GroupCard, {
    props: { group, proxies, load: undefined, memberLoads: new Map(), testing: new Set<string>(), results: new Map() },
    global: { plugins: [router] },
  })
}

describe('GroupCard', () => {
  it('selector members are pressable buttons; picking emits select', async () => {
    const w = mountCard({ name: 's', type: 'Selector', all: ['a', 'b'], now: 'a', udp: true, alive: true, history: [] })
    const picks = w.findAll('button.pick')
    expect(picks.map((b) => b.attributes('aria-pressed'))).toEqual(['true', 'false'])
    await picks[1].trigger('click')
    expect(w.emitted('select')).toEqual([['b']])
    await picks[0].trigger('click') // the current one: no-op
    expect(w.emitted('select')).toHaveLength(1)
  })

  it('URL-test members are not selectable, and health is spelled out', () => {
    const w = mountCard({ name: 'u', type: 'URLTest', all: ['a', 'b'], now: 'a', udpNow: 'b', testUrl: 'https://t', health: 'dead', udp: true, alive: false, history: [] })
    expect(w.findAll('button.pick')).toHaveLength(0)
    expect(w.find('.health').text()).toBe('Dead')
    expect(w.text()).toContain('UDP currently uses b')
    expect(w.find('.member.current').text()).toContain('active')
  })

  it('speaks Russian: type label, health and the UDP note', async () => {
    await setLocale('ru')
    const w = mountCard({ name: 'u', type: 'URLTest', all: ['a', 'b'], now: 'a', udpNow: 'b', testUrl: 'https://t', health: 'dead', udp: true, alive: false, history: [] })
    expect(w.find('.badge').text()).toBe('URL-тест')
    expect(w.find('.health').text()).toBe('Недоступна')
    expect(w.text()).toContain('проверяя https://t.')
    expect(w.text()).toContain('UDP сейчас идёт через b.')
    expect(w.find('.member.current').text()).toContain('активен')
  })
})

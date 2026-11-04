import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import type { LogEntry } from '../../../types/api'
import LogList from '../LogList.vue'

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))

const ROW = 28
const entries = (from: number, to: number): LogEntry[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ seq: from + i, level: 'info', time: '2026-11-04T00:00:00Z', message: `line ${from + i}` }))

// jsdom has no layout: give the scroll box a real-looking geometry.
function fakeLayout(el: HTMLElement, count: () => number, viewport = 280) {
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => viewport })
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => count() * ROW })
}

async function setup(list: LogEntry[]) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
  const w = mount(LogList, { props: { entries: list, wrap: false }, global: { plugins: [router] } })
  await flushPromises()
  const box = w.find('.vlist').element as HTMLElement
  let n = list.length
  fakeLayout(box, () => n)
  return { w, box, setEntries: async (next: LogEntry[]) => {
    n = next.length
    await w.setProps({ entries: next })
    await flushPromises()
  } }
}

describe('LogList', () => {
  it('follows the tail as lines arrive', async () => {
    const { box, setEntries } = await setup(entries(1, 50))
    await setEntries(entries(1, 60))
    expect(box.scrollTop).toBe(60 * ROW)
  })

  it('stops following when scrolled up, counts new lines, and jumps back', async () => {
    const { w, box, setEntries } = await setup(entries(1, 50))
    box.scrollTop = 100
    await w.find('.vlist').trigger('scroll')
    await setEntries(entries(1, 53))
    expect(box.scrollTop).toBe(100)
    expect(w.find('.jump').text()).toBe('Jump to latest (3 new)')

    await w.find('.jump').trigger('click')
    expect(box.scrollTop).toBe(53 * ROW)
    await setEntries(entries(1, 54))
    expect(w.find('.jump').exists()).toBe(false)
    expect(box.scrollTop).toBe(54 * ROW)
  })

  it('keeps the lines under a reader in place while the full buffer drops old ones', async () => {
    const { w, box, setEntries } = await setup(entries(1, 1000))
    box.scrollTop = 10 * ROW
    await w.find('.vlist').trigger('scroll')
    await setEntries(entries(4, 1003))
    expect(box.scrollTop).toBe(7 * ROW)
  })
})

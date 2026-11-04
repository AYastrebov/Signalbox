import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import type { LogEntry } from '../../../types/api'
import LogList from '../LogList.vue'

enableAutoUnmount(afterEach)

const ROW = 28 // unwrapped row height (LogList)
const WRAPPED = 40 // a wrapped row's height in this fake layout
const VIEWPORT = 280

const entries = (from: number, to: number): LogEntry[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ seq: from + i, level: 'info', time: '2026-11-04T00:00:00Z', message: `line ${from + i}` }))

// jsdom has no layout. Fake it on the prototype, so it already holds while
// the component mounts: scroll boxes are VIEWPORT tall and as long as their
// rows; wrapped rows sit WRAPPED apart in the order of their seq.
let rowCount = 0
let firstSeq = 1
const restore: Array<() => void> = []
function fake<K extends 'clientHeight' | 'scrollHeight' | 'offsetTop' | 'offsetHeight'>(key: K, get: (el: HTMLElement) => number | undefined) {
  // jsdom defines some of these on Element, some on HTMLElement.
  let proto: object | null = HTMLElement.prototype
  while (proto && !Object.getOwnPropertyDescriptor(proto, key)) proto = Object.getPrototypeOf(proto)
  const original = Object.getOwnPropertyDescriptor(proto!, key)!
  const own = proto === HTMLElement.prototype
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    get(this: HTMLElement) {
      return get(this) ?? original.get!.call(this)
    },
  })
  restore.push(() => {
    if (own) Object.defineProperty(HTMLElement.prototype, key, original)
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]
  })
}
const isBox = (el: HTMLElement) => el.classList.contains('vlist') || el.classList.contains('flow')
const isFlowRow = (el: HTMLElement) => !!el.dataset.seq && !!el.parentElement?.classList.contains('flow')

beforeEach(() => {
  setActivePinia(createPinia())
  fake('clientHeight', (el) => (isBox(el) ? VIEWPORT : undefined))
  fake('scrollHeight', (el) => (isBox(el) ? rowCount * (el.classList.contains('flow') ? WRAPPED : ROW) : undefined))
  fake('offsetTop', (el) => (isFlowRow(el) ? (Number(el.dataset.seq) - firstSeq) * WRAPPED : undefined))
  fake('offsetHeight', (el) => (isFlowRow(el) ? WRAPPED : undefined))
})
afterEach(() => restore.splice(0).forEach((r) => r()))

async function setup(list: LogEntry[]) {
  rowCount = list.length
  firstSeq = list[0]?.seq ?? 1
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
  const w = mount(LogList, { props: { entries: list, wrap: false }, global: { plugins: [router] } })
  await flushPromises()
  const box = () => w.find('.vlist, .flow').element as HTMLElement
  return {
    w,
    box,
    setEntries: async (next: LogEntry[]) => {
      rowCount = next.length
      firstSeq = next[0]?.seq ?? 1
      await w.setProps({ entries: next })
      await flushPromises()
    },
  }
}

describe('LogList', () => {
  it('starts at the newest line, including when it remounts with a full buffer', async () => {
    const { box } = await setup(entries(1, 1000))
    expect(box().scrollTop).toBe(1000 * ROW)
  })

  it('follows the tail as lines arrive', async () => {
    const { box, setEntries } = await setup(entries(1, 50))
    await setEntries(entries(1, 60))
    expect(box().scrollTop).toBe(60 * ROW)
  })

  it('stops following when scrolled up, counts new lines, and jumps back', async () => {
    const { w, box, setEntries } = await setup(entries(1, 50))
    box().scrollTop = 100
    await w.find('.vlist').trigger('scroll')
    await setEntries(entries(1, 53))
    expect(box().scrollTop).toBe(100)
    expect(w.find('.jump').text()).toBe('Jump to latest (3 new)')

    await w.find('.jump').trigger('click')
    expect(box().scrollTop).toBe(53 * ROW)
    await setEntries(entries(1, 54))
    expect(w.find('.jump').exists()).toBe(false)
    expect(box().scrollTop).toBe(54 * ROW)
  })

  it('keeps the lines under a reader in place while the full buffer drops old ones', async () => {
    const { w, box, setEntries } = await setup(entries(1, 1000))
    box().scrollTop = 10 * ROW
    await w.find('.vlist').trigger('scroll')
    await setEntries(entries(4, 1003))
    expect(box().scrollTop).toBe(7 * ROW)
  })

  it('keeps a reader on the same line when wrap swaps the scroll box', async () => {
    const { w, box } = await setup(entries(1, 50))
    // Reading line 21, 5 px into it.
    box().scrollTop = 20 * ROW + 5
    await w.find('.vlist').trigger('scroll')

    await w.setProps({ wrap: true })
    await flushPromises()
    expect(box().classList.contains('flow')).toBe(true)
    expect(box().scrollTop).toBe(20 * WRAPPED + 5)

    await w.setProps({ wrap: false })
    await flushPromises()
    expect(box().classList.contains('vlist')).toBe(true)
    expect(box().scrollTop).toBe(20 * ROW + 5)
  })
})

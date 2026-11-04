import { afterEach, describe, expect, it } from 'vitest'
import { h } from 'vue'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import VirtualList from '../VirtualList.vue'

enableAutoUnmount(afterEach)

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}` }))

function render(n: number) {
  return mount(VirtualList, {
    props: { items: items(n), itemHeight: 40, itemKey: (x: unknown) => (x as { id: string }).id, threshold: 200 },
    slots: { default: ({ item }: { item: unknown }) => h('span', { class: 'cell' }, (item as { id: string }).id) },
  })
}

describe('VirtualList', () => {
  it('renders every row below the threshold', () => {
    expect(render(150).findAll('.cell')).toHaveLength(150)
  })

  it('renders only a window past the threshold, and moves it on scroll', async () => {
    const w = render(4000)
    const first = w.findAll('.cell')
    // jsdom has no layout, so the viewport falls back to 600 px: 15 rows + 8 overscan.
    expect(first.length).toBeLessThan(40)
    expect(first[0].text()).toBe('r0')
    expect(w.find('.vlist-spacer').attributes('style')).toContain('height: 160000px')

    const box = w.find('.vlist').element as HTMLElement
    box.scrollTop = 40 * 2000
    await w.find('.vlist').trigger('scroll')
    const texts = w.findAll('.cell').map((c) => c.text())
    expect(texts).toContain('r2000')
    expect(texts).not.toContain('r0')
  })
})

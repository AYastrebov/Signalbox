import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, shallowRef } from 'vue'
import ActionMenu, { type ActionMenuItem } from '../ActionMenu.vue'

enableAutoUnmount(afterEach)

const ITEMS: ActionMenuItem[] = [
  { id: 'toggle', label: 'Disable', test: 'action-toggle' },
  { id: 'up', label: 'Move up', disabled: true, test: 'action-up' },
  { id: 'down', label: 'Move down', test: 'action-down' },
  { id: 'toYaml', label: 'Edit as YAML', disabled: true, hint: 'Enable it first.', test: 'action-to-yaml' },
  { id: 'delete', label: 'Delete', danger: true, test: 'action-delete' },
]

function mountMenu(props: Partial<{ items: ActionMenuItem[]; disabled: boolean }> = {}) {
  const chosen: string[] = []
  /** What had focus as each choice arrived: what the page records as the opener. */
  const focusAtChoice: Array<Element | null> = []
  // A control before and after the menu, for Tab and for an outside click.
  const Host = defineComponent({
    setup() {
      const items = shallowRef(props.items ?? ITEMS)
      return () =>
        h('div', [
          h('button', { type: 'button', 'data-test': 'before' }, 'Before'),
          h(ActionMenu, { name: 'edge', items: items.value, disabled: props.disabled ?? false, onSelect: (id: string) => (chosen.push(id), focusAtChoice.push(document.activeElement)) }),
          h('p', { 'data-test': 'outside' }, 'Text'),
        ])
    },
  })
  const w = mount(Host, { attachTo: document.body })
  return { w, chosen, focusAtChoice }
}

const button = (w: VueWrapper) => w.get('[data-test="row-menu"]')
const menu = (w: VueWrapper) => w.find('[role="menu"]')
const items = (w: VueWrapper) => w.findAll('[role="menuitem"]')
const active = () => document.activeElement as HTMLElement | null
/** A key pressed on whatever has focus. */
async function key(w: VueWrapper, k: string) {
  active()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
  await w.vm.$nextTick()
}

describe('ActionMenu', () => {
  it('is a menu button named for its row, closed until pressed', async () => {
    const { w } = mountMenu()
    const b = button(w)
    expect(b.attributes('aria-haspopup')).toBe('menu')
    expect(b.attributes('aria-expanded')).toBe('false')
    expect(b.attributes('aria-label')).toBe('More actions for edge')
    // The visible word is part of the name (WCAG 2.5.3).
    expect(b.text()).toBe('More')
    expect(menu(w).exists()).toBe(false)

    await b.trigger('click')
    expect(b.attributes('aria-expanded')).toBe('true')
    const m = menu(w)
    expect(m.exists()).toBe(true)
    expect(b.attributes('aria-controls')).toBe(m.attributes('id'))
    expect(m.attributes('aria-labelledby')).toBe(b.attributes('id'))
    expect(items(w).map((i) => i.text())).toEqual(['Disable', 'Move up', 'Move down', 'Edit as YAML', 'Delete'])
    // Opening puts focus on the first item; the items are reached with the arrows, not Tab.
    expect(active()).toBe(items(w)[0].element)
    expect(items(w).every((i) => i.attributes('tabindex') === '-1')).toBe(true)
  })

  it('keeps unavailable items in place as aria-disabled, with the reason tied to the item', async () => {
    const { w, chosen } = mountMenu()
    await button(w).trigger('click')
    const up = w.get('[data-test="action-up"]')
    expect(up.attributes('aria-disabled')).toBe('true')
    // Not the disabled attribute: the item stays focusable, so the arrows reach it and a screen reader reads it.
    expect(up.attributes('disabled')).toBeUndefined()
    await up.trigger('click')
    expect(chosen).toEqual([])
    expect(menu(w).exists()).toBe(true)

    const toYaml = w.get('[data-test="action-to-yaml"]')
    const hint = w.get(`#${toYaml.attributes('aria-describedby')}`)
    expect(hint.text()).toBe('Enable it first.')
  })

  it('sets the destructive item last, after a separator', async () => {
    const { w } = mountMenu()
    await button(w).trigger('click')
    const children = menu(w).findAll(':scope > li')
    expect(children.at(-2)!.attributes('role')).toBe('separator')
    expect(children.at(-1)!.find('[data-test="action-delete"]').classes()).toContain('action-menu-item--danger')
  })

  it('moves focus with the arrows, Home and End, wrapping at the ends and skipping no item', async () => {
    const { w } = mountMenu()
    await button(w).trigger('click')
    const el = () => items(w).map((i) => i.element)
    await key(w, 'ArrowDown')
    expect(active()).toBe(el()[1])
    await key(w, 'ArrowDown')
    await key(w, 'ArrowDown')
    await key(w, 'ArrowDown')
    expect(active()).toBe(el()[4])
    await key(w, 'ArrowDown')
    expect(active()).toBe(el()[0])
    await key(w, 'ArrowUp')
    expect(active()).toBe(el()[4])
    await key(w, 'Home')
    expect(active()).toBe(el()[0])
    await key(w, 'End')
    expect(active()).toBe(el()[4])
  })

  it('opens on the last item with ArrowUp and on the first with ArrowDown', async () => {
    const { w } = mountMenu()
    await button(w).trigger('keydown', { key: 'ArrowUp' })
    expect(active()).toBe(items(w).at(-1)!.element)
    await key(w, 'Escape')
    await button(w).trigger('keydown', { key: 'ArrowDown' })
    expect(active()).toBe(items(w)[0].element)
  })

  it('chooses an item with Enter or a click, closing first so focus is on the button when the choice arrives', async () => {
    const { w, chosen, focusAtChoice } = mountMenu()
    const b = button(w)
    await b.trigger('click')
    await key(w, 'End')
    await key(w, 'Enter')
    expect(chosen).toEqual(['delete'])
    expect(menu(w).exists()).toBe(false)
    expect(focusAtChoice[0]).toBe(b.element)
    expect(active()).toBe(b.element)

    await b.trigger('click')
    await w.get('[data-test="action-down"]').trigger('click')
    expect(chosen).toEqual(['delete', 'down'])
    expect(focusAtChoice[1]).toBe(b.element)
    expect(b.attributes('aria-expanded')).toBe('false')
  })

  it('closes with Escape and gives focus back to the button', async () => {
    const { w, chosen } = mountMenu()
    await button(w).trigger('click')
    await key(w, 'ArrowDown')
    await key(w, 'Escape')
    expect(menu(w).exists()).toBe(false)
    expect(active()).toBe(button(w).element)
    expect(chosen).toEqual([])
  })

  it('closes with Tab, from the button, so Tab carries on to the next control', async () => {
    const { w } = mountMenu()
    await button(w).trigger('click')
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    active()!.dispatchEvent(ev)
    await w.vm.$nextTick()
    expect(menu(w).exists()).toBe(false)
    // Not prevented: the browser moves focus on from the button.
    expect(ev.defaultPrevented).toBe(false)
    expect(active()).toBe(button(w).element)
  })

  it('closes on a click outside, giving focus back to the button', async () => {
    const { w } = mountMenu()
    await button(w).trigger('click')
    expect(active()).toBe(items(w)[0].element)
    w.get('[data-test="outside"]').element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await w.vm.$nextTick()
    expect(menu(w).exists()).toBe(false)
    expect(active()).toBe(button(w).element)
  })

  it('stays open on a click inside, and the button toggles it', async () => {
    const { w } = mountMenu()
    await button(w).trigger('click')
    menu(w).element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await w.vm.$nextTick()
    expect(menu(w).exists()).toBe(true)
    await button(w).trigger('click')
    expect(menu(w).exists()).toBe(false)
  })

  it('closes when focus leaves it for another control', async () => {
    const { w } = mountMenu()
    await button(w).trigger('click')
    const before = w.get('[data-test="before"]').element as HTMLElement
    before.focus()
    await w.vm.$nextTick()
    expect(menu(w).exists()).toBe(false)
    expect(active()).toBe(before)
  })

  it('is disabled with its row, and never opens then', async () => {
    const { w } = mountMenu({ disabled: true })
    expect(button(w).attributes('disabled')).toBeDefined()
    await button(w).trigger('click')
    expect(menu(w).exists()).toBe(false)
  })

  it('names the button in Russian too', async () => {
    const { setLocale } = await import('../../../i18n')
    await setLocale('ru')
    try {
      const { w } = mountMenu()
      expect(button(w).text()).toBe('Ещё')
      expect(button(w).attributes('aria-label')).toBe('Ещё действия с edge')
    } finally {
      await setLocale('en')
    }
  })
})

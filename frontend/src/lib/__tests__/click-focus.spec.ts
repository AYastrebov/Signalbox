import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installClickFocus } from '../click-focus'

// jsdom, like Safari, doesn't focus what a click presses; its events are all a script's, so the
// handler is given one that says it's the user's.
function press(el: Element) {
  const e = new MouseEvent('click', { bubbles: true })
  const trusted = new Proxy(e, {
    get: (t, k) => (k === 'isTrusted' ? true : k === 'target' ? el : Reflect.get(t, k, t)),
  })
  heard?.(trusted)
}
let heard: ((e: Event) => void) | null = null
let remove = () => {}

beforeEach(() => {
  document.body.innerHTML = '<button id="a"><span id="in">Edit</span></button><label><input id="i" /><button id="b">x</button></label><p id="p">text</p>'
  const target = {
    addEventListener: (_: string, fn: (e: Event) => void) => (heard = fn),
    removeEventListener: () => (heard = null),
  } as unknown as Document
  remove = installClickFocus(target)
})
afterEach(() => {
  remove()
  document.body.innerHTML = ''
})

describe('a pressed control', () => {
  it('has focus before its click is heard, whatever inside it was pressed', () => {
    press(document.getElementById('in')!)
    expect(document.activeElement?.id).toBe('a')
  })

  it('leaves focus alone for text', () => {
    document.getElementById('i')!.focus()
    press(document.getElementById('p')!)
    expect(document.activeElement?.id).toBe('i')
  })

  it('stops once removed', () => {
    remove()
    expect(heard).toBeNull()
  })

  it("ignores a script's own click", () => {
    const off = installClickFocus(document)
    document.getElementById('a')!.click()
    off()
    expect(document.activeElement).toBe(document.body)
  })
})

import { describe, expect, it } from 'vitest'
import { cutItem, itemHasComments } from '../custom-items'

const A = '- name: a\n  address: 0.0.0.0:1\n  protocol:\n    type: socks\n'
const B = '- name: b\n  address: 0.0.0.0:2\n  protocol:\n    type: socks\n'

describe('itemHasComments', () => {
  it('is false when Adopt removes no comment, so the dialog says nothing about comments', () => {
    expect(itemHasComments(A + B, 0)).toBe(false)
    expect(itemHasComments(A + '\n' + B, 1)).toBe(false)
  })

  it('sees the block above, the top of the text for the first item, and comments inside', () => {
    expect(itemHasComments('# top\n' + A + B, 0)).toBe(true)
    expect(itemHasComments(A + '# about b\n' + B, 1)).toBe(true)
    expect(itemHasComments(A + B.replace('type: socks', 'type: socks # why'), 1)).toBe(true)
    // A comment above b goes with b, not with a.
    expect(itemHasComments(A + '# about b\n' + B, 0)).toBe(false)
  })

  it('agrees with what Adopt cuts', () => {
    const text = A + '# about b\n' + B
    expect(cutItem(text, 1)).toBe(A)
    expect(itemHasComments(text, 5)).toBe(false)
  })
})

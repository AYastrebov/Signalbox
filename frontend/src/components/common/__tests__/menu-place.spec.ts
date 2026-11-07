import { describe, expect, it } from 'vitest'
import { placeMenu } from '../menu-place'

const phone = { width: 375, height: 812 }
const menu = { width: 200, height: 220 }
const button = (left: number, top: number, width = 70, height = 44) => ({ left, top, right: left + width, bottom: top + height })

describe('placeMenu', () => {
  it('opens below the button, at its start', () => {
    expect(placeMenu(button(90, 300), menu, phone)).toEqual({ top: 348, left: 90 })
  })

  it('aligns to the button’s end when its start would run past the right edge', () => {
    // 290 + 200 > 375 - 8: the menu ends where the button does.
    expect(placeMenu(button(290, 300), menu, phone)).toEqual({ top: 348, left: 160 })
  })

  it('keeps the edge gap when the button is wider than the room either way', () => {
    expect(placeMenu(button(4, 300, 360), { width: 380, height: 100 }, phone).left).toBe(8)
  })

  it('flips above the button near the bottom edge', () => {
    expect(placeMenu(button(90, 700), menu, phone)).toEqual({ top: 700 - 4 - 220, left: 90 })
  })

  it('sits against the bottom edge when there is room on neither side', () => {
    // 120 above, 812 - 164 below: neither holds 700.
    expect(placeMenu(button(90, 120), { width: 200, height: 700 }, phone)).toEqual({ top: 812 - 8 - 700, left: 90 })
  })
})

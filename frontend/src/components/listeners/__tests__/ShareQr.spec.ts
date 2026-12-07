import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ShareQr from '../ShareQr.vue'

/** The dark modules of the drawn code, as `x,y` in SVG units (quiet zone included). */
function modules(text: string) {
  const w = mount(ShareQr, { props: { text, label: 'QR code to connect to edge' } })
  const size = Number(w.get('svg').attributes('viewBox')!.split(' ')[2])
  const dark = new Set([...w.get('path').attributes('d')!.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => `${m[1]},${m[2]}`))
  return { w, size, dark }
}

describe('ShareQr', () => {
  const LINK = 'vless://00000000-0000-4000-8000-000000000001@vpn.example.com:2083?encryption=none&security=reality&sni=www.google.com&pbk=PbhIN0uexJNbJySJEe8XUL6dYDi1GZMAdgtThBWSRSY&sid=0123456789abcdef&fp=chrome&flow=xtls-rprx-vision&type=tcp#vless-reality'

  it('draws a QR symbol: a quiet zone of four modules and the three finder patterns', () => {
    const { size, dark } = modules(LINK)
    const n = size - 8
    // A QR version is 21 + 4k modules a side.
    expect((n - 21) % 4).toBe(0)
    for (const xy of dark) {
      const [x, y] = xy.split(',').map(Number)
      expect(x >= 4 && x < size - 4 && y >= 4 && y < size - 4, xy).toBe(true)
    }
    // Each finder: a 7x7 dark ring, a light ring inside it, a 3x3 dark core.
    for (const [ox, oy] of [
      [4, 4],
      [size - 11, 4],
      [4, size - 11],
    ]) {
      for (let i = 0; i < 7; i++) {
        for (let j = 0; j < 7; j++) {
          const ring = i === 0 || i === 6 || j === 0 || j === 6
          const core = i >= 2 && i <= 4 && j >= 2 && j <= 4
          expect(dark.has(`${ox + i},${oy + j}`), `finder ${ox},${oy} at ${i},${j}`).toBe(ring || core)
        }
      }
    }
  })

  it('is an image named for the listener, never by the link', () => {
    const { w } = modules(LINK)
    expect(w.get('svg').attributes('role')).toBe('img')
    expect(w.get('svg').attributes('aria-label')).toBe('QR code to connect to edge')
    expect(w.html()).not.toContain('vless://')
    expect(w.html()).not.toContain('PbhIN0uexJNb')
  })

  it('grows with the text and changes with it', () => {
    const short = modules('socks://vpn.example.com:1080#a')
    const long = modules(LINK)
    expect(long.size).toBeGreaterThan(short.size)
    expect(modules(`${LINK}x`).dark).not.toEqual(long.dark)
  })

  it('says so when a text is too long for any code', () => {
    const w = mount(ShareQr, { props: { text: 'x'.repeat(3000), label: 'QR code to connect to edge' } })
    expect(w.find('svg').exists()).toBe(false)
    expect(w.get('[data-test="share-qr-none"]').text()).toContain('too long')
  })
})

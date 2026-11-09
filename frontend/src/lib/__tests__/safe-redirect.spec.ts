import { describe, expect, it } from 'vitest'
import { safeRedirect } from '../safe-redirect'

describe('safeRedirect', () => {
  it('keeps a path inside the app, with its query and hash', () => {
    expect(safeRedirect('/')).toBe('/')
    expect(safeRedirect('/settings')).toBe('/settings')
    expect(safeRedirect('/settings?tab=account#x')).toBe('/settings?tab=account#x')
    expect(safeRedirect('/logs?q=certificate%20source%20a')).toBe('/logs?q=certificate%20source%20a')
  })

  it.each([
    ['protocol-relative', '//evil.example/x'],
    ['backslash after the slash', '/\\evil.example'],
    ['backslash later', '/x\\..\\'],
    ['absolute URL', 'https://evil.example/'],
    ['javascript:', 'javascript:alert(1)'],
    ['data:', 'data:text/html,hi'],
    ['relative path', 'settings'],
    ['empty', ''],
    ['tab inside the slashes', '/\t/evil.example'],
    ['newline inside the slashes', '/\n/evil.example'],
  ])('rejects %s', (_label, value) => {
    expect(safeRedirect(value)).toBe('/')
  })

  it('rejects what isn\'t a string, and uses the fallback given', () => {
    expect(safeRedirect(undefined)).toBe('/')
    expect(safeRedirect(null)).toBe('/')
    expect(safeRedirect(['/settings'])).toBe('/')
    expect(safeRedirect('//evil', '/home')).toBe('/home')
  })
})

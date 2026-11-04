import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText } from '../clipboard'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('copyText', () => {
  it('uses the async clipboard in a secure context', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    vi.stubGlobal('isSecureContext', true)
    expect(await copyText('x')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('x')
  })

  it('falls back to execCommand outside a secure context', async () => {
    vi.stubGlobal('isSecureContext', false)
    const exec = vi.fn(() => true)
    document.execCommand = exec as typeof document.execCommand
    expect(await copyText('json')).toBe(true)
    expect(exec).toHaveBeenCalledWith('copy')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('reports failure so the caller can offer a manual copy', async () => {
    vi.stubGlobal('isSecureContext', false)
    document.execCommand = vi.fn(() => false) as typeof document.execCommand
    expect(await copyText('json')).toBe(false)
  })
})

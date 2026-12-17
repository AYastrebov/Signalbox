// The one resolver for paths in entries (shoes runs in the config dir).
import { describe, expect, it } from 'vitest'
import { resolvePath, resolvedPath, samePath } from '../paths'

const DIRS = { config: '/etc/signalbox', data: '/var/lib/signalbox' }

describe('resolvePath', () => {
  it('folds ., .., repeated and trailing slashes', () => {
    expect(resolvePath('/a//b/./c/')).toBe('/a/b/c')
    expect(resolvePath('/a/b/../c')).toBe('/a/c')
    expect(resolvePath('/../a')).toBe('/a')
    expect(resolvePath('/')).toBe('/')
  })

  it('resolves a relative path against the dir', () => {
    expect(resolvePath('x', '/etc/signalbox')).toBe('/etc/signalbox/x')
    expect(resolvePath('./x', '/etc/signalbox/')).toBe('/etc/signalbox/x')
    expect(resolvePath('../x', '/etc/signalbox')).toBe('/etc/x')
    expect(resolvePath('/abs/x', '/etc/signalbox')).toBe('/abs/x')
  })

  it('keeps a relative path relative without a dir', () => {
    expect(resolvePath('./x/')).toBe('x')
    expect(resolvePath('a/../x')).toBe('x')
    expect(resolvePath('../x')).toBe('../x')
    expect(resolvePath('../../x/..')).toBe('../..')
    expect(resolvePath('./')).toBe('.')
  })
})

describe('samePath', () => {
  it('compares resolved paths', () => {
    expect(samePath('./x', 'x')).toBe(true)
    expect(samePath('x/', 'x')).toBe(true)
    expect(samePath('x', '/etc/signalbox/x', '/etc/signalbox')).toBe(true)
    expect(samePath('x', '/etc/signalbox/x')).toBe(false)
    expect(samePath('x', 'y')).toBe(false)
  })
})

describe('resolvedPath', () => {
  it('shows where a relative path resolves under the config dir', () => {
    expect(resolvedPath('./certs/a.pem', DIRS)).toBe('/etc/signalbox/certs/a.pem')
    expect(resolvedPath('../shared/a.pem', DIRS)).toBe('/etc/shared/a.pem')
    expect(resolvedPath('certs/./a.pem', DIRS)).toBe('/etc/signalbox/certs/a.pem')
    expect(resolvedPath('/abs/a.pem', DIRS)).toBeNull()
    expect(resolvedPath('a.pem', null)).toBeNull()
    expect(resolvedPath('', DIRS)).toBeNull()
  })
})

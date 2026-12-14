import { describe, expect, it } from 'vitest'
import { changedPaths, settingNames } from '../change-summary'

const reality = (site: string, extra: Record<string, unknown> = {}) => ({
  name: 'edge',
  address: '0.0.0.0:443',
  protocol: { type: 'tls', reality_targets: { [site]: { dest: `${site}:443`, private_key: 'k', short_ids: ['01'], ...extra } } },
})

describe('changedPaths', () => {
  it('finds nothing between equal entries, whatever the order of their keys', () => {
    expect(changedPaths({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toEqual([])
  })

  it('walks mappings and treats everything else as one setting', () => {
    const before = { name: 'a', address: '0.0.0.0:1', protocol: { type: 'socks', users: [{ name: 'x' }] }, sniff: true }
    const after = { name: 'b', address: '0.0.0.0:1', protocol: { type: 'socks', users: [{ name: 'x' }, { name: 'y' }] }, rules: ['lan'] }
    expect(changedPaths(before, after)).toEqual([['name'], ['protocol', 'users'], ['rules'], ['sniff']])
  })

  it('reports a renamed map key as the new one and the old one', () => {
    expect(changedPaths(reality('www.google.com'), reality('www.example.org'))).toEqual([
      ['protocol', 'reality_targets', 'www.example.org'],
      ['protocol', 'reality_targets', 'www.google.com'],
    ])
  })

  it('goes down to the setting under a map key that stayed', () => {
    expect(changedPaths(reality('a.example'), reality('a.example', { private_key: 'other' }))).toEqual([['protocol', 'reality_targets', 'a.example', 'private_key']])
  })
})

describe('settingNames', () => {
  const known: Record<string, string> = { name: 'Name', reality_targets: 'Reality targets', private_key: 'Private key', users: 'Users' }
  const label = (key: string) => known[key] ?? null

  it('names a path by its innermost known key, each name once', () => {
    const paths = [['name'], ['protocol', 'reality_targets', 'www.example.org'], ['protocol', 'reality_targets', 'www.google.com'], ['protocol', 'reality_targets', 'x', 'private_key']]
    expect(settingNames(paths, label)).toEqual(['Name', 'Reality targets', 'Private key'])
  })

  it('falls back to the outermost key as written', () => {
    expect(settingNames([['future_key', 'inner']], label)).toEqual(['future_key'])
  })

  it('carries no value, a secret included', () => {
    const names = settingNames(changedPaths(reality('a.example'), reality('a.example', { private_key: 'hunter2' })), label)
    expect(names).toEqual(['Private key'])
    expect(JSON.stringify(names)).not.toContain('hunter2')
  })
})

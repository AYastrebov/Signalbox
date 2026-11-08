import { describe, expect, it } from 'vitest'
import { editableHop, memberControlName, memberExplicitName, readMembers, withWrappedMembers } from '../group-members'

const socks = (name?: string) => ({ ...(name ? { name } : {}), address: '192.0.2.1:1080', protocol: { type: 'socks' } })

describe('withWrappedMembers', () => {
  it('writes each deprecated client_proxies item as its own alternative, in the key’s place', () => {
    const entry = { client_group: 'g', client_proxies: ['a', socks('b')], type: 'selector' }
    const out = withWrappedMembers(entry)
    expect(out).toEqual({ client_group: 'g', client_chains: [{ chain: ['a'] }, { chain: [socks('b')] }], type: 'selector' })
    expect(Object.keys(out)).toEqual(['client_group', 'client_chains', 'type'])
    expect(withWrappedMembers({ client_group: 'g', client_proxy: 'a' })).toEqual({ client_group: 'g', client_chains: [{ chain: ['a'] }] })
  })

  it('wraps a plain list of hops whole: shoes reads it as one chain (groups.rs:149-155, composition.rs:142-175)', () => {
    expect(withWrappedMembers({ client_group: 'g', client_chains: ['a', 'b'] })).toEqual({ client_group: 'g', client_chains: [{ chain: ['a', 'b'] }] })
    expect(withWrappedMembers({ client_group: 'g', client_chain: socks('x') })).toEqual({ client_group: 'g', client_chains: [{ chain: [socks('x')] }] })
  })

  it('keeps wrapped and named members as they are, and wraps bare ones beside them', () => {
    const named = { name: 'via', chain: ['a', 'b'] }
    const pool = { chain: [{ pool: ['a', 'b'] }] }
    expect(withWrappedMembers({ client_group: 'g', client_chains: [named, 'c', pool] })).toEqual({ client_group: 'g', client_chains: [named, { chain: ['c'] }, pool] })
  })

  it('returns the same object for a group already written this way, both spellings, or another kind', () => {
    const done = { client_group: 'g', client_chains: [{ chain: ['a'] }] }
    expect(withWrappedMembers(done)).toBe(done)
    const both = { client_group: 'g', client_chains: ['a'], client_proxies: ['b'] }
    expect(withWrappedMembers(both)).toBe(both)
    const server = { address: '0.0.0.0:1', client_proxies: ['a'] }
    expect(withWrappedMembers(server)).toBe(server)
  })
})

describe('readMembers', () => {
  it('reads alternatives, one sequential chain, and the deprecated list', () => {
    expect(readMembers({ client_chains: [{ chain: ['a'] }, 'b'] }).map((m) => [m.path, m.hops])).toEqual([
      ['client_chains.0', ['a']],
      ['client_chains.1', ['b']],
    ])
    const seq = readMembers({ client_chains: ['a', 'b'] })
    expect(seq.map((m) => [m.path, m.hops, m.hopPath(1)])).toEqual([['client_chains', ['a', 'b'], 'client_chains.1']])
    expect(readMembers({ client_proxies: ['a', 'b'] }).map((m) => m.path)).toEqual(['client_proxies.0', 'client_proxies.1'])
    expect(readMembers({ client_chains: [{ name: 'n', chain: ['a', 'b'] }] })[0].hopPath(1)).toBe('client_chains.0.chain.1')
  })

  it('names members as the controller does (catalog.rs:142-156) and as a selector picks them (groups.rs:72-78)', () => {
    const [group, client, direct, unnamed, named, pool] = readMembers({
      client_chains: [{ chain: ['direct'] }, { chain: [socks('s')] }, { chain: [{ protocol: { type: 'direct' } }] }, { chain: [socks()] }, { name: 'via', chain: ['a', 'b'] }, { chain: [{ pool: ['a'] }] }],
    })
    expect([group, client, direct, unnamed, named, pool].map(memberControlName)).toEqual(['DIRECT', 's', 'DIRECT', undefined, 'via', undefined])
    expect([group, client, direct, unnamed, named, pool].map(memberExplicitName)).toEqual(['direct', 's', undefined, undefined, 'via', undefined])
  })
})

describe('editableHop', () => {
  it('is the hop of an unnamed one-hop wrapper of a name or a client, and nothing else', () => {
    expect(editableHop({ chain: ['a'] })).toBe('a')
    expect(editableHop({ chain: [socks('s')] })).toEqual(socks('s'))
    expect(editableHop({ chain: ['a', 'b'] })).toBeUndefined()
    expect(editableHop({ chain: [{ pool: ['a'] }] })).toBeUndefined()
    expect(editableHop({ name: 'n', chain: ['a'] })).toBeUndefined()
    expect(editableHop('a')).toBeUndefined()
  })
})

describe('a list of members holding a list', () => {
  it('reads the inner list as one chain, and wraps it as one', () => {
    expect(readMembers({ client_chains: [['a', 'b'], 'c'] }).map((m) => [m.path, m.hops, m.hopPath(1)])).toEqual([
      ['client_chains.0', ['a', 'b'], 'client_chains.0.1'],
      ['client_chains.1', ['c'], 'client_chains.1'],
    ])
    expect(withWrappedMembers({ client_group: 'g', client_chains: [['a', 'b'], 'c'] })).toEqual({ client_group: 'g', client_chains: [{ chain: ['a', 'b'] }, { chain: ['c'] }] })
  })
})

import { describe, expect, it } from 'vitest'
import type { Proxy } from '../../types/api'
import { relayOf } from '../flow'
import { shownRoutes, singleServers, type RouteNames } from '../shown-routes'
import { conn } from './fixtures'

const node = (name: string, type: string, all?: string[]) => ({ name, type, all, udp: true, alive: true, history: [] }) as unknown as Proxy
const proxies = (...list: Proxy[]) => Object.fromEntries(list.map((p) => [p.name, p]))
const names = (over: Partial<RouteNames>): RouteNames => ({ defaults: new Set(), singles: new Map(), servers: new Map(), ...over })
const chains = (list: string[], over: Partial<RouteNames>, shoesGeneration = 1) => shownRoutes([conn({ chains: list, shoesGeneration })], names(over))[0].chains

describe('singleServers', () => {
  it('finds the exits that are their one server, as the Exits page does', () => {
    const found = singleServers(
      proxies(
        node('DIRECT', 'Direct'),
        node('hk-1', 'Trojan'),
        node('hk', 'LoadBalance', ['hk-1']),
        node('a', 'VLESS'),
        node('b', 'VLESS'),
        node('both', 'LoadBalance', ['a', 'b']),
        node('other-exit', 'LoadBalance', ['hk']),
        node('home', 'LoadBalance', ['DIRECT']),
        node('picked', 'Selector', ['c']),
        node('c', 'VLESS'),
        node('via', 'Relay', ['hk', 'both']),
        node('chained', 'LoadBalance', ['via']),
      ),
    )
    expect([...found]).toEqual([['hk-1', 'hk']])
  })
})

describe('shownRoutes', () => {
  const singles = new Map([['hk-1', 'hk']])

  it('says an exit of one server once, wherever it is on the way', () => {
    expect(chains(['hk-1', 'hk'], { singles })).toEqual(['hk'])
    expect(chains(['hk-1', 'hk', 'proxy'], { singles })).toEqual(['hk', 'proxy'])
    expect(chains(['nl', 'hk-1', 'hk', 'proxy'], { singles })).toEqual(['nl', 'hk', 'proxy'])
    // From before a reload, when it wasn't in that exit.
    expect(chains(['hk-1', 'asia'], { singles })).toEqual(['hk-1', 'asia'])
  })

  it('reads a default route as DIRECT, leaving every other connection the same object', () => {
    const [own, other] = [conn({ chains: ['client-5-1'] }), conn({ chains: ['client-7-1', 'pick'] })]
    const out = shownRoutes([own, other], names({ defaults: new Set(['client-5-1']) }))
    expect(out[0]).toEqual({ ...own, chains: ['DIRECT'] })
    expect(out[1]).toBe(other)
    expect(own.chains).toEqual(['client-5-1'])
  })

  it("calls a server nobody named by its address, in its own generation only", () => {
    const servers = new Map([[2, new Map([['client-9-2', 'se.example']])]])
    expect(chains(['client-9-2', 'auto'], { servers }, 2)).toEqual(['se.example', 'auto'])
    expect(chains(['client-9-2', 'auto'], { servers }, 1)).toEqual(['client-9-2', 'auto'])
  })

  it('leaves a chain of exits one that the flow still finds', () => {
    const relay = { name: 'via', hops: ['hk', 'nl'], groups: ['proxy'] }
    const raw = ['nl-1', 'nl', 'hk-1', 'hk', 'proxy']
    const short = chains(raw, { singles: new Map([['hk-1', 'hk'], ['nl-1', 'nl']]) })
    expect(short).toEqual(['nl', 'hk', 'proxy'])
    expect(relayOf(short, [relay])).toBe(relay)
  })
})

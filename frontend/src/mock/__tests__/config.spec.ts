import { beforeEach, expect, it, vi } from 'vitest'
import type { Proxy, Rule } from '../../types/api'
import { matches, mockSetup } from '../config'
import { demoEntries } from '../demo'
import { mockHubFetch, resetMockHub } from '../hub'
import { mockFetch } from '../server'

const API = { clash_api_address: '127.0.0.1:19090', secret: 's' }

// The names, members and rules shoes panel-0.3.8-5 gave this config (compared on 2026-12-16).
it('names the demo as shoes does', () => {
  const { leaves, relays, groups, rules } = mockSetup([API, ...demoEntries()])
  expect(leaves.map((l) => [l.name, l.type])).toEqual([
    ['hk-1', 'VLESS'],
    ['eu-1', 'Hysteria2'],
    ['home-1', 'WireGuard'],
    ['spare-1', 'Socks5'],
    ['jp-tuic', 'TUIC'],
    ['client-9-2', 'VLESS'],
    ['github-hop', 'HTTP'],
  ])
  expect(relays.map((r) => [r.name, r.all])).toEqual([['chain-10-3', ['home', 'hk']], ['via-home', ['home', 'hk']]])
  expect(groups.map((g) => [g.name, g.type, g.all])).toEqual([
    ['hk', 'LoadBalance', ['hk-1']],
    ['eu', 'LoadBalance', ['eu-1']],
    ['home', 'LoadBalance', ['home-1']],
    ['spare', 'LoadBalance', ['spare-1']],
    ['asia', 'LoadBalance', ['jp-tuic', 'client-9-2']],
    ['auto', 'URLTest', ['eu', 'home', 'chain-10-3']],
    ['proxy', 'Selector', ['hk', 'asia', 'via-home', 'auto', 'DIRECT']],
  ])
  // Each layer under a listener repeats its rules, unless it has its own.
  expect(rules.filter((r) => r.inherited).map((r) => [r.inbound, r.scope])).toEqual([
    ...Array(4).fill(['reality', 'root/reality/www.google.com']),
    ['trojan', 'root/tls/cdn.example.com'],
    ['trojan', 'root/tls/cdn.example.com/websocket/0'],
  ])
  expect(rules.filter((r) => !r.inherited).map((r) => `${r.inbound}${r.scope === 'root' ? '' : ` ${r.scope}`}: ${r.criteria} > ${r.proxy}`)).toEqual([
    'reality: {"masks":["openai.com","chatgpt.com"]} > auto',
    'reality: {"masks":["netflix.com","nflxvideo.net"]} > asia',
    'reality: {"masks":"10.0.0.0/8"} > REJECT',
    'reality: {"masks":"0.0.0.0/0"} > proxy',
    'hy2: {"masks":["openai.com","chatgpt.com"]} > auto',
    'hy2: {"masks":["netflix.com","nflxvideo.net"]} > asia',
    'hy2: {"masks":"10.0.0.0/8"} > REJECT',
    'hy2: {"masks":"0.0.0.0/0"} > proxy',
    'trojan: {"masks":"0.0.0.0/0"} > proxy',
    'local-socks: {"all":[{"masks":["github.com"]},{"network":["tcp"]}]} > github-hop',
    'local-socks: {"masks":"0.0.0.0/0"} > DIRECT',
  ])
})

it('tells which rule a connection meets', () => {
  const to = (host: string, network = 'tcp') => ({ host, network })
  expect(matches({ masks: ['openai.com'] }, to('api.openai.com'))).toBe(true)
  expect(matches({ masks: ['openai.com'] }, to('notopenai.com'))).toBe(false)
  expect(matches({ all: [{ masks: '0.0.0.0/0' }, { not: { network: 'udp' } }] }, to('x', 'udp'))).toBe(false)
})

beforeEach(resetMockHub)

it('follows what the hub applies, keeping a selector on its choice', async () => {
  vi.useFakeTimers({ toFake: ['setInterval'] })
  const get = async <T>(path: string) => (await (await mockFetch(path)).json()) as T
  await mockHubFetch('/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin' }) })
  const add = async (entry: object) => {
    const live = (await mockHubFetch('/entries')).headers.get('ETag')!
    return mockHubFetch('/entries', { method: 'POST', headers: { 'If-Match': live }, body: JSON.stringify({ entry }) })
  }
  const pick = { client_group: 'pick', type: 'selector', client_chains: [{ chain: ['nl'] }, { chain: ['direct'] }] }
  await add({ client_group: 'nl', client_chains: [{ chain: [{ name: 'nl-1', address: '203.0.113.7:1080', protocol: { type: 'socks' } }] }] })
  await add(pick)
  const { proxies } = await get<{ proxies: Record<string, Proxy> }>('/proxies')
  expect(Object.keys(proxies)).toEqual(['DIRECT', 'nl-1', 'client-4-1', 'REJECT', 'nl', 'pick'])
  expect(proxies.pick).toMatchObject({ now: 'nl', all: ['nl', 'DIRECT'] })

  expect((await mockFetch('/proxies/pick', { method: 'PUT', body: JSON.stringify({ name: 'DIRECT' }) })).status).toBe(204)
  await add({ name: 'edge', address: '0.0.0.0:1080', protocol: { type: 'socks' }, rules: [{ masks: '0.0.0.0/0', action: 'allow', client_chain: 'pick' }] })
  expect((await get<Proxy>('/proxies/pick')) as unknown).toMatchObject({ now: 'DIRECT' })
  const { rules } = await get<{ rules: Rule[] }>('/rules')
  expect(rules.map((r) => [r.shoes.inbound, r.proxy])).toEqual([['edge', 'pick'], ['inbound-5', 'client-5-1']])
  vi.useRealTimers()
})

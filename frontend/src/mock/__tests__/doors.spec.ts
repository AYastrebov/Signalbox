import { beforeEach, expect, it } from 'vitest'
import type { Rule } from '../../types/api'
import type { UserList } from '../../types/hub'
import { userFinder } from '../../utils/connection-users'
import { rulesOnce, underListeners } from '../../utils/user-listeners'
import { conn } from '../../utils/__tests__/fixtures'
import { byDoors, rulesByDoors } from '../doors'
import { mockHubFetch, resetMockHub } from '../hub'

let live = 0
async function call(path: string, method = 'GET', body?: unknown) {
  const res = await mockHubFetch(path, { method, headers: { 'If-Match': `"${live}"` }, body: body === undefined ? undefined : JSON.stringify(body) })
  const answer = await res.json()
  live = answer.revision?.id ?? live
  return answer
}
async function share(entry: { name: string } & Record<string, unknown>, sharing: object) {
  await call('/entries', 'POST', { entry })
  const { id } = (await call('/entries')).rows.find((r: { name?: string }) => r.name === entry.name)
  await call(`/entries/${id}/users`, 'POST', { shared: true, ...sharing })
}

beforeEach(async () => {
  resetMockHub()
  live = 0
  await call('/auth/login', 'POST', { username: 'admin', password: 'admin' })
})

// The mock controller and the mock hub are apart, like the real ones: what one calls a user's way in,
// the other must tell apart.
it('gives the users of each kind of shared listener connections that are theirs', async () => {
  const vless = { type: 'vless', user_id: '7bd7b4c0-3c4d-4f0c-9d6e-3d0b5f0c1a2b' }
  await share({ name: 'ports', address: '0.0.0.0:1080', protocol: { type: 'socks', username: 'u', password: 'p' } }, { ports: { first: 2000, last: 2009 } })
  await share({ name: 'paths', address: '0.0.0.0:8080', protocol: { type: 'websocket', targets: [{ matching_path: '/in', protocol: vless }] } }, {})
  await share({ name: 'awg', address: '0.0.0.0:51820', protocol: { type: 'wireguard', private_key: btoa('0123456789abcdef0123456789abcdef'), addresses: ['10.20.0.1/24'], peers: [] } }, {})
  const layer: Record<string, string> = { paths: 'root/websocket/0', awg: 'wireguard' }
  const on = (inboundName: string) => Array.from({ length: 12 }, (_, i) => conn({ id: `0000000${i.toString(16)}`, rulePayload: `${inboundName} (${layer[inboundName] ?? 'root'}): x`, metadata: { inboundName } }))
  // Nobody yet: only the WireGuard listener runs.
  expect(byDoors([...on('ports'), ...on('paths')])).toEqual([])
  expect(byDoors(on('awg'))).toHaveLength(12)

  for (const name of ['Anna', 'Boris']) await call('/users', 'POST', { name })
  const find = userFinder(((await call('/users')) as UserList).users)
  for (const listener of ['ports', 'paths', 'awg']) {
    const seen = underListeners(byDoors(on(listener)))
    expect(new Set(seen.map((c) => c.metadata.inboundName))).toEqual(new Set([listener]))
    expect(new Set(seen.map((c) => find(c)?.name))).toEqual(new Set(['Anna', 'Boris']))
  }

  const rule = (inbound: string, scope = 'root', inherited?: true): Rule => ({ index: 0, type: 'Shoes', payload: `${inbound} (${scope}): x`, proxy: 'DIRECT', size: -1, shoes: { inbound, scope, ...(inherited ? { inherited } : {}) } })
  const rules = rulesByDoors([rule('paths'), rule('paths', 'root/websocket/0', true), rule('ports'), rule('awg', 'wireguard'), rule('plain')])
  // The hub writes the rules out for each path; a listener with ports runs as its copies.
  expect(rules.map((r) => [r.index, r.shoes.scope, r.shoes.inherited])).toEqual([[0, 'root', undefined], [1, 'root/websocket/0', undefined], [2, 'root/websocket/1', undefined], [3, 'root', undefined], [4, 'root', undefined], [5, 'wireguard', undefined], [6, 'root', undefined]])
  expect(rulesOnce(rules).map((r) => `${r.shoes.inbound} ${r.payload}`)).toEqual(['paths paths (root/websocket/0): x', 'ports ports (root): x', 'awg awg (wireguard): x', 'plain plain (root): x'])
})

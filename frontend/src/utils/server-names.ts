// Which server shoes means by `client-<entry>-<n>`. It calls a server nobody named by its place in
// the config: the entry's number, and the server's among the entry's, named or not. Its address says
// more to a person. Loaded only where such a server is (composables/useExitNames.ts).
import { entryPositions, rowKey } from '../components/listeners/listener-info'
import { clientsOf } from '../forms/entry-references'
import type { Proxy } from '../types/api'
import type { EntryRow } from '../types/hub'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The host of `host:port`; an IPv6 one keeps its brackets. */
const hostOf = (address: string) => address.replace(/:[^:\]]*$/, '')

/**
 * The address of each server shoes named itself, by that name: the host, with the port where two
 * servers share it. An entry whose servers aren't the ones shoes runs (an apply is under way) is left
 * out, and so are servers with the same address: they keep shoes' names, which tell them apart.
 */
export function serverNames(rows: EntryRow[], proxies: Record<string, Proxy>): Map<string, string> {
  const positions = entryPositions(rows)
  const found: { name: string; address: string }[] = []
  for (const row of rows) {
    const at = positions.get(rowKey(row))
    if (at === undefined || !row.entry) continue
    const unnamed = clientsOf(row.entry).flatMap((client, i) => {
      if (!client || typeof client.name === 'string') return []
      const direct = isObj(client.protocol) && client.protocol.type === 'direct'
      return direct ? [] : [{ name: `client-${at}-${i + 1}`, address: typeof client.address === 'string' ? client.address : '' }]
    })
    const running = Object.values(proxies).filter((p) => p.type !== 'Direct' && p.name.startsWith(`client-${at}-`))
    if (running.length === unnamed.length && unnamed.every((c) => c.name in proxies)) found.push(...unnamed)
  }
  const count = (list: string[]) => list.reduce((m, v) => m.set(v, (m.get(v) ?? 0) + 1), new Map<string, number>())
  const hosts = count(found.map((c) => hostOf(c.address)))
  const addresses = count(found.map((c) => c.address))
  const free = (name: string) => name !== '' && !(name in proxies)
  return new Map(
    found.flatMap(({ name, address }): [string, string][] => {
      const host = hostOf(address)
      if (hosts.get(host) === 1 && free(host)) return [[name, host]]
      return addresses.get(address) === 1 && free(address) ? [[name, address]] : []
    }),
  )
}

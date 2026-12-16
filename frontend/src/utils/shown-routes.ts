// A connection's route as the pages show it. The controller's `chains` name every step, some of them
// nobody's words: the server inside an exit of one server (`hk-1` in `hk`), a listener's default route
// (`client-5-1`, which is this server) and a server nobody named (`client-9-2`). The pages filter,
// count and draw by what they show, so the names are changed once, before any of that; the raw JSON
// in the connection's details keeps the controller's.
import { isGroup, isRelay, type Connection, type Proxy } from '../types/api'
import { DIRECT } from './direct-routes'

export interface RouteNames {
  /** Listeners' default routes, which are DIRECT. */
  defaults: ReadonlySet<string>
  /** The server of each exit that has only that one, and the exit. */
  singles: ReadonlyMap<string, string>
  /** What a server nobody named is called instead, by the config generation its number belongs to: a reload renumbers them. */
  servers: ReadonlyMap<number, ReadonlyMap<string, string>>
}

/** Every exit of one server, as on the Exits page: a round robin with nobody to take turns with. */
export function singleServers(proxies: Record<string, Proxy>): Map<string, string> {
  return new Map(
    Object.values(proxies).flatMap((g): [string, string][] => {
      if (g.type !== 'LoadBalance' || !isGroup(g) || g.all.length !== 1) return []
      const [only] = g.all
      const server = proxies[only]
      return server && only !== DIRECT && !isGroup(server) && !isRelay(server) ? [[only, g.name]] : []
    }),
  )
}

function shownChains({ chains, shoesGeneration }: Connection, names: RouteNames): string[] {
  const servers = names.servers.get(shoesGeneration)
  return chains.flatMap((name, i) => {
    // `chains` goes from the exit to the rule, so the exit a server is in comes after it.
    const exit = names.singles.get(name)
    if (exit !== undefined && exit === chains[i + 1]) return []
    return [names.defaults.has(name) ? DIRECT : (servers?.get(name) ?? name)]
  })
}

/** `connections` with each route as it's shown. One that reads the same stays the same object. */
export function shownRoutes(connections: Connection[], names: RouteNames): Connection[] {
  if (!names.defaults.size && !names.singles.size && !names.servers.size) return connections
  return connections.map((c) => {
    const chains = shownChains(c, names)
    return chains.length === c.chains.length && chains.every((n, i) => n === c.chains[i]) ? c : { ...c, chains }
  })
}

// The WireGuard clients of the mock hub's live config, as the mock controller reports them
// (`shoesPeerTotals`): the hub lists them here, the controller gives them traffic.
import type { PeerTotals } from '../types/api'

type Peer = Pick<PeerTotals, 'inbound' | 'publicKey'>

let list: () => Peer[] = () => []
/** Sets where the mock controller learns of the hub's clients. */
export function provideMockPeers(peers: () => Peer[]): void {
  list = peers
}

const seen = new Map<string, PeerTotals>()

/** In turn: a client that is connected, one that left, and one that never came. */
export function mockPeerTotals(): PeerTotals[] {
  return list().flatMap(({ inbound, publicKey }, i) => {
    if (i % 3 === 2) return []
    const id = `${inbound} ${publicKey}`
    const now = Date.now()
    const was = seen.get(id) ?? { inbound, publicKey, upload: 24_000_000, download: 812_000_000, lastHandshake: new Date(now - (i % 3 ? 11_000_000 : 40_000)).toISOString() }
    const next = { ...was }
    if (i % 3 === 0) {
      next.upload += Math.floor(Math.random() * 20_000)
      next.download += Math.floor(Math.random() * 400_000)
      if (now - Date.parse(was.lastHandshake!) > 120_000) next.lastHandshake = new Date(now).toISOString()
    }
    seen.set(id, next)
    return [next]
  })
}

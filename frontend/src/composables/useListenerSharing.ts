// Sharing a listener with users (specs/31-users.md), for the pages that offer it: the Listeners
// page, from a row, and the Users page, from its Shared listeners line (specs/35-simpler-flows.md).
// The hub applies it at once, with no text to review: only a mark on the listener.
import { computed, shallowRef } from 'vue'
import { canSetReloadGrace, rangesInUse } from '../components/listeners/listener-info'
import { refusalText } from '../lib/apply-outcome'
import { useSessionStore } from '../stores/session'
import type { EntryRow, Sharing } from '../types/hub'
import type { ApplyResponse } from './useHubConfig'
import type { useHubEntries } from './useHubEntries'

/** A listener as the sharing dialog needs it: a `ListenerItem` is one. */
export interface SharingItem {
  key: string
  /** How the page names it. */
  label: string
  row: EntryRow
}

export function useListenerSharing(o: {
  entries: Pick<ReturnType<typeof useHubEntries>, 'setSharing'>
  /** Every row, from all sources: the ports in use and the reload grace are read from them. */
  rows: () => EntryRow[]
  /** Reads the rows again, after a change. */
  reload: () => Promise<unknown>
  /** A change that applied, once the rows are read again. */
  applied?: (id: number, res: ApplyResponse) => void
}) {
  const session = useSessionStore()
  /** The key of the listener whose sharing dialog is open. */
  const of = shallowRef<string | null>(null)

  /** Applies a listener's sharing. Says what went wrong, or null. */
  async function apply(item: SharingItem, sharing: Sharing): Promise<string | null> {
    const id = item.row.id
    if (id === undefined) return null
    let res: ApplyResponse
    try {
      res = await o.entries.setSharing(id, sharing)
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
    const refused = refusalText(res)
    await o.reload()
    if (refused === null) o.applied?.(id, res)
    return refused
  }

  /** What the dialog offers, for the listener it is open on. */
  const offers = computed(() => ({
    offerGrace: canSetReloadGrace(o.rows()),
    offerPaths: session.features.includes('user-paths'),
    usedPorts: rangesInUse(o.rows(), of.value ?? undefined),
  }))

  return { of, apply, offers }
}

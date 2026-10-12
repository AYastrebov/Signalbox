# Spec 07 — Peers List Search, Sort, Filter

**Status:** planned · **Priority:** P1 · **Difficulty:** S

## Goal

The peer grid today is unscanned — operators with 30+ peers can't quickly find a specific one or focus on what's interesting (e.g. "show only online peers, sorted by recent traffic"). Add a thin toolbar above the grid with:

- A search input that matches against peer name, id, public key, and address.
- A sort menu (last handshake, name A→Z, RX, TX, address).
- Filter chips (online only, offline only, never connected, all).

All filtering is client-side over data we already fetch — no API change.

## Non-goals

- Server-side filtering or pagination. The current `/api/v1/peers` returns the full list and we render it all; for read-only ops fleets this scales to thousands of peers in the DOM before becoming a problem.
- Saved filter presets per-user.
- Bulk selection actions on the filtered set (those come with write features later).

## UX

```
┌──────────────────────────────────────────────────────────────┐
│  [search... 🔍 ]   Sort: Last handshake ▾   [● Online] [○ All]│
└──────────────────────────────────────────────────────────────┘
  …peer cards…
```

- **Search:** debounced 150 ms. Substring match (case-insensitive) against `name`, `id`, `public_key`, `address`. Clears with `Esc` while focused.
- **Sort:** dropdown with the options above. Default = `last handshake` descending (most-recent first).
- **Filter chips:** mutually-exclusive single-select. Default = "All". Counts shown in chip labels: `Online (4)`, `Offline (12)`, `Never (1)`, `All (17)`.
- **Empty state:** "No peers match your filter" with a "Clear filters" button.
- **Persistence:** filter state lives in URL query params (`?q=laptop&sort=rx&status=online`), so filtered views are bookmarkable and survive refresh. URL > store: ephemeral filters belong in the URL (per `vue-pinia-best-practices` → `state-url-for-ephemeral-filters`).

## Architecture

### Composable: `usePeerFilter` (`src/composables/usePeerFilter.ts`)

Pure derivation over the existing peers list. Inputs are reactive references to the source list and the route query; output is a filtered + sorted `ComputedRef<PeerInfo[]>`.

```ts
type SortKey = 'handshake' | 'name' | 'rx' | 'tx' | 'address'
type StatusFilter = 'all' | 'online' | 'offline' | 'never'

export function usePeerFilter(peers: MaybeRefOrGetter<PeerInfo[]>) {
  const route = useRoute()
  const router = useRouter()

  const q = computed(() => (route.query.q as string) ?? '')
  const sort = computed<SortKey>(() => (route.query.sort as SortKey) ?? 'handshake')
  const status = computed<StatusFilter>(() => (route.query.status as StatusFilter) ?? 'all')

  const filtered = computed(() => {
    const list = toValue(peers)
    return list
      .filter((p) => matchesQuery(p, q.value))
      .filter((p) => matchesStatus(p, status.value))
      .sort(comparator(sort.value))
  })

  const counts = computed(() => ({
    all: toValue(peers).length,
    online: /* … */,
    offline: /* … */,
    never: /* … */,
  }))

  function setQuery(patch: Partial<{ q: string; sort: SortKey; status: StatusFilter }>) {
    router.replace({ query: { ...route.query, ...patch } })
  }

  return { q, sort, status, filtered, counts, setQuery }
}
```

The composable accepts `MaybeRefOrGetter` so callers can pass either the array directly or a `ref`/`computed`. Inside, `toValue()` normalizes — pattern from `vue-skills-bundle:create-adaptable-composable`.

`router.replace` (not `push`) so each keystroke doesn't pollute browser history. The 150 ms debounce on the search input prevents history thrash even further.

### Components

```
src/components/peers/
  PeersToolbar.vue              search input + sort menu + filter chips
  PeerSearchInput.vue           the debounced text input
  PeerSortMenu.vue              dropdown
  PeerFilterChips.vue           segmented control
```

Each component is dumb: typed `defineProps<T>()` for the current value, typed `defineEmits<E>()` for change events. `PeersView.vue` wires the toolbar to `usePeerFilter` and passes the filtered list to the existing grid.

`PeersView.vue` becomes:

```vue
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useApi } from '@/composables/useApi'
import { usePeerFilter } from '@/composables/usePeerFilter'
import PeersToolbar from '@/components/peers/PeersToolbar.vue'
import PeerCard from '@/components/peers/PeerCard.vue'

const { fetchPeers } = useApi()
const peers = ref<PeerInfo[]>([])
const { filtered, counts, q, sort, status, setQuery } = usePeerFilter(peers)

onMounted(async () => { peers.value = await fetchPeers() })
</script>

<template>
  <PeersToolbar
    :q="q" :sort="sort" :status="status" :counts="counts"
    @update="setQuery"
  />
  <div class="peer-grid">
    <PeerCard v-for="p in filtered" :key="p.id" :peer="p" />
  </div>
  <EmptyState v-if="!filtered.length" @clear="setQuery({ q: '', status: 'all' })" />
</template>
```

### "Online" definition

Reuses the existing `isOnline(peer)` helper in `src/utils/format.ts` (handshake within last 3 minutes). "Never" = peer with no `latest_handshake` at all.

## Implementation steps

1. **`usePeerFilter`** composable + Vitest unit tests for filter/sort/count derivation.
2. **`PeersToolbar`** + child components, with mock counts and a typed event surface.
3. **Refactor `PeersView`** to consume the composable.
4. **Empty state** and a "clear" affordance.
5. **i18n keys** added (depends on [spec 08](08-i18n.md) landing first; until then ship English strings inline).

## Risks & open questions

- **Sort stability** when two peers have the same key value: secondary sort by `id` to keep ordering deterministic.
- **Public-key substring search** is mostly useless (base64 noise), but the cost of indexing it is zero — keep it.
- **`router.replace` on every keystroke** still allocates objects. Acceptable for under-thousand-peer fleets.

## Acceptance criteria

- [ ] Search input filters within 200 ms of keystroke.
- [ ] Sort menu changes the order without a network round-trip.
- [ ] Filter chip counts match the underlying data.
- [ ] URL reflects the active filter; reload restores it.
- [ ] Empty-state copy renders when filters produce zero results.
- [ ] Keyboard: `/` focuses the search input, `Esc` clears it (when focused).
- [ ] Works in both themes; toolbar is sticky-top under the page header.

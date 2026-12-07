# Spec 05 — Multiple Server Support

**Status:** superseded by milestone 6 of [ROADMAP](../ROADMAP.md) · **Priority:** P1 · **Difficulty:** L · **Depends on:** [01-auth.md](01-auth.md), [04-settings.md](04-settings.md)

> **Note (2026-10-12):** written when this panel targeted docker-amneziawg. The design carries over to shoes, but "peers", "tunnels" and the `/api/v1` paths need translating to the shoes concepts in [16-clash-api-client.md](16-clash-api-client.md) before implementation.

> **Folded into milestone 6 (2026-12-07).** The switcher, ⌘K and the fleet view are built with the fleet, on the hub, not as a browser-side registry. Milestone 6's spec takes what it needs from here.

## Goal

A single panel installation manages many AmneziaWG servers. The operator unlocks the panel once (per `01-auth.md`) and can:

- Switch the *active* server from a picker in the sidebar; the dashboard, peers list, and peer detail all retarget without a reload.
- Maintain a registry of servers (label, URL, token) editable in Settings.
- See a **fleet** view that aggregates basic health across every registered server — green/red dots and live online-peer counts at a glance.

## Non-goals

- Server provisioning (deploying new docker-amneziawg containers from the panel). The panel discovers servers that already exist.
- Cross-server peer migration / config replication.
- Server-side federation. Each server stays independent; aggregation happens client-side.
- Per-server fine-grained access control. The unlocked panel sees every registered server.

## UX

### Server switcher (sidebar)

A compact picker at the top of the sidebar, above the nav items. Shows the active server's name and a coloured dot (green = healthy, amber = degraded, red = unreachable, grey = unknown). Clicking opens a dropdown with:

- The full server list with health dots
- "Manage servers" → routes to `/settings#servers`
- "Add server" → routes to `/settings/servers/new` (deep-link into the add form)
- Keyboard shortcut hint: `⌘K`/`Ctrl+K`

`⌘K`/`Ctrl+K` opens a global command palette (initially limited to "Switch to server X" actions). Single-keystroke server switching is a major productivity win for operators with many servers.

### Active server

Each server in the registry has a stable `id` (UUID v4 minted client-side on add). The active-server `id` is stored in `sessionStorage` under `panel.activeServerId`. `sessionStorage` not `localStorage` so opening two browser tabs gives each tab its own active server. On first load with no active id, defaults to the first registry entry.

### Routes

Two URL strategies were considered:

| Strategy | Pros | Cons |
|---|---|---|
| Prefix every route: `/s/:serverId/peers/:peerId` | Bookmarks share unambiguously. Shareable URLs. | Touches every existing route. More boilerplate in components. |
| Keep current routes, active server in store only | Smallest code change. | URL doesn't reflect server; shared link "look at peer 5" is ambiguous. |

Chosen: **prefix routes**. Pre-1.0 is the right time to make this change once.

New route table:

```ts
const routes = [
  { path: '/', redirect: () => ({ path: '/welcome-or-dashboard' }) },
  { path: '/welcome', name: 'welcome', component: () => import('../views/WelcomeView.vue') },
  { path: '/unlock', name: 'unlock', component: () => import('../views/UnlockView.vue') },
  { path: '/fleet', name: 'fleet', component: () => import('../views/FleetView.vue') },
  { path: '/settings', name: 'settings', component: () => import('../views/SettingsView.vue') },
  {
    path: '/s/:serverId',
    component: () => import('../views/ServerLayout.vue'),
    props: true,
    children: [
      { path: '', name: 'dashboard', component: () => import('../views/DashboardView.vue') },
      { path: 'peers', name: 'peers', component: () => import('../views/PeersView.vue') },
      { path: 'peers/:id', name: 'peer-detail', component: () => import('../views/PeerDetailView.vue'), props: true },
    ],
  },
]
```

`ServerLayout.vue` is a thin layout component that validates `:serverId` against the registry, sets the active server in the store, and renders `<RouterView>`. If the id is unknown, it routes to `/fleet` with a flash message.

Important `vue-router-best-practices` reminders:

- Param changes within the same route (switching `:serverId`) do **not** retrigger `beforeRouteEnter`, `setup()`, or `onMounted`. Use `watch(() => route.params.serverId, refetch, { flush: 'post' })` inside views that need to refetch on switch.
- Same for `:id` on peer detail — already handled today; verify after the prefix refactor.

### Fleet view (`/fleet`)

A grid of `ServerCard` components, one per registered server. Each card shows:

- Server name + URL
- Health dot, last-checked timestamp
- Compact stats: tunnel count, total peers, peers online right now, total RX/TX
- Quick links: "Open dashboard" → `/s/:id`, "Open peers" → `/s/:id/peers`

The fleet view runs a single `useFleetPoller` composable that polls every server's `/api/v1/server` + `/api/v1/tunnels` on a 10-second cadence (configurable in Settings later). To avoid traffic storms on large fleets, polls are staggered with `Math.random() * intervalMs` jitter.

WebSocket subscriptions are *not* opened from the fleet view — too many open connections. A REST poll is enough for fleet-level health. The dashboard view continues to open a WebSocket to the active server only.

## Architecture

### `useServerRegistryStore` (`src/stores/servers.ts`)

Pinia setup store, source of truth for the server list and the active id.

State:
- `servers: Ref<ServerEntry[]>` — full registry; persisted to vault (per `01-auth.md`).
- `activeServerId: ShallowRef<string | null>`
- `health: Ref<Record<string, ServerHealth>>` — keyed by server id.

```ts
type ServerEntry = {
  id: string
  name: string
  url: string
  // token is stored encrypted in the vault, never on this object directly
}

type ServerHealth = {
  status: 'ok' | 'degraded' | 'down' | 'unknown'
  lastCheckedAt: number     // ms epoch
  tunnels?: number
  peersOnline?: number
  peersTotal?: number
  rxBytes?: number
  txBytes?: number
  error?: string
}
```

Actions:
- `addServer({ name, url, token })` — validates URL, mints uuid, encrypts token via auth store, saves vault.
- `updateServer(id, patch)`
- `removeServer(id)`
- `setActive(id)` — writes to sessionStorage, returns the new active server.
- `updateHealth(id, h)` — used by `useFleetPoller`.
- `getResolvedToken(id): Promise<string>` — decrypts the token; throws if vault locked.

Getters:
- `activeServer: ComputedRef<ServerEntry | null>`
- `serversById: ComputedRef<Record<string, ServerEntry>>` (memoised lookup map for the router guard)

Persistence: writes through the vault (`01-auth.md`), not directly to `localStorage`. Every mutating action ends with `await vault.save(state)`.

### `useApi` refactor

Signature change from `useApi()` to `useApi(serverId?: string)`. With no argument, resolves the active server.

Internally:

```ts
export function useApi(serverId?: MaybeRefOrGetter<string | undefined>) {
  const registry = useServerRegistryStore()
  const auth = useAuthStore()

  async function resolve() {
    const id = toValue(serverId) ?? registry.activeServerId
    if (!id) throw new Error('NO_ACTIVE_SERVER')
    if (!auth.isReady) throw new AuthLockedError()
    const server = registry.serversById[id]
    if (!server) throw new Error('UNKNOWN_SERVER')
    const token = await registry.getResolvedToken(id)
    return { url: server.url, token }
  }

  async function apiFetch<T>(path: string): Promise<T> {
    const { url, token } = await resolve()
    // ...
  }
  // existing methods unchanged otherwise
}
```

The `MaybeRefOrGetter` accommodates views that pass a reactive `route.params.serverId`. Inside the resolver we `toValue()` to read it once per request — the `create-adaptable-composable` pattern from the Vue skills bundle.

### `useWebSocket` refactor

Same change. The WebSocket connection lifecycle becomes keyed on the resolved serverId:

```ts
const liveServerId = computed(() => toValue(serverId) ?? registry.activeServerId)

watch(
  liveServerId,
  (next, prev) => {
    if (prev) closeConnection()
    if (next) openConnection(next)
  },
  { immediate: true }
)
```

`closeConnection()` is also called in `onScopeDispose`, which together with route-level `<KeepAlive>` rules means a server switch tears down and re-opens cleanly without leaking sockets.

### `useFleetPoller` (`src/composables/useFleetPoller.ts`)

New composable, called only by `FleetView.vue`. Owns:

- A polling interval per server (jittered).
- A `Map<string, AbortController>` so each poll can be cancelled when the view unmounts.
- Writes results to `registry.updateHealth(id, h)`.

Health derivation rule (`status`):
- HTTP error or fetch timeout → `'down'` (with `error` populated).
- All tunnels report no recent handshakes AND tunnels exist → `'degraded'`.
- Otherwise → `'ok'`.

### Components

```
src/views/
  ServerLayout.vue            wrapper for /s/:serverId — validates param, sets active
  FleetView.vue               /fleet — grid of ServerCard
src/components/sidebar/
  ServerSwitcher.vue          dropdown with health dots, "Manage", "Add"
src/components/servers/
  ServerCard.vue              one card in the fleet grid
  ServerHealthDot.vue         standalone coloured dot (reused by switcher + card)
  ServerForm.vue              add/edit form, used by settings + add deep-link route
src/components/command/
  CommandPalette.vue          ⌘K palette (initial scope: server-switch only)
```

Component-split discipline (per `vue-best-practices`):

- `FleetView` is a composition surface. All rendering moves into `ServerCard`.
- `ServerSwitcher` and `ServerCard` are dumb — they receive `entry: ServerEntry` and `health: ServerHealth` as typed props and emit `select` events. The container (sidebar / fleet view) wires them to the store.
- The form lives in its own component because it's reused in three places (settings list, deep-link route, fleet "+ Add server" button).

### Migration of existing single-server installs

On first load after upgrade:

1. If `panel.vault.v1` already has servers → no-op.
2. Else if the legacy env vars `VITE_API_URL` + `VITE_API_TOKEN` are present (built into the bundle) → automatically register a server `{ id: <uuid>, name: 'default', url, token }` and set it active.
3. Else → route to `/welcome`.

A `tools/migrate-legacy-server.ts` runs at app boot (idempotent).

## Implementation steps

1. **Vault extension** for `servers[]` (per `01-auth.md`'s schema).
2. **`useServerRegistryStore`** with CRUD + active-id logic, persisted through the vault.
3. **Router refactor** to the `/s/:serverId/*` prefix; update internal `<router-link>` and `router.push` callers. Use a project-wide grep + adjustment commit.
4. **`useApi` + `useWebSocket` refactor** to consume the store.
5. **`ServerLayout.vue`** with param validation + active-id sync.
6. **`ServerSwitcher.vue`** in the sidebar.
7. **`SettingsServers.vue`** (per `04-settings.md`) using the same `ServerForm`.
8. **`FleetView.vue` + `useFleetPoller`** + `ServerCard` + health dot.
9. **Command palette** scoped to server switching.
10. **Legacy single-server migration shim.**

Items 1–7 deliver the core multi-server switch. Items 8–10 are polish that can ship in a follow-up release.

## Risks & open questions

- **CORS for new servers added at runtime.** The docker-amneziawg API **does not set CORS headers itself** (confirmed in `docker-amneziawg/API.md` § Deployment notes). Cross-origin access is the operator's responsibility — terminate at a reverse proxy that adds `Access-Control-Allow-Origin` / `-Methods` / `-Headers` for the panel's origin. The "Add server" form must surface a clear error message when a CORS preflight fails, with a link to the reverse-proxy guidance in our README.
- **Mixed-content blocking.** A panel served over `https://` cannot talk to `http://` server APIs. Detect and warn at `addServer` time. Suggest a reverse-proxy guide.
- **WebSocket reconnect storms** on rapid server switching. The `watch(liveServerId, ...)` debounces by 150 ms before opening the new socket; the close call is immediate.
- **Health-check API cost.** Each poll cycle hits `/api/v1/server` and `/api/v1/tunnels` per server. For 20 servers + 10 s interval this is 4 req/s. Acceptable; revisit if anyone reports more than 50 servers per panel.
- **Token resolution on every API call.** Vault decryption is fast but not free (one AES-GCM operation per call). `useServerRegistryStore` caches the decrypted token in a `Map<id, string>` invalidated on lock and on `removeServer`. Cache lives in memory, never in `sessionStorage`.

## Acceptance criteria

- [ ] Adding two servers and switching between them updates the dashboard, peers list, and peer detail without a page reload.
- [ ] Cold load with `/s/:id/peers/:pid` bookmark restores the right server and peer.
- [ ] `:serverId` change inside the same route refetches data (no stale data from the previous server).
- [ ] Locking the panel cancels open requests and the WebSocket; unlocking resumes.
- [ ] Fleet view shows accurate health within 12 s of a server going down (one missed 10 s poll with 2 s timeout).
- [ ] Command palette (`⌘K`) lists every server; arrow keys + enter switch.
- [ ] Removing the active server picks the next one automatically; removing the last one routes to `/welcome` or the empty fleet view.
- [ ] CORS / mixed-content errors surface a clear inline warning when adding a server, not a silent failure.
- [ ] Legacy single-server users upgrade without losing their config.

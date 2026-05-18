# Architecture Reference

## Technology Stack

| Layer | Technology |
|---|---|
| Framework | Vue 3.5+ with Composition API |
| Language | TypeScript (strict) |
| Bundler | Vite 8 |
| Router | Vue Router 4 |
| Styling | Scoped CSS + CSS custom properties |
| Fonts | IBM Plex Mono (data), Outfit (display) via Google Fonts |

No UI component library — all components are custom-built with the project's
design system.

## Directory Map

```
frontend/src/
│
├── main.ts                          App entry: createApp + router + CSS import
├── App.vue                          Root shell: SidebarNav + RouterView with Transition
│
├── assets/
│   └── main.css                     CSS variables, themes, resets, keyframes
│
├── router/
│   └── index.ts                     Route definitions (3 routes, all lazy-loaded)
│
├── types/
│   └── api.ts                       All API TypeScript interfaces
│
├── composables/
│   ├── useApi.ts                    REST API client (mock/real switchable)
│   ├── useWebSocket.ts              Live stats stream (mock/real switchable)
│   └── useTheme.ts                  Dark/light theme toggle + persistence
│
├── mock/
│   ├── data.ts                      Static mock data + dynamic generators
│   └── server.ts                    Mock HTTP router + MockWebSocket class
│
├── utils/
│   └── format.ts                    Pure functions: formatBytes, formatUptime, etc.
│
├── components/
│   ├── common/
│   │   ├── DataCard.vue             Card wrapper (title + header-actions slot + body)
│   │   ├── StatusBadge.vue          Online/offline pill with animated dot
│   │   └── TrafficDisplay.vue       RX/TX formatted display with directional icons
│   │
│   ├── sidebar/
│   │   └── SidebarNav.vue           Fixed sidebar: logo, nav links, theme toggle, badge
│   │
│   ├── dashboard/
│   │   ├── ServerInfoCard.vue       Server metadata (mode, URL, port, AWG params)
│   │   ├── TunnelStatsCard.vue      Live peer table with aggregate stats
│   │   └── SystemStatsCard.vue      CPU/RAM/Swap/Disk gauges + load average
│   │
│   └── peers/
│       └── PeerCard.vue             Peer summary card for grid display
│
└── views/
    ├── DashboardView.vue            Composes: SystemStatsCard + ServerInfoCard + TunnelStatsCard
    ├── PeersView.vue                Composes: PeerCard grid with live stats overlay
    └── PeerDetailView.vue           Full peer info: config, QR, stats, download actions
```

## Data Flow

### API Layer

```
Environment Variables
  VITE_MOCK=true|false
  VITE_API_URL (base URL for real API)
  VITE_API_TOKEN (Bearer token)
       │
       ▼
  useApi() composable
       │
       ├─ VITE_MOCK=true  → mockFetch() from mock/server.ts
       │                      └─ Routes matched by regex patterns
       │                      └─ Returns Response objects from mock/data.ts
       │
       └─ VITE_MOCK=false → native fetch() with Bearer auth header
```

### WebSocket Layer

```
  useWebSocket() composable
       │
       ├─ VITE_MOCK=true  → MockWebSocket class
       │                      └─ setInterval every 2000ms
       │                      └─ Calls mockStatsSnapshot() → JSON message
       │
       └─ VITE_MOCK=false → native WebSocket
                              └─ ws://host/api/v1/ws/stats?token=...
       │
       ▼
  StatsSnapshot { data: TunnelInfo[], system?: SystemStats, timestamp }
       │
       ├─ tunnels ref → used by TunnelStatsCard, PeersView, PeerDetailView
       └─ system ref  → used by SystemStatsCard
```

### Peer Stats Matching

Peers are matched to live tunnel stats by `public_key`. This happens in
multiple places:

- **PeersView**: `findPeerStats(peer, tunnels)` iterates tunnel peers
- **PeerDetailView**: `liveStats` computed searches tunnels by peer's public_key
- **TunnelStatsCard**: displays all tunnel peers directly

The `isOnline()` utility checks if a peer's last handshake was within 3 minutes
(180,000 ms).

## Type System

All API types live in `src/types/api.ts`. These mirror the Go API structs:

| Interface | Go Struct | Used By |
|---|---|---|
| `ServerInfo` | `config.ServerInfo` | ServerInfoCard |
| `PeerInfo` | `config.PeerInfo` | PeerCard, PeersView |
| `PeerDetail` | `config.PeerDetail` | PeerDetailView |
| `PeerStat` | `awg.PeerStat` | TunnelStatsCard, PeerCard, TrafficDisplay |
| `TunnelInfo` | `awg.TunnelInfo` | TunnelStatsCard |
| `SystemStats` | *(frontend-only)* | SystemStatsCard |
| `StatsSnapshot` | `config.StatsSnapshot` | useWebSocket |

When adding a new API endpoint, always define the interface in `types/api.ts`
first, then implement mock data, then build the UI.

## Composable Contracts

### useApi()

```typescript
{
  loading: ShallowRef<boolean>       // True during any fetch
  error: ShallowRef<string | null>   // Last error message
  fetchSystem(): Promise<SystemStats>
  fetchServer(): Promise<ServerInfo>
  fetchTunnels(): Promise<TunnelInfo[]>
  fetchPeers(): Promise<PeerInfo[]>
  fetchPeer(id: string): Promise<PeerDetail>
  fetchPeerConfig(id: string): Promise<string>
  getPeerQrUrl(id: string): string
}
```

Each `fetch*` method sets `loading=true`, clears `error`, and catches/stores
errors. The `loading` and `error` refs are shared across all methods in one
`useApi()` instance — if a view needs independent loading states, call
`useApi()` multiple times.

### useWebSocket()

```typescript
{
  tunnels: ShallowRef<TunnelInfo[]>     // Updated every ~2s
  system: ShallowRef<SystemStats|null>  // Updated every ~2s
  connected: ShallowRef<boolean>        // WebSocket open state
  lastUpdate: ShallowRef<string|null>   // ISO timestamp of last message
  connect(): void                       // Idempotent — safe to call multiple times
  disconnect(): void                    // Called automatically on component unmount
}
```

Auto-reconnects after 5 seconds on close. Call `connect()` in `onMounted`.

### useTheme()

```typescript
{
  theme: ShallowRef<'dark' | 'light'>  // Current theme
  toggle(): void                        // Switch theme
}
```

State is module-level (singleton). Persists to `localStorage` key
`awg-panel-theme`. Falls back to `prefers-color-scheme` media query on first
visit. Applies `data-theme` attribute to `<html>` element.

## Route Definitions

| Path | Name | Component | Props | Data Sources |
|---|---|---|---|---|
| `/` | dashboard | DashboardView | none | useApi.fetchServer, useWebSocket |
| `/peers` | peers | PeersView | none | useApi.fetchPeers, useWebSocket |
| `/peers/:id` | peer-detail | PeerDetailView | `{ id: string }` | useApi.fetchPeer, useWebSocket |

All components are lazy-loaded with `() => import(...)`. The `App.vue` root
wraps `<RouterView>` in a `<Transition name="fade">` for page transitions.

### Route-to-Nav Mapping

The sidebar highlights nav items based on the current path:

```typescript
const activeIndex = computed(() => {
  if (route.path.startsWith('/peers')) return 1  // Covers /peers and /peers/:id
  return 0  // Dashboard
})
```

When adding a new top-level route, add a new entry to `navItems` and update
this computed. Sub-routes (like `/peers/:id`) should highlight their parent
nav item, not create a new one.

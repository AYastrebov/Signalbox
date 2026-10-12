# Spec 11 — Aggregate Health Badge

**Status:** planned · **Priority:** P2 · **Difficulty:** S

## Goal

A single coloured pill in the app header that summarizes the active server's health at a glance. Operator should be able to glance at any page and know: green (all good), amber (something stale or near a threshold), red (something broken or unreachable), grey (we don't know yet).

Aggregates signals already available on the dashboard but surfaces them everywhere — every route, including the peers list and peer detail.

## Non-goals

- Per-tunnel breakdown in the badge itself. Tap-to-expand opens a popover with the breakdown; the badge stays compact.
- Historical health (uptime over the last 30 days). Memory-only state.
- Notifications when status changes — that lives in [spec 12](12-browser-notifications.md).

## Signals & severity

The badge picks the worst severity among these signals, and shows that color. Hover (or tap on mobile) opens a popover listing each signal with its current state.

| Signal | Source | Green | Amber | Red |
|---|---|---|---|---|
| API reachability | `useApi` lastRequest clock | last request < 30 s ago, 2xx | last request 30–60 s ago | last request > 60 s ago OR last request was non-2xx |
| WebSocket | `useWebSocket` connection state | open, receiving frames | open but no frame in > 10 s | closed or in reconnect backoff |
| Tunnel handshakes | `/api/v1/tunnels` (or WS frames) | all tunnels have a peer with handshake in last 5 min | a tunnel has no recent handshake but has online peers from another tunnel | no tunnel has any recent handshake |
| s6 services | `GET /api/v1/services` | every service `status: "up"` | one service `unknown` | any service `down` |
| CPU pressure | `/api/v1/system` `cpu.load_1m / cores` | < 0.7 | 0.7 – 0.9 | ≥ 0.9 |
| Memory | `/api/v1/system` `memory.used_percent` | < 80 | 80–95 | ≥ 95 |
| Disk | `/api/v1/system` `disk.used_percent` | < 80 | 80–95 | ≥ 95 |

Severity ordering: `green < amber < red`. `unknown` (no data yet) is its own neutral grey, shown only on first boot.

Thresholds are constants in `src/composables/useHealthSignal.ts`; not user-configurable in this phase (revisit when someone asks).

## UX

```
[ ● Healthy ]        ← compact pill, header-right
```

Pill text:

- **Green** → `Healthy`
- **Amber** → `Degraded`
- **Red** → `Issue`
- **Grey** → `Connecting…`

Click / hover opens a popover:

```
┌──────────────────────────────┐
│ Server: berlin               │
│                              │
│ ● API               OK       │
│ ● WebSocket         OK       │
│ ● Handshakes        OK       │
│ ● Services          OK       │
│   svc-amneziawg     up       │
│   svc-coredns       up       │
│   svc-awg-api       up       │
│ ● CPU pressure      0.42     │
│ ● Memory            68 %     │
│ ● Disk              12 %     │
│ ● Tunnels                    │
│   wg0               OK       │
└──────────────────────────────┘
```

Each row uses the same coloured-dot component (`StatusDot.vue`, reused with `ServerSwitcher` from spec 05). Numeric signals show their value.

On multi-server setups (spec 05), the badge reflects the *active* server. The Fleet view has its own per-server badges already.

## Architecture

### Composable: `useHealthSignal` (`src/composables/useHealthSignal.ts`)

Pulls from existing reactive sources and emits a derived health summary:

```ts
type SignalState = 'green' | 'amber' | 'red' | 'unknown'

type HealthSignal = { name: string; state: SignalState; detail?: string }

type Health = {
  overall: SignalState
  signals: HealthSignal[]
  asOf: number
}

export function useHealthSignal(): Readonly<Ref<Health>>
```

Implementation:

- Subscribes to `useApi`'s `lastRequest` clock (new — a tiny side-channel ref updated on every fetch).
- Subscribes to `useWebSocket`'s connection state + last-message timestamp.
- Subscribes to `useTunnelStatsStore` for handshake recency.
- Subscribes to `useSystemStatsStore` for CPU/RAM/disk.
- A `computed` reduces all of these into `{ overall, signals[] }`.

Returns a `readonly` ref so consumers can't mutate it (composables convention from `vue-best-practices`).

### Components

```
src/components/health/
  HealthPill.vue          coloured pill + click-to-open popover
  HealthPopover.vue       breakdown list
  StatusDot.vue           shared 8 px dot, also used by ServerSwitcher
```

`HealthPill` lives in the existing app shell — slot it into the header area of `SidebarNav.vue` (or a new `<AppHeader>` if we grow one). Per `vue-best-practices`, the popover content moves into its own component so the pill stays small and focused.

Popover uses `<Teleport to="body">` plus a small portal-positioning helper (`@floating-ui/dom`, ~3 KB) to avoid scroll-overflow clipping. Optional — a CSS-only fixed-position popover works at the cost of slightly worse edge handling on narrow viewports. Start with the CSS version, swap to floating-ui if needed.

### Polling cadence

- API request liveness — bumped on every `useApi.fetch*` call. No extra polling.
- WS frames — already 2 s cadence, no change.
- System stats (`/api/v1/system`) — polled every 10 s when the panel is foreground; pauses when the tab is hidden (`visibilitychange`).
- Services (`/api/v1/services`) — polled every 30 s. Service state changes less frequently than system metrics, no need to hammer the endpoint.

System stats and services live in a Pinia store so the dashboard view and the health badge share the same data without duplicate fetches. When neither the dashboard nor the badge is mounted, polling pauses entirely.

## Implementation steps

1. **Promote tunnel stats and system stats to Pinia stores** if they aren't already (currently they're per-view state).
2. **Track API request liveness** in `useApi` — a `lastRequestAt` ref bumped on every successful response, separate per-server.
3. **`useHealthSignal`** composable with the threshold logic.
4. **`StatusDot.vue`** shared between this spec, spec 05 (server switcher), and spec 12 (notifications).
5. **`HealthPill.vue` + `HealthPopover.vue`** plus the header slot.
6. **i18n strings** for labels and severity names.

## Risks & open questions

- **Flapping signals** when a single missed WS frame flips green→amber repeatedly. Mitigation: per-signal hysteresis — once amber, stay amber for at least 5 s before recovering to green.
- **Multi-server health badge clarity.** It always reflects the *active* server. If the active server is healthy but another is down, the badge is green — that's intentional. Fleet-level summary belongs on the Fleet view, not this badge.
- **`unknown` semantics.** Stays grey, but if any signal is `red` even one signal known, the overall goes red. Hierarchy: `red > amber > unknown > green` for the overall pill, so a partial-data red doesn't get masked by an `unknown`.

## Acceptance criteria

- [ ] Pill visible on every authenticated route (not on `/welcome` or `/unlock`).
- [ ] Color matches the worst signal at any given time.
- [ ] Popover opens on hover (desktop) and tap (mobile), dismissable with `Esc` and outside click.
- [ ] State updates within 2 s of a signal changing.
- [ ] Locking the panel (spec 01) hides the pill — it's irrelevant without an active connection.
- [ ] Single coloured-dot component used across switcher + pill + popover.
- [ ] All severity labels translated via spec 08.

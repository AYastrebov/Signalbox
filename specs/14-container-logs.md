# Spec 14 — Container Logs Viewer

**Status:** planned · **Priority:** P3 · **Difficulty:** M (panel) + M (API) · **Depends on:** API support

## Goal

A `/s/:serverId/logs` view that streams the docker-amneziawg container's structured logs in real time, with simple filter and search controls. Read-only — operators use this for triage ("did the container restart?", "any errors in the last hour?") without `ssh`-ing into the box.

## Non-goals

- General-purpose log aggregation across servers. Single-server view at a time.
- Log retention beyond what the container itself keeps (s6-overlay rotates, panel doesn't archive).
- Editing log levels, restarting services, or any control-plane action.
- Persisted bookmarks or saved filters across sessions.

## API support required

The docker-amneziawg API today has no log surface. This spec depends on two new endpoints — tracked here so the panel-side design is concrete; full API implementation belongs in a separate API-repo spec.

### `GET /api/v1/logs`

Paginated tail of recent log lines.

Query params:

- `limit` (default 200, max 1000)
- `before` (cursor — line id or ISO timestamp)
- `level` (csv, default all): `debug,info,warn,error`
- `source` (csv): `awg`, `coredns`, `iptables`, `s6`, ...

Response:

```json
{
  "data": {
    "lines": [
      { "id": "01HABC...", "t": "2026-05-18T10:30:00.123Z", "level": "info", "source": "awg", "msg": "peer laptop handshake completed" }
    ],
    "next": "01HABC..."
  }
}
```

Sensitive fields (PrivateKey, PreSharedKey) are scrubbed server-side before lines leave the container. The API repo owns the scrubbing patterns.

### `WS /api/v1/ws/logs`

Streaming tail. Same line shape as REST, one JSON object per frame. Query params mirror the REST filters and apply server-side.

Backpressure: server may close the socket with code `1013` ("try later") if the client falls behind. Client must reconnect with backoff.

## UX

```
┌──────────────────────────────────────────────────────────────────────────┐
│  Logs                                                                    │
│  [search... 🔍 ]   Level: [Info ▾]   Source: [All ▾]   [⏸ Pause] [⬇ Tail]│
├──────────────────────────────────────────────────────────────────────────┤
│  10:30:00.123  INFO   awg      peer laptop handshake completed           │
│  10:30:01.045  INFO   awg      peer phone handshake completed            │
│  10:30:02.991  WARN   coredns  upstream timeout                          │
│  …                                                                       │
└──────────────────────────────────────────────────────────────────────────┘
```

Behavior:

- **Auto-tail by default** — new frames append at the bottom, the viewport stays glued to the bottom.
- **Manual scroll up pauses tailing automatically.** A floating "↓ Resume tail" button appears at bottom-right; click to jump back.
- **Search** filters the visible window only (client-side). Search across `msg`, `source`, and `level`. Highlight matches.
- **Level + Source dropdowns** push filters to the server (re-opens the WS with new query params).
- **Initial load** fetches the last 200 lines via REST, then opens the WS. WS frames received during the REST call are buffered and merged.
- **Copy any line** with a per-line copy button (appears on hover).
- **Color-coded levels:** debug grey, info default, warn amber, error red. Source names rendered in a fixed-width column for scanability.

## Architecture

### Composable: `useLogStream` (`src/composables/useLogStream.ts`)

```ts
type LogLine = { id: string; t: string; level: 'debug' | 'info' | 'warn' | 'error'; source: string; msg: string }

type Filters = { level: string[]; source: string[] }

export function useLogStream(filters: MaybeRefOrGetter<Filters>) {
  const lines = ref<LogLine[]>([])
  const status = ref<'connecting' | 'live' | 'paused' | 'error'>('connecting')
  function pause(): void
  function resume(): void
  return { lines, status, pause, resume }
}
```

Internals:

- On filter change (`watch(() => toValue(filters))`):
  1. Close existing WS.
  2. Reset `lines.value = []`.
  3. REST-fetch last 200 with new filters.
  4. Open WS with same filters.
- WS open: append every frame to `lines`. Cap at 2000 entries in memory (drop oldest).
- WS close: exponential-backoff reconnect (1 s, 2 s, 5 s, 10 s, then 30 s thereafter). Status flips to `error` after three failed attempts.
- `pause()` sets a buffer flag — incoming frames go into a side queue. `resume()` flushes the queue into `lines` and unsets the flag.

### Components

```
src/views/
  LogsView.vue                  page-level, owns the composable
src/components/logs/
  LogsToolbar.vue               search input, level/source dropdowns, pause/tail buttons
  LogList.vue                   virtualized scroller around the lines array
  LogRow.vue                    one line, color + columns
  LogStatusBadge.vue            shows current connection state
```

### Virtualization

2000 line cap × ~40 px row = 80 000 px DOM if naively rendered. Use `@tanstack/vue-virtual` (~6 KB gz, tree-shakable) for the `LogList` so only the visible window is in the DOM. Reference [vue-best-practices → performance / virtualize-large-lists](https://github.com/anthropics/...) for the rationale.

Per-row component (`LogRow`) is kept lightweight: no scoped slots, no derived state in the template, just typed props. This matches `perf-avoid-component-abstraction-in-lists` from the Vue skill bundle.

### Route + Nav

New nested route inside the server layout (spec 05):

```ts
{ path: 'logs', name: 'logs', component: () => import('../views/LogsView.vue') }
```

Sidebar nav item: "Logs" below "Peers" with a `<svg>` icon.

### Sensitive-data handling

Already scrubbed server-side per the API spec. The panel doesn't store log lines outside of memory (no localStorage, no IndexedDB) — closing the tab discards them.

A note in the LogsView's empty state reminds the operator that some lines may be redacted: "Sensitive fields (keys, tokens) are masked at the container before reaching the panel."

## Implementation steps

Panel side:

1. **`LogLine` + `Filters` types** in `types/api.ts`.
2. **`useLogStream`** composable (Vitest tests against a mock WS).
3. **Mock data + route** in `src/mock/server.ts` — emits a synthetic line every 1 s and supports the REST tail.
4. **`LogList`** with `@tanstack/vue-virtual`.
5. **`LogsToolbar` + `LogRow` + `LogStatusBadge`.**
6. **`LogsView`** wires them.
7. **Route + sidebar nav.**
8. **i18n** strings.

API side (separate spec, tracked here only as a dependency):

a. Aggregate logs from s6-overlay services and `awg` into a structured stream.
b. Field scrubbing for keys / tokens.
c. REST tail + WebSocket handlers.
d. Swagger docs.

## Risks & open questions

- **Backpressure.** Even with virtualization, a chatty container at 100+ lines/s can saturate the WS. The composable rate-limits incoming frames by sampling: when buffer growth exceeds 50 frames/s, drop everything but warn+ for the next second and show a "Rate-limited" hint. Configurable threshold once we see real-world numbers.
- **Time skew.** Server timestamps drive the row time column. If the API server clock drifts, line times look wrong. Acceptable; document.
- **Log volume privacy.** Operators behind public deployments should set `PANEL_AUTH_MODE=passphrase` (spec 01) — logs can include endpoint IPs and peer ids worth protecting at-rest.
- **No persistence by design.** Some users will ask. Push back: this is a tail, not a SIEM. Recommend external log forwarding (`docker logs` to journald / loki) for retention.
- **Read-only API today** doesn't have logs. If this lands before the API does, ship mock-only and disable the route on real servers when the endpoint 404s on first probe.

## Acceptance criteria

- [ ] `/s/:serverId/logs` reachable from the sidebar.
- [ ] Initial REST fetch + WS stream produce a seamless tail (no duplicate lines at the boundary).
- [ ] Scroll-up pauses auto-tail; "Resume tail" button restores it.
- [ ] Level and source dropdowns reopen the WS with the new filters; REST is re-fetched.
- [ ] Search highlights matches in the visible window.
- [ ] 2000-line buffer renders smoothly (60 fps scroll on a mid-tier laptop).
- [ ] Disconnects auto-reconnect with backoff; status badge reflects state.
- [ ] When the API endpoint is missing on the target server, the nav item is hidden and a graceful empty state explains why.
- [ ] All strings translated via spec 08.

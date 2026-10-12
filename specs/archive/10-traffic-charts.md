# Spec 10 — Traffic Charts from the WebSocket Stream

**Status:** planned · **Priority:** P2 · **Difficulty:** M

## Goal

Surface tunnel and per-peer throughput visually instead of as raw cumulative-byte counters. Two views:

- **Per-peer sparklines** on the peer card and the peer-detail page — last 5 minutes of RX/TX rates.
- **Tunnel area chart** on the dashboard — last 60 minutes of total RX/TX across all peers in the tunnel.

Pure client-side: the existing WebSocket already pushes 2-second snapshots; we buffer them and derive rates.

## Non-goals

- Persistent historical data across page reloads. Memory only — when the tab closes, history is gone. Persistence is a server-side concern (Prometheus / Loki / similar) and out of scope.
- Multi-tunnel comparison view. Single active tunnel for now (matches the docker-amneziawg single-tunnel default).
- Configurable retention windows. 5 min and 60 min are fine starting points; expose later only if users ask.
- Server-side aggregation. Everything derives from the WebSocket stream the panel already consumes.

## Data model

### Ring buffers in a Pinia store: `useTrafficHistoryStore`

```ts
type Sample = {
  t: number          // ms epoch
  rx: number         // cumulative bytes
  tx: number         // cumulative bytes
}

type RateSample = {
  t: number
  rx: number         // bytes per second since previous sample
  tx: number
}

// keyed by `${tunnelName}|${peerPublicKey}` for peer rows; tunnel total uses `${tunnelName}`
state: {
  buffers: Map<string, Sample[]>
}
```

Buffer caps:

- **Peer samples**: 150 entries × 2 s ≈ 5 min.
- **Tunnel total samples**: 1800 entries × 2 s = 60 min.

A `WeakMap` would be ideal but isn't iterable; `Map<string, Sample[]>` with manual eviction on each insert is simple and good enough at this scale.

### Rate derivation

`computed(() => rates(buffers.get(key)))` where `rates(samples)`:

- Iterates the buffer; for each pair `(s[i-1], s[i])`, emits `RateSample { t: s[i].t, rx: (s[i].rx - s[i-1].rx) / dt, tx: same }`.
- Clamps negatives to 0 (handles counter resets after a tunnel restart).

Cumulative-to-rate conversion happens lazily, on read. Charts get a `ComputedRef<RateSample[]>`. `vue-best-practices` says: derive in `computed`, not in templates — every chart consumes the same shape.

## Architecture

### Wiring into `useWebSocket`

The existing WS handler already updates a `tunnels` ref on every message. After this spec, it *also* dispatches each peer's cumulative `transfer_rx`/`transfer_tx` to the history store:

```ts
ws.onmessage = (event) => {
  const snapshot = JSON.parse(event.data) as StatsSnapshot
  tunnels.value = snapshot.data
  trafficHistory.appendSnapshot(snapshot)
}
```

`appendSnapshot` inside the store:

1. For each tunnel, sum peer transfer to a tunnel-total and push into `buffers.get(tunnelName)`.
2. For each peer, push into `buffers.get(`${tunnel}|${peer.public_key}`)`.
3. Evict oldest entry when over the cap.

Both updates are O(n) in the number of peers per snapshot. With 100 peers ticking every 2 s, that's ~50 ops/s — trivial.

### Components

```
src/components/charts/
  Sparkline.vue          tiny SVG sparkline, ~100 LOC, no library
  AreaChart.vue          full area chart wrapping uPlot (lazy-loaded)
```

#### `Sparkline.vue` — hand-rolled

- Props: `data: RateSample[]`, `series: 'rx' | 'tx' | 'both'`, `height: number = 32`.
- Renders a fixed-aspect SVG `<polyline>` (one for each series) over the available width.
- No axes, no labels, no tooltips. Pure shape hint.
- Auto-rescales the Y-axis to the max value in the window so a peer doing 1 KB/s and one doing 100 MB/s both look readable.
- ~100 LOC, no runtime dependency.

#### `AreaChart.vue` — uPlot wrapper

- Props: `series: { name, data: RateSample[] }[]`, `height: number = 240`.
- Lazy-imports `uplot` (`const uPlot = (await import('uplot')).default`).
- Theme-aware colors via CSS variables read with `getComputedStyle` at mount + on theme change.
- Cursor follows the pointer; tooltip shows `t`, RX/sec, TX/sec.
- Responsive width via `ResizeObserver`.

**Why uPlot:** ~40 KB minified, handles 1800 samples × 2 series at 60 fps without breaking a sweat. Chart.js is bigger and slower for time-series; ECharts is overkill. uPlot's API is small and stable.

### Integration

- **`PeerCard.vue`** gets a 32 px sparkline at the bottom of the card showing combined RX+TX. Hover reveals separate RX/TX lines.
- **`PeerDetailView.vue`** gets two 64 px sparklines (RX and TX separate) above the existing config / QR sections.
- **`DashboardView.vue`** gets a new `TunnelTrafficCard.vue` between the existing `TunnelStatsCard` and `SystemStatsCard`. Contains a single `AreaChart`.

## Implementation steps

1. **`useTrafficHistoryStore`** with ring-buffer logic + Vitest tests for eviction and rate derivation.
2. **Hook `useWebSocket`** to call `appendSnapshot` on each frame. The mock WebSocket (`mock/server.ts`) already emits compatible snapshots — no mock changes needed.
3. **`Sparkline.vue`** — render against synthetic data first to validate the visual, then wire to the store.
4. **Drop sparklines into `PeerCard`** and `PeerDetailView`.
5. **`AreaChart.vue` + `TunnelTrafficCard.vue`** with the lazy uPlot import.
6. **CSS variables for chart colors** (`--chart-rx`, `--chart-tx`, `--chart-grid`) added to `assets/main.css` for both themes.

## Risks & open questions

- **Counter resets** after a tunnel restart produce a one-frame negative delta. The rate derivation clamps to 0, which means restart shows a single zero-rate dip rather than a spike. Document this in the dashboard tooltip as a known quirk.
- **Memory** at scale: 100 peers × 150 samples × ~32 bytes per sample ≈ 480 KB. Fine for a browser tab.
- **`uplot` redraws on theme change.** Use `chart.setData(data, true)` after pulling new CSS variable values; cheap.
- **WS reconnects** miss samples. Acceptable for monitoring — the visualization just shows a brief flat segment.
- **Time scale on resize.** uPlot handles it; sparklines need to listen for ResizeObserver and re-render. Tested in the prototype.
- **Mobile rendering.** Sparkline is fine; AreaChart's tooltip is awkward on touch. Disable the hover layer on `(hover: none)` devices via a CSS media query and rely on a simpler legend.

## Acceptance criteria

- [ ] Sparklines appear on every peer card within 4 s of the page loading (need at least two samples for a rate).
- [ ] Sparkline auto-rescales without visible glitch when the peer's traffic changes by 100×.
- [ ] Dashboard area chart shows the last 60 min, scrolls forward as new samples arrive.
- [ ] uPlot bundle is in its own chunk, loaded only when the dashboard mounts.
- [ ] Theme switch reflows chart colors without redrawing the page.
- [ ] Memory snapshot after 6 hours of dashboard time is within 10 MB of the baseline.

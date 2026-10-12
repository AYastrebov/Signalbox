# Spec 17 — Live dashboard: route flow

**Status:** planned · **Priority:** P1 · **Difficulty:** M · **Depends on:** [16-clash-api-client.md](16-clash-api-client.md)

## Goal

Make the dashboard answer "where is my traffic going, right now?" at a glance. That question is what makes shoes different from a single-protocol server: every connection runs inbound → rule → group → exit outbound. The centrepiece is a live **route flow** diagram that replaces `ListenersCard`.

## Non-goals

- Historical charts beyond the in-memory 120 s window. History needs persistence, which is a P2 item.
- Per-user breakdowns. They need the shoes engine changes (multi-user spec), and come in [22](22-inbounds-and-users.md).

## UX

```
┌ Route flow ──────────────────────────────── by: [bytes/s] [connections] ┐
│  vless@:443      ━━━━━━━━━━━━━━━━━━━━┓                                  │
│                                      ┣━━━━━━ asia ━━━━ hk-reality       │
│  hysteria2@:443  ━━━━━━━━━━━━━┓      ┃              ━━ jp-tuic          │
│                               ┣━━━━━━╋━━━━━━━━━━━━━━━━ direct           │
│  socks5@:1080    ━━━━━━━━━━━━━┛      ┗━━━━━━━━━━━━━━━━ ru-awg  REJECT   │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Three columns:** listeners (left), groups (middle, only when present), exit outbounds (right). Blocked traffic goes to a terminal `REJECT` node.
- **Band width** is proportional to the selected metric:
  - Bytes/s is the default. It comes from the deltas between two consecutive `/connections` frames, per connection id.
  - Connections counts open connections.
- **Hover/focus on a node** highlights its paths and shows a tooltip with rate, open connections and lifetime bytes. Lifetime bytes come from `/proxies` for outbounds, and from `/metrics` `shoes_inbound_bytes_total` for listeners.
- **Clicking a node** opens Connections ([18](18-connections.md)) pre-filtered to that listener, group or outbound.
- **Idle listeners** (from `/metrics` `shoes_inbound_connections_active{inbound=…} 0`) render as hollow nodes with no bands, so the diagram shows the whole config, not just what's busy.
- **Accessibility:**
  - Each band has a `<title>`.
  - A visually hidden table carries the same data.
  - Colour isn't the only signal: hovering also thickens the stroke, and REJECT has a hatched pattern.
- **Mobile (< 768 px):** the diagram collapses into three stacked ranked lists (listeners, groups, exits) with inline bars. The current `ListenersCard` pattern generalises to all three columns.

### Other cards

- **TrafficCard:** add peak, average and current values over the window, and a pause-on-hover crosshair that reads the exact rate at a point.
- **InstanceCard:** add uptime once shoes exposes it (see open questions). Today the panel can only show "connected since" for its own session.
- **Top destinations** (new, small): the top 8 `host` values by bytes/s, each with its exit outbound.

## Architecture

```
components/dashboard/
  RouteFlow.vue          SVG layout + interaction
  RouteFlowList.vue      mobile fallback
  TopDestinationsCard.vue
composables/
  useRouteFlow.ts        connections frames → { nodes, links } with per-link rate
  useMetrics.ts          polls /metrics every 10 s, parses the exposition into a typed map
utils/
  prometheus.ts          tiny text-exposition parser (counter/gauge, labels), unit-tested
  flowLayout.ts          deterministic column layout: sort by weight, stack bands, cubic links
```

- **Rate derivation.** Keep the previous frame's `Map<id, {up, down}>`. A connection's rate is its delta, clamped at ≥ 0. New ids count from zero, and ids that have closed drop out. Links aggregate by `(inbound, group?, exit)`, or `REJECT` when `chains` is empty and `rule` resolves to REJECT.
- **Layout.** Use a hand-rolled layout, not d3-sankey: three fixed columns, nodes sorted by weight, bands stacked inside each node, and links drawn as cubic Béziers between band slots. Under 200 lines, no dependency, and theme tokens apply directly.
- **Animation.** Band widths tween over 600 ms with CSS `transition` on `stroke-width`. Reduced motion turns this off.

## Implementation steps

1. `utils/prometheus.ts` and `useMetrics` (10 s poll, refcounted like `useNow`).
2. `useRouteFlow` with tests: rate derivation, aggregation, the REJECT path.
3. `flowLayout.ts` with tests: deterministic output for fixed input.
4. `RouteFlow.vue` and `RouteFlowList.vue`; deep links into Connections.
5. TrafficCard stats and crosshair; `TopDestinationsCard`.
6. Extend the mock: idle listener, REJECT traffic, `/metrics` inbound totals.

## Acceptance criteria

- [ ] With the mock, bands visibly follow churn. The REJECT node appears for blocked traffic.
- [ ] Clicking a node lands on Connections with the right filter applied.
- [ ] Idle listeners from `/metrics` are drawn.
- [ ] Usable at 375 px (list fallback) and at 1280 px or wider. Passes keyboard-only navigation.
- [ ] No new runtime dependency.

## Open questions

- **Uptime.** shoes has no process start time in the controller. `shoes_build_info` could gain a `start_time_seconds` gauge, which is cheap and on the CLI only. Raise it in the shoes-admin spec.
- **Top destinations.** Should they group by registrable domain (eTLD+1)? That needs a public-suffix list (~60 KB). Start with the raw host.

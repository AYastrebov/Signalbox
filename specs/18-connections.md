# Spec 18 — Connections

**Status:** planned · **Priority:** P1 · **Difficulty:** M · **Depends on:** [16-clash-api-client.md](16-clash-api-client.md)

## Goal

Give operators a live, filterable table of every connection shoes is carrying, showing where each one entered, which rule matched, which chain it took and how much it moved, with a way to kill one or all of them. This is the main working view of the panel.

## Non-goals

- Closed-connection history. shoes doesn't retain closed entries, and the panel won't fake it.
- Per-user filtering. It needs `user` on connections (shoes multi-user spec). Add the column when the field appears, feature-detected.
- Geolocation. The design from [archive/13](archive/13-endpoint-geolocation.md) can be added later as a column.

## UX

```
Connections · 23 open · ↓ 1.2 MiB/s ↑ 88 KiB/s            [Pause] [Close all…]
[search host / ip / id …]  Listener ▾  Exit ▾  Rule ▾  Network: [all|tcp|udp]
┌─────────────────────────────────────────────────────────────────────────────┐
│ Host                     Listener        Route                 ↓/s   ↑/s  Age│
│ chat.openai.com:443      vless@:443      openai.com → eu → eu-hy2  210K 12K 4m│
│ 1.1.1.1:53  udp          hysteria2@:443  Match → direct         0.3K 0.1K 2s │
└─────────────────────────────────────────────────────────────────────────────┘
```

- **Columns:**
  - **Destination:** `host`, else `destinationIP`, plus `:port`; a `udp` tag when relevant.
  - **Source:** `sourceIP:port`, hidden below 1024 px.
  - **Listener:** the protocol in bold, then the bind address.
  - **Route:** breadcrumbs `rulePayload|rule → group? → exit`, built from `chains`, which arrives as `[exit, group?]` and is reversed for display.
  - **↓/s and ↑/s:** from frame deltas.
  - **Totals.**
  - **Age:** `formatSince(start, useNow())`.
- **Sorting** works on any column. The default is ↓/s descending. Sort is stable across frames so rows don't jump when values tie.
- **Filters** live in the URL query (`?q=&inbound=&exit=&rule=&net=`), same pattern as archived spec 07. Text search covers host, IPs, id and the listener label. Facet menus list values seen in the current frame, with counts.
- **Pause** freezes the table so a row can be read or clicked. Frames keep arriving in the background, and a "N updates" pill offers to resume.
- **Row click** opens a side drawer with the full metadata JSON, a copy button, and **Close connection** (`DELETE /connections/{id}`, optimistic: the row greys out until it disappears from a frame).
- **Close all** asks for confirmation through `ConfirmDestructive` ("type `close all`"), because it cuts every user off.
- **Reload marker:** connections opened under an older `shoesGeneration` than the newest seen get a muted "pre-reload" tag, since they still follow the old config.
- **Setup notes:** when a connection has `notes` (shoes `connection_notes: true`), the drawer shows them as a timeline (`elapsedUs`, phase, text).
- **Mobile:** cards instead of rows (destination, route breadcrumbs, rates), with the filter sheet behind a button. Touch targets are at least 44 px.

## Architecture

```
views/ConnectionsView.vue
components/connections/
  ConnectionsToolbar.vue     search, facets, pause, close-all
  ConnectionsTable.vue       desktop table (virtualized past 200 rows)
  ConnectionCard.vue         mobile row
  ConnectionDrawer.vue       details + close
  RouteBreadcrumbs.vue       shared with the dashboard tooltip
composables/
  useConnectionRates.ts      frame deltas → Map<id, {upRate, downRate}>
  useConnectionFilter.ts     URL-backed filter/sort, like archived usePeerFilter
```

- **Virtualization:** fixed row height and a windowed render. No dependency, about 60 lines. It switches on past 200 rows. Upstream shoes has no tracking cap; the 32 MiB snapshot limit (WebSocket close 1009) is the practical ceiling, so the view shows a clear error on that close code.
- **Rates:** `useConnectionRates` shares its logic with `useRouteFlow` (spec 17). Extract it into `utils/rates.ts` and use it from both.
- **Route:** `/connections`. Add it to the sidebar nav with an inline SVG icon (two arrows crossing).

## Implementation steps

1. `utils/rates.ts` and `useConnectionRates`, with tests.
2. `useConnectionFilter`, with tests (port the archived peer-filter tests).
3. View, toolbar, table (with virtualization), mobile cards.
4. Drawer, single close, close all.
5. Untracked banner; deep-link support from the dashboard flow (`?inbound=`, `?exit=`, `?group=`).
6. Add `DELETE` support to the mock (already done) and make the mock churn produce long-lived connections too.

## Acceptance criteria

- [ ] 4000 mock connections scroll smoothly; the frame update stays under 16 ms on a mid-range laptop.
- [ ] Filters survive reload and deep links work.
- [ ] Closing a row removes it within one frame against real shoes.
- [ ] Close all requires typed confirmation.
- [ ] Usable at 375, 768 and 1280 px or wider.

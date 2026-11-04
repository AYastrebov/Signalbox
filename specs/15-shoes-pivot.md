# Spec 15 — Pivot to shoes

**Status:** implemented · **Priority:** P0 · **Difficulty:** M · **Issue:** #29

> **Superseded in part by [23-upstream-shoes.md](23-upstream-shoes.md).** This spec targeted the AYastrebov fork's `clash-api` feature. The panel now targets upstream [cfal/shoes](https://github.com/cfal/shoes), whose controller differs (no `/metrics`, no untracked count, `clash_api_address` config). The rest of this spec is kept as history.

## Goal

Turn this panel from a docker-amneziawg UI into a control panel for [shoes](https://github.com/AYastrebov/shoes), a multi-protocol proxy written in Rust.

The work strips everything WireGuard-specific and keeps the backend-agnostic shell: auth vault, server registry, settings, themes, Docker image and release pipeline. It replaces the data layer with a client for shoes' Clash-compatible controller. After this spec the panel builds, runs in mock mode, and shows a live dashboard against a real shoes instance with **no changes to shoes**.

## Why shoes, and why the Clash API first

shoes already ships a read-only controller behind the `clash-api` Cargo feature (`src/clash_api/` in shoes, design in shoes' `docs/specs/2026-09-09-clash-api.md`). It provides:

- live traffic, memory, connections and logs (WebSocket or chunked);
- outbounds, groups and rules;
- closing one or all connections;
- Prometheus `/metrics`;
- Bearer auth and CORS.

That is enough for a useful monitoring panel today. Writing config, managing users and generating share links need new shoes-side work. That work is specified in the shoes repo:

- `docs/specs/2026-10-12-shoes-admin.md`: a sidecar binary that owns a panel-managed `panel.shoes.yaml`.
- `docs/specs/2026-10-12-multi-user-and-per-user-stats.md`: engine changes, all feature-gated so mobile builds are unaffected.

## Non-goals

- Any write operation against shoes. That starts with [21-config-editor.md](21-config-editor.md).
- Compatibility with mihomo/Clash controllers. The client is typed to what shoes emits. A mihomo controller may partly work, but it isn't a target.
- Migrating stored AWG servers. Existing vault entries keep working mechanically, but they point at AWG APIs, so users re-add servers.

## What changed

### Removed (AWG-specific)

- **Views:** `PeersView`, `PeerDetailView`.
- **Components:** `PeerCard`, `PeersToolbar`, and the old dashboard cards (`ServerInfoCard`, `SystemStatsCard`, `TunnelStatsCard`, `TunnelStatsOverview`, `TunnelPeersTable`).
- **Composables:** `usePeerFilter` (with its test) and `useWebSocket`.
- **Utils:** `formatHandshake`, `isOnline`, `formatUptime`.
- **Unused components:** `StatusBadge`, `TrafficDisplay` (no callers after the peers views left).
- **Mock:** the AWG data and routes.
- **Specs:** 06, 07 and 09–14 moved to [archive/](archive/). Its README records what carries over.

### Kept unchanged

The auth vault and its flows, the server registry, Settings (Servers, Auth, Appearance, About), `DataCard`, `useNow`, runtime config, the Dockerfile and entrypoint, and the release workflow.

### Replaced

| Area | Now |
|---|---|
| `types/api.ts` | Typed to shoes' controller: `Proxy`, `Rule`, `Connection`, `TrafficFrame`, `LogFrame`, … |
| `useApi` | Controller root URL, `{message}` errors, `ApiRequestError` with status. Methods: version, configs, proxies, groups, rules, connections (and close), metrics. |
| `useStream` + `streams.ts` | One refcounted socket **per stream key**. Reconnect backoff 1/2/5/10/30 s. Retargets every live stream when the active server changes (the old socket didn't). `?token=` auth on upgrade. |
| Mock | `mock/server.ts` follows the controller's routes, status codes and error bodies. `mock/data.ts` simulates churning connections, per-outbound counters and log lines in shoes' payload format. |
| Dashboard | `TrafficCard` (live rate, 120 s SVG chart, totals), `InstanceCard` (version, controller, RSS, connections, untracked), `ListenersCard` (open connections per listener). |
| Brand | `BrandMark` (one inbound fanning to two outbounds), chartreuse accent `#b8f34a` (dark) / `#4d7c0f` (light), dot-matrix texture, favicon, copy. |
| Server form | "Controller URL" and "Secret", with the secret optional: a loopback controller needs none. |
| Names | Repo `AYastrebov/shoes-panel`, image `ghcr.io/<owner>/shoes-panel`, release archives `shoes-panel-*`, skill `.claude/skills/shoes-panel/`. |

The controller reference that the types follow is [.claude/skills/shoes-panel/references/clash-api.md](../.claude/skills/shoes-panel/references/clash-api.md).

## Implementation steps

1. Rename the GitHub repo and update the git remote, image names and release artifact names.
2. Remove the AWG views, components, composables and utils.
3. Rewrite `types/api.ts`, `useApi`, `useStream` + `streams.ts`, and the mock.
4. New dashboard and brand.
5. Update the server form copy.
6. Archive the AWG specs and mark 01–04 implemented. Write 16–22 and the new ROADMAP.
7. Rewrite the README, CLAUDE.md, CHANGELOG and the project skill.

## Acceptance criteria

- [x] `npm run build` and `npm test` pass.
- [x] Mock mode shows a live dashboard: the traffic chart scrolls, connections churn, memory updates.
- [x] Verified at 375 and 1280 px in dark and light themes, with no horizontal scroll at 375.
- [x] No AmneziaWG strings remain in `frontend/src` except the vault canary constant, which is kept so existing vaults still unlock.
- [x] The panel connects to a real shoes controller (`clash_api` block with a secret) and streams traffic.

## Follow-ups

Everything in Phase 1 ([16](16-clash-api-client.md)–[20](20-logs.md)) builds on this.

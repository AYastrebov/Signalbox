# Roadmap

Status of the AmneziaWG Web Panel and what's planned next. Difficulty is rough effort signal, not estimated hours.

Legend: **S** small · **M** medium · **L** large · **XL** spans the panel + API repos or introduces a new component.

Scope reminder for the first iteration: **read-only**. Monitoring and convenient configuration access are the goals; editing peers / restarting tunnels is deferred until the docker-amneziawg API grows write endpoints.

## Already implemented

- Vue 3 + TypeScript SPA scaffold with Vite, Vue Router, and dual dark/light themes
- Dashboard view: server info, live tunnel stats over WebSocket, CPU/RAM/swap/disk gauges
- Peers list with online/offline indicators, traffic counters, last handshake
- Peer detail view: config text, `.conf` download, QR code render
- Mock-first dev mode (`VITE_MOCK=true`) — full UI runs without a backend
- REST client (`useApi`) and WebSocket client (`useWebSocket`) wired to the docker-amneziawg API
- Bearer token authentication via `VITE_API_TOKEN` env var (build-time only)
- TypeScript interfaces mirroring the Go API structs

## Planned

Each item lists the dependencies that need to land before it can be tackled. The corresponding spec under [`specs/`](specs/) has the full design + implementation plan.

### P0 — Production blockers

#### 1. Authorization in the UI · **M** (panel) + **M** (API, follow-up) · [spec](specs/01-auth.md)
Replace build-time `VITE_API_TOKEN` with a credential model that is **optional** (mode `none` for isolated LANs or panels behind Cloudflare Access) and supports **single unlock for multiple servers** when enabled (mode `passphrase` encrypts every server token with a WebCrypto-derived key).

API-side login endpoints are a follow-up phase, not blocking. The first phase is purely a client-side credential-at-rest concern.

#### 2. Docker image build in GitHub Actions · **S** · [spec](specs/02-docker-images.md)
The panel repo has no `.github/` directory yet. Multi-arch (`linux/amd64`, `linux/arm64`) build pushed to `ghcr.io/ayastrebov/docker-amneziawg-web-panel`, with cosign keyless signing. Runtime config via `/config.json` template so env vars don't require a rebuild.

#### 3. GitHub Releases automation · **S** · [spec](specs/03-github-releases.md)
Tag-driven release workflow: built bundle + Docker images + cosign signatures + checksums + extracted `CHANGELOG.md` section, all attached to a signed-tag-only release.

### P1 — Core read-only UX

Smaller items here that together close most of the gap with 3x-ui / wg-easy on monitoring and config access.

#### 4. Settings section · **M** · [spec](specs/04-settings.md)
A `/settings` route hosting Servers, Authentication, Appearance, Notifications, and About sections. Auto-save on blur/change, single-page scroll, no global save button.

#### 7. Peers list — search / sort / filter · **S** · [spec](specs/07-peers-search-filter.md)
Substring search across name/id/key/address, sortable by handshake / name / RX / TX, filter chips for online / offline / never / all. URL-persisted filter state.

#### 8. Internationalization · **M** · [spec](specs/08-i18n.md)
`vue-i18n` with English and Russian on day one. Locale auto-detected from `navigator.languages`, switcher in Settings. CI fail when EN and RU key sets diverge.

#### 9. Bulk config export · **S** · [spec](specs/09-bulk-config-export.md)
One-click zip of every peer's `.conf` (and optional QR PNGs). Lazy-loaded JSZip, concurrency-limited fetches, cancelable, progress bar.

### P2 — Monitoring & operator polish

#### 5. Multiple-server support · **L** · [spec](specs/05-multi-server.md)
Server registry (managed in Settings), `/s/:serverId/*` route prefix, sidebar switcher with ⌘K command palette, fleet view with per-server health polling.

#### 10. Traffic charts from the WebSocket stream · **M** · [spec](specs/10-traffic-charts.md)
Per-peer sparklines (last 5 min) and a tunnel-total area chart on the dashboard (last 60 min). Pure client derivation from the existing 2 s WS frames, lazy-loaded uPlot, theme-aware colors.

#### 11. Aggregate health badge · **S** · [spec](specs/11-health-badge.md)
A single coloured pill in the header summarizing API + WS + handshakes + CPU/RAM/disk severity, with a click-to-expand breakdown popover. Reuses the dot component used by the server switcher.

#### 12. Browser notifications · **S** · [spec](specs/12-browser-notifications.md)
Native browser notifications for peer online/offline, tunnel silent, server down/up. Permission gated behind explicit user action; rule toggles + snooze in Settings.

### P3 — Nice-to-haves & ecosystem

#### 13. Endpoint geolocation · **S** · [spec](specs/13-endpoint-geolocation.md)
Flag + country (+ city) next to each peer's endpoint IP. Default third-party lookup with 7-day localStorage cache and a Settings toggle to disable for privacy.

#### 14. Container logs viewer · **M** (panel) + **M** (API) · [spec](specs/14-container-logs.md)
Read-only `/s/:serverId/logs` view streaming structured container logs. Server-side field scrubbing, REST tail + WS stream, virtualized list, level + source filters. Depends on new API endpoints.

#### 6. Telegram bot integration · **XL** (new component + API support) · [spec](specs/06-telegram-bot.md)
Standalone bot in a new `bot/` directory. Phase A (read-only notifications + commands) shippable today; Phase B (write actions: `/add`, `/remove`, `/enable`, `/disable`, `/restart`) waits on API write endpoints.

## Cross-cutting notes

- Items 1, 6, and 14 need API-side work in [`docker-amneziawg`](https://github.com/AYastrebov/docker-amneziawg). Auth (1) and logs (14) are panel-side-first with the API additions as follow-ups; Telegram Phase B (6) blocks on write endpoints landing first.
- Items 2 and 3 are independent of every other item and can land first as quick wins.
- Items 7–9 + 11 are the highest-leverage small wins after Docker + auth ship — each is days, not weeks, and together they close most of the gap with 3x-ui / wg-easy on read-only ergonomics.
- Item 8 (i18n) should land before any large new view (5, 14) so contributors don't keep extracting strings retroactively.
- Item 10 depends on promoting tunnel + system stats to Pinia stores (which spec 11 also assumes) — the two share infrastructure.
- No automated tests exist yet; a minimal Vitest setup should land before #5 makes the composables harder to reason about.

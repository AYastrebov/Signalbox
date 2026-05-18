# Roadmap

Status of the AmneziaWG Web Panel and what's planned next. Difficulty is rough effort signal, not estimated hours.

Legend: **S** small · **M** medium · **L** large · **XL** spans the panel + API repos or introduces a new component.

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

Ordered by priority. Each item lists the dependencies that need to land before it can be tackled. The corresponding spec under [`specs/`](specs/) has the full design + implementation plan.

### P0 — Production blockers

#### 1. Authorization in the UI · **M** (panel) + **M** (API) · [spec](specs/01-auth.md)
Replace build-time `VITE_API_TOKEN` with a real login flow. Today the token is baked into the bundle, which means there's no way to ship the panel as a single public artifact.

Depends on the API growing a login endpoint that issues a session-scoped token (the bearer token in `/config/server/api_token` is a long-lived shared secret, not a user credential). Without that, the panel can only stay a dev tool.

API-side changes required: session/login endpoints, token revocation, optional rate limiting. Coordinate with the `docker-amneziawg` repo.

#### 2. Docker image build in GitHub Actions · **S** · [spec](specs/02-docker-images.md)
The panel repo has no `.github/` directory yet. Mirror the workflow that already exists in the API repo (`docker-amneziawg/.github/workflows/docker-build.yml`) — multi-arch build, push to `ghcr.io/ayastrebov/docker-amneziawg-web-panel`.

#### 3. GitHub Releases automation · **S** · [spec](specs/03-github-releases.md)
Tag-driven release workflow that builds the production bundle, attaches the static `dist/` archive, and links the matching Docker image tag. Should run alongside the Docker workflow on the same tag.

### P1 — Operator features

#### 4. Settings section · **M** · [spec](specs/04-settings.md)
A `/settings` route covering at minimum:
- API connection (URL, token) editable at runtime, persisted in the browser
- Theme override (currently only the sidebar toggle)
- Future home for per-user preferences once auth lands

Lower bar than auth — can be shipped before #1 as a runtime token entry that replaces the env var, which is itself a usability win.

#### 5. Multiple-server support · **L** · [spec](specs/05-multi-server.md)
Currently the panel assumes one API base URL. Multi-server means:
- A server registry (list of `{name, url, token}`) stored locally
- Server switcher in the sidebar
- All composables and the WebSocket client scoped to the active server
- Dashboard "fleet" overview that aggregates across registered servers (optional follow-up)

Touches every composable and view that fetches data. Best done after #4 so the registry lives in the same settings store.

### P2 — Ecosystem

#### 6. Telegram bot integration · **XL** (new component + API support) · [spec](specs/06-telegram-bot.md)
Standalone bot (likely a separate repo or a `bot/` directory in this one) that talks to the same docker-amneziawg API. Scope similar to 3x-ui's bot:
- Notifications: peer online/offline, handshake gaps, traffic thresholds
- Quick actions: list peers, fetch a peer config / QR, restart a tunnel

Not blocked by the panel itself but shares the API surface. Will surface gaps in the API (no write endpoints today — peer add/remove, tunnel restart all need to be added on the API side first). Also benefits from auth (#1) so the bot can use a scoped token rather than the root one.

## Cross-cutting notes

- Items #1 and #6 both need API-side work in [`docker-amneziawg`](https://github.com/AYastrebov/docker-amneziawg). The API is read-only today (`API_READONLY=true` is the only mode) — any write action from the panel or bot requires that to change first.
- #2 and #3 are independent of every other item and can land first as quick wins.
- No automated tests exist yet; a minimal Vitest setup should land before #5 makes the composables harder to reason about.

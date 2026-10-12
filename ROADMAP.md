# Roadmap

Status of **shoes-panel**, a web control panel for the [shoes](https://github.com/AYastrebov/shoes) multi-protocol proxy, and what's planned next. Difficulty is a rough effort signal, not an estimate of hours.

Legend: **S** small · **M** medium · **L** large · **XL** spans the panel and shoes repos or introduces a new component.

## How the panel talks to shoes

| Phase | Backend | shoes changes |
|---|---|---|
| 1 · Observe | shoes' built-in Clash-compatible controller (`clash_api:` block, `clash-api` feature) | none |
| 2 · Configure | **shoes-admin** sidecar: owns `panel.shoes.yaml`, validates with shoes' own code, keeps revisions | new binary in the shoes repo, never built for mobile |
| 3 · Users & sharing | shoes-admin + engine changes (multi-user listeners, per-user stats, per-listener reload) | feature-gated; mobile artifacts unaffected (enforced by `scripts/check-mobile-features.sh`) |

The shoes-side designs live in the shoes repo:

- `docs/specs/2026-10-12-shoes-admin.md`
- `docs/specs/2026-10-12-multi-user-and-per-user-stats.md`

## Already implemented

- Vue 3 + TypeScript SPA: Vite, Vue Router, Pinia, dark and light themes, mock-first development.
- Optional passphrase-encrypted credential vault, idle auto-lock, onboarding: [01](specs/01-auth.md).
- Docker image (multi-arch, cosign-signed) and runtime config through `/config.json`: [02](specs/02-docker-images.md).
- Signed-tag GitHub Releases with dist archives and checksums: [03](specs/03-github-releases.md).
- Settings: servers, auth, appearance, about: [04](specs/04-settings.md).
- **Pivot to shoes:** controller client (`useApi`, per-stream refcounted `useStream`), simulated controller in mock mode, live dashboard (traffic chart, instance, active listeners), new brand: [15](specs/15-shoes-pivot.md).

## Phase 1 — Observe (P1, no shoes changes)

#### 16. Controller client hardening · **S** · [spec](specs/16-clash-api-client.md)
A "Test connection" check with messages you can act on (CORS, mixed content, wrong secret), a stream health badge, stopping on auth failure instead of retrying forever, and tests for `useStream`.

#### 18. Connections · **M** · [spec](specs/18-connections.md)
A live table of every connection: listener, rule → group → exit breadcrumbs, per-connection rates, URL-persisted filters, a details drawer, close one or close all, and virtualization up to shoes' 4096 cap.

#### 17. Live dashboard: route flow · **M** · [spec](specs/17-live-dashboard.md)
An inbound → group → exit flow diagram sized by live bytes/s, idle listeners from `/metrics`, top destinations, and traffic chart stats. Clicking any node opens the filtered Connections view.

#### 19. Outbounds and rules · **S** · [spec](specs/19-outbounds-and-rules.md)
Exit and group cards with live and lifetime traffic, and an ordered rules table with live hit counts.

#### 20. Logs · **S** · [spec](specs/20-logs.md)
A live tail of `/logs` with level and category filters, follow-tail, pause, and links into Connections.

#### 5. Multiple servers · **L** · [spec](specs/05-multi-server.md)
A sidebar server switcher, ⌘K, and a fleet view with health per server. The registry already exists, and streams already retarget on switch. Needs translating from AWG terms before implementation.

#### 8. Internationalization · **M** · [spec](specs/08-i18n.md)
English and Russian. Should land before the Phase 2 views add many strings.

## Phase 2 — Configure (P2, needs shoes-admin)

#### 21. Config editor · **L** · [spec](specs/21-config-editor.md)
Edit `panel.shoes.yaml` in CodeMirror (lazy-loaded), validate with shoes' validator across all config files, apply with a diff and optimistic concurrency, see the reload outcome, roll back from history.

## Phase 3 — Users & sharing (P2, needs shoes engine + shoes-admin)

#### 22. Inbounds, users and sharing · **XL** · [spec](specs/22-inbounds-and-users.md)
An inbound wizard (VLESS-Reality, Hysteria2, TUIC, Trojan, SS-2022, AnyTLS presets), user add/remove/rotate, QR codes, share links, subscription URLs, and per-user traffic.

## Phase 4 — Fleet & polish (P3, to be specced)

Ideas carried over from the AWG era (see [specs/archive/](specs/archive/)), to be re-specced against shoes:

- **Traffic history:** persisted charts beyond the in-memory window. Either a Prometheus scrape of `/metrics` or a small store in shoes-admin.
- **Health badge and browser notifications:** server unreachable, reload failed, untracked connections.
- **Telegram bot:** read-only alerts first, then user management through shoes-admin.
- **Geolocation** of connection sources and destinations.
- **Quotas and expiry** per user. This needs engine enforcement in shoes.

## Cross-cutting notes

- Phase 1 works with any shoes ≥ 0.5 built with `--features clash-api`. Write features appear only when a server entry has a shoes-admin endpoint, and they're feature-detected through shoes-admin's `/api/v1/status`.
- Do 16 before the other Phase 1 views. Its stream tests protect everything built on `useStream`.
- 17 and 18 share rate derivation (`utils/rates.ts`). Build 18 first.
- Mobile shoes clients (iOS/Android FFI) must never pay for panel features. Every shoes-side item is behind a Cargo feature excluded from mobile builds.

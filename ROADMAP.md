# Roadmap

Status of **shoes-panel**, a web control panel for the [shoes](https://github.com/cfal/shoes) multi-protocol proxy ([docs](https://shoes-rs.github.io/)), and what's planned next. The panel targets **upstream** shoes; see [23](specs/23-upstream-shoes.md). Difficulty is a rough effort signal, not an estimate of hours.

Legend: **S** small · **M** medium · **L** large · **XL** spans the panel and shoes repos or introduces a new component.

## How the panel talks to shoes

| Phase | Backend | shoes changes |
|---|---|---|
| 1 · Observe & steer | upstream shoes' built-in Clash-compatible controller (`clash_api_address` entry): reads, selector switching, latency tests | none |
| 2 · Configure | **shoes-admin** standalone sidecar: owns `panel.shoes.yaml`, validates with `shoes check`, keeps revisions; shoes' file watcher (or SIGHUP) reloads | none |
| 3 · Users & sharing | shoes-admin; one named inbound per user to start | none to start; multi-user inbounds and per-user stats would be upstream PRs to cfal/shoes |

The fork-side designs (`docs/specs/2026-10-12-*.md` on an unpushed AYastrebov/shoes branch) are superseded by [23](specs/23-upstream-shoes.md): no shoes changes are needed until Phase 3 multi-user.

## Already implemented

- Vue 3 + TypeScript SPA: Vite, Vue Router, Pinia, dark and light themes, mock-first development.
- Optional passphrase-encrypted credential vault, idle auto-lock, onboarding: [01](specs/01-auth.md).
- Docker image (multi-arch, cosign-signed) and runtime config through `/config.json`: [02](specs/02-docker-images.md).
- Signed-tag GitHub Releases with dist archives and checksums: [03](specs/03-github-releases.md).
- Settings: servers, auth, appearance, about: [04](specs/04-settings.md).
- **Pivot to shoes:** controller client (`useApi`, per-stream refcounted `useStream`), simulated controller in mock mode, live dashboard (traffic chart, instance, active listeners), new brand: [15](specs/15-shoes-pivot.md).
- **Upstream shoes:** types, client, mock and dashboard retargeted from the fork to cfal/shoes' built-in controller; idle listeners, config generation, selector and delay-test client methods: [23](specs/23-upstream-shoes.md).

## Phase 1 — Observe & steer (P1, no shoes changes)

#### 16. Controller client hardening · **S** · [spec](specs/16-clash-api-client.md)
A "Test connection" check with messages you can act on (CORS, mixed content, wrong secret), a stream health badge, stopping on auth failure instead of retrying forever, and tests for `useStream`.

#### 18. Connections · **M** · [spec](specs/18-connections.md)
A live table of every connection: listener, rule → group → exit breadcrumbs, per-connection rates, URL-persisted filters, a details drawer, close one or close all, setup-note timelines, and virtualization for large tables.

#### 17. Live dashboard: route flow · **M** · [spec](specs/17-live-dashboard.md)
An inbound → group → exit flow diagram sized by live bytes/s, idle listeners from `/rules`, top destinations, and traffic chart stats. Clicking any node opens the filtered Connections view.

#### 19. Proxies and rules · **M** · [spec](specs/19-proxies-and-rules.md)
Group cards with selector switching, URL-test health and latency tests; exits with live traffic; rules per listener with live hit counts.

#### 20. Logs · **S** · [spec](specs/20-logs.md)
A live tail of structured `/logs` with level filter, search, follow-tail, pause, and links into Connections.

#### 5. Multiple servers · **L** · [spec](specs/05-multi-server.md)
A sidebar server switcher, ⌘K, and a fleet view with health per server. The registry already exists, and streams already retarget on switch. Needs translating from AWG terms before implementation.

#### 8. Internationalization · **M** · [spec](specs/08-i18n.md)
English and Russian. Should land before the Phase 2 views add many strings.

## Phase 2 — Manage (P1, needs shoes-admin)

#### 24. Deep integration · **XL** · [spec](specs/24-deep-integration.md)
The umbrella design for managing shoes from the panel: a Rust `shoes-admin` sidecar that supervises shoes, owns the panel's config and users, and later manages remote agents. It supersedes the backend parts of 21 and 22; their panel UI designs still apply.

#### 25. Sidecar foundation · **XL** · [spec](specs/25-sidecar-foundation.md) · [#33](https://github.com/AYastrebov/shoes-panel/issues/33)
Milestone 1 of 24: `shoes-admin` hub that supervises stock shoes, holds one admin account in SQLite, serves the panel under a random HTTPS path, and proxies the controller. Installs with Docker Compose or `install.sh`; the panel gains a hub mode with cookie sign-in.

## Phase 2 — Configure (P2, needs shoes-admin)

Note: [24](specs/24-deep-integration.md) supersedes the backend parts of 21 and 22.

#### 21. Config editor · **L** · [spec](specs/21-config-editor.md)
Edit `panel.shoes.yaml` in CodeMirror (lazy-loaded), validate with shoes' validator across all config files, apply with a diff and optimistic concurrency, see the reload outcome, roll back from history.

## Phase 3 — Users & sharing (P2, needs shoes-admin)

#### 22. Inbounds, users and sharing · **XL** · [spec](specs/22-inbounds-and-users.md)
An inbound wizard (VLESS-Reality, Hysteria2, TUIC, Trojan, SS-2022, AnyTLS presets), user add/remove/rotate, QR codes, share links, subscription URLs, and per-user traffic.

## Phase 4 — Fleet & polish (P3, to be specced)

Ideas carried over from the AWG era (see [specs/archive/](specs/archive/)), to be re-specced against shoes:

- **Traffic history:** persisted charts beyond the in-memory window. Either a small store in shoes-admin sampling `/traffic` and `/connections`, or an exporter that turns them into Prometheus metrics.
- **Health badge and browser notifications:** server unreachable, reload failed, URL-test group dead.
- **Telegram bot:** read-only alerts first, then user management through shoes-admin.
- **Geolocation** of connection sources and destinations.
- **Quotas and expiry** per user. This needs engine enforcement in shoes.

## Cross-cutting notes

- Phase 1 works with stock upstream shoes (tested with 0.3.6); the config needs a `clash_api_address` entry with a secret and the panel origin in `cors_origins`. Write features appear only when a server entry has a shoes-admin endpoint, and they're feature-detected through shoes-admin's `/api/v1/status`.
- Do 16 before the other Phase 1 views. Its stream tests protect everything built on `useStream`.
- 17 and 18 share rate derivation (`utils/rates.ts`). Build 18 first.
- Mobile shoes clients (iOS/Android FFI) are unaffected: upstream rejects controller entries in FFI builds, and the sidecar is a separate process.

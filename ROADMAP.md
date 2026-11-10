# Roadmap

Status of **shoes-panel**, a web control panel for the [shoes](https://github.com/cfal/shoes) multi-protocol proxy ([docs](https://shoes-rs.github.io/)), and what's planned next. The panel targets **upstream** shoes; see [23](specs/23-upstream-shoes.md). Difficulty is a rough effort signal, not an estimate of hours.

Legend: **S** small · **M** medium · **L** large · **XL** spans the panel and shoes repos or introduces a new component.

## How the panel talks to shoes

| Phase | Backend | shoes changes |
|---|---|---|
| 1 · Observe & steer | upstream shoes' built-in Clash-compatible controller (`clash_api_address` entry): reads, selector switching, latency tests | none |
| 2 · Manage & configure | **shoes-admin** sidecar ([24](specs/24-deep-integration.md)): runs shoes as a supervised child (`--no-reload`), serves the panel with sign-in, proxies the controller; owns `panel.shoes.yaml`, validates with `shoes check`, keeps revisions and applies with SIGHUP | none |
| 3 · Users, sharing & fleet | shoes-admin; users, limits, share links, then one hub managing agents on other hosts | none planned; upstream PRs only if a goal can't be met otherwise ([24](specs/24-deep-integration.md) §10) |

## Already implemented

- Vue 3 + TypeScript SPA: Vite, Vue Router, Pinia, dark and light themes, mock-first development.
- Optional passphrase-encrypted credential vault, idle auto-lock, onboarding: [01](specs/01-auth.md).
- Docker image (multi-arch, cosign-signed) and runtime config through `/config.json`: [02](specs/02-docker-images.md).
- Signed-tag GitHub Releases with dist archives and checksums: [03](specs/03-github-releases.md).
- Settings: servers, auth, appearance, about: [04](specs/04-settings.md).
- **Pivot to shoes:** controller client (`useApi`, per-stream refcounted `useStream`), simulated controller in mock mode, live dashboard (traffic chart, instance, active listeners), new brand: [15](specs/15-shoes-pivot.md).
- **Upstream shoes:** types, client, mock and dashboard retargeted from the fork to cfal/shoes' built-in controller; idle listeners, config generation, selector and delay-test client methods: [23](specs/23-upstream-shoes.md).
- **shoes-admin sidecar (v0.1.0):** a Rust hub that supervises stock shoes, holds one admin account in SQLite, serves the panel under a random HTTPS path with cookie sign-in, and proxies the controller. Installs with Docker Compose or `install.sh` (systemd), x86_64 and aarch64: [25](specs/25-sidecar-foundation.md), milestone 1 of [24](specs/24-deep-integration.md). Its deferred review items ([#36](https://github.com/AYastrebov/shoes-panel/issues/36)) are done.
- **Controller client hardening:** "Test connection" with actionable diagnostics (wrong secret, CORS, mixed content, timeouts), a stream-health badge, auth failures that stop the reconnect loop, and `useStream` tests: [16](specs/16-clash-api-client.md).
- **Connections:** a live, virtualized table of every connection with route breadcrumbs, per-connection rates, URL-backed filters and sort, pause, a details drawer with setup notes, close one or close all; cards on phones: [18](specs/18-connections.md).
- **Live dashboard: route flow:** a listener → group → exit diagram sized by bytes/s or connections, with idle listeners, deep links into Connections and a ranked-list fallback on phones; top destinations; traffic peak/average and a keyboard-accessible crosshair: [17](specs/17-live-dashboard.md). Not possible with upstream shoes today: a REJECT node with data (blocked flows aren't tracked) and instance uptime (no start time exposed).
- **Proxies and rules:** group cards with selector switching, URL-test health and latency tests (at most 8 at once); exits with live traffic; rules per listener with live hits: [19](specs/19-proxies-and-rules.md).
- **English and Russian:** vue-i18n with typed keys, locale detection and a switcher, localised numbers and units, Onest for Cyrillic, and lint plus tests in CI that fail on untranslated text or missing keys: [08](specs/08-i18n.md).
- **Logs:** a live tail of `/logs` with a level filter, search, follow-tail, pause, wrap and clear; addresses link into Connections, and a quiet stream or a level shoes doesn't log explains `RUST_LOG`: [20](specs/20-logs.md).
- **Apply pipeline and YAML editor (M2):** shoes-admin renders `panel.shoes.yaml`, checks it with `shoes check`, swaps it, reloads shoes with SIGHUP and confirms from shoes' output, rolling back on failure; batching, revisions with restore and drift handling. The Config view is a CodeMirror YAML editor with completion from the pinned shoes' schema (v0.3.7 since M3.1), a review diff with the reload impact, problems with line jumps and History: [26](specs/26-apply-pipeline.md), [#57](https://github.com/AYastrebov/shoes-panel/issues/57).
- **Protocol forms (M3):** forms for every protocol shoes 0.3.6 supported (M3.1 moves them to 0.3.7 and stage B adds its new ones), built from its JSON Schema with an overlay registry, and Adopt and Edit as YAML for hand-written entries. Pages: Listeners (server sides with presets, TUN), Exits (client groups, inline clients, chains), Routing (rule groups, rule-set files with Reload shoes, DNS groups with fake IP and presets), Certificates (files and ACME sources, PEMs, the certificate picker) and Global (limits, the selection cache). Every save is reviewed with a diff that hides secrets and its reload impact, then applied through the M2 pipeline; English and Russian, phone-first. Merged in five stages and tagged in 0.3.3. A real client has connected through the VLESS + Reality preset on the test VPS; the other stage 1 presets are still untried with real clients. Follow-ups are recorded in the spec: [27](specs/27-protocol-forms.md), [#70](https://github.com/AYastrebov/shoes-panel/issues/70).

## Phase 1 — Observe & steer (P1, no shoes changes)

#### 5. Multiple servers · **L** · [spec](specs/05-multi-server.md)
A sidebar server switcher, ⌘K, and a fleet view with health per server. The registry already exists, and streams already retarget on switch. Needs translating from AWG terms before implementation.

## Phase 2 and 3 — Manage with shoes-admin (P1)

[24](specs/24-deep-integration.md) is the umbrella design: the `shoes-admin` sidecar supervises shoes, owns the panel's config and users, and later manages remote agents. Each milestone below gets its own numbered spec, issue and PR. Milestones 1 and 2 shipped as [25](specs/25-sidecar-foundation.md) and [26](specs/26-apply-pipeline.md), and milestone 3 ([27](specs/27-protocol-forms.md)) is merged; 21 and 22 are superseded for the backend, and their UI designs feed milestones 2–5.

#### M3.1. shoes 0.3.7 · **L** · [spec](specs/28-shoes-0.3.7.md) (merged; stage A shipped in 0.3.4, stage B ships in the next release)
The panel targets shoes 0.3.7 (research: [shoes-0.3.7](specs/research/shoes-0.3.7.md)). Stage A must land before any release that pins 0.3.7, and ships as the patch release 0.3.4. It covers the pins, the schema and fixtures, and the hub kinds (`rule_source_group`, `global_settings`). The forms write 0.3.7's shapes: no Fallback, wrapped `client_chains`, DNS chains as chains. Stage A is merged ([#88](https://github.com/AYastrebov/shoes-panel/issues/88)); the e2e passes against the pinned 0.3.7 binary. Stage B adds forms for 0.3.7's new options, all merged and in the next release: traffic conditions, DNS hosts, NTP and the rule cache folder, the default DNS, Hysteria2 and TUIC exits, WebSocket early data, AnyTLS session reuse, remote rule sources (with the pipeline's stub check and download wait), chains and sniffed protocols on the dashboard, and conditions inside conditions (`all`, `any`, `not`). What the spec defers stays deferred: managed TUN forms, `sudoku_mask`, multi-hop group members.

#### M4. Users · **XL** · spec to write
A spike first, then user templates and placements, limits and their enforcement, and traffic history.

#### M5.0. Share link and QR for a listener · **M** · [spec](specs/29-share-links.md) (built; a real client connected from the panel's QR for VLESS + Reality, other presets untried)
The first slice of M5, ahead of users: a listener's row offers Share, and the hub's one link builder (with golden tests) gives a standard URI per credential, shown as a QR code and a copyable link. The operator supplies the server address. Proposed after the first real client connected through the test VPS with a hand-made link.

#### M5. Sharing · **L** · spec to write
Share links in all four formats with golden tests, QR codes, subscriptions and a landing page (UI from [22](specs/22-inbounds-and-users.md)).

#### M6. Fleet · **XL** · spec to write
Agent enrollment, hub and agent sync, listener groups across hosts, usage pulled from agents.

#### M7. Panel API and MCP · **L** · [spec](specs/30-panel-api.md) (proposed)
A public API and an MCP server in shoes-admin, so scripts and AI agents can manage the hub without the browser, modelled on awg-manager's (`~/VibeProjects/awg-manager`: `openapi.md`, `internal/mcp/`).
- **API tokens:** named, created in Settings and shown once. Only a hash is stored. Each token can be read-only, records when it was last used, and can be revoked. Tokens are separate from the session cookie, and the cookie never authenticates a token client.
- **The HTTP API:** the hub's existing `/api/v1` routes, documented by an OpenAPI file that the hub serves. The panel's types are generated from it, and CI fails when they drift. Writes keep the pipeline's rules: `entries/check` before apply, `If-Match` revisions, and audit entries that name the token.
- **The MCP server:** off by default. It uses Streamable HTTP at `/<panel_path>/mcp` (with `/mcp/` too, so the SPA fallback never answers) and token auth. Its tools are grouped by page: status and logs; listeners, exits, routing, certificates and global settings (list, check, add, change, enable, delete); reload; revisions. Each tool is annotated read-only, safe write or destructive. Read-only tokens are enforced on the server. The tools call the same service layer as the routes, not the HTTP API.
- **Secrets:** the API and MCP never return the controller secret. Passwords, keys and PEM text are left out unless a token is allowed to read them, using the rule in `forms/secrets.ts`, ported to the hub. Error text that comes from providers or files is treated as data.
- **awg-manager's lessons to carry over:**
  - a list that was cut short says so (`total`, `truncated`);
  - a staged change says so in words;
  - MCP has its own failure throttle, apart from the login throttle, because a reverse proxy makes every client look the same;
  - a fake used in tests copies the real behaviour and cites it;
  - a token's scope is versioned when it's stored, so a downgrade can't widen it.
- **Depends on:** spec 26 (the pipeline) and spec 27 (the entry kinds). M4 (Users) later adds per-user tokens and scopes. Until then, every token belongs to the single admin.

## Phase 4 — Polish (P3, to be specced)

Ideas carried over from the AWG era (see [specs/archive/](specs/archive/)), to be re-specced against shoes:

- **Metrics export:** Prometheus metrics from shoes-admin (traffic history itself is part of M4).
- **Health badge and browser notifications:** server unreachable, reload failed, URL-test group dead.
- **Telegram bot:** read-only alerts first, then user management through shoes-admin.
- **Geolocation** of connection sources and destinations.

## Cross-cutting notes

- Phase 1 works with stock upstream shoes (tested with 0.3.7); the config needs a `clash_api_address` entry with a secret and the panel origin in `cors_origins`. Served by shoes-admin (hub mode), the same views read through the hub's controller proxy, with no CORS setup. Write features (the Config view since M2) are feature-detected through `/api/v1/status`.
- Views share the stream and rate plumbing from 16–18: `useStream` (tested), `utils/rates.ts`, `useConnectionRates`, `useLatestGeneration`, `RouteBreadcrumbs` and deep links into Connections (`?inbound=&group=&exit=&q=`).
- Mobile shoes clients (iOS/Android FFI) are unaffected: upstream rejects controller entries in FFI builds, and the sidecar is a separate process.

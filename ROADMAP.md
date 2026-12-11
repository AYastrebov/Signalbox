# Roadmap

Status of **shoes-panel**, a web control panel for the [shoes](https://github.com/cfal/shoes) multi-protocol proxy ([docs](https://shoes-rs.github.io/)), and what's planned next. The hub runs [panel-0.3.8-4](https://github.com/AYastrebov/shoes/releases/tag/panel-0.3.8-4) from the owner's fork: upstream shoes plus AmneziaWG, Phobos, WireGuard listeners that survive reloads, traffic totals per scope and WireGuard peer, and ending the connections of a listener or of one scope in it. The panel alone (direct mode) works with upstream shoes; see [23](specs/23-upstream-shoes.md). Difficulty is a rough effort signal, not an estimate of hours.

Legend: **S** small · **M** medium · **L** large · **XL** spans the panel and shoes repos or introduces a new component.

## How the panel talks to shoes

| Phase | Backend | shoes changes |
|---|---|---|
| 1 · Observe & steer | upstream shoes' built-in Clash-compatible controller (`clash_api_address` entry): reads, selector switching, latency tests | none |
| 2 · Manage & configure | **shoes-admin** sidecar ([24](specs/24-deep-integration.md)): runs shoes as a supervised child (`--no-reload`), serves the panel with sign-in, proxies the controller; owns `panel.shoes.yaml`, validates with `shoes check`, keeps revisions and applies with SIGHUP | none |
| 3 · Users, sharing & fleet | shoes-admin; AmneziaWG servers, users, limits, sharing, then one hub managing agents on other hosts | the pinned fork: see [Changes to shoes](#changes-to-shoes) |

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
- **Logs:** a live tail of `/logs` with a level filter, search, follow-tail, pause, wrap and clear; addresses link into Connections, and a client hanging up (which shoes logs as an error) is tagged and can be hidden, and a quiet stream or a level shoes doesn't log explains `RUST_LOG`: [20](specs/20-logs.md).
- **Apply pipeline and YAML editor (M2):** shoes-admin renders `panel.shoes.yaml`, checks it with `shoes check`, swaps it, reloads shoes with SIGHUP and confirms from shoes' output, rolling back on failure; batching, revisions with restore and drift handling. The Config view is a CodeMirror YAML editor with completion from the pinned shoes' schema (v0.3.7 since M3.1), a review diff with the reload impact, problems with line jumps and History: [26](specs/26-apply-pipeline.md), [#57](https://github.com/AYastrebov/shoes-panel/issues/57).
- **Protocol forms (M3):** forms for every protocol shoes 0.3.6 supported (M3.1 moves them to 0.3.7 and stage B adds its new ones), built from its JSON Schema with an overlay registry, and Adopt and Edit as YAML for hand-written entries. Pages: Listeners (server sides with presets, TUN), Exits (client groups, inline clients, chains), Routing (rule groups, rule-set files with Reload shoes, DNS groups with fake IP and presets), Certificates (files and ACME sources, PEMs, the certificate picker) and Global (limits, the selection cache). Every save is reviewed with a diff that hides secrets and its reload impact, then applied through the M2 pipeline; English and Russian, phone-first. Merged in five stages and tagged in 0.3.3. A real client has connected through the VLESS + Reality preset on the test VPS; the other stage 1 presets are still untried with real clients. Follow-ups are recorded in the spec: [27](specs/27-protocol-forms.md), [#70](https://github.com/AYastrebov/shoes-panel/issues/70).
- **shoes 0.3.7 (M3.1):** the pins, schema, fixtures and hub kinds (`rule_source_group`, `global_settings`) in 0.3.4, then forms for 0.3.7's new options: traffic conditions and conditions inside conditions (`all`, `any`, `not`), static DNS hosts, NTP and the rule cache folder, a default DNS, Hysteria2 and TUIC exits, WebSocket early data, AnyTLS session reuse, remote rule sources (the pipeline's stub check, download wait and settle), and chains and sniffed protocols on the dashboard. Deferred: managed TUN forms, `sudoku_mask`, multi-hop group members: [28](specs/28-shoes-0.3.7.md), [#88](https://github.com/AYastrebov/shoes-panel/issues/88).
- **Share link and QR for a listener (M5.0):** a listener's row (a YAML editor listener too) offers Share: the hub's one link builder, pinned by golden tests, gives a standard URI per credential, shown as a QR code and a masked, copyable link, for the address the operator gives. A real client connected from the panel's QR through VLESS + Reality on the test VPS; a QUIC and a TLS preset are still untried with real clients: [29](specs/29-share-links.md), [#114](https://github.com/AYastrebov/shoes-panel/issues/114).
- **Panel API and MCP (M7):** API tokens made in Settings (shown once, read or admin, hashed, revocable; read tokens see entries, config and revisions with secrets masked by the panel's own rule), the hub's API described by a generated OpenAPI 3.1 document (`api/v1/openapi.json`) that the panel's types are generated from, and an MCP server (`/<panel_path>/mcp`, off by default, token only, never hands out credentials, writes through the same checks, revisions and audit as the panel): [30](specs/30-panel-api.md), [#120](https://github.com/AYastrebov/shoes-panel/issues/120). Agents send code to two tools instead of calling one per operation (built, not released): [34](specs/34-mcp-code-mode.md), [#179](https://github.com/AYastrebov/shoes-panel/issues/179).

## Next — Manage with shoes-admin (P1)

[24](specs/24-deep-integration.md) is the umbrella design: the `shoes-admin` sidecar supervises shoes, owns the panel's config and users, and later manages remote agents. Each milestone gets its own numbered spec, issue and PR. Milestones 1, 2, 3, 5.0 and 7 are above. What's left, in order:

#### M8. AmneziaWG servers · **XL** · [spec](specs/32-amneziawg.md) (built; a phone app is left to try)
Run an AmneziaWG server from the panel: a preset with generated obfuscation, clients added by name, and a QR code or `.conf` the AmneziaWG app imports. One listener on one UDP port serves every client. Clients change without interrupting each other, and each one's traffic is counted, which M4 builds on. An existing server moves over from its `.conf` file, and its clients keep their configs.

#### M4. Users · **XL** · [spec](specs/31-users.md) (built)
Users are built: the Users page, expiry, narrowed access, turning AmneziaWG clients into users, a copy of a listener per user for the other protocols, a path per user on one shared WebSocket listener, how much each person uses, quotas, and changing several people at once. It ships in the next release.

A person gets their own access, with an expiry, usage and a quota: as a client of a shared AmneziaWG listener, by a path of their own on a shared WebSocket listener, or on a listener of their own for the other protocols. The spike is in [research](specs/research/users-on-stock-shoes.md), and the shoes the hub runs counts traffic exactly (`shoesScopeTotals`).

#### Docker Compose · **M** · [spec](specs/33-docker-compose.md) (stage 1 built)
A Compose install that holds up in production: least privilege, no silent limits, a health status, and upgrades and backups that are written down. Caddy, for a real certificate, is optional. Its own track, beside the milestones.

#### M5. Sharing · **L** · spec to write
One link per user that keeps itself up to date: subscriptions and a landing page (UI from [22](specs/22-inbounds-and-users.md)), and the formats M5.0's link builder doesn't cover. For AmneziaWG the landing page hands out the config file and its QR code.

#### M6. Fleet · **XL** · spec to write
Agent enrollment, hub and agent sync, listener groups across hosts, usage pulled from agents. It takes over [05](specs/05-multi-server.md)'s server switcher, ⌘K and fleet view.

### Changes to shoes

The hub's shoes is the `panel` branch of the owner's fork, so a feature may need a change there. The rules:

- **Small and upstreamable.** Each change is its own branch, proposed to cfal/shoes when it's useful there, and dropped from the fork once merged. The case for it is written in a spec first (24 §10).
- **Direct mode keeps working with upstream shoes.** What needs the fork is hub-only or detected.
- **Released by tag.** A `panel-<upstream version>-<n>` release, then the pin in `deploy/shoes-pins.env` with its schema and fixtures.

| Change | For | State |
|---|---|---|
| AmneziaWG and Phobos | M8 | in panel-0.3.8-1; cfal/shoes#275 |
| Traffic totals per listener and scope | M4 | in panel-0.3.8-1; cfal/shoes#294 |
| A reload that keeps WireGuard listeners running and changes their peers in place | M8, M4 | in panel-0.3.8-2; not proposed yet |
| Traffic and last handshake per WireGuard peer (`shoesPeerTotals`) | M8, M4 | in panel-0.3.8-2; not proposed yet |
| Ending every tunnel of one listener from the controller (`DELETE /inbounds/NAME/connections`, [31](specs/31-users.md#stage-1b)) | M4 | in panel-0.3.8-3; not proposed yet |
| The same for one scope of it (`DELETE /inbounds/NAME/scopes/SCOPE/connections`, [31](specs/31-users.md#stage-4)) | M4 | in panel-0.3.8-4; not proposed yet |

## Phase 4 — Polish (P3, to be specced)

Ideas carried over from the AWG era (see [specs/archive/](specs/archive/)), to be re-specced against shoes:

- **Metrics export:** Prometheus metrics from shoes-admin (traffic history itself is part of M4).
- **Health badge and browser notifications:** server unreachable, reload failed, URL-test group dead.
- **Telegram bot:** read-only alerts first, then user management through shoes-admin.
- **Geolocation** of connection sources and destinations.

## Cross-cutting notes

- Phase 1 works with stock upstream shoes (tested with 0.3.8); the config needs a `clash_api_address` entry with a secret and the panel origin in `cors_origins`. Served by shoes-admin (hub mode), the same views read through the hub's controller proxy, with no CORS setup. Write features (the Config view since M2) are feature-detected through `/api/v1/status`.
- Views share the stream and rate plumbing from 16–18: `useStream` (tested), `utils/rates.ts`, `useConnectionRates`, `useLatestGeneration`, `RouteBreadcrumbs` and deep links into Connections (`?inbound=&group=&exit=&q=`).
- Mobile shoes clients (iOS/Android FFI) are unaffected: upstream rejects controller entries in FFI builds, and the sidecar is a separate process.

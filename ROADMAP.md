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
- **shoes-admin sidecar (v0.1.0):** a Rust hub that supervises stock shoes, holds one admin account in SQLite, serves the panel under a random HTTPS path with cookie sign-in, and proxies the controller. Installs with Docker Compose or `install.sh` (systemd), x86_64 and aarch64: [25](specs/25-sidecar-foundation.md), milestone 1 of [24](specs/24-deep-integration.md). Deferred review items: [#36](https://github.com/AYastrebov/shoes-panel/issues/36).
- **Controller client hardening:** "Test connection" with actionable diagnostics (wrong secret, CORS, mixed content, timeouts), a stream-health badge, auth failures that stop the reconnect loop, and `useStream` tests: [16](specs/16-clash-api-client.md).
- **Connections:** a live, virtualized table of every connection with route breadcrumbs, per-connection rates, URL-backed filters and sort, pause, a details drawer with setup notes, close one or close all; cards on phones: [18](specs/18-connections.md).
- **Live dashboard: route flow:** a listener → group → exit diagram sized by bytes/s or connections, with idle listeners, deep links into Connections and a ranked-list fallback on phones; top destinations; traffic peak/average and a keyboard-accessible crosshair: [17](specs/17-live-dashboard.md). Not possible with upstream shoes today: a REJECT node with data (blocked flows aren't tracked) and instance uptime (no start time exposed).
- **Proxies and rules:** group cards with selector switching, URL-test health and latency tests (at most 8 at once); exits with live traffic; rules per listener with live hits: [19](specs/19-proxies-and-rules.md).
- **English and Russian:** vue-i18n with typed keys, locale detection and a switcher, localised numbers and units, Onest for Cyrillic, and lint plus tests in CI that fail on untranslated text or missing keys: [08](specs/08-i18n.md).
- **Logs:** a live tail of `/logs` with a level filter, search, follow-tail, pause, wrap and clear; addresses link into Connections, and a quiet stream or a level shoes doesn't log explains `RUST_LOG`: [20](specs/20-logs.md).
- **Apply pipeline and YAML editor (M2):** shoes-admin renders `panel.shoes.yaml`, checks it with `shoes check`, swaps it, reloads shoes with SIGHUP and confirms from shoes' output, rolling back on failure; batching, revisions with restore and drift handling. The Config view is a CodeMirror YAML editor with completion from the pinned shoes' schema (v0.3.7 since M3.1), a review diff with the reload impact, problems with line jumps and History: [26](specs/26-apply-pipeline.md), [#57](https://github.com/AYastrebov/shoes-panel/issues/57).
- **Protocol forms (M3):** forms for every protocol shoes 0.3.6 supported (M3.1 moves them to 0.3.7 and stage B adds its new ones), built from its JSON Schema with an overlay registry, and Adopt and Edit as YAML for hand-written entries. Pages: Listeners (server sides with presets, TUN), Exits (client groups, inline clients, chains), Routing (rule groups, rule-set files with Reload shoes, DNS groups with fake IP and presets), Certificates (files and ACME sources, PEMs, the certificate picker) and Global (limits, the selection cache). Every save is reviewed with a diff that hides secrets and its reload impact, then applied through the M2 pipeline; English and Russian, phone-first. Merged in five stages; ships in the next release. Still open: real clients on the test VPS for stage 1's presets. Follow-ups are recorded in the spec: [27](specs/27-protocol-forms.md), [#70](https://github.com/AYastrebov/shoes-panel/issues/70).

## Phase 1 — Observe & steer (P1, no shoes changes)

#### 5. Multiple servers · **L** · [spec](specs/05-multi-server.md)
A sidebar server switcher, ⌘K, and a fleet view with health per server. The registry already exists, and streams already retarget on switch. Needs translating from AWG terms before implementation.

## Phase 2 and 3 — Manage with shoes-admin (P1)

[24](specs/24-deep-integration.md) is the umbrella design: the `shoes-admin` sidecar supervises shoes, owns the panel's config and users, and later manages remote agents. Each milestone below gets its own numbered spec, issue and PR. Milestones 1 and 2 shipped as [25](specs/25-sidecar-foundation.md) and [26](specs/26-apply-pipeline.md), and milestone 3 ([27](specs/27-protocol-forms.md)) is merged; 21 and 22 are superseded for the backend, and their UI designs feed milestones 2–5.

#### M3.1. shoes 0.3.7 · **L** · [spec](specs/28-shoes-0.3.7.md) (stage A merged, stage B to do)
The panel targets shoes 0.3.7 (research: [shoes-0.3.7](specs/research/shoes-0.3.7.md)). Stage A must land before any release that pins 0.3.7, and ships as the patch release 0.3.4. It covers the pins, the schema and fixtures, and the hub kinds (`rule_source_group`, `global_settings`). The forms write 0.3.7's shapes: no Fallback, wrapped `client_chains`, DNS chains as chains. Stage A is done and in review ([#88](https://github.com/AYastrebov/shoes-panel/issues/88)); the e2e passes against the pinned 0.3.7 binary. Stage B adds forms for 0.3.7's new options: conditions, DNS hosts, NTP, the default DNS, Hysteria2 and TUIC exits, and remote rule sources.

#### Ops. Backups, diagnostics and hub health · **L** · spec to write
What an operator needs to run the hub without SSH, with patterns from awg-manager. None of it depends on M4.
- **Hub health in the panel:** shoes' state, restarts and last error from `/status` in a banner, and the supervisor's output ring (the last lines shoes printed, crashes included) beside the controller's live Logs.
- **Safe migrations:** `admin.db` is copied with SQLite's backup API before a migration (the last three kept), and a database newer than the binary refuses to start, naming both versions.
- **Backup and restore:** `shoes-admin backup` and `restore`, then Settings → Backup. The archive is encrypted with a passphrase ([24](specs/24-deep-integration.md) §9). It holds the database, `shoes-admin.toml` and shoes' config dir, without shoes' ACME state. A restore is staged, checked with `shoes check` and applied through the pipeline, and it keeps the target's TLS certificate and listen address.
- **Diagnostics:** checks streamed as they run (the shoes binary against the pin, `shoes check` on the live files, the controller, bound ports, disk, clock skew, the expiry of file and PEM certificates), and a report with secrets removed and hosts replaced by stable aliases, ready to attach to an issue.
- **Hub journal:** the audit log made readable, plus hub events (supervisor restarts, reloads shoes did on its own, drift, backups, token use), deduplicated by state change. Every apply links to its revision.

#### M4. Users · **XL** · spec to write
A spike first, then user templates and placements, limits and their enforcement, and traffic history.

#### M5. Sharing · **L** · spec to write
Share links in all four formats with golden tests, plus a cross-format equivalence test (one listener per scenario, every format, one canonical result) whose file of known divergences can only shrink. QR codes, subscriptions and a landing page (UI from [22](specs/22-inbounds-and-users.md)).

#### M6. Fleet · **XL** · spec to write
Agent enrollment, hub and agent sync, listener groups across hosts, usage pulled from agents.

#### M7. Panel API and MCP · **L** · spec to write
A public API and an MCP server in shoes-admin, so scripts and AI agents can manage the hub without the browser, modelled on awg-manager's (`~/VibeProjects/awg-manager`: `openapi.md`, `internal/mcp/`).
- **API tokens:** named, created in Settings and shown once. Only a hash is stored. Each token can be read-only, records when it was last used, and can be revoked. Tokens are separate from the session cookie, and the cookie never authenticates a token client.
- **The HTTP API:** the hub's existing `/api/v1` routes, documented by an OpenAPI file that the hub serves. The panel's types are generated from it, and CI fails when they drift. Writes keep the pipeline's rules: `entries/check` before apply, `If-Match` revisions, and audit entries that name the token. An authenticated event stream (`/api/v1/events`) tells open tabs which hub resource changed. A test keeps the Rust and TypeScript key sets equal.
- **The MCP server:** off by default. It uses Streamable HTTP at `/<panel_path>/mcp` (with `/mcp/` too, so the SPA fallback never answers) and token auth. Its tools are grouped by page: status and logs; listeners, exits, routing, certificates and global settings (list, check, add, change, enable, delete); reload; revisions. Each tool is annotated read-only, safe write or destructive. Read-only tokens are enforced on the server. The tools call the same service layer as the routes, not the HTTP API.
- **Secrets:** the API and MCP never return the controller secret. Passwords, keys and PEM text are left out unless a token is allowed to read them, using the rule in `forms/secrets.ts`, ported to the hub. Error text that comes from providers or files is treated as data.
- **awg-manager's lessons to carry over:**
  - a list that was cut short says so (`total`, `truncated`);
  - a staged change says so in words;
  - MCP has its own failure throttle, apart from the login throttle, because a reverse proxy makes every client look the same;
  - a fake used in tests copies the real behaviour and cites it;
  - a token's scope is versioned when it's stored, so a downgrade can't widen it.
  - a read-only tool that returns credentials (PEMs, keys, passwords, share links) is still refused on a read-only token, through a named list that a test checks against the annotations;
  - a write returns the record read back, and says `stateKnown: false` when it can't read it; writes take explicit values (`enabled: false`), never toggles;
  - errors cross as a closed vocabulary; shoes' `check` text goes only to a token that may read secrets;
  - an unknown id is an error, and a refusal says why (for example, a custom YAML entry that has to be edited with the config tools);
  - a tool that edits custom YAML is a destructive write, admin only;
  - MCP writes publish the same invalidation event and journal entry as the route they mirror;
  - Settings shows client snippets (`claude mcp add …`) next to the key, while it's shown that one time.
- **Depends on:** spec 26 (the pipeline) and spec 27 (the entry kinds). M4 (Users) later adds per-user tokens and scopes. Until then, every token belongs to the single admin.

## Phase 4 — Polish (P3, to be specced)

Ideas carried over from the AWG era (see [specs/archive/](specs/archive/)), to be re-specced against shoes:

- **Metrics export:** Prometheus metrics from shoes-admin (traffic history itself is part of M4).
- **Browser notifications:** server unreachable, reload failed, URL-test group dead. The hub-side health banner is part of Ops.
- **Update notice:** opt-in in Settings, off by default: the hub checks the latest GitHub release (its second outbound request, capped like the ACME terms fetch) and shows the changelog sections in between, embedded in the build, with the upgrade command for the install mode.
- **Pending changes:** an opt-in tray for form saves, with one combined diff and reload impact and one reload, so several edits to QUIC, WireGuard or TUN listeners drop their clients once.
- **Explain route:** which listener rule and exit a host or IP would take, with the entry that matched, and the rule sets it couldn't evaluate listed rather than read as no match. Checked against real shoes in the e2e. Also an M7 tool.
- **Telegram bot:** read-only alerts first, then user management through shoes-admin.
- **Geolocation** of connection sources and destinations.

## Cross-cutting notes

- Phase 1 works with stock upstream shoes (tested with 0.3.7); the config needs a `clash_api_address` entry with a secret and the panel origin in `cors_origins`. Served by shoes-admin (hub mode), the same views read through the hub's controller proxy, with no CORS setup. Write features (the Config view since M2) are feature-detected through `/api/v1/status`.
- Views share the stream and rate plumbing from 16–18: `useStream` (tested), `utils/rates.ts`, `useConnectionRates`, `useLatestGeneration`, `RouteBreadcrumbs` and deep links into Connections (`?inbound=&group=&exit=&q=`).
- Mobile shoes clients (iOS/Android FFI) are unaffected: upstream rejects controller entries in FFI builds, and the sidecar is a separate process.

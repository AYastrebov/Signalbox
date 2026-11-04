# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project summary

Web control panel for the [shoes](https://github.com/cfal/shoes) multi-protocol proxy ([docs](https://shoes-rs.github.io/); local checkout `~/VibeCode/shoes`, compare against its `upstream` remote, not the AYastrebov fork). Vue 3 + TypeScript SPA with mock-first development — runs without a backend in dev mode.

- **Phase 1 (now):** observe (plus selector switching and delay tests), against upstream shoes' built-in Clash-compatible controller (`clash_api_address` config entry). Reference: [`.claude/skills/shoes-panel/references/clash-api.md`](.claude/skills/shoes-panel/references/clash-api.md).
- **Phase 2+:** config writes go through a standalone `shoes-admin` sidecar that owns `panel.shoes.yaml`; shoes reloads it on its own. See [`specs/23-upstream-shoes.md`](specs/23-upstream-shoes.md).

The repo was previously a panel for docker-amneziawg; those specs live in `specs/archive/`.

## Stack

- Vue 3 with Composition API (`<script setup lang="ts">`)
- Vue Router 5 (lazy-loaded routes)
- Pinia 3 (`stores/`: auth, server, settings)
- Vite 8 bundler, Vitest 4 (jsdom) for unit tests
- No UI library — custom CSS design system with theme support

## Build & test

```bash
cd frontend
npm install
npm run dev              # Dev server at http://localhost:5173/ (mock controller)
npm test                 # vitest run
npm run build            # Type-check (vue-tsc -b) + production build
npx vue-tsc --noEmit -p tsconfig.app.json   # Type-check only
```

Mock mode is on by default (`VITE_MOCK=true` in `.env`). To connect to a real controller, run `VITE_MOCK=false npm run dev` and add the server (controller URL + `secret` of a `clash_api_address` entry) in the welcome flow. shoes always requires a secret, and the panel origin (`http://localhost:5173`) must be in the entry's `cors_origins`.

### Sidecar (`sidecar/`)

```bash
cd sidecar        # use rustup toolchain 1.99.1 (sidecar/rust-toolchain.toml)
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

The sidecar embeds `frontend/dist`, so run `npm run build` in `frontend/` first. Set `SHOES_BIN` to a shoes binary (version pinned in `deploy/shoes-pins.env`) to run the tests that spawn real shoes; without it they skip.

Deploy scripts (`deploy/`): `test-image.sh` builds and smoke-tests the image (`CONTAINER=container` on macOS); `test-install.sh` tests `install.sh` as root on Linux (see its header for the tarball env vars). Release helpers: `tools/package-sidecar.sh <version> <arch> <binary> <outdir>` and `tools/bake-install.sh <version> <pins-file> <in> <out>`. `deploy/shoes-pins.env` is the only place the shoes version and checksums live.

Tests live next to the code in `__tests__/` folders (`lib/__tests__/vault.spec.ts`, `utils/__tests__/logs.spec.ts`, `mock/__tests__/server.spec.ts`).

## Architecture

```
frontend/src/
├── assets/main.css          Theme tokens (dark/light), global page chrome, animations
├── composables/
│   ├── useApi.ts            REST client for the controller (mock/real branch lives here)
│   ├── useStream.ts         Refcounted WebSocket channels with backoff + server retarget
│   ├── streams.ts           StreamDefs: useTraffic, useMemory, useConnections, useLogs
│   ├── useNow.ts            Refcounted reactive clock
│   └── useTheme.ts          Deprecated shim over the settings store
├── components/
│   ├── auth/                ModeChooser, PassphraseSetup, ServerSetup, UnlockForm
│   ├── common/              DataCard, BrandMark
│   ├── dashboard/           TrafficCard, TrafficChart, InstanceCard, ListenersCard
│   ├── settings/            Servers, Auth, Appearance, About sections + form pieces
│   └── sidebar/             SidebarNav (app shell navigation + theme toggle + lock)
├── lib/                     endpoint (shared URL/token resolution), runtime-config (/config.json), vault (WebCrypto), migrations
├── mock/                    Mock controller (data.ts simulation + server.ts routes/MockWebSocket)
├── router/                  4 routes: / (dashboard), /settings, /welcome, /unlock
├── stores/                  Pinia: auth, server (registry + active server), settings
├── types/api.ts             Controller types, field names exactly as shoes serializes them
├── utils/                   format.ts (bytes, rates, durations, formatSince), logs.ts (structured log frame → entry)
└── views/                   DashboardView, SettingsView, WelcomeView, UnlockView
```

Views are thin composition surfaces that wire composables to feature components. All state lives in composables and stores.

## shoes-admin sidecar

```
sidecar/src/
├── main.rs         CLI: init, serve, reset-password, version
├── init.rs         first-run setup: config, admin account, self-signed TLS cert
├── config.rs       shoes-admin.toml
├── accounts.rs     admin account, sessions, password hashing
├── db.rs           SQLite (migrations in sidecar/migrations/)
├── supervisor.rs   runs `shoes --no-reload main.yaml panel.shoes.yaml`, restart backoff 1/2/5/10/30 s
└── http/           auth.rs (cookie sessions), proxy.rs (controller REST + WS), status.rs, ui.rs (embedded panel under /<panel_path>/)
```

Two modes for the same SPA: **hub mode** when served by shoes-admin (`config.json` has `mode: "hub"`; cookie sign-in, controller proxied through `/<path>/api/v1`) and **direct mode** otherwise (standalone image, dev server; servers and secrets live in the browser). `lib/app-mode.ts` decides. Direct mode must keep working unchanged.

## Key patterns

- **Props down, events up** — typed contracts via `defineProps<T>()`. No Options API.
- **Mock-first** — new controller routes get a mock in `mock/server.ts` before real integration. The mock mirrors the controller's routes, status codes and `{ message }` error bodies (404 for unknown paths and wrong methods alike, 501 for Mihomo-only controls), and streams send their first frame immediately like shoes does. `mock/__tests__/server.spec.ts` pins that contract. Mock data in `mock/data.ts` is one simulated instance that mutates on a shared 1 s `tick()`, so snapshots and streams agree. Views never import from `src/mock/`; the mock/real branch lives in `useApi` and `useStream` only.
- **Streams via `useStream`** — controller streams (`/traffic`, `/memory`, `/connections`, `/logs`) are declared as a `StreamDef { key, path, initial, reduce }` in `composables/streams.ts` and consumed through exported hooks (`useTraffic()` etc.). One channel per `key`, refcounted via `onScopeDispose`: the socket opens on the first consumer, closes with the last, reconnects with backoff (1/2/5/10/30 s), and on active-server change drops state and reconnects to the new server. The secret goes in `?token=` because browsers can't set WebSocket headers.
- **Theme-aware** — all colors via CSS variables. Two themes switch via `data-theme` attribute on `<html>`. Never hardcode hex/rgb in components. Accent is chartreuse (`--accent`, dark `#b8f34a` / light `#4d7c0f`); background textures use `rgba(var(--texture-rgb), …)`.
- **Scoped CSS** — every component uses `<style scoped>` with class selectors (not element selectors). Page-header classes (`.page-header`, `.page-title`, `.page-subtitle`, `.error-banner`) are global in `assets/main.css` — use them, don't redefine.
- **DataCard wrapper** — all content sections use the `DataCard` component, not raw card markup.
- **Monospace for data** — `var(--font-mono)` (IBM Plex Mono) for numbers, addresses, listener labels. `var(--font-display)` (Outfit) for UI text.
- **Byte units from settings** — format bytes with `formatBytes(n, settings.byteUnits)` / `formatRate(...)`, never a hardcoded base.
- **Refcounted singletons** — composables that own shared resources (sockets, intervals) refcount consumers via `onScopeDispose`. See `useStream`, `useNow`.
- **Time-derived UI uses `useNow`** — pass `useNow().value` to formatters like `formatSince(start, now, settings.dateFormat)` so values re-evaluate on a clock, not only on data changes.
- **Responsive by default** — every view is verified at 375 / 768 / ≥1280 px. Touch targets ≥ 44 px on mobile. Auto-fit grids use `minmax(min(N, 100%), 1fr)` to avoid horizontal scroll. Fixed/edge elements honor `env(safe-area-inset-*)`. Breakpoint ladder: 1024 / 900 / 768 / 600 / 540 / 480 — pick the nearest, don't invent new widths.
- **Accessibility floor** — decorative SVGs get `aria-hidden="true"`. State communicated by color is always paired with text or shape. Charts get `role="img"` and an `aria-label` that states the current values.

## Adding a new view

1. Add route to `src/router/index.ts` (lazy-loaded, `props: true` if params needed)
2. Add nav item to `navItems` in `SidebarNav.vue` with inline SVG icon and its `match` route names
3. Create view in `src/views/` — keep thin, delegate to feature components
4. Create feature components in `src/components/<feature>/`
5. Add TypeScript interfaces to `src/types/api.ts` (match shoes' field names and casing)
6. Add mock data to `src/mock/data.ts` and the route to `src/mock/server.ts`
7. Add a fetch method to `src/composables/useApi.ts`, or a `StreamDef` + hook to `src/composables/streams.ts`

## Adding a new controller endpoint

1. Interface in `types/api.ts` — check the shape against upstream shoes' `src/clash_api/` + `src/control/` and the reference doc; capture a real response when you can
2. Mock data in `mock/data.ts` (driven by `tick()` if it changes over time)
3. Route + status codes in `mock/server.ts` (`mockFetch` for REST, `MockWebSocket` for streams)
4. REST: fetch method in `composables/useApi.ts`. Stream: a `StreamDef` and exported hook in `composables/streams.ts`

## Reactivity conventions

- `shallowRef()` for primitives
- `ref()` for objects/arrays replaced wholesale (API responses)
- `computed()` for all derived state
- `watch()` only for side effects

## Conventions

- Commit messages: conventional commits (`feat:`, `fix:`, `docs:`, `chore:`)
- Indentation: 2 spaces for Vue/TypeScript/CSS
- Component filenames: PascalCase (e.g., `TrafficCard.vue`)
- Composable names: `use` prefix (e.g., `useApi.ts`)

## Spec-driven workflow

Every roadmap feature has a numbered spec in [`specs/`](specs/) and ships through this pipeline:

1. **Open a tracking issue** referencing the spec file. Title = spec H1 minus the `Spec NN —` prefix. Body includes the spec's Goal and an acceptance-criteria checklist.
2. **Branch off `master`** as `feat/<spec-filename-without-md>` (e.g. spec `18-connections.md` → branch `feat/18-connections`).
3. **Implement** against the spec's "Implementation steps". Update the spec in the same PR if reality diverges.
4. **Open a PR** with `Closes #<issue>` in the body so merging closes the issue.
5. **After merge** move the item from "Planned" to "Already implemented" in `ROADMAP.md`.

Never commit spec work directly to `master`.

For GitHub operations, use the GitHub MCP server if available (tools prefixed `mcp__github__`). Otherwise use the `gh` CLI.

See [`.claude/skills/shoes-panel/SKILL.md`](.claude/skills/shoes-panel/SKILL.md) → "Spec-driven workflow" for command examples.

## Skills

The `.claude/skills/shoes-panel/` skill has detailed references for architecture, component patterns, the style guide, and the shoes controller API. Load it when working on the frontend.

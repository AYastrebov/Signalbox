# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project summary

Web control panel for the [docker-amneziawg](https://github.com/AYastrebov/docker-amneziawg) container's REST API. Vue 3 + TypeScript SPA with mock-first development — runs without a backend in dev mode.

## Stack

- Vue 3 with Composition API (`<script setup lang="ts">`)
- Vue Router 4 (lazy-loaded routes)
- Vite 8 bundler
- No UI library — custom CSS design system with theme support

## Build & test

```bash
cd frontend
npm install
npm run dev              # Dev server at http://localhost:5173/ (mock data)
npm run build            # Type-check (vue-tsc) + production build
npx vue-tsc --noEmit     # Type-check only
```

Mock mode is on by default (`VITE_MOCK=true` in `.env`). To connect to a real API:

```bash
VITE_MOCK=false VITE_API_URL=http://localhost:8081 VITE_API_TOKEN=your-token npm run dev
```

There is no automated test suite yet.

## Architecture

```
frontend/src/
├── assets/main.css          CSS variables, dual theme (dark/light), animations
├── composables/             useApi (REST client), useWebSocket (live stats), useTheme
├── components/
│   ├── common/              DataCard, StatusBadge, TrafficDisplay
│   ├── sidebar/             SidebarNav (app shell navigation + theme toggle)
│   ├── dashboard/           ServerInfoCard, TunnelStatsCard, SystemStatsCard
│   └── peers/               PeerCard
├── mock/                    Mock API server (data.ts + server.ts)
├── router/                  3 routes: /, /peers, /peers/:id
├── types/api.ts             TypeScript interfaces matching Go API structs
├── utils/format.ts          Pure formatting (bytes, uptime, handshake, isOnline)
└── views/                   DashboardView, PeersView, PeerDetailView
```

Views are thin composition surfaces that wire composables to feature components. All state lives in composables.

## Key patterns

- **Props down, events up** — typed contracts via `defineProps<T>()`. No Options API.
- **Mock-first** — new endpoints get a mock route in `mock/server.ts` before real integration. Mock data in `mock/data.ts`. Views never import from `src/mock/`; the mock/real branch lives in `useApi` only.
- **Theme-aware** — all colors via CSS variables. Two themes switch via `data-theme` attribute on `<html>`. Never hardcode hex/rgb in components.
- **Scoped CSS** — every component uses `<style scoped>` with class selectors (not element selectors). Page-header classes (`.page-header`, `.page-title`, `.page-subtitle`, `.error-banner`) are global in `assets/main.css` — use them, don't redefine.
- **DataCard wrapper** — all content sections use the `DataCard` component, not raw card markup.
- **Monospace for data** — `var(--font-mono)` (IBM Plex Mono) for numbers, keys, addresses. `var(--font-display)` (Outfit) for UI text.
- **Refcounted singletons** — composables that own shared resources (sockets, intervals) refcount consumers via `onScopeDispose`. See `useWebSocket`, `useNow`.
- **Time-derived UI uses `useNow`** — pass `useNow().value` to formatters like `isOnline(handshake, now)` so values re-evaluate on a clock, not only on data changes.
- **Responsive by default** — every view is verified at 375 / 768 / ≥1280 px. Touch targets ≥ 44 px on mobile. Auto-fit grids use `minmax(min(N, 100%), 1fr)` to avoid horizontal scroll. Fixed/edge elements honor `env(safe-area-inset-*)`. Breakpoint ladder: 1024 / 900 / 768 / 600 / 540 / 480 — pick the nearest, don't invent new widths.
- **Accessibility floor** — decorative SVGs get `aria-hidden="true"`. State communicated by color is always paired with text or shape.

## Adding a new view

1. Add route to `src/router/index.ts` (lazy-loaded, `props: true` if params needed)
2. Add nav item to `SidebarNav.vue` with inline SVG icon
3. Create view in `src/views/` — keep thin, delegate to feature components
4. Create feature components in `src/components/<feature>/`
5. Add TypeScript interface to `src/types/api.ts`
6. Add mock data + route handler to `src/mock/`
7. Add fetch method to `src/composables/useApi.ts`

## Adding a new API endpoint

1. Interface in `types/api.ts`
2. Mock data in `mock/data.ts`
3. Route pattern + handler in `mock/server.ts`
4. Fetch method in `composables/useApi.ts`
5. If live-updating: include in `StatsSnapshot` and `MockWebSocket` tick

## Reactivity conventions

- `shallowRef()` for primitives
- `ref()` for objects/arrays replaced wholesale (API responses)
- `computed()` for all derived state
- `watch()` only for side effects

## Conventions

- Commit messages: conventional commits (`feat:`, `fix:`, `docs:`, `chore:`)
- Indentation: 2 spaces for Vue/TypeScript/CSS
- Component filenames: PascalCase (e.g., `PeerCard.vue`)
- Composable names: `use` prefix (e.g., `useApi.ts`)

## Spec-driven workflow

Every roadmap feature has a numbered spec in [`specs/`](specs/) and ships through this pipeline:

1. **Open a tracking issue** referencing the spec file. Title = spec H1 minus the `Spec NN —` prefix. Body includes the spec's Goal and an acceptance-criteria checklist.
2. **Branch off `master`** as `feat/<spec-filename-without-md>` (e.g. spec `07-peers-search-filter.md` → branch `feat/07-peers-search-filter`).
3. **Implement** against the spec's "Implementation steps". Update the spec in the same PR if reality diverges.
4. **Open a PR** with `Closes #<issue>` in the body so merging closes the issue.
5. **After merge** move the item from "Planned" to "Already implemented" in `ROADMAP.md`.

Never commit spec work directly to `master`.

For GitHub operations, use the GitHub MCP server if available (tools prefixed `mcp__github__`). Otherwise use the `gh` CLI.

See [`.claude/skills/awg-panel/SKILL.md`](.claude/skills/awg-panel/SKILL.md) → "Spec-driven workflow" for command examples.

## Skills

The `.claude/skills/awg-panel/` skill has detailed references for architecture, component patterns, and the style guide. Load it when working on the frontend.

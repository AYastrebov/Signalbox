---
name: awg-panel
description: >
  Development guide for the AmneziaWG Web Panel — a Vue 3 + TypeScript control panel
  for the docker-amneziawg REST API. Use this skill whenever working on the frontend/
  directory: adding views, creating components, writing composables, styling, routing,
  mock data, or modifying existing UI. Also trigger when the user mentions "panel",
  "dashboard", "web UI", "frontend", any Vue component name from this project
  (PeerCard, DataCard, ServerInfoCard, etc.), or asks to build/modify any part of
  the AmneziaWG control interface. Even casual mentions like "add a page",
  "new card component", or "change the sidebar" should trigger this skill.
---

# AmneziaWG Web Panel — Development Skill

This skill contains the architecture, design patterns, style conventions, and
reuse guidelines for the AmneziaWG control panel. Follow these patterns when
adding features, fixing bugs, or refactoring.

## Quick Orientation

The panel lives in `frontend/` and talks to a Go REST API (see `API.md` in the
parent repo). In development, set `VITE_MOCK=true` in `.env` to run against a
fully mocked API — no backend needed.

```
frontend/src/
├── assets/main.css          Global CSS variables, theme, animations
├── composables/             Reusable stateful logic (useApi, useWebSocket, useTheme)
├── components/
│   ├── common/              Shared UI primitives (DataCard, StatusBadge, TrafficDisplay)
│   ├── sidebar/             App shell navigation
│   ├── dashboard/           Dashboard-specific cards
│   └── peers/               Peer-specific components
├── mock/                    Mock API server + test data
├── router/                  Vue Router config
├── types/                   TypeScript API interfaces
├── utils/                   Pure formatting functions
└── views/                   Route-level view components
```

For full file-by-file reference, read [references/architecture.md](references/architecture.md).

## Core Principles

1. **Composition API only** — `<script setup lang="ts">` everywhere. No Options API.
2. **Props down, events up** — explicit typed contracts via `defineProps<T>()`.
3. **Composables own state** — views are thin composition surfaces that wire
   composables to components.
4. **Mock-first development** — every new endpoint gets a mock route before
   real integration.
5. **Theme-aware styling** — all colors via CSS variables, never hardcoded.

## Adding a New View

This is the most common task. Follow this sequence:

### 1. Define the route

In `src/router/index.ts`, add a lazy-loaded route:

```ts
{
  path: '/settings',
  name: 'settings',
  component: () => import('../views/SettingsView.vue'),
}
```

If the route has params, enable `props: true` so params become component props:

```ts
{
  path: '/peers/:id',
  name: 'peer-detail',
  component: () => import('../views/PeerDetailView.vue'),
  props: true,  // route.params.id → defineProps<{ id: string }>()
}
```

### 2. Add navigation

In `SidebarNav.vue`, add to the `navItems` array and provide an inline SVG icon.
Update the `activeIndex` computed if the route has sub-paths (like `/peers/:id`
should highlight the "Peers" nav item).

### 3. Create the view

Views are **composition surfaces** — they fetch data, wire composables, and
delegate rendering to child components. Keep views thin:

```vue
<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useApi } from '../composables/useApi'
import MyFeatureCard from '../components/myfeature/MyFeatureCard.vue'

const { fetchSomething } = useApi()
const data = ref<SomeType | null>(null)

onMounted(async () => {
  data.value = await fetchSomething()
})
</script>

<template>
  <div class="my-view">
    <header class="page-header">
      <h1 class="page-title">Page Title</h1>
      <p class="page-subtitle">Short description</p>
    </header>
    <MyFeatureCard v-if="data" :data="data" />
  </div>
</template>
```

Every view follows the same page-header pattern. Use these classes:

| Class | Purpose |
|---|---|
| `.page-header` | Wrapper, `margin-bottom: 28px` |
| `.page-title` | `1.5rem`, weight 600, `--text-primary` |
| `.page-subtitle` | `0.85rem`, `--text-secondary` |
| `.error-banner` | Red-tinted box for error messages |

### 4. Create feature components

Put them in `src/components/<feature>/`. Each component has a single
responsibility. Read [references/component-patterns.md](references/component-patterns.md)
for reuse rules and the full component catalog.

### 5. Add mock data

If the view needs a new API endpoint:

1. Add the TypeScript interface to `src/types/api.ts`
2. Add mock data to `src/mock/data.ts`
3. Add a route handler to `src/mock/server.ts`
4. Add the fetch method to `src/composables/useApi.ts`

If the data should update live, include it in `StatsSnapshot` and the
`MockWebSocket` tick in `mock/server.ts`.

## Styling Rules

Read [references/style-guide.md](references/style-guide.md) for the full
design system. Key rules:

- **All colors from CSS variables** — never use hex/rgb literals in components.
- **Scoped styles only** — every component uses `<style scoped>`.
- **Class selectors** — no element selectors in scoped CSS.
- **Monospace for data** — use `font-family: var(--font-mono)` for numbers,
  keys, addresses, code, timestamps.
- **Display font for UI** — headings, labels, buttons use `var(--font-display)`.
- **Cards use DataCard** — wrap content sections in the `<DataCard>` component
  rather than writing raw card markup.
- **Transitions** — use `transition: background 0.3s, ...` on elements that
  change with theme. Gauges and stats use `transition: ... 0.6s ease`.

## Reactivity Rules

- `shallowRef()` for primitives (`boolean`, `string`, `number`, `null`).
- `ref()` for objects/arrays that get replaced wholesale (API responses).
- `computed()` for all derived state — never compute in templates.
- `watch()` only for side effects (API calls, localStorage writes).
- Composables return `readonly()` state when mutation should go through actions.

## Testing Locally

```bash
cd frontend
npm run dev        # Starts at http://localhost:5173/ with mock data
npm run build      # Type-check + production build
npx vue-tsc --noEmit  # Type-check only
```

The `.env` file sets `VITE_MOCK=true` by default. To test against a real API:

```bash
VITE_MOCK=false VITE_API_URL=http://localhost:8081 VITE_API_TOKEN=your-token npm run dev
```

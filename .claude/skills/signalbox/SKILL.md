---
name: signalbox
description: >
  Development guide for Signalbox (formerly shoes-panel) — a Vue 3 + TypeScript web panel for the shoes
  multi-protocol proxy, talking to its Clash-compatible controller and to the
  shoes-admin hub. Use this skill whenever working on the frontend/ directory:
  adding views, creating components, writing composables or streams, styling,
  routing, mock data, or modifying existing UI. Also trigger when the user mentions
  "panel", "dashboard", "web UI", "frontend", "controller", "Clash API", "shoes-admin",
  any Vue component name from this project (DataCard, TrafficCard, InstanceCard,
  RouteFlow, BrandMark, etc.), or features like connections, listeners,
  users, logs, health lines, traffic charts, the config editor, the Listeners page,
  the Exits page, the Routing page (rule groups, DNS groups, Reload shoes), the Certificates page (certificate sources, ACME, PEMs, the identity picker), the Global page (limits, the selection cache), protocol forms (EntryForm, presets, Adopt, Edit as YAML, client
  groups, chains of exits), the form registry
  and schema walker, or the hub's /entries and /generate routes. Even casual mentions
  like "add a page", "new card component", or "change the sidebar" should trigger
  this skill.
---

# Signalbox — Development Skill

Architecture, design patterns, style conventions and reuse guidelines for the
shoes control panel. Follow these when adding features, fixing bugs, or
refactoring.

## Quick Orientation

The panel lives in `frontend/` and talks to the shoes controller — the
Clash-compatible HTTP + WebSocket API enabled by a `clash_api` block in the
shoes config. It runs in two modes (`lib/app-mode.ts`): **direct**, where the
browser holds controller URLs and secrets, and **hub**, where it is served by
the `shoes-admin` sidecar (`sidecar/`), signs in with a cookie and reaches the
controller through the hub's proxy. In hub mode it also edits shoes' config: the
YAML editor (`/config`, spec 26), the protocol forms on the Listeners page
(`/listeners`, spec 27, stages 1–2: every server protocol and wrapper, and TUN)
and the Exits page (`/exits`, stage 3 and spec 37: client groups with their live latency, traffic and
switch, inline clients; direct mode has its live part) and the Routing page (`/routing`,
stage 4 and spec 37: where each listener's traffic goes with the rules that run, which direct mode has too; rule groups, rule-set groups, DNS groups, Reload shoes) and the Certificates
page (`/certificates`, stage 4: files and ACME sources, PEMs, the TLS/QUIC identity picker)
and the Global page (`/global`, stage 4: the limits and the selection cache).
The Users page (`/users`, spec 31) manages the people a listener is shared with. Project rules live
in `AGENTS.md` (root, `frontend/`, `sidecar/`).

Before touching anything that calls the controller, read
[references/clash-api.md](references/clash-api.md): routes, auth, the CORS /
browser-guard rules, stream formats and where shoes differs from mihomo. In the
shoes source, the controller is `src/clash_api/`.

In development, `VITE_MOCK=true` (set in `frontend/.env`) runs against an
in-browser mock controller — no shoes instance needed.

```
frontend/src/
├── assets/main.css          Theme tokens, global page chrome, animations
├── composables/             useApi, useStream + streams.ts, useNow, useTheme (deprecated)
├── components/
│   ├── auth/                Welcome / unlock flow pieces (direct mode)
│   ├── common/              DataCard, BrandMark, VirtualList, ActionMenu (a row's More menu)
│   ├── dashboard/           TrafficCard, TrafficChart, InstanceCard, RouteFlow*, TopDestinationsCard
│   ├── forms/               EntryForm and its parts (spec 27, lazy only)
│   ├── listeners/           Listeners page parts: list, rows, add and adopt dialogs
│   ├── exits/               Exits page parts: exit-rows (config and controller joined), list, rows, add dialog, exit-info
│   ├── routing/             Routing page parts: listener-routes (config and rules joined) and its rows, the groups' list, rows, add dialog, routing-info
│   ├── certificates/        Certificates page parts: list, rows, add dialog, certificate-info
│   ├── global/              Global page parts: GlobalRow, CacheSwitch, global-info
│   ├── settings/            Settings sections
│   └── sidebar/             SidebarNav
├── forms/                   Protocol forms' logic (spec 27): registry overlay, rules, exit-rules, stage 4's routing/certificate/global rules and masks, presets, entry-yaml
├── lib/                     app-mode, endpoint, hub-api, session-expiry, api-error,
│                            runtime-config, vault, migrations
├── mock/                    Mock controller (data.ts + server.ts) and mock hub (hub.ts, VITE_MOCK_HUB)
├── router/                  Vue Router config
├── stores/                  Pinia: auth, server, session (hub sign-in), settings
├── types/api.ts             Controller types
├── utils/                   format.ts, logs.ts
└── views/                   Route-level views
```

For a file-by-file reference, read [references/architecture.md](references/architecture.md).
For the protocol forms (schema walker, registry overlay, `EntryForm`, the Listeners,
Exits, Routing, Certificates and Global pages, the hub's `/entries` and `/generate` routes and the mock hub), read its
"Protocol forms" section and [references/component-patterns.md](references/component-patterns.md)
("Forms and Listeners Components").

Shared composables you'll reach for repeatedly:

| Composable | Purpose |
|---|---|
| `useApi` | Typed REST client for the controller. Hides the mock/real branch; errors become `ApiRequestError` with `status`. |
| `useStream(def)` | Refcounted WebSocket channel per `StreamDef.key`. Backoff reconnect; retargets on active-server change. |
| `useTraffic` / `useMemory` / `useConnections` / `useLogs` | Ready-made stream hooks from `composables/streams.ts`. |
| `useNow` | Refcounted reactive clock for time-derived UI (connection age, "saved 3s ago"). |
| `useSettingsStore` | Theme, `dateFormat`, `byteUnits`, idle timeout. Read it instead of hardcoding formats. |

## Core Principles

1. **Composition API only** — `<script setup lang="ts">` everywhere. No Options API.
2. **Props down, events up** — explicit typed contracts via `defineProps<T>()`.
3. **Composables own state** — views are thin composition surfaces that wire
   composables to components.
4. **Mock-first development** — every new controller route gets a mock before
   real integration, with the same status codes and error bodies.
5. **Types match the wire** — `types/api.ts` uses shoes' field names and
   casing verbatim (`'socks-port'`, `inboundName`, `downloadTotal`). Don't
   rename in the type; derive in a `computed`.
6. **Theme-aware styling** — all colors via CSS variables, never hardcoded.
7. **Spec-driven** — every roadmap feature has a numbered spec under `specs/`;
   work in a dedicated branch, tracked by an issue, merged via a PR.

## Spec-driven workflow

Every roadmap feature has a numbered spec in `specs/` (e.g.
`specs/31-users.md`). Each spec is implemented in its own branch,
tracked by a GitHub issue, and landed via a pull request. Never commit spec
work directly to `master`.

`specs/24-deep-integration.md` is the umbrella design. Specs 01–23 were
implemented or superseded and removed; they are in the git history.

**GitHub tool selection:** prefer the GitHub MCP server when it is available in
the session (look for tools prefixed `mcp__github__`). Otherwise use the `gh`
CLI against `AYastrebov/signalbox`. Same payloads, same workflow — only the
invocation changes.

### 1. Open a tracking issue

Before writing code, open an issue. Title is the spec's H1 without the
`Spec NN —` prefix. Body links the spec file, pastes the spec's **Goal**, and
lists the spec's **Acceptance criteria** as a GitHub task list.

With `gh`:

```bash
gh issue create --repo AYastrebov/signalbox \
  --title "Users" \
  --label spec \
  --body "$(cat <<'EOF'
Tracking issue for [`specs/31-users.md`](../specs/31-users.md).

## Goal
<paste the spec's Goal section>

## Acceptance criteria
- [ ] <copy from spec>
- [ ] ...
EOF
)"
```

Capture the issue number — the PR will reference it.

### 2. Branch off `master`

Branch name mirrors the spec filename minus `.md`:

| Spec file | Branch |
|---|---|
| `specs/31-users.md` | `feat/31-users` |
| `specs/33-docker-compose.md` | `feat/33-docker-compose` |

```bash
git switch master && git pull
git switch -c feat/31-users
```

### 3. Implement against the spec

Follow the spec's **Implementation steps**. Keep commits conventional
(`feat:`, `fix:`, `docs:`, `chore:`). If the spec turns out to be incomplete or
wrong, update the spec file in the same PR — the spec is the contract.

### 4. Open a PR

Title matches the issue title. Body starts with `Closes #<issue>`.

```bash
gh pr create --repo AYastrebov/signalbox \
  --title "Users" \
  --body "$(cat <<'EOF'
Closes #42

Implements [`specs/31-users.md`](../specs/31-users.md).

## Summary
- ...

## Test plan
- [ ] ...
EOF
)"
```

### 5. After merge, update ROADMAP

Switch back to `master`, pull, and move the implemented item to the
"Shipped" table in `ROADMAP.md`. Commit as `docs: mark <feature> as shipped`.

If the spec uncovered follow-up work, file new issues or open a fresh spec
rather than burying it in the merged PR.

## Adding a New View

### 1. Define the route

In `src/router/index.ts`, add a lazy-loaded route:

```ts
{
  path: '/connections',
  name: 'connections',
  component: () => import('../views/ConnectionsView.vue'),
}
```

With params, enable `props: true` so params become component props (no route
has any today; this one is made up):

```ts
{
  path: '/things/:name',
  name: 'thing-detail',
  component: () => import('../views/ThingDetailView.vue'),
  props: true,  // route.params.name → defineProps<{ name: string }>()
}
```

The global guard handles welcome/unlock redirects. Add `meta: { requiresUnlock: true }`
for routes that touch secrets (like `/settings`); `meta: { blank: true }`
hides the sidebar for full-screen auth pages.

### 2. Add navigation

In `SidebarNav.vue`, add to the `allNavItems` array with its icon's name (drawn in
`NavIcon.vue`) and a `match` list of route names that should highlight it (include
detail routes, e.g. `['things', 'thing-detail']`).

The hub's sidebar is ordered by job: Dashboard, Listeners and Users first, the live
views under an Activity heading (`group: 'activity'`), and the pages that shape
shoes' config in detail under Advanced (`group: 'advanced'`), a switch that is
closed until asked for or until one of its pages is open. A new hub page that
configures shoes goes in `advanced` (with the hub `feature` that gates it) unless
it is something most operators do every week. On phones the hub's top bar holds
the mark and five named items: Dashboard, Listeners, Users, an Activity menu and
More, which has Settings (`more: true`), the Advanced pages, the theme toggle and
sign-out. Russian's names fill a 360 px bar, so a new top-level item needs a fold
too, never a wider bar. Direct mode has no groups: its bar is the five views as
icons, and More.

### 3. Create the view

Views fetch data, wire composables and streams, and delegate rendering. A made-up
example (the panel's own rules are on the Routing page):

```vue
<script setup lang="ts">
import { shallowRef, onMounted } from 'vue'
import type { Rule } from '../types/api'
import { useApi } from '../composables/useApi'
import { useConnections } from '../composables/streams'
import RulesCard from '../components/<feature>/RulesCard.vue'

const { fetchRules } = useApi()
const { state: connections, connected } = useConnections()
const rules = shallowRef<Rule[] | null>(null)
const loadError = shallowRef<string | null>(null)

onMounted(async () => {
  try {
    rules.value = await fetchRules()
  } catch (e) {
    loadError.value = (e as Error).message
  }
})
</script>

<template>
  <div class="rules-view">
    <header class="page-header">
      <h1 class="page-title">Rules</h1>
      <p class="page-subtitle">Routing rules in match order</p>
    </header>
    <div v-if="loadError" class="error-banner">{{ loadError }}</div>
    <RulesCard v-if="rules" :rules="rules" :connections="connections?.connections ?? []" />
  </div>
</template>
```

Page chrome classes (global in `main.css`, never redefine):

| Class | Purpose |
|---|---|
| `.page-header` | Wrapper, `margin-bottom: 28px` |
| `.page-title` | `1.5rem`, weight 600, `--text-primary` |
| `.page-subtitle` | `0.85rem`, `--text-secondary` |
| `.error-banner` | Red-tinted box for error messages |

### 4. Create feature components

Put them in `src/components/<feature>/`. Read
[references/component-patterns.md](references/component-patterns.md) for reuse
rules and the component catalog.

### 5. Add the data source

1. Interface in `src/types/api.ts` (check shoes' `src/clash_api/` and the reference)
2. Mock data in `src/mock/data.ts`; make it evolve in `tick()` if it's live
3. Route in `src/mock/server.ts` — `mockFetch` for REST, `MockWebSocket` for streams
4. REST: method in `src/composables/useApi.ts`. Stream: `StreamDef` + hook in
   `src/composables/streams.ts`

### 6. Verify on mobile

Check the route at 375 px / 768 px / 1280+ px (see **Responsive & accessible
by default**). Fix horizontal scroll, < 44 px touch targets, and labels
colliding with long values (listener labels and hostnames get long).

## Streams

Every controller stream is a `StreamDef<Frame, State>`:

```ts
const memoryDef: StreamDef<MemoryFrame, MemoryFrame | null> = {
  key: 'memory',             // channel identity — same key, same socket + state
  path: '/memory',           // path + query
  initial: () => null,       // fresh state (on first subscribe and server switch)
  reduce: (_s, frame) => frame,
}
export const useMemory = () => useStream(memoryDef)
```

- `useStream` returns `{ state, status, connected }`. `status` is
  `'idle' | 'connecting' | 'open' | 'reconnecting' | 'error'`.
- `reduce` must be pure and return a new object — `state` is a `shallowRef`,
  so in-place mutation won't re-render. Cap histories (`TRAFFIC_HISTORY = 120`,
  `LOG_HISTORY = 1000`) with `.slice(-N)`.
- Parametrised streams (like logs by level) get the parameter in both `key`
  and `path`: `logs:${level}` / `/logs?level=${level}`.
- Know the frame semantics: `/traffic` frames are per-second deltas and the
  first one is always `{0,0}` (the traffic reducer drops it);
  `/connections` frames are full snapshots, not diffs.
- Don't open sockets yourself, and don't put the mock branch in a view.

## Styling Rules

Read [references/style-guide.md](references/style-guide.md) for the full
design system. Key rules:

- **All colors from CSS variables** — never hex/rgb literals in components.
  For translucent accent tints use `rgba(var(--texture-rgb), a)` or the
  `--accent-glow*` tokens.
- **Scoped styles only**, **class selectors only**.
- **Monospace for data** — `var(--font-mono)` for numbers, addresses,
  listener labels, hostnames, timestamps.
- **Display font for UI** — headings, labels, buttons use `var(--font-display)`.
- **Cards use DataCard**.
- **Download = accent, upload = warning** everywhere (chart lines, swatches).
- **Page chrome is global** — use `.page-header` etc., never redefine.

## Responsive & accessible by default

### Breakpoint table — reuse, don't invent

| Direction | Width | Used for |
|---|---|---|
| Upscale | `min-width: 3440px` | Root 21 px, content max 2000 px. |
| Upscale | `min-width: 2560px` | Root 19 px, content max 1680 px. |
| Upscale | `min-width: 1920px` | Root 17 px, content max 1440 px. |
| Default | — | 16 px root, 1200 px max content. |
| Downscale | `max-width: 1024px` | Tablet portrait — main content padding tightens. |
| Downscale | `max-width: 900px` | Dashboard 2-col grid (Instance + Listeners) collapses. |
| Downscale | `max-width: 768px` | Sidebar becomes a top bar. Hub: five named items (Dashboard, Listeners, Users, an Activity menu, More). Direct mode: the five views as icons, and More. More holds Settings, the hub's Advanced pages, theme, sign-out or lock, status. |
| Downscale | `max-width: 600px` | Tables switch to stacked card lists. |
| Downscale | `max-width: 540px` | Label/value rows stack vertically. |
| Downscale | `max-width: 480px` | Phones: 12 px side padding; brand text drops to just the BrandMark. |

**Prefer `rem` for grid-column widths** (the dashboard side column is
`20rem`) and `min(N, 100%)` for `minmax` floors, so layouts scale with the
upscale tiers.

### Touch targets

Every interactive element is at least 44 × 44 px on mobile.

### Safe-area on fixed elements

```css
padding-top: calc(76px + env(safe-area-inset-top, 0px));
padding-left: max(16px, env(safe-area-inset-left, 0px));
```

### Grid overflow guard

```css
grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
```

### Accessibility minimums

- Decorative `<svg>` gets `aria-hidden="true"` (BrandMark does). Icon-only
  buttons need a visible label or `aria-label`.
- State shown by color is paired with text or shape (the Traffic card's
  "Live" / "Reconnecting" label next to its dot).
- Charts are `role="img"` with an `aria-label` stating current values.
- The `theme-color` meta tags in `index.html` are paired (dark + light) — keep
  them in sync with `--bg-primary`.

## Common patterns

### Refcounted singleton composable

```ts
let consumers = 0

export function useThing() {
  consumers++
  if (consumers === 1) start()
  onScopeDispose(() => {
    consumers--
    if (consumers === 0) stop()
  })
  return shared
}
```

`useNow` follows this shape; `useStream` does the same per channel.

### Time-derived display

For anything that depends on wall-clock time (connection age, "X ago"), pass
`useNow().value` into the formatter. Don't call `Date.now()` inside a
`computed` — it won't re-run as time passes.

```ts
const now = useNow(1000)
const settings = useSettingsStore()
const age = computed(() => formatSince(conn.start, now.value, settings.dateFormat))
```

### Hiding the mock branch from views

Views never import from `src/mock/`. Mock-vs-real lives in `useApi` (REST)
and `useStream` (sockets). If a new use case seems to need a mock branch in a
view, push it into one of those first.

### Controller errors

`useApi` throws `ApiRequestError` (`message` from the `{ message }` body,
`status` from the response). 405 on a known prefix means "not implemented in
shoes" (proxy selection, delay tests) — show it as unsupported, not as a
failure. `AuthLockedError` (vault locked) redirects to `/unlock`.

## Reactivity Rules

- `shallowRef()` for primitives and for API/stream payloads you replace
  wholesale.
- `ref()` for objects/arrays replaced wholesale when you need deep reactivity.
- `computed()` for all derived state — never compute in templates.
- `watch()` only for side effects.
- Stores return `readonly()` state; mutate through actions.

## Testing Locally

```bash
cd frontend
npm run dev        # http://localhost:5173/ with the mock controller
npm test           # vitest run
npm run build      # Type-check + production build
npx vue-tsc --noEmit -p tsconfig.app.json   # Type-check only
```

To test against a real controller, run `VITE_MOCK=false npm run dev` and add
the server in the welcome flow. shoes always requires the entry's `secret`,
and `http://localhost:5173` must be in its `cors_origins`.

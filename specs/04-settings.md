# Spec 04 — Settings Section

**Status:** implemented · **Priority:** P1 · **Difficulty:** M · **Related:** [01-auth.md](01-auth.md), [05-multi-server.md](05-multi-server.md)

> **Note (2026-10-12):** shipped while this panel targeted docker-amneziawg. The implementation is backend-agnostic and carried over to shoes unchanged; AWG-specific wording below is historical.

## Goal

A `/settings` route that lets the operator change everything that today requires a rebuild or an env var. Three concerns share this page because they are all "panel knobs the user might change once a month":

1. **Servers** — list of registered AmneziaWG servers (URL + token). Add / edit / delete / reorder. Detailed in [05-multi-server.md](05-multi-server.md); this spec hosts the section.
2. **Authentication** — pick mode (none / passphrase), change passphrase, configure idle timeout. Detailed in [01-auth.md](01-auth.md).
3. **Appearance** — explicit theme override (currently only togglable in the sidebar), accent color (future), data unit preferences (binary vs. decimal byte counters), date format.

## Non-goals

- A general-purpose plugin or extension surface.
- Per-server display preferences (those live on the server detail / dashboard view, not in global settings).
- Account / user management — there are no user accounts in this phase (see `01-auth.md`).

## UX

Single page at `/settings`, full-width content area, organized as a vertical stack of `DataCard`s — each card is one settings section. No tabs, no nested routes. Scroll-anchored TOC on the right (≥1024 px viewport) for quick jumps; collapses on narrow viewports.

Sections, top to bottom:

1. **Servers** — the active-server picker + the full registry table with add/edit/delete row actions.
2. **Authentication** — mode chooser, "Change passphrase" button (mode = passphrase only), idle timeout slider.
3. **Appearance** — theme toggle (auto / dark / light), date format (relative / ISO 8601 / locale), byte units (binary 1024 / decimal 1000).
4. **About** — version, commit SHA, build date, link to the GitHub repo, link to API docs. Pure display, no inputs.

Every input is auto-saved on blur or change (no global "Save" button). Saving shows a transient inline confirmation under the affected field ("Saved · 2s ago"). This mirrors macOS System Settings behavior — fewer "did I save?" moments, easier to reason about.

Destructive actions (delete server, reset settings, clear stored credentials) require a typed-name confirmation prompt similar to GitHub. Uses a `ConfirmDestructive.vue` component that wraps a native `<dialog>` element.

## Architecture

### Pinia stores

Two new stores, plus the existing `useThemeStore` (currently a composable — promote to a Pinia store as part of this work so all settings live in one place).

**`useSettingsStore`** (`src/stores/settings.ts`) — appearance + display preferences. Setup-store form, returns every state piece explicitly. Persists to `localStorage` under `panel.settings.v1` via a `watch(state, persist, { deep: true })` side effect inside the store.

State:
- `theme: Ref<'auto' | 'dark' | 'light'>`
- `dateFormat: Ref<'relative' | 'iso' | 'locale'>`
- `byteUnits: Ref<'binary' | 'decimal'>`
- `idleTimeoutMinutes: Ref<number>`

Actions: only granular setters (`setTheme`, `setDateFormat`, ...). No `replaceAll` action — keeps mutations explicit, makes the audit log straightforward when we add one.

**`useAuthStore`** — already defined in `01-auth.md`. Reused here for the Authentication section.

**`useServerRegistryStore`** — defined in `05-multi-server.md`. Reused here for the Servers section.

### Composables vs. stores

Per `vue-pinia-best-practices`: state shared across the whole app (theme, server list, auth state) belongs in Pinia. Per-component or per-feature state (form draft, scroll position) stays in a `<script setup>` `ref()`.

`useTheme` becomes a thin compatibility shim over `useSettingsStore` until the next minor version, then deleted (one of the simpler refactors — flagged in the migration notes).

### Routes

```ts
{
  path: '/settings',
  name: 'settings',
  component: () => import('../views/SettingsView.vue'),
  meta: { requiresUnlock: true },
}
```

The `requiresUnlock` meta key is checked in the global navigation guard from `01-auth.md`. Set to `true` because settings expose mode-change UI that must not be reachable while the vault is locked.

### Components

```
src/views/
  SettingsView.vue                 thin composition surface, renders 4 sections
src/components/settings/
  SettingsServers.vue              section card: server registry table + actions
  SettingsAuth.vue                 section card: mode chooser, passphrase change, timeout
  SettingsAppearance.vue           section card: theme + format + units
  SettingsAbout.vue                section card: read-only metadata
  SettingsField.vue                wrapper: label + control + helper + "saved" indicator
  ConfirmDestructive.vue           reusable confirmation dialog
  ServerForm.vue                   add/edit server form (used inside SettingsServers)
```

Each section component is responsible for its own card layout and binds to its store via `storeToRefs` (avoid the destructuring-loses-reactivity gotcha from `vue-pinia-best-practices`).

Method-binding warning from the same skill: pass store actions through wrappers in templates (`@click="store.doThing"` or `@click="() => store.doThing(arg)"`), never bind without parentheses inside `v-on` for actions that read `this`. All our actions are setup-style arrow functions, so this is mainly a documented house rule.

### Field-saved indicator

A `SettingsField` wraps every input and tracks "saved at" timestamps so individual fields can show their own confirmation:

```vue
<SettingsField label="Theme" helper="Choose dark, light, or follow system">
  <select v-model="theme" @change="onSave">…</select>
</SettingsField>
```

`onSave` calls the store setter and sets a local `savedAt = Date.now()`. A `<Transition>` fades a "Saved" label in for 1.5 s.

### Persistence schema

Single key per store, versioned:

```ts
localStorage['panel.settings.v1'] = JSON.stringify({
  theme: 'dark',
  dateFormat: 'relative',
  byteUnits: 'binary',
  idleTimeoutMinutes: 15,
})
```

Future migrations bump to `v2` and provide a transform; never mutate the `v1` key in place. A `migrate` helper in `src/lib/migrations.ts` runs on app boot.

### Theme rework — detail

Today `useTheme` flips `data-theme` on `<html>`. After this spec:

- `useSettingsStore.theme` is the source of truth.
- A side effect (`watchEffect` in `main.ts`) writes `data-theme` based on:
  - `auto`: matches `prefers-color-scheme: dark` via `matchMedia`, updates on media-query change.
  - `dark`: forced dark.
  - `light`: forced light.
- The sidebar theme toggle becomes a 3-way switcher (sun / moon / auto icons).

### Form patterns

Use uncontrolled `<input>` + `@change` (not `v-model` with debouncers). Reasons:

- Auto-save on blur is the explicit contract — no need for two-way binding on every keystroke.
- Reduces watchers.
- Easier to add inline validation in the `@change` handler.

Multi-line forms (server add/edit) use `v-model` and a local draft `ref()`; commit-to-store happens on form submit only.

## Implementation steps

1. **Promote `useTheme` to `useSettingsStore`** with the four state fields, persistence, and the theme side-effect.
2. **Route + view** — register `/settings`, add nav item to the sidebar.
3. **`SettingsAppearance.vue`** first — simplest section, validates the `SettingsField` + auto-save pattern.
4. **`SettingsAbout.vue`** — read-only. Panel build info from Vite's `define` (`__APP_VERSION__`, `__GIT_SHA__`, build date). Server side renders `amneziawg_tools` and `amneziawg_go` from `useApi.fetchVersion()` (`GET /api/v1/version`) — cheaper than `/api/v1/server` and exists for exactly this purpose.
5. **`SettingsAuth.vue`** — needs `useAuthStore` from spec 01. If 01 is not done yet, ship 4 + 5 + about and add 1 + 2 (auth, servers) once those land.
6. **`SettingsServers.vue`** — composes with spec 05's `useServerRegistryStore`.
7. **`ConfirmDestructive.vue`** — used by 5 and 6.
8. **Migration script** for any user who already has `panel.theme` set under the old key.

The order is intentional: 1–4 ship UI improvements with no dependencies on other specs and give us the auto-save pattern. 5–7 land once 01 / 05 are in.

## Risks & open questions

- **Auto-save vs. multi-field forms.** Auto-save works well for single-field knobs. Server add/edit is multi-field and must validate before commit; we explicitly use a submit-button form there. Document this split in the components folder README so future contributors don't auto-save everything.
- **Field-level confirmation timing.** Showing "Saved 2s ago" requires a ticking timer; we use a single `useNowTimer` composable shared across all `SettingsField` instances to avoid N timers.
- **Settings reachable while locked.** The `requiresUnlock` meta protects against this, but the welcome flow needs to bypass that meta. Guard logic handles `to.meta.requiresUnlock && !auth.isReady → /unlock`.
- **About card data freshness.** Build info comes from Vite's `define` block populated at build time. For dev, falls back to `"dev"` strings.

## Acceptance criteria

- [ ] `/settings` reachable from the sidebar.
- [ ] Theme changes propagate instantly to the DOM (verify in dark↔light↔auto rotation).
- [ ] Date format and byte unit toggles update existing pages (peer cards, dashboard) without a refresh.
- [ ] Idle-timeout change is reflected by the auth store on the next idle event.
- [ ] Auto-save fires within 200 ms of `change`/`blur`; "Saved" indicator appears for ≤1.5 s.
- [ ] Reload preserves every setting.
- [ ] About card shows version, short SHA, build date, and a working link to the repo.
- [ ] Settings page renders correctly in both themes and at viewport widths 320 / 768 / 1280 px.
- [ ] All sections render correctly when the relevant store is empty / un-initialised.

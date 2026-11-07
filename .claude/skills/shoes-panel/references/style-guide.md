# Style Guide

## Design System

A routing console: near-black green-tinted surfaces, a dot-matrix "patch
board" texture, and a chartreuse "signal" accent — the colour of a live
route. Two themes.

### Color Palette

All colors are CSS custom properties in `src/assets/main.css`, switched by the
`data-theme` attribute on `<html>` (`main.ts` resolves `auto` from
`prefers-color-scheme`). Dark is the default.

**Surfaces and text:**

| Token | Dark | Light | Purpose |
|---|---|---|---|
| `--bg-deep` | `#070908` | `#f3f4ef` | Page background |
| `--bg-primary` | `#0b0e0c` | `#ffffff` | Sidebar; matches `theme-color` meta |
| `--bg-surface` | `#101411` | `#ffffff` | Card background |
| `--bg-elevated` | `#161b17` | `#f6f7f2` | Buttons, chips, inputs, bar tracks |
| `--bg-hover` | `#1c231d` | `#eceee6` | Hover state |
| `--text-primary` | `#e6eae3` | `#171a14` | Headings, values |
| `--text-secondary` | `#8c968a` | `#5b6356` | Labels, body |
| `--text-muted` | `#7f857e` | `#6a6f65` | Card titles, column headers, ages, axis labels, tertiary text (≥4.5:1 everywhere) |
| `--border` | `rgba(255,255,255,0.06)` | `rgba(0,0,0,0.08)` | Subtle borders, chart gridlines |
| `--shadow-card` | `0 2px 8px rgba(0,0,0,0.3)` | `0 1px 4px rgba(0,0,0,0.06)` | DataCard shadow |

**Accent:**

| Token | Dark | Light | Purpose |
|---|---|---|---|
| `--accent` | `#b8f34a` | `#48740e` | Primary interactive colour, download series, BrandMark |
| `--accent-dim` | `#8fc42a` | `#3f6212` | Darker accent variant |
| `--accent-glow` | `rgba(184,243,74,0.12)` | `rgba(72,116,14,0.08)` | Soft accent fill (active nav, badges) |
| `--accent-glow-strong` | `rgba(184,243,74,0.25)` | `rgba(72,116,14,0.16)` | Strong fill, glows |
| `--border-accent` | `rgba(184,243,74,0.22)` | `rgba(72,116,14,0.25)` | Accent borders, hover borders |
| `--texture-rgb` | `184, 243, 74` | `72, 116, 14` | Accent as bare RGB triplet for `rgba(var(--texture-rgb), a)` |

The light theme uses a dark olive instead of chartreuse, because chartreuse
on white fails contrast. When you need a tint at an opacity the tokens don't
cover, use `rgba(var(--texture-rgb), <alpha>)` rather than a literal.

**Status colors:**

| Token | Value | Purpose |
|---|---|---|
| `--online` | `#b8f34a` dark / `#48740e` light | Online / alive / live |
| `--offline` | `#4f584e` dark / `#9da596` light | Offline indicators |
| `--warning` | `#ffb224` dark / `#865e13` light | Upload series, reconnecting, warnings |
| `--danger` | `#ff4757` dark / `#bb2f3c` light | Errors, failed probes, destructive actions |
| `--danger-tint` / `--danger-border` | `#281918` / `#4c2122` dark, `#fbf1f2` / `#ecb9be` light | Error banners, danger buttons (opaque, so red text keeps ≥4.5:1) |
| `--scrim` | black 60% dark / ink 32% light | Behind modal dialogs and the drawer |

**Texture tokens:** `--grid-opacity` (0.07 dark / 0.12 light) and
`--glow-opacity` (0.04 / 0.03) drive the `body::before` dot grid (24 px pitch)
and the `body::after` corner glow, both tinted with `--texture-rgb`.

**Never hardcode colors in components.** Reference tokens.

### Traffic series convention

Download is always `--accent` (solid line, filled area); upload is always
`--warning` (dashed line). Legends repeat the solid/dashed distinction so the
series don't depend on colour alone.

### Typography

| Variable | Font | Weights | Use |
|---|---|---|---|
| `--font-display` | Outfit (variable, `'Outfit Variable'`), then Onest for Cyrillic | 300–700 | Headings, labels, buttons, body |
| `--font-mono` | IBM Plex Mono | 400–600 | Numbers, rates, addresses, listener labels, hostnames, timestamps |

Fonts are bundled with Fontsource (`@fontsource-variable/outfit`, `@fontsource/ibm-plex-mono` 400/500/600, imported in `main.ts`). Never add a font CDN: the hub's CSP is `font-src 'self'`, and the panel must work without third-party requests.

Size scale (component styles):

| Context | Size | Weight |
|---|---|---|
| Page title | `1.5rem` | 600 |
| Card title | `0.78rem` mono, uppercase, `0.08em` tracking, `--text-muted` | 600 |
| Labels / body | `0.78–0.85rem` | 400–500 |
| Data values | `0.72–0.82rem` mono | 400–500 |
| Live label, badges | `0.65–0.7rem` mono, uppercase | 500 |
| Hero numbers (rates) | `1.9rem` mono, `tabular-nums`, `-0.03em` tracking (1.5rem ≤ 480 px) | 500 |

Use `font-variant-numeric: tabular-nums` on numbers that update live so they
don't jitter.

### Spacing & Layout

| Token | Value |
|---|---|
| `--sidebar-width` | `260px` |
| `--radius` | `10px` |
| `--radius-sm` | `6px` |

- Card header `18px 24px 14px`, card body `24px`
- Main content `32px 40px`, max-width 1200 px (more on large monitors)
- Dashboard grid: `20rem 1fr`, gap 20 px, single column ≤ 900 px
- Component gaps 8–20 px via `gap`

Root font size steps up at 1920 / 2560 / 3440 px (17 / 19 / 21 px), so
rem-based sizes scale on big screens.

### Animations

Global keyframes in `main.css`:

| Keyframe | Effect | Use |
|---|---|---|
| `pulse-glow` | opacity 1 → 0.5 → 1, 2 s infinite | Live dots, status dots |
| `fade-in` | opacity + translateY(8 → 0), 0.4 s | Views and DataCards on mount |
| `slide-in-left` | opacity + translateX(-12 → 0) | Defined, currently unused |

`.fade-enter-active` / `.fade-leave-active` drive route transitions in
`App.vue`. Theme-dependent properties transition over `0.3s`.

**Reduced motion** is handled globally in `main.css`: under
`prefers-reduced-motion: reduce` it redefines `fade-in` and `slide-in-left`
as opacity-only, holds `pulse-glow` still, and drops the route transition's
translate. That only works for components that use these **global** keyframe
names: a scoped `@keyframes` copy gets renamed by Vue and escapes it. Component-
specific motion (the drawer's slide, band tweens) needs its own
`prefers-reduced-motion` rule.

## CSS Rules

### Scoped only

Every component uses `<style scoped>`. Global styles live only in
`assets/main.css` (tokens, resets, body texture, keyframes, `.page-*` chrome,
`.error-banner`).

### Class selectors

```css
/* Bad */
h1 { font-size: 2rem; }

/* Good */
.page-title { font-size: 2rem; }
```

### Focus rings

Buttons (`.ui-btn`) and every `input`, `select` and `textarea` share one ring,
`outline: 2px solid var(--accent); outline-offset: 2px` on `:focus-visible`; the
fields' rule is global in `main.css`. Don't take it off a field with
`outline: none` or swap it for an accent border: a field's border stays a
hairline (`src/assets/__tests__/focus-ring.spec.ts` fails on a scoped
`…input:focus { outline: none }`). A control drawn over a hidden input (a
switch) puts the ring on what it draws, and CodeMirror takes it on
`&.cm-focused`. Every other focusable (links, name buttons, summaries, tab stops)
gets the same ring by default from a zero-specificity `:where(a, button, summary,
[tabindex]):focus-visible` rule in `main.css`, so a component's own ring still wins;
the nav items draw it inset (`outline-offset: -2px`) because the phone bar's items
sit edge to edge, and so does a scrolling `<dialog>`, which Chromium makes a tab stop.

### Native controls

Each theme sets `color-scheme` (`dark` / `light`) beside its tokens, so the parts
the browser draws (unchecked radios and checkboxes, select popups) follow the theme.

### No inline styles (except dynamic)

Only use `:style` for truly dynamic values, like a bar width:

```vue
<span class="bar-fill" :style="{ width: `${(l.count / maxCount) * 100}%` }" />
```

### SVG and charts

- Inline SVG only; no icon or chart library.
- Use tokens directly in SVG attributes: `stroke="var(--accent)"`,
  `stop-color="var(--accent)"`. They follow the theme.
- Charts: fixed `viewBox`, `preserveAspectRatio="none"`, and
  `vector-effect: non-scaling-stroke` on lines (see TrafficChart).
- Icons: 14–18 px for nav/actions, 10–12 px inline; `stroke="currentColor"`,
  `stroke-width` 1.3–1.6, round caps and joins, `fill="none"`.
- Decorative SVGs get `aria-hidden="true"`; data charts get `role="img"` and
  an `aria-label`.

### Breakpoints

Use the ladder in SKILL.md (1024 / 900 / 768 / 600 / 540 / 480 down;
1920 / 2560 / 3440 up). Don't add new widths.

```css
@media (max-width: 900px) {
  .dashboard-grid { grid-template-columns: 1fr; }
}
```

## Theme Considerations

Test every new component in both themes:

1. **Card contrast** — `--bg-surface` is white in light mode; use
   `--bg-elevated` for inner elements (bar tracks, chips) to separate them.
2. **Accent on light** — the light accent is dark olive. Text on an accent
   fill needs to work for both `#b8f34a` and `#48740e`; check it.
3. **Borders** — `--border` is faint by design; use `--border-accent` for
   emphasis.
4. **Shadows** — DataCard's `--shadow-card` covers it; don't add more.
5. **Glow** — `--accent-glow` is subtle in light mode; never rely on glow
   alone to show state.
6. **Text hierarchy** — primary → secondary → muted all clear 4.5:1 in both
   themes; muted is the quietest *text*, not decoration. Each theme composes
   its own status colours (light amber and red are darker).

# Style Guide

## Design System

The panel uses an industrial command-center aesthetic with two themes.

### Color Palette

All colors are defined as CSS custom properties in `src/assets/main.css` and
switch automatically via `data-theme` attribute on `<html>`.

**Semantic tokens** (use these in components):

| Token | Dark | Light | Purpose |
|---|---|---|---|
| `--bg-deep` | `#060a12` | `#f0f2f5` | Page background |
| `--bg-primary` | `#0a0e17` | `#ffffff` | Sidebar background |
| `--bg-surface` | `#0f1520` | `#ffffff` | Card background |
| `--bg-elevated` | `#151d2b` | `#f5f7fa` | Button/chip/input background |
| `--bg-hover` | `#1a2436` | `#edf0f4` | Hover state |
| `--accent` | `#00d4aa` | `#00a88a` | Primary interactive color |
| `--accent-dim` | `#00a88a` | `#008c72` | Darker accent variant |
| `--accent-glow` | `rgba(0,212,170,0.15)` | `rgba(0,168,138,0.08)` | Soft accent fill |
| `--accent-glow-strong` | `rgba(0,212,170,0.3)` | `rgba(0,168,138,0.15)` | Strong accent fill |
| `--text-primary` | `#e2e8f0` | `#1a202c` | Headings, important text |
| `--text-secondary` | `#8492a6` | `#5a6577` | Body text, labels |
| `--text-muted` | `#4a5568` | `#a0aec0` | Tertiary text, timestamps |
| `--border` | `rgba(255,255,255,0.06)` | `rgba(0,0,0,0.08)` | Subtle borders |
| `--border-accent` | `rgba(0,212,170,0.2)` | `rgba(0,168,138,0.25)` | Accent borders |
| `--shadow-card` | `0 2px 8px rgba(0,0,0,0.3)` | `0 1px 4px rgba(0,0,0,0.06)` | Card shadow |

**Status colors** (same in both themes):

| Token | Value | Purpose |
|---|---|---|
| `--online` | Same as `--accent` | Online indicators |
| `--warning` | `#ffb224` | TX traffic, medium severity |
| `--danger` | `#ff4757` | Errors, high severity, >90% usage |
| `--offline` | `#4a5568` / `#a0aec0` | Offline indicators |

**Never use hardcoded colors in components.** Always reference variables.

### Typography

Two font families loaded from Google Fonts:

| Variable | Font | Weight | Use |
|---|---|---|---|
| `--font-display` | Outfit | 300-700 | Headings, labels, buttons, body |
| `--font-mono` | IBM Plex Mono | 400-600 | Data, numbers, keys, addresses, code |

**Size scale** (component styles, not global):

| Context | Size | Weight |
|---|---|---|
| Page title | `1.5rem` | 600 |
| Card title | `0.72rem` (mono, uppercase, tracked) | 600 |
| Body text / labels | `0.82-0.85rem` | 400-500 |
| Data values | `0.76-0.78rem` (mono) | 400-500 |
| Badges / chips | `0.65-0.7rem` (mono, uppercase) | 500-600 |
| Stat numbers (large) | `1.1-1.6rem` (mono) | 600 |

### Spacing & Layout

| Token | Value |
|---|---|
| `--sidebar-width` | `260px` |
| `--radius` | `10px` |
| `--radius-sm` | `6px` |

Standard paddings:
- Card body: `20px`
- Card header: `16px 20px 12px`
- Page content: `32px 40px`
- Component gaps: `8-16px` (use `gap` in flexbox/grid)

### Animations

Defined globally in `main.css`:

| Keyframe | Effect | Duration | Use |
|---|---|---|---|
| `pulse-glow` | Opacity 1→0.5→1 | 2s infinite | Online dots, live indicators |
| `fade-in` | Opacity 0→1 + translateY(8→0) | 0.4s | View/card entrance |
| `slide-in-left` | translateX(-12→0) | — | Sidebar items |

Vue transition class: `.fade-enter/leave-active` for page transitions.

Components that change with live data should use `transition` property:
- Quick changes (theme switch): `0.3s`
- Gauge arcs, stats: `0.6s ease`

## CSS Rules

### Scoped Only

Every component uses `<style scoped>`. Global styles live exclusively in
`assets/main.css`.

### Class Selectors

Use class selectors, not element selectors in scoped CSS:

```css
/* Bad */
h1 { font-size: 2rem; }

/* Good */
.page-title { font-size: 2rem; }
```

### No Inline Styles (except dynamic)

Static styles go in `<style scoped>`. Only use `:style` for truly dynamic
values like gauge arc angles or computed colors:

```vue
<div class="gauge-ring" :style="arcStyle(g.percent, g.color)">
```

### Mobile Breakpoints

Two breakpoints used:
- `768px` — sidebar collapses to top bar, grids go single-column
- `900px` — dashboard grid goes single-column, table columns hide

Pattern:

```css
@media (max-width: 768px) {
  .detail-grid { grid-template-columns: 1fr; }
}
```

## Theme Considerations

When adding a new component, test it in both themes. Key things to check:

1. **Card backgrounds** — `--bg-surface` is white in light mode, so inner
   elements using `--bg-elevated` provide contrast
2. **Borders** — `--border` is barely visible in both themes by design;
   use `--border-accent` for emphasis
3. **Shadows** — `--shadow-card` on DataCard handles this; don't add extra
   shadows
4. **Glow effects** — `--accent-glow` is subtle in light mode; don't rely on
   glow alone for visibility
5. **Text hierarchy** — `--text-primary` → `--text-secondary` → `--text-muted`
   has good contrast in both themes

## SVG Icons

All icons are inline SVGs within component templates. No icon library.
Conventions:

- `width/height` of `14-18px` for nav/action icons, `10-12px` for inline icons
- `stroke="currentColor"` to inherit text color
- `stroke-width="1.3-1.5"`, `stroke-linecap="round"`, `stroke-linejoin="round"`
- `fill="none"` (stroke-based icons, not filled)

When adding a new icon, draw it as inline SVG following these conventions. Keep
it simple — these are utilitarian, not decorative.

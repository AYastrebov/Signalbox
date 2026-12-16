---
name: Signalbox
description: A quiet routing console for the shoes proxy, where live routes light up in chartreuse on a dark patch board.
colors:
  accent: "#b8f34a"
  accent-dim: "#8fc42a"
  accent-glow: "rgba(184, 243, 74, 0.12)"
  accent-glow-strong: "rgba(184, 243, 74, 0.25)"
  border-accent: "rgba(184, 243, 74, 0.22)"
  on-accent: "#0b0e0c"
  bg-deep: "#070908"
  bg-primary: "#0b0e0c"
  bg-surface: "#101411"
  bg-elevated: "#161b17"
  bg-hover: "#1c231d"
  text-primary: "#e6eae3"
  text-secondary: "#8c968a"
  text-muted: "#7f857e"
  border: "rgba(255, 255, 255, 0.06)"
  warning: "#ffb224"
  danger: "#ff4757"
  danger-tint: "#281918"
  danger-border: "#4c2122"
  accent-light: "#48740e"
  accent-dim-light: "#3f6212"
  accent-glow-light: "rgba(72, 116, 14, 0.08)"
  accent-glow-strong-light: "rgba(72, 116, 14, 0.16)"
  border-accent-light: "rgba(72, 116, 14, 0.25)"
  on-accent-light: "#ffffff"
  bg-deep-light: "#f3f4ef"
  bg-surface-light: "#ffffff"
  bg-elevated-light: "#f6f7f2"
  bg-hover-light: "#eceee6"
  text-primary-light: "#171a14"
  text-secondary-light: "#5b6356"
  text-muted-light: "#6a6f65"
  warning-light: "#865e13"
  danger-light: "#bb2f3c"
  danger-tint-light: "#fbf1f2"
  danger-border-light: "#ecb9be"
  border-light: "rgba(0, 0, 0, 0.08)"
typography:
  display:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "1.9rem"
    fontWeight: 500
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  headline:
    fontFamily: "Outfit, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    letterSpacing: "-0.02em"
  title:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "0.78rem"
    fontWeight: 600
    letterSpacing: "0.08em"
  body:
    fontFamily: "Outfit, sans-serif"
    fontSize: "0.85rem"
    fontWeight: 400
  data:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "0.76rem"
    fontWeight: 400
    fontFeature: "tnum"
  label:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "0.7rem"
    fontWeight: 500
    letterSpacing: "0.06em"
rounded:
  sm: "6px"
  md: "10px"
  pill: "999px"
spacing:
  gap-sm: "8px"
  gap-md: "12px"
  gap-lg: "20px"
  card: "24px"
  page: "32px 40px"
  sidebar: "260px"
components:
  card:
    backgroundColor: "{colors.bg-surface}"
    rounded: "{rounded.md}"
    padding: "{spacing.card}"
  button-secondary:
    backgroundColor: "{colors.bg-surface}"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    padding: "8px 14px"
    height: "40px"
  button-secondary-hover:
    backgroundColor: "{colors.bg-hover}"
    textColor: "{colors.text-primary}"
  button-tinted:
    backgroundColor: "{colors.accent-glow}"
    textColor: "{colors.accent}"
    rounded: "{rounded.sm}"
    padding: "8px 16px"
    height: "40px"
  button-solid:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.sm}"
    padding: "10px 16px"
    height: "44px"
  input:
    backgroundColor: "{colors.bg-surface}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
    height: "40px"
  chip:
    textColor: "{colors.accent}"
    rounded: "{rounded.pill}"
    padding: "1px 8px"
    typography: "{typography.label}"
  nav-item:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    padding: "10px 12px"
  nav-item-active:
    backgroundColor: "{colors.accent-glow}"
    textColor: "{colors.accent}"
---

# Design System: Signalbox

## Overview

**Creative North Star: "The Patch Board"**

The panel is a patch board for routes. Near-black, faintly green surfaces carry a 24 px dot matrix like the holes of a board, and live routes are patched across it in a single chartreuse. The routes are listeners through rules and groups to exits. When nothing is happening, the board is dark and still. When a connection is live, a selector is chosen or a stream is open, that state, and only that state, lights up.

The mood is quiet, precise and instrument-like. Data reads as instrument readings: numbers, addresses, hostnames and rates in IBM Plex Mono with tabular figures, so live values update without jitter. Chrome steps back into muted greys, and labels sit in small uppercase mono. Expression lives in exact details (a hairline border, a 3 px active-nav indicator, a dashed upload line), never in decoration. The light theme is the same board in daylight. Chartreuse fails contrast on white, so it becomes a field olive.

The system serves an operator checking a proxy, often from a phone over a bad link. Density is moderate, and every view must hold at 375 px and in both themes.

**Key Characteristics:**
- One accent, reserved for live, active or selected state.
- Mono for every machine value; Outfit for every human word.
- Depth from tonal steps and hairlines; one soft shadow, on cards only.
- A dark default with a full light theme; neither is an afterthought.
- State always carries text or shape as well as colour.

## Colors

A green-black console palette with one chartreuse signal, plus amber and red kept strictly for status.

### Primary
- **Live-Route Chartreuse** (#b8f34a): the signal colour in the dark theme. Used for live and active state (the active nav item, the selected selector member, a "Live" badge), the download series, route-flow bands and exits, links on hover, and the BrandMark. Tints of it (accent-glow at 12%, accent-glow-strong at 25%, border-accent at 22%) fill active backgrounds and draw accent borders.
- **Field Olive** (#48740e): the same role in the light theme, a deeper olive chosen because chartreuse on white fails contrast; dark enough to keep 4.5:1 on the light hover fill too. Its tints are lighter (8% and 16% fills, a 25% border).
- **Chartreuse Dim** (#8fc42a / light #3f6212): the pressed or secondary step of the accent, used rarely.

### Neutral
- **Board Black** (#070908 / light Paper Ash #f3f4ef): the page background behind everything, carrying the dot texture.
- **Panel Black** (#0b0e0c / light #ffffff): the sidebar, and the `theme-color` meta.
- **Card Graphite** (#101411 / light #ffffff): cards and the default control surface.
- **Raised Graphite** (#161b17 / light #f6f7f2): inner elements inside a card, such as chips, bar tracks, table headers and the drawer's JSON well.
- **Hover Graphite** (#1c231d / light #eceee6): the hover fill for rows, nav items and secondary buttons.
- **Signal White** (#e6eae3 / light #171a14): headings, values, primary text.
- **Lichen Grey** (#8c968a / light #5b6356): labels, body copy, secondary text.
- **Moss Grey** (#7f857e / light #6a6f65): card titles, column headers, axis labels, ages, empty states, idle labels. The quietest text level, but still text: at least 4.5:1 on every surface. Hover and selected fills are lighter (dark) or darker (light) than a surface, so rows that take one (Connections) lift Moss Grey text to Lichen Grey in that state. Purely decorative strokes (idle outlines, gridlines) use Hairline instead.
- **Hairline** (6% white / light 8% black): every border and gridline.

### Status
- **Amber** (#ffb224 / light Burnt Amber #865e13): the upload series, reconnecting state, warnings. The light value is composed for white and the light hover fill (4.5:1 on both); the dark amber is 1.8:1 on white.
- **Alarm Red** (#ff4757 / light Brick Red #bb2f3c): errors, failed probes, REJECT, destructive actions. The light value keeps 4.5:1 on the hover fill, where the Close all button and hovered rows put it.
- **Alarm Tint** (#281918 / light #fbf1f2) with **Alarm Edge** (#4c2122 / light #ecb9be): error banners and danger buttons. Opaque, not translucent, so red text on them keeps at least 4.5:1 over any background.
- **Scrim** (black at 60% / light ink at 32%): behind modal dialogs and the details drawer.

### Named Rules
**The One Signal Rule.** Chartreuse (olive in light) means live, active or selected. It never decorates a resting surface, and a screen with nothing live should be almost colourless.

**The Readable Quiet Rule.** Every text colour, including the muted level and the status colours, clears 4.5:1 on every surface it can sit on, in both themes. Each theme composes its own status values; neither borrows the other's.

**The Paired Signal Rule.** Colour is never the only carrier of state. Every status colour comes with text or a shape: a "Live" label, a hatched REJECT, a dashed upload line, a ring for failed and a dash for timeout.

**The Download/Upload Rule.** Download is always the accent, as a solid line or filled area; upload is always amber, as a dashed line. No exceptions across charts, bars and rates.

## Typography

**Display Font:** Outfit, variable build, with Onest for Cyrillic (and sans-serif)
**Label/Mono Font:** IBM Plex Mono 400/500/600 (with monospace)

All are bundled through Fontsource (`main.ts`), never loaded from a font CDN. Outfit has no Cyrillic, so Onest (variable), a geometric grotesque drawn for Cyrillic and close to Outfit in weight and x-height, follows it in `--font-display` and draws only the letters Outfit lacks. Plex Mono covers Cyrillic itself. Russian copy runs 20–40% longer than English; layouts are checked at 375 px in both languages.

**Character:** Outfit is the human voice: round, open and calm, for headings, labels and buttons. IBM Plex Mono is the machine voice: every number, address, hostname, rate, timestamp and listener label. The split tells the operator at a glance what they wrote and what the proxy reported.

### Hierarchy
- **Display** (Plex Mono 500, 1.9rem, −0.03em, tabular figures): hero readings, such as the current download and upload rates. Steps down to 1.5rem at 480 px and below.
- **Headline** (Outfit 600, 1.5rem, −0.02em, balanced wrapping): page titles and auth-screen tasks, one per view.
- **Title** (Plex Mono 600, 0.78rem, 0.08em tracking, uppercase, Moss Grey): card titles such as TRAFFIC and ROUTE FLOW; quiet section labels.
- **Body** (Outfit 400–500, 0.78–0.87rem): labels, descriptions, nav items, buttons.
- **Data** (Plex Mono 400–500, 0.72–0.82rem, tabular figures): values in tables, rows, breadcrumbs and drawers.
- **Label** (Plex Mono 500, 0.65–0.7rem, 0.06em, uppercase): live badges, column headers, status chips.

### Named Rules
**The Machine Voice Rule.** Anything the proxy reports (bytes, rates, IPs, hosts, ids, listener names, timestamps) is set in Plex Mono. Anything the operator reads as an instruction or label is Outfit.

**The Steady Number Rule.** Numbers that update live use tabular figures, so columns never jitter as values change.

## Layout

A fixed 260 px sidebar on the left and a content column up to 1200 px wide, padded 32 px by 40 px (28 px at 1024 px and below). Views stack full-width cards with 20 px gaps. The dashboard uses a 20rem side column plus a fluid main column, collapsing to one column at 900 px. Grids auto-fit with `minmax(min(N, 100%), 1fr)` so nothing ever scrolls sideways. Inside cards, gaps of 8–12 px separate items, the header pads 18/24/14 px, and the body pads 24 px.

On big screens the root font size steps up at 1920, 2560 and 3440 px (17, 19, 21 px) and the content column widens, so rem-based layouts scale rather than stranding a small column. At 768 px and below the sidebar becomes a fixed top bar that fits 360 px without scrolling: in the hub the mark and five named items (Dashboard, Listeners, Users, Activity, More), in direct mode the mark, the five views as icons and More. Tables become stacked cards at 600 px.

**The Fixed Ladder Rule.** Breakpoints are 1024 / 900 / 768 / 600 / 540 / 480 down and 1920 / 2560 / 3440 up. Pick the nearest; never invent a width.

**The Thumb Rule.** On touch screens every control is at least 44 by 44 px, and nothing widens the page past 375 px. "Touch" means `(max-width: 768px), (pointer: coarse)`, because width alone doesn't reveal the input method. Compact links (chips, titles, names) keep their look and take the `.touch-target` class, an invisible 44 px hit area.

## Elevation & Depth

Depth is tonal, not lifted. Surfaces step from Board Black (page) to Panel Black (sidebar) to Card Graphite (cards) to Raised Graphite (inner elements) to Hover Graphite (hover). Hairline borders separate them, and a faint chartreuse dot grid and corner glow sit behind everything. Exactly one shadow exists: a soft one under content cards. Glow is reserved for live state: the active-nav indicator, a focused node in the route flow.

### Shadow Vocabulary
- **Card rest** (`box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3)`; light `0 1px 4px rgba(0, 0, 0, 0.06)`): content cards only.
- **Signal glow** (`box-shadow: 0 0 8px` accent-glow-strong): the active-nav indicator and live elements; never on resting surfaces.

### Named Rules
**The Tonal Depth Rule.** A new layer is a tonal step plus a hairline, not a new shadow. Cards keep their one soft shadow, and nothing else gets one.

**The Glow Means Live Rule.** Glow appears only where something is live or focused, and always alongside text or shape.

## Shapes

A gently rounded, hairline-bordered language. Cards and large containers use a 10 px radius. Controls (buttons, inputs, selects, nav items, menus) use 6 px. Badges, chips and status pills are fully rounded (999 px). Borders are 1 px Hairline, and they turn into an accent border (border-accent) for emphasis or selection. Recurring geometry comes from the board metaphor: small round status dots, thin 3–4 px bars on dark tracks, cubic route bands, and a hatched pattern for REJECT.

## Components

All components are **hairline and exact**: thin borders, small radii and quiet fills. State shows through an accent border or tint, never through bulk.

### Buttons
One shared set in `main.css`: `.ui-btn` (secondary) with `--tinted`, `--solid`, `--danger`, `--destructive`, `--ghost` and `--small` modifiers. Components don't define their own button looks; a local class may only place a button (grid area, position).

- **Shape:** gently rounded (6 px); 40 px tall on desktop (32 px small) and 44 px on touch screens.
- **Background:** one tonal step above what it sits on, through `--btn-bg`. Cards, group cards and dialogs set Raised Graphite; the server form's elevated panel sets Card Graphite; the page default is Card Graphite.
- **Secondary (default):** Card Graphite fill, a Hairline border, Lichen Grey Outfit 500 at 0.82rem. Hover moves to Hover Graphite with Signal White text.
- **Tinted (primary in cards and forms):** an accent-glow fill, a border-accent border and accent text. Hover deepens to accent-glow-strong.
- **Solid (sign-in and onboarding only):** an accent fill with on-accent text, Outfit 600, 44 px; disabled at 50% opacity.
- **Danger (`--danger`):** secondary styling with Alarm Red text, for an action that opens a confirmation (Close all…).
- **Destructive (`--destructive`):** Alarm Tint fill with an Alarm Edge border, for the action that actually destroys (the confirm button, Close connection). Hover strengthens the border, never the fill.
- **Ghost (`--ghost`):** no frame, accent label, for text-weight actions beside other controls (Clear filters).
- **Toggle groups:** segmented buttons that share a Hairline frame; the pressed one takes the tinted treatment and exposes `aria-pressed`.

### Chips
- **Style:** pill-shaped; a border-accent or Hairline border, Label type in accent or Lichen Grey; transparent or a faint accent-glow fill.
- **State:** a selected or active chip takes the tinted fill; REJECT chips are hatched with Alarm Red text.

### Cards / Containers
- **Corner Style:** 10 px.
- **Background:** Card Graphite.
- **Shadow Strategy:** the single card shadow (see Elevation & Depth).
- **Border:** 1 px Hairline.
- **Internal Padding:** a header of 18/24/14 px with a Title-style caption and optional actions on the right, a Hairline divider, and a 24 px body. Every content section is a card.

### Inputs / Fields
- **Style:** Card Graphite fill, Hairline border, 6 px radius, 8–12 px padding, 40 px tall (44 px on phones); Plex Mono for technical values such as URLs, search terms and secrets.
- **Focus:** the buttons' ring, a 2 px accent outline 2 px out, while the border stays a Hairline; no glow. Checkboxes, radios, switches (on the track) and the YAML editor take the same ring, and so do links and every other focusable by default (inset on the nav items and on a scrolling dialog). Accent is at least 4.7:1 against every surface in both themes, above the 3:1 WCAG 2.2 asks of a focus indicator. Browsers show a text field's `:focus-visible` on any focus, a click included.
- **Error / Disabled:** an error message in Alarm Red below the field, tied with `aria-describedby`; disabled at 50% opacity.

### Navigation
- **Style:** Outfit 450 at 0.87rem in Lichen Grey with an 18 px line icon; 10/12 px padding, 6 px radius.
- **Hover:** a Hover Graphite fill with Signal White text.
- **Active:** an accent-glow fill, accent text, and a 3 px accent indicator on the sidebar's edge with a soft signal glow.
- **Groups (hub):** the sidebar is ordered by job. Dashboard, Listeners and Users come first; the live views sit under a small uppercase Activity heading; the detailed config pages sit under Advanced, whose heading is a switch with a chevron, closed until asked for or until one of its pages is open (then it stays open). Closed over the open page, the heading takes the accent.
- **Mobile:** at 768 px and below the sidebar becomes a fixed top bar. The hub's has five items with their names under the icons at 0.7rem (Dashboard, Listeners, Users, Activity, More), at least 44 px each; Activity folds the live views into one item, and the Advanced pages, Settings, the theme toggle, sign-out and the stream status share More. Direct mode's bar is its five views as 44 px icon items with `aria-label`s, and More. The bar never scrolls.
- **Phone menus:** each folded item is a disclosure button (`aria-expanded`, `aria-controls`) that drops a panel below the bar at its right edge: Raised Graphite, a Hairline border, the 10 px radius and no shadow, with labelled 44 px items (a group's under its small uppercase heading, as in the sidebar). One is open at a time; Escape returns focus to its button, and a tap outside, Tab past the end or navigating closes it. The item that holds the current page takes the active treatment, and its label names the page.

### Row Menus
An entries row keeps its primary action in sight (Edit, or Adopt) and puts the rest behind one **More** button (`ActionMenu`): a secondary button with a chevron that turns over while open. The menu is the phone menus' panel (Raised Graphite, a Hairline border, the 10 px radius, no shadow), opened in the top layer beside its button and kept 8 px inside the viewport, flipping above near the bottom edge. Items are Lichen Grey Body text with the Hover Graphite fill on hover and focus and the accent ring inset; 44 px on touch, 36 px on a desk. An unavailable item stays in place at half opacity with its reason in Moss Grey below it; the destructive one comes last, after a Hairline separator, in Alarm Red. Desk and phone use the same menu.

### Auth Screens
Sign-in, unlock and onboarding share one composition. A single card (480 px max) holds the **brand lockup**: the sidebar's mark tile plus "signalbox / PANEL FOR SHOES", left-aligned. It's a signature, not a heading. Below it comes the **task as the `<h1>`** in the Headline role ("Sign in", "Panel locked", the onboarding step), then a Body lead in Lichen Grey, then the form. The product name is never the `<h1>`, and no icon tile stacks above a title.

### Route Flow (signature)
The board metaphor drawn literally. Listeners on the left, groups in the middle, exits on the right, joined by translucent chartreuse cubic bands whose width is live bytes/s or connection count. Hovering or focusing a node brightens and thickens its bands and dims the rest. Idle listeners are dashed hollow outlines. REJECT is hatched red. At 1024 px and below, and on any touch screen, it becomes ranked lists with thin bars: the diagram's nodes are too close for 44 px targets, and beside the sidebar its labels shrink past reading.

### Live Indicators
A small round dot plus an uppercase mono label: accent with "Live", amber with "Reconnecting", red with "Offline". Live dots pulse gently (opacity 1 → 0.5 over 2 s), and the pulse stops under reduced motion.

## Landing page

`site/` is the panel's world at reading size, not a second system. It is the board at night (the dark tokens) for the hero, the route board, install and footer, and the same board in daylight (the light tokens, with the dot grid) for the sections between. Its own values live at the top of `site/style.css`:

- **Type ramp:** `--fs-xs` 0.8rem, `--fs-sm` 0.9rem, `--fs-ui` 1rem, `--fs-body` 1.0625rem, `--fs-lead` 1.15rem, `--fs-title` 1.6rem, `--fs-h2` clamp(1.9rem, 3.8vw, 3.1rem) and `--fs-h1` clamp(2.6rem, 6.6vw, 5.4rem), stepping to clamp(2.2rem, 11vw, 2.6rem) at 600 px. Larger than the panel's, because people read this page rather than work in it. Use a step; don't add a size.
- **Big screens:** the panel's steps. At 1920, 2560 and 3440 px the root size goes to 17, 19 and 21 px and the column widens (1400, 1640, 1960 px), so the page grows instead of sitting small in the middle.
- **Colours:** the panel's tokens, except a lighter Lichen (`#a3ada0`) and an opaque hairline (`#29322a` / `#d9dcd1`), so body copy and rules hold up at reading size on the plain ground.
- **The rail:** the "No change goes live" steps are a line with a signal at each stop, drawn as an 8 px accent rail with ring stops and a dashed siding for going back. It's the board metaphor, not a side-tab accent, and it stays.

## Do's and Don'ts

### Do:
- **Do** use the theme tokens for every colour, and `rgba(var(--texture-rgb), α)` for a tint the tokens don't cover.
- **Do** set every value the proxy reports in Plex Mono with tabular figures.
- **Do** pair every status colour with text or a shape (label, ring, dash, hatch, dashed line).
- **Do** build new sections as cards: 10 px radius, a Title-style caption, a 24 px body.
- **Do** check every new component in both themes and at 375, 768 and 1280 px.
- **Do** keep motion short (0.2 s state changes, 0.4 s fade-in on mount, 0.6 s band and bar width tweens) and respect reduced motion.
- **Do** keep the browser's own surfaces in the palette: text selection in a strong accent tint, an accent caret, Moss Grey placeholders, thin Moss Grey scrollbars, and native controls in the theme's `color-scheme` (set globally in `main.css`).

### Don't:
- **Don't** use the accent on resting surfaces or as decoration; it means live, active or selected.
- **Don't** add shadows beyond the single card shadow; make depth with a tonal step and a hairline.
- **Don't** hardcode hex or rgb values in components.
- **Don't** set human-facing labels in mono, or machine values in Outfit.
- **Don't** invent breakpoints outside the ladder, or ship a control under 44 px on phones.
- **Don't** use chartreuse on a white background; the light theme's olive exists for contrast.

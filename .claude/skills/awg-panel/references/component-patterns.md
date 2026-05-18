# Component Patterns & Reuse Guide

## Component Hierarchy

Components follow a three-tier system:

1. **Common** (`components/common/`) — Reusable primitives used across features.
   These have generic props and no domain knowledge.
2. **Feature** (`components/<feature>/`) — Domain-specific components grouped
   by feature area (dashboard, peers, sidebar).
3. **Views** (`views/`) — Route-level composition surfaces. Thin wrappers that
   wire composables to feature components.

## Reusable Common Components

### DataCard

The foundational card wrapper. Use it for every content section — never write
raw card markup.

```vue
<DataCard title="Section Title">
  <template #header-actions>
    <!-- Optional: buttons, badges, status indicators -->
  </template>
  <!-- Card body content -->
</DataCard>
```

**Props:**
- `title?: string` — uppercase mono label in the card header

**Slots:**
- `default` — card body content (padded 20px)
- `header-actions` — right-aligned header area

The card provides: background, border, border-radius, box-shadow, fade-in
animation, and theme-aware transitions. It uses `var(--shadow-card)` which
changes between dark and light themes.

### StatusBadge

Online/offline status pill with animated glow dot.

```vue
<StatusBadge :online="isOnline(peer.latest_handshake)" />
<StatusBadge :online="true" label="Connected" />
```

**Props:**
- `online: boolean` — determines color (teal/grey) and dot animation
- `label?: string` — overrides default "Online"/"Offline" text

Use this wherever connection state needs to be shown. The green dot pulses
via the global `pulse-glow` keyframe.

### TrafficDisplay

Formatted RX/TX byte counters with directional arrow icons.

```vue
<TrafficDisplay :rx="stats.transfer_rx" :tx="stats.transfer_tx" />
<TrafficDisplay :rx="rx" :tx="tx" compact />
```

**Props:**
- `rx: number` — bytes received
- `tx: number` — bytes transmitted
- `compact?: boolean` — horizontal layout instead of vertical

RX is teal (`--accent`), TX is amber (`--warning`). Values are formatted
through `formatBytes()`.

## Creating a New Feature Component

### File Location

```
src/components/<feature-name>/MyComponent.vue
```

Group by feature, not by type. A "logs" feature gets `components/logs/`,
not mixing log components into `common/`.

### Template

```vue
<script setup lang="ts">
import { computed } from 'vue'
import type { MyType } from '../../types/api'
import DataCard from '../common/DataCard.vue'

const props = defineProps<{
  data: MyType
  // Always use type-based defineProps, not runtime validation
}>()

// Derive all display values with computed
const formattedValue = computed(() => formatSomething(props.data.value))
</script>

<template>
  <DataCard title="My Section">
    <div class="my-component">
      <span class="label">Field</span>
      <span class="value mono">{{ formattedValue }}</span>
    </div>
  </DataCard>
</template>

<style scoped>
.my-component {
  /* Use CSS variables, not hardcoded colors */
  color: var(--text-primary);
  font-family: var(--font-display);
}

/* Class selectors only — no element selectors */
.label {
  color: var(--text-secondary);
  font-size: 0.82rem;
}

.value {
  color: var(--text-primary);
  font-weight: 500;
}

/* Data values always get mono font */
.mono {
  font-family: var(--font-mono);
  font-size: 0.78rem;
}
</style>
```

### Key Patterns

**Info rows** — Label/value pairs displayed horizontally:

```vue
<div class="info-row">
  <span class="info-label">Address</span>
  <span class="info-value mono">{{ peer.address }}</span>
</div>
```

Standard sizing: label at `0.82rem` in `--text-secondary`, value at `0.85rem`
in `--text-primary` with `font-weight: 500`.

**Param chips** — Small tagged values in a flex-wrap grid:

```vue
<div class="params-grid">
  <div class="param-chip">
    <span class="param-key">KEY</span>
    <span class="param-val">value</span>
  </div>
</div>
```

Used in ServerInfoCard for AWG parameters. Chips use `--bg-elevated` background
and `--font-mono` at `0.72rem`.

**Circular gauges** — Percentage displays using `conic-gradient`:

```typescript
function arcStyle(pct: number, color: string) {
  const clamped = Math.min(100, Math.max(0, pct))
  return {
    background: `conic-gradient(${color} ${clamped * 3.6}deg, var(--gauge-track) ${clamped * 3.6}deg)`,
  }
}
```

Used in SystemStatsCard. Color thresholds: teal < 70%, amber 70-90%, red > 90%.

**Action buttons** — Two variants:

```vue
<button class="action-btn">Default</button>
<button class="action-btn primary">Primary</button>
```

Default: `--bg-elevated` background, `--text-secondary` text.
Primary: `--accent-glow` background, `--accent` text.
Both get `--border-accent` on hover.

## View Composition Patterns

### Page Header

Every view starts with the same header structure:

```vue
<header class="page-header">
  <h1 class="page-title">Page Name</h1>
  <p class="page-subtitle">Short description or summary stats</p>
</header>
```

### Error Handling

Display API errors with the `.error-banner` class:

```vue
<div v-if="loadError" class="error-banner">
  {{ loadError }}
</div>
```

### Loading States

Use skeleton cards while data loads:

```vue
<MyCard v-if="data" :data="data" />
<div v-else class="skeleton-card" />
```

### Data Fetching Pattern

Views call composables in `onMounted` and store results in `ref`:

```vue
const data = ref<DataType | null>(null)
const loadError = ref<string | null>(null)

onMounted(async () => {
  try {
    data.value = await fetchData()
  } catch (e) {
    loadError.value = (e as Error).message
  }
  connect()  // Start WebSocket if needed
})
```

### Live Stats Integration

Views that need real-time data use `useWebSocket()`:

```vue
const { tunnels, system, connected, connect } = useWebSocket()

// Match peer to tunnel stats by public_key
const liveStats = computed(() => {
  for (const t of tunnels.value) {
    const match = t.peers.find(p => p.public_key === peer.value?.public_key)
    if (match) return match
  }
  return null
})
```

## Split Rules

Split a component when:

- It renders **2+ independent data sections** (e.g., server info + tunnel stats)
- A section is **reused** in multiple views (→ move to `common/`)
- Template exceeds ~120 lines
- The component fetches data AND renders complex UI (split into view + feature component)

Do NOT split:
- Small cards with a single data section — keep as one component
- Components that would need 5+ props just to pass data through

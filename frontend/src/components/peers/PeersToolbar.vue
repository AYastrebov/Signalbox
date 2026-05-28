<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted } from 'vue'
import type { SortKey, StatusFilter } from '../../composables/usePeerFilter'

const props = defineProps<{
  q: string
  sort: SortKey
  status: StatusFilter
  counts: { all: number; online: number; offline: number; never: number }
}>()

const emit = defineEmits<{
  (e: 'update', patch: Partial<{ q: string; sort: SortKey; status: StatusFilter }>): void
}>()

const searchRef = ref<HTMLInputElement | null>(null)
const localQ = ref(props.q)

let debounceTimer: ReturnType<typeof setTimeout> | null = null

watch(localQ, (val) => {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    emit('update', { q: val })
  }, 150)
})

watch(() => props.q, (val) => {
  if (val !== localQ.value) localQ.value = val
})

function onSortChange(e: Event) {
  emit('update', { sort: (e.target as HTMLSelectElement).value as SortKey })
}

function onStatusChange(status: StatusFilter) {
  emit('update', { status })
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && localQ.value) {
    localQ.value = ''
    emit('update', { q: '' })
  }
  if (e.key === '/' && document.activeElement !== searchRef.value) {
    e.preventDefault()
    searchRef.value?.focus()
  }
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
})

const chips: { key: StatusFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'online', label: 'Online' },
  { key: 'offline', label: 'Offline' },
  { key: 'never', label: 'Never' },
]

const sortOptions: { key: SortKey; label: string }[] = [
  { key: 'handshake', label: 'Last handshake' },
  { key: 'name', label: 'Name A→Z' },
  { key: 'rx', label: 'RX' },
  { key: 'tx', label: 'TX' },
  { key: 'address', label: 'Address' },
]
</script>

<template>
  <div class="peers-toolbar">
    <div class="search-wrap">
      <svg class="search-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
        <circle cx="7" cy="7" r="5" stroke="currentColor" stroke-width="1.5"/>
        <path d="M11 11l3.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
      </svg>
      <input
        ref="searchRef"
        v-model="localQ"
        type="text"
        placeholder="Search peers..."
        class="search-input"
      />
      <button
        v-if="localQ"
        class="search-clear"
        @click="localQ = ''; emit('update', { q: '' })"
        aria-label="Clear search"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2 2l8 8M10 2L2 10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
      </button>
    </div>

    <div class="toolbar-right">
      <div class="sort-wrap">
        <label for="peer-sort" class="sort-label">Sort</label>
        <select id="peer-sort" :value="sort" class="sort-select" @change="onSortChange">
          <option v-for="opt in sortOptions" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
        </select>
      </div>

      <div class="filter-chips" role="radiogroup" aria-label="Filter peers by status">
        <button
          v-for="chip in chips"
          :key="chip.key"
          class="chip"
          :class="{ active: status === chip.key }"
          role="radio"
          :aria-checked="status === chip.key"
          @click="onStatusChange(chip.key)"
        >
          <span class="chip-dot" :class="chip.key" />
          <span class="chip-label">{{ chip.label }}</span>
          <span class="chip-count">({{ counts[chip.key] }})</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.peers-toolbar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px;
  margin: 0 -14px 8px;
  flex-wrap: wrap;
  position: sticky;
  top: 0;
  z-index: 10;
  background: var(--bg-primary);
}

.search-wrap {
  position: relative;
  flex: 1 1 240px;
  min-width: 200px;
  max-width: 360px;
}

.search-icon {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-muted);
  pointer-events: none;
}

.search-input {
  width: 100%;
  padding: 9px 32px 9px 36px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.85rem;
  outline: none;
  transition: border-color 0.2s, box-shadow 0.2s;
}

.search-input::placeholder {
  color: var(--text-muted);
}

.search-input:focus {
  border-color: var(--border-accent);
  box-shadow: 0 0 0 3px var(--accent-glow);
}

.search-clear {
  position: absolute;
  right: 10px;
  top: 50%;
  transform: translateY(-50%);
  background: none;
  border: none;
  color: var(--text-muted);
  cursor: pointer;
  padding: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  transition: color 0.2s, background 0.2s;
}

.search-clear:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.toolbar-right {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.sort-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sort-label {
  font-size: 0.8rem;
  color: var(--text-muted);
}

.sort-select {
  padding: 7px 28px 7px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-family: var(--font-display);
  font-size: 0.8rem;
  cursor: pointer;
  outline: none;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg width='10' height='6' viewBox='0 0 10 6' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%238492a6' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  transition: border-color 0.2s, box-shadow 0.2s;
}

.sort-select:focus {
  border-color: var(--border-accent);
  box-shadow: 0 0 0 3px var(--accent-glow);
}

.filter-chips {
  display: flex;
  gap: 6px;
}

.chip {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 6px 12px;
  border-radius: 100px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.78rem;
  cursor: pointer;
  transition: all 0.2s ease;
  white-space: nowrap;
}

.chip:hover {
  background: var(--bg-hover);
  border-color: var(--border-accent);
}

.chip.active {
  background: var(--accent-glow);
  border-color: var(--border-accent);
  color: var(--accent);
}

.chip-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-muted);
  flex-shrink: 0;
}

.chip-dot.online {
  background: var(--online);
}

.chip-dot.offline {
  background: var(--offline);
}

.chip-dot.never {
  background: var(--danger);
}

.chip-count {
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.chip.active .chip-count {
  color: inherit;
}

@media (max-width: 600px) {
  .peers-toolbar {
    gap: 10px;
    padding: 10px;
    margin: 0 -10px 8px;
  }

  .search-wrap {
    flex: 1 1 100%;
    max-width: none;
  }

  .toolbar-right {
    width: 100%;
    justify-content: space-between;
  }

  .chip {
    padding: 5px 9px;
    font-size: 0.72rem;
  }
}

@media (max-width: 480px) {
  .filter-chips {
    gap: 4px;
    width: 100%;
  }

  .toolbar-right {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  .sort-wrap {
    justify-content: space-between;
  }
}
</style>

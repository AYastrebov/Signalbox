<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { StreamLevel } from '../../utils/logs'

const { t } = useI18n()

defineProps<{
  /** The levels to offer. */
  levels: readonly StreamLevel[]
  level: StreamLevel
  q: string
  paused: boolean
  wrap: boolean
  hideClientCloses: boolean
  pending: number
  empty: boolean
}>()
const emit = defineEmits<{
  level: [StreamLevel]
  q: [string]
  togglePause: []
  toggleWrap: []
  toggleClientCloses: []
  clear: []
}>()

function onSearchKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && (e.target as HTMLInputElement).value) {
    e.preventDefault()
    emit('q', '')
  }
}
</script>

<template>
  <div class="toolbar">
    <div class="levels" role="group" :aria-label="t('logs.toolbar.levels')">
      <button
        v-for="l in levels"
        :key="l"
        type="button"
        class="level-btn"
        :class="{ on: level === l }"
        :aria-pressed="level === l"
        @click="emit('level', l)"
      >
        <!-- shoes' own level names, as RUST_LOG and /logs?level= use them. -->
        {{ l }}
      </button>
    </div>

    <label class="search">
      <span class="visually-hidden">{{ t('logs.toolbar.search') }}</span>
      <svg aria-hidden="true" class="search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none">
        <circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.4" />
        <path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
      </svg>
      <input
        :value="q"
        type="search"
        :placeholder="t('logs.toolbar.searchPlaceholder')"
        autocomplete="off"
        spellcheck="false"
        @input="emit('q', ($event.target as HTMLInputElement).value)"
        @keydown="onSearchKey"
      />
    </label>

    <div class="actions">
      <button type="button" class="ui-btn" :aria-pressed="paused" @click="emit('togglePause')">
        {{ !paused ? t('logs.toolbar.pause') : pending ? t('logs.toolbar.resumePending', { n: pending }) : t('logs.toolbar.resume') }}
      </button>
      <button type="button" class="ui-btn" :aria-pressed="wrap" @click="emit('toggleWrap')">{{ t('logs.toolbar.wrap') }}</button>
      <button
        type="button"
        class="ui-btn"
        :aria-pressed="hideClientCloses"
        :title="t('logs.toolbar.hideClientClosesHint')"
        @click="emit('toggleClientCloses')"
      >
        {{ t('logs.toolbar.hideClientCloses') }}
      </button>
      <button type="button" class="ui-btn" :disabled="empty" @click="emit('clear')">{{ t('logs.toolbar.clear') }}</button>
    </div>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.levels {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  overflow: hidden;
  flex-shrink: 0;
}

.level-btn {
  min-height: 40px;
  padding: 6px 12px;
  border: none;
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 0.74rem;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}

.level-btn + .level-btn {
  border-left: 1px solid var(--border);
}

.level-btn:hover:not(.on) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.level-btn.on {
  background: var(--accent-glow);
  color: var(--accent);
}

.level-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.search {
  flex: 1;
  min-width: min(220px, 100%);
  position: relative;
  display: flex;
  align-items: center;
}

.search-icon {
  position: absolute;
  left: 12px;
  color: var(--text-muted);
  pointer-events: none;
}

.search input {
  width: 100%;
  min-height: 40px;
  padding: 8px 12px 8px 34px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.82rem;
  transition: border-color 0.2s;
}

.actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

/* Phones: levels span the width, then search, then the actions. */
@media (max-width: 600px) {
  .levels {
    width: 100%;
  }

  .level-btn {
    flex: 1;
    padding: 6px 4px;
  }

  .search {
    flex-basis: 100%;
  }

  /* Wraps, so the longer Russian labels take a second row instead of running off the screen. */
  .actions {
    width: 100%;
    flex-wrap: wrap;
  }

  .actions .ui-btn {
    flex: 1 1 auto;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .level-btn,
  .search input {
    min-height: 44px;
  }
}
</style>

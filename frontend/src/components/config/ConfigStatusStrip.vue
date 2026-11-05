<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import { formatSince } from '../../utils/format'
import type { RevisionSummary } from '../../types/hub'

export type CheckState = 'idle' | 'checking' | 'ok' | 'problems' | 'error'

const props = defineProps<{
  live: RevisionSummary | null
  check: CheckState
  problemCount: number
  /** The text differs from the live revision and is kept as a draft. */
  draft: boolean
  /** A short success note ("Applied revision 8"), announced politely and cleared by the view. */
  notice?: string | null
}>()

const { t } = useI18n()
const settings = useSettingsStore()
const now = useNow(1000)

const revision = computed(() => {
  const live = props.live
  if (!live) return t('config.strip.none')
  const relative = settings.dateFormat === 'relative'
  const when = formatSince(new Date(live.created_at * 1000).toISOString(), now.value, settings.dateFormat)
  const state = live.outcome === 'unconfirmed' ? 'unconfirmed' : 'applied'
  return t(`config.strip.${state}.${relative ? 'relative' : 'absolute'}`, { id: live.id, when, actor: live.actor })
})

const checkText = computed(() => {
  switch (props.check) {
    case 'checking':
      return t('config.strip.checking')
    case 'ok':
      return t('config.strip.ok')
    case 'problems':
      return t('config.strip.problems', { n: props.problemCount }, props.problemCount)
    case 'error':
      return t('config.strip.checkError')
    default:
      return ''
  }
})
</script>

<template>
  <div class="strip">
    <p class="strip-revision">{{ revision }}</p>
    <div class="strip-badges">
      <span v-if="checkText" class="strip-check" :class="`strip-check--${check}`" role="status">
        <span class="strip-shape" aria-hidden="true" />{{ checkText }}
      </span>
      <span v-if="draft" class="strip-draft" data-test="draft-badge" :title="t('config.strip.draftHint')">
        {{ t('config.strip.draft') }}
      </span>
    </div>
    <p class="strip-notice" role="status" aria-live="polite" data-test="notice">{{ notice }}</p>
    <div v-if="$slots.actions" class="strip-actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<style scoped>
.strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 16px;
}

.strip-revision {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.strip-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.strip-check,
.strip-draft {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

/* The shape carries the state as well as the colour: a ring while checking,
   a dot when clean, a square for problems or a failed check. */
.strip-shape {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: currentColor;
}

.strip-check--checking .strip-shape {
  background: transparent;
  border: 1.5px solid currentColor;
}

.strip-check--problems,
.strip-check--error {
  border-color: var(--danger-border);
  color: var(--danger);
}

.strip-check--problems .strip-shape,
.strip-check--error .strip-shape {
  border-radius: 1px;
}

.strip-draft {
  border-style: dashed;
}

.strip-notice {
  margin: 0;
  color: var(--accent);
  font-size: 0.82rem;
  font-weight: 500;
}

.strip-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
}
</style>

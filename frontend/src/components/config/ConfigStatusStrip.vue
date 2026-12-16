<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import { formatSince } from '../../utils/format'
import type { RevisionSummary } from '../../types/hub'

// What shoes runs now, above every tab. What is said of the YAML editor stays with it: EditorStatus.
const props = defineProps<{
  live: RevisionSummary | null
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
</script>

<template>
  <div class="strip">
    <p class="strip-revision">{{ revision }}</p>
    <p class="strip-notice" role="status" aria-live="polite" data-test="notice">{{ notice }}</p>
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

.strip-notice {
  margin: 0;
  color: var(--accent);
  font-size: 0.82rem;
  font-weight: 500;
}
</style>

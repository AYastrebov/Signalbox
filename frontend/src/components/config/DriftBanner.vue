<script setup lang="ts">
import { nextTick, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import DriftChanges from './DriftChanges.vue'

defineProps<{
  /** The live revision the file would be overwritten with. */
  liveId: number | null
  busy: boolean
  error: string | null
}>()

const emit = defineEmits<{ resolve: [how: 'import' | 'overwrite'] }>()

const { t } = useI18n()
const confirming = shallowRef(false)
const keepButton = shallowRef<HTMLButtonElement | null>(null)
const overwriteButton = shallowRef<HTMLButtonElement | null>(null)

async function askOverwrite() {
  confirming.value = true
  await nextTick()
  keepButton.value?.focus()
}

async function keep() {
  confirming.value = false
  await nextTick()
  overwriteButton.value?.focus()
}

function overwrite() {
  confirming.value = false
  emit('resolve', 'overwrite')
}
</script>

<template>
  <div class="drift" role="region" :aria-label="t('config.drift')" data-test="drift-banner">
    <div class="drift-text">
      <p class="drift-title">
        <span class="drift-shape" aria-hidden="true" />
        {{ t('config.drift') }}
      </p>
      <p class="drift-hint">{{ t('config.driftHint') }}</p>
    </div>

    <!-- Before the choice: what it's between. -->
    <DriftChanges />

    <div v-if="!confirming" class="drift-actions">
      <button type="button" class="ui-btn ui-btn--tinted" :disabled="busy" data-test="drift-import" @click="emit('resolve', 'import')">
        {{ t('config.driftImport') }}
      </button>
      <button
        ref="overwriteButton"
        type="button"
        class="ui-btn ui-btn--danger"
        :disabled="busy || liveId === null"
        data-test="drift-overwrite"
        @click="askOverwrite"
      >
        {{ t('config.driftOverwrite', { id: liveId ?? '' }) }}
      </button>
    </div>
    <div v-else class="drift-confirm" data-test="drift-confirm">
      <p class="drift-hint">{{ t('config.driftConfirm', { id: liveId ?? '' }) }}</p>
      <div class="drift-actions">
        <button type="button" class="ui-btn ui-btn--destructive" :disabled="busy" data-test="drift-overwrite-do" @click="overwrite">
          {{ t('config.driftConfirmDo') }}
        </button>
        <button ref="keepButton" type="button" class="ui-btn" data-test="drift-keep" @click="keep">
          {{ t('config.driftKeep') }}
        </button>
      </div>
    </div>

    <p v-if="error" class="drift-error" role="alert">{{ t('config.driftError', { message: error }) }}</p>
  </div>
</template>

<style scoped>
.drift {
  --btn-bg: var(--bg-elevated);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 16px;
  margin-bottom: 16px;
  padding: 12px 16px;
  /* A full warning border, as the review's restart note has, not a one-sided stripe. */
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
}

.drift-text {
  flex: 1 1 16rem;
  min-width: 0;
}

.drift-title,
.drift-hint {
  margin: 0;
  font-size: 0.85rem;
  line-height: 1.5;
}

.drift-title {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
  font-weight: 500;
}

.drift-hint {
  color: var(--text-secondary);
}

/* A diamond: the shape that means "changed under you", apart from the dots and squares elsewhere. */
.drift-shape {
  flex: none;
  width: 8px;
  height: 8px;
  background: var(--warning);
  transform: rotate(45deg);
}

.drift-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.drift-confirm {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  flex: 1 1 100%;
  gap: 10px 16px;
}

.drift-confirm .drift-hint {
  flex: 1 1 16rem;
}

.drift-error {
  flex: 1 1 100%;
  margin: 0;
  color: var(--danger);
  font-size: 0.82rem;
}
</style>

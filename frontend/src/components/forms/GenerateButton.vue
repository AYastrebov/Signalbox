<script setup lang="ts">
// Asks the hub for a generated key or ID (POST generate/{kind}) and hands the fields back.
// The values are never logged; a failure shows the hub's own message.
import { shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import type { GenerateKind } from '../../types/hub'

const props = defineProps<{
  kind: GenerateKind
  /** The field's label, for the button's accessible name. */
  label: string
  body?: object
  disabled?: boolean
}>()
const emit = defineEmits<{ generated: [Record<string, string>] }>()

const { t } = useI18n()
const { generate } = useHubEntries()
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)

async function run() {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    emit('generated', await generate(props.kind, props.body))
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : t('forms.generate.failed')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button
    type="button"
    class="ui-btn ui-btn--tinted"
    data-generate
    :disabled="disabled || busy"
    :aria-busy="busy"
    :aria-label="t('forms.generate.labelled', { field: label })"
    @click="run"
  >
    {{ busy ? t('forms.generate.busy') : t('forms.generate.action') }}
  </button>
  <p class="generate-error" data-generate-error aria-live="polite">{{ error }}</p>
</template>

<style scoped>
.generate-error {
  flex-basis: 100%;
  margin: 0;
  font-size: 0.78rem;
  color: var(--danger);
  overflow-wrap: anywhere;
}
</style>

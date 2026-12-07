<script setup lang="ts">
// Asks the hub for a generated key or ID (POST generate/{kind}) and hands the fields back, or the
// whole block of `amnezia-params`.
// The values are never logged; a failure shows the hub's own message. When the field already
// holds a value, the button first asks to replace it inline, so a working key isn't lost to a
// stray tap. It stays focusable while busy (aria-disabled), and a click then does nothing.
import { nextTick, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHubEntries } from '../../composables/useHubEntries'
import type { AmneziaVersion, GenerateKind } from '../../types/hub'

const props = defineProps<{
  kind: GenerateKind | 'amnezia-params'
  /** The field's label, for the button's accessible name. */
  label: string
  body?: object
  /** `amnezia-params`: the version to make a block for. */
  version?: AmneziaVersion
  disabled?: boolean
  /** The field has a value the result would replace: confirm first. */
  replaces?: boolean
}>()
const emit = defineEmits<{ generated: [Record<string, string>]; block: [Record<string, unknown>] }>()

const { t } = useI18n()
const { generate } = useHubEntries()
const busy = shallowRef(false)
const error = shallowRef<string | null>(null)
const confirming = shallowRef(false)
const button = shallowRef<HTMLButtonElement | null>(null)
const cancelButton = shallowRef<HTMLButtonElement | null>(null)

async function run() {
  if (busy.value || props.disabled) return
  busy.value = true
  error.value = null
  try {
    if (props.kind === 'amnezia-params') emit('block', (await generate(props.kind, { version: props.version ?? '2.0' })).amnezia)
    else emit('generated', await generate(props.kind, props.body))
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : t('forms.generate.failed')
  } finally {
    busy.value = false
  }
}

async function click() {
  if (busy.value || props.disabled) return
  if (!props.replaces) return run()
  confirming.value = true
  await nextTick()
  cancelButton.value?.focus()
}

async function settle(replace: boolean) {
  confirming.value = false
  await nextTick()
  button.value?.focus()
  if (replace) await run()
}
</script>

<template>
  <button
    v-if="!confirming"
    ref="button"
    type="button"
    class="ui-btn ui-btn--tinted"
    data-generate
    :aria-disabled="disabled || busy ? 'true' : undefined"
    :aria-busy="busy"
    :aria-label="t('forms.generate.labelled', { field: label })"
    @click="click"
  >
    {{ busy ? t('forms.generate.busy') : t('forms.generate.action') }}
  </button>
  <div v-else class="generate-confirm" role="group" :aria-label="t('forms.generate.confirmLabelled', { field: label })" data-generate-confirm>
    <span class="generate-confirm-text">{{ t('forms.generate.confirm') }}</span>
    <button type="button" class="ui-btn ui-btn--destructive ui-btn--small" data-generate-replace @click="settle(true)">
      {{ t('forms.generate.replace') }}
    </button>
    <button ref="cancelButton" type="button" class="ui-btn ui-btn--small" data-generate-cancel @click="settle(false)">
      {{ t('forms.generate.cancel') }}
    </button>
  </div>
  <!-- Always there, so a failure is announced; hidden (and out of the row's flow) while empty. -->
  <p class="generate-error" :class="{ 'visually-hidden': !error }" data-generate-error aria-live="polite">{{ error ?? '' }}</p>
</template>

<style scoped>
.generate-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  flex-basis: 100%;
}

.generate-confirm-text {
  font-size: 0.8rem;
  color: var(--warning);
}

.generate-error {
  flex-basis: 100%;
  margin: 0;
  font-size: 0.78rem;
  color: var(--danger);
  overflow-wrap: anywhere;
}
</style>

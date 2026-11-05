<script setup lang="ts">
// A certificate or key: a pem entry name or a file path on one line, or inline PEM pasted
// into a block. shoes reads all three from the same string (certificates/mod.rs).
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ id: string; value: string; describedby?: string; invalid: boolean }>()
const emit = defineEmits<{ update: [string] }>()
const { t } = useI18n()

const looksInline = (v: string) => v.includes('\n') || v.includes('-----BEGIN')
const chosen = shallowRef<'ref' | 'pem' | null>(null)
const mode = computed(() => chosen.value ?? (looksInline(props.value) ? 'pem' : 'ref'))
</script>

<template>
  <div class="cert-modes" role="group" :aria-label="t('forms.certificate.mode')">
    <button type="button" class="ui-btn ui-btn--small" :aria-pressed="mode === 'ref'" @click="chosen = 'ref'">
      {{ t('forms.certificate.ref') }}
    </button>
    <button type="button" class="ui-btn ui-btn--small" :aria-pressed="mode === 'pem'" @click="chosen = 'pem'">
      {{ t('forms.certificate.pem') }}
    </button>
  </div>
  <input
    v-if="mode === 'ref'"
    :id="id"
    class="form-input"
    type="text"
    :value="value"
    :aria-describedby="describedby"
    :aria-invalid="invalid"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    @input="emit('update', ($event.target as HTMLInputElement).value)"
  />
  <textarea
    v-else
    :id="id"
    class="form-input"
    rows="5"
    :value="value"
    :placeholder="t('forms.certificate.pemPlaceholder')"
    :aria-describedby="describedby"
    :aria-invalid="invalid"
    spellcheck="false"
    @input="emit('update', ($event.target as HTMLTextAreaElement).value)"
  />
</template>

<style scoped>
.cert-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>

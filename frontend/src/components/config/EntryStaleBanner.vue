<script setup lang="ts">
// An entries page's 412 banner (specs/27-protocol-forms.md, Stage 5): someone applied a newer
// revision while the form was open, and, when that revision changed the edited row too, says
// so before the operator saves over it. The page's scoped `.form-banner` styles reach this root.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ live: number | null; rowChanged: boolean }>()
const emit = defineEmits<{ reload: [] }>()
const { t } = useI18n()

const text = computed(() => {
  const stale = t('config.entryStale.text', { id: props.live ?? '?' })
  return props.rowChanged ? `${stale} ${t('config.entryStale.row')}` : stale
})
</script>

<template>
  <p class="form-banner form-banner--warn" role="alert" data-test="form-stale">
    <span>{{ text }}</span>
    <button type="button" class="ui-btn ui-btn--small" data-test="form-reload" @click="emit('reload')">{{ t('config.entryStale.reload') }}</button>
  </p>
</template>

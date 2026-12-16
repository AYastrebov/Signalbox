<script setup lang="ts">
// Which users are selected, and what can be done with them all. While the list is searched, All
// and the groups are those it shows; whoever was selected before stays so, and is counted.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { User } from '../../types/hub'

export type BulkAction = 'days' | 'quota' | 'restart' | 'delete'

const props = defineProps<{ /** Those the list shows. */ users: User[]; busy: boolean; /** What the last action did. */ done: string }>()
const selected = defineModel<string[]>({ required: true })
const emit = defineEmits<{ action: [BulkAction] }>()
const { t } = useI18n()

const all = computed(() => props.users.length > 0 && props.users.every((u) => selected.value.includes(u.id)))
const some = computed(() => selected.value.length > 0 && !all.value)
const of = (test: (u: User) => boolean) => props.users.filter(test).map((u) => u.id)
const expired = computed(() => of((u) => u.disabled === 'expired'))
const over = computed(() => of((u) => u.disabled === 'quota'))
const toggleAll = () => {
  const shown = of(() => true)
  const others = selected.value.filter((id) => !shown.includes(id))
  selected.value = all.value ? others : [...others, ...shown]
}
const actions: BulkAction[] = ['days', 'quota', 'restart', 'delete']
</script>

<template>
  <div class="bulk" role="group" :aria-label="t('users.bulk.label')" data-test="bulk">
    <div class="bulk-line">
      <label class="bulk-all">
        <input type="checkbox" :checked="all" :indeterminate="some" data-test="bulk-all" @change="toggleAll" />
        <span>{{ t('users.bulk.all') }}</span>
      </label>
      <button v-if="expired.length" type="button" class="ui-btn ui-btn--small" data-test="bulk-expired" @click="selected = expired">{{ t('users.bulk.expired', { n: expired.length }) }}</button>
      <button v-if="over.length" type="button" class="ui-btn ui-btn--small" data-test="bulk-over" @click="selected = over">{{ t('users.bulk.over', { n: over.length }) }}</button>
    </div>
    <div class="bulk-line">
      <button
        v-for="a in actions"
        :key="a"
        type="button"
        class="ui-btn ui-btn--small"
        :class="{ 'ui-btn--destructive': a === 'delete' }"
        :disabled="busy || !selected.length"
        :data-test="`bulk-${a}`"
        @click="emit('action', a)"
      >
        {{ t(`users.bulk.${a}`) }}
      </button>
    </div>
    <p class="bulk-status" role="status" data-test="bulk-status">{{ done || t('users.bulk.selected', { n: selected.length }, selected.length) }}</p>
  </div>
</template>

<style scoped>
.bulk {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 14px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border);
}

.bulk-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.bulk-all {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
  margin-right: 10px;
  font-size: 0.85rem;
  cursor: pointer;
}

.bulk-status {
  margin: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

@media (max-width: 768px), (pointer: coarse) {
  .bulk-all {
    min-height: 44px;
  }
}
</style>

<script setup lang="ts">
// Every way out, in one list: This server, the exits in the config's order, then the servers a
// rule names itself.
import { useI18n } from 'vue-i18n'
import type { EntryAction } from '../../composables/useEntriesPage'
import ExitRow, { type ExitItem, type ExitsLive } from './ExitRow.vue'

defineProps<{ items: ExitItem[]; inline: ExitItem[]; live: ExitsLive; selected: string | null; /** The row a link led to. */ arrived: string | null; adoptable: boolean; busy: boolean }>()
const emit = defineEmits<{ action: [EntryAction, ExitItem]; select: [item: ExitItem, member: string]; test: [item: ExitItem]; testMember: [item: ExitItem, member: string] }>()
const { t } = useI18n()
</script>

<template>
  <div class="exit-lists">
    <template v-for="(list, i) in [items, inline]" :key="i">
      <template v-if="list.length">
        <div v-if="i" class="inline-head">
          <h3 class="inline-title">{{ t('exits.inline.title') }}</h3>
          <p class="inline-note">{{ t('exits.inline.note') }}</p>
        </div>
        <ul class="exits" :aria-label="i ? t('exits.inline.title') : t('exits.listLabel')" :data-test="i ? 'exits-inline' : 'exits-list'">
          <ExitRow
            v-for="item in list"
            :key="item.key"
            :item="item"
            :live="live"
            :selected="selected === item.key"
            :arrived="arrived === item.key"
            :adoptable="adoptable"
            :busy="busy"
            @action="emit('action', $event, item)"
            @select="emit('select', item, $event)"
            @test="emit('test', item)"
            @test-member="emit('testMember', item, $event)"
          />
        </ul>
      </template>
    </template>
  </div>
</template>

<style scoped>
/* The rows lay themselves out by the list's width: beside the form it's narrow on any screen. */
.exit-lists {
  container: exits / inline-size;
}

.exits {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.inline-head {
  margin-top: 8px;
  padding: 16px 14px 4px;
  border-top: 1px solid var(--border);
}

.inline-title {
  margin: 0;
  font-size: 0.85rem;
  font-weight: 600;
}

.inline-note {
  max-width: 70ch;
  margin: 4px 0 0;
  font-size: 0.76rem;
  color: var(--text-muted);
}

@media (max-width: 480px) {
  .inline-head {
    padding-inline: 8px;
  }
}
</style>

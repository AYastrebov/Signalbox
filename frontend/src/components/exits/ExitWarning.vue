<script setup lang="ts">
// A group in use, before it's deleted, disabled or renamed: the warning and the entries that name
// it, each linked to where it can be changed. The Exits page shows it in the review dialog and,
// for a rename, in the form pane too.
import { useI18n } from 'vue-i18n'
import type { UseRef } from '../config/entry-link'

export interface ExitWarningInfo {
  text: string
  uses: UseRef[]
  /** The renamed group is a selector or a selector's member, so its saved pick goes. */
  selector: boolean
  /**
   * A delete or a Disable of an entry in use: the sentence the review dialog asks the operator
   * to tick before Apply (`ReviewDialog` `acknowledge`). A rename has none: the hub's check refuses it.
   */
  ack?: string
}

defineProps<{ warning: ExitWarningInfo }>()
const { t } = useI18n()
</script>

<template>
  <div class="exit-warning" role="alert" data-test="exit-warning">
    <template v-if="warning.uses.length">
      <p class="exit-warning-text">{{ warning.text }}</p>
      <ul class="exit-warning-list">
        <li v-for="u in warning.uses" :key="u.key">
          <i18n-t keypath="exits.warn.source" scope="global">
            <template #entry>
              <RouterLink v-if="u.to" :to="u.to" class="exit-warning-link touch-target">{{ u.text }}</RouterLink>
              <span v-else>{{ u.text }}</span>
            </template>
            <template #source>{{ t(`listeners.source.${u.source}`) }}</template>
          </i18n-t>
        </li>
      </ul>
    </template>
    <p v-if="warning.selector" class="exit-warning-text" data-test="exit-warning-selector">{{ t('exits.renameSelector') }}</p>
  </div>
</template>

<style scoped>
.exit-warning {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 14px;
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  font-size: 0.84rem;
  line-height: 1.5;
  color: var(--text-primary);
}

.exit-warning-text {
  margin: 0;
}

.exit-warning-list {
  margin: 0;
  padding-left: 1.1rem;
  font-family: var(--font-mono);
  font-size: 0.8rem;
  overflow-wrap: anywhere;
}

.exit-warning-link {
  color: var(--accent);
}
</style>

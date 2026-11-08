<script setup lang="ts">
// Adding a group (specs/27-protocol-forms.md, "Stage 4", Routing): Rules (a rule group, one rule
// to fill in), Rule-set files (a rule-set group, `rule_source_group`, one file; spec 28), or a
// DNS group, blank or from a preset (forms/dns-presets.ts). It builds the entry and hands it to
// the page, whose form does the rest. The name follows the choice until the operator types one;
// it's free among the names shoes compares it with: rule groups and rule-set groups share one
// namespace (rule_set/mod.rs:603-626 at v0.3.7), DNS groups have their own (validate.rs:223-231
// at v0.3.7).
// Each section's Add opens it on its own kind (`start`).
import { computed, nextTick, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { DNS_PRESETS, dnsPresetById } from '../../forms/dns-presets'
import { freeName } from '../../forms/presets'
import { NEW_DNS_SERVER } from '../forms/DnsServerCard.vue'

type Obj = Record<string, unknown>
type Start = 'rules' | 'files' | 'dns'

const props = defineProps<{
  open: boolean
  /** Every rule group and rule-set group name, from every source. */
  ruleGroups: string[]
  /** Every DNS group name, from every source. */
  dnsGroups: string[]
  /** The type it opens on: the DNS groups card's Add opens on a DNS group. */
  start?: 'rules' | 'dns'
}>()
const emit = defineEmits<{ create: [entry: Obj, kind: 'rule_group' | 'rule_source_group' | 'dns_group']; close: [] }>()
const { t } = useI18n()

const STARTS: readonly Start[] = ['rules', 'files', 'dns']
const BASE_NAMES: Record<Start, string> = { rules: 'rules', files: 'lists', dns: 'dns' }

const name = shallowRef('')
const typed = shallowRef(false)
const start = shallowRef<Start>('rules')
const preset = shallowRef('none')
const dialog = shallowRef<HTMLDialogElement | null>(null)
const heading = shallowRef<HTMLElement | null>(null)

/** What the name would be for the current choice. */
const suggested = computed(() => {
  if (start.value === 'dns') {
    const p = dnsPresetById(preset.value)
    return p ? (p.build(props.dnsGroups).dns_group as string) : freeName(BASE_NAMES.dns, props.dnsGroups)
  }
  return freeName(BASE_NAMES[start.value], props.ruleGroups)
})
watch(suggested, (s) => {
  if (!typed.value) name.value = s
})

watch(
  () => props.open,
  async (open) => {
    const el = dialog.value
    if (!el) return
    if (open) {
      start.value = props.start ?? 'rules'
      preset.value = 'none'
      typed.value = false
      name.value = suggested.value
      if (!el.open) {
        if (typeof el.showModal === 'function') el.showModal()
        else el.setAttribute('open', '')
      }
      await nextTick()
      heading.value?.focus()
    } else if (el.open) {
      if (typeof el.close === 'function') el.close()
      else el.removeAttribute('open')
    }
  },
  { flush: 'post' },
)

function onName(e: Event) {
  name.value = (e.target as HTMLInputElement).value
  typed.value = true
}

function next() {
  const group = name.value.trim()
  if (!group) return
  if (start.value === 'dns') {
    const p = dnsPresetById(preset.value)
    // The preset's servers and fake IP under the operator's name.
    const entry = p ? { ...p.build(props.dnsGroups), dns_group: group } : { dns_group: group, dns_servers: [NEW_DNS_SERVER] }
    emit('create', entry, 'dns_group')
    return
  }
  // The rules form's first rule, as its Add rule makes one; a rule-set group's first file.
  if (start.value === 'files') emit('create', { rule_source_group: group, rules: [''] }, 'rule_source_group')
  else emit('create', { rule_group: group, rules: [{ masks: { domain_suffix: [''] }, action: 'allow' }] }, 'rule_group')
}

function onCancel(e: Event) {
  e.preventDefault()
  emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="add-dialog" aria-labelledby="add-routing-title" @cancel="onCancel" @close="open && emit('close')">
    <form v-if="open" class="add-routing" @submit.prevent="next">
      <h2 id="add-routing-title" ref="heading" class="add-title" tabindex="-1">{{ t('routing.addDialog.title') }}</h2>

      <fieldset class="add-group">
        <legend class="add-legend">{{ t('routing.addDialog.start') }}</legend>
        <template v-for="s in STARTS" :key="s">
          <label class="add-option">
            <input v-model="start" class="add-radio" type="radio" name="add-routing-start" :value="s" :data-test="`start-${s}`" />
            <span>{{ t(`routing.addDialog.${s}`) }}</span>
          </label>
          <p class="add-hint">{{ t(`routing.addDialog.${s}Hint`) }}</p>
        </template>
      </fieldset>

      <fieldset v-if="start === 'dns'" class="add-group">
        <legend class="add-legend">{{ t('routing.addDialog.preset') }}</legend>
        <label class="add-option">
          <input v-model="preset" class="add-radio" type="radio" name="add-routing-preset" value="none" data-test="preset-none" />
          <span>{{ t('routing.addDialog.presetNone') }}</span>
        </label>
        <p class="add-hint">{{ t('routing.addDialog.presetNoneNote') }}</p>
        <template v-for="p in DNS_PRESETS" :key="p.id">
          <label class="add-option">
            <input v-model="preset" class="add-radio" type="radio" name="add-routing-preset" :value="p.id" :data-test="`preset-${p.id}`" />
            <span>{{ t(p.titleKey) }}</span>
          </label>
          <p v-if="p.noteKey" class="add-hint">{{ t(p.noteKey) }}</p>
        </template>
      </fieldset>

      <div class="add-field">
        <label class="add-label" for="add-routing-name">{{ t('routing.addDialog.name') }}</label>
        <input id="add-routing-name" :value="name" class="add-input" type="text" autocomplete="off" spellcheck="false" data-test="add-name" @input="onName" />
      </div>

      <div class="add-actions">
        <button type="button" class="ui-btn" data-test="add-cancel" @click="emit('close')">{{ t('routing.addDialog.cancel') }}</button>
        <button type="submit" class="ui-btn ui-btn--tinted" :disabled="!name.trim()" data-test="add-next">{{ t('routing.addDialog.next') }}</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.add-dialog {
  --btn-bg: var(--bg-elevated);
  margin: auto;
  width: min(92vw, 32rem);
  max-height: 90vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.add-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(2px);
}

.add-routing {
  display: flex;
  flex-direction: column;
  gap: 16px;
  --add-pad: 24px;
  padding: var(--add-pad);
}

.add-title {
  font-size: 1.05rem;
  font-weight: 600;
}

.add-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.add-label {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.add-input {
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.86rem;
}

.add-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.add-legend {
  padding: 0 6px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.add-hint {
  margin: 0 0 4px 26px;
  font-size: 0.76rem;
  color: var(--text-muted);
}

.add-option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  font-size: 0.86rem;
  cursor: pointer;
}

.add-radio {
  accent-color: var(--accent);
}

/* Pinned to the dialog's bottom edge while the choices above scroll, as the review dialog's is. */
.add-actions {
  position: sticky;
  bottom: 0;
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  /* Bleeds to the dialog's edges by its padding, which narrows on phones. */
  margin: 0 calc(-1 * var(--add-pad)) calc(-1 * var(--add-pad));
  padding: 14px var(--add-pad) max(var(--add-pad), env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--border);
  background: var(--bg-surface);
}

@media (max-width: 768px), (pointer: coarse) {
  .add-option,
  .add-input {
    min-height: 44px;
  }
}

@media (max-width: 480px) {
  .add-routing {
    --add-pad: 16px;
  }
}
</style>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import MainYamlPanel from './MainYamlPanel.vue'
import { useSessionStore } from '../../stores/session'
import type { ManagedEntry } from '../../types/hub'

/**
 * What shoes runs: the two files it loads, read-only. `panel.shoes.yaml` is rendered by the hub
 * from the panel's rows and the custom YAML; its secrets stay hidden until Show secrets, as in
 * the review dialog. `main.yaml` comes from the hub with its controller secret already masked.
 */
const props = defineProps<{
  /** The live panel.shoes.yaml, as the hub rendered it (users' copies included). */
  rendered: string
  main: string
  managed: ManagedEntry[]
  /** The live custom YAML, written at the end of panel.shoes.yaml. */
  custom: string
}>()

const emit = defineEmits<{ 'edit-custom': [] }>()

const { t } = useI18n()
const session = useSessionStore()

type File = 'panel' | 'main'
const file = shallowRef<File>('panel')
/** File names, not copy: never translated. */
const FILE_NAMES: Record<File, string> = { panel: 'panel.shoes.yaml', main: 'main.yaml' }

// The secret rule reads the forms' registry, and the item parser the YAML library: both come
// with this view, not with the page's first chunk.
type Secrets = typeof import('../../forms/secrets')
type Items = typeof import('../../forms/custom-items')
const lib = shallowRef<{ secrets: Secrets; items: Items } | null>(null)
const libFailed = shallowRef(false)
Promise.all([import('../../forms/secrets'), import('../../forms/custom-items')])
  // A chunk gone after an upgrade resolves to undefined (lib/app-update.ts): fail closed.
  .then(([secrets, items]) => {
    if (!secrets?.maskSecrets || !items?.entryKind) throw new Error('chunk')
    lib.value = { secrets, items }
  })
  .catch(() => (libFailed.value = true))

const revealed = shallowRef(false)
// Leaving the file, or the file changing under it, hides the secrets again.
watch([file, () => props.rendered], () => (revealed.value = false))

const masked = computed(() => {
  if (!lib.value) return null
  return lib.value.secrets.maskSecrets(props.rendered, '', (n) => t('config.review.secretToken', { n }))
})
const shownText = computed(() => (revealed.value ? props.rendered : (masked.value?.base ?? null)))
const lines = computed(() =>
  (shownText.value ?? '')
    .replace(/\n$/, '')
    .split('\n')
    .map((text) => ({ text, comment: /^\s*#/.test(text) })),
)

// ── What the file holds, by the page that manages it ──
const PAGES = [
  { page: 'listeners', kinds: ['server', 'tun'] },
  { page: 'exits', kinds: ['client_group'] },
  { page: 'routing', kinds: ['rule_group', 'rule_source_group', 'dns_group'] },
  { page: 'certificates', kinds: ['certificate_source', 'pem'] },
  { page: 'global', kinds: ['global_settings', 'cache_file'] },
] as const
const NAME_KEYS = ['name', 'client_group', 'rule_source_group', 'rule_group', 'dns_group', 'certificate_source', 'pem']

function label(entry: Record<string, unknown>): string | null {
  for (const k of NAME_KEYS) if (typeof entry[k] === 'string' && entry[k]) return entry[k] as string
  const address = entry.address
  if (typeof address === 'string' && address) return address
  if (typeof entry.device_name === 'string' && entry.device_name) return entry.device_name
  // The Global page's two have no name; each goes by its card's title there.
  if ('global_settings' in entry || 'global_limits' in entry) return t('config.running.limits')
  if ('cache_file_path' in entry) return t('config.running.selectionCache')
  return null
}

interface Item {
  key: string
  label: string
  off: boolean
  shared: boolean
}
const groups = computed(() => {
  const items = lib.value?.items
  if (!items) return []
  return PAGES.map(({ page, kinds }) => {
    const rows: Item[] = props.managed
      .filter((r) => r.entry && typeof r.entry === 'object' && (kinds as readonly string[]).includes(items.entryKind(r.entry as Record<string, unknown>)))
      .map((r) => ({
        key: String(r.id),
        label: label(r.entry as Record<string, unknown>) ?? t(`nav.${page}`),
        off: !r.enabled,
        shared: !!r.users,
      }))
    return { page, rows, link: session.features.includes(`forms-${page}`) }
  }).filter((g) => g.rows.length)
})
const customNames = computed(() => {
  const items = lib.value?.items
  if (!items || !props.custom.trim()) return []
  return items.customItems(props.custom).map((i, n) => (i.entry ? label(i.entry) : null) ?? `#${n + 1}`)
})
</script>

<template>
  <div class="running">
    <div class="viewer-card">
      <div class="viewer-head">
        <div class="files" role="group" :aria-label="t('config.running.fileLabel')">
          <button
            v-for="f in (['panel', 'main'] as const)"
            :key="f"
            type="button"
            class="file-btn"
            :aria-pressed="file === f"
            :data-test="`running-file-${f}`"
            @click="file = f"
          >
            {{ FILE_NAMES[f] }}
          </button>
        </div>
        <button
          v-if="file === 'panel' && (masked?.hidden ?? 0) > 0"
          type="button"
          class="ui-btn ui-btn--small"
          :aria-pressed="revealed"
          data-test="running-secrets"
          @click="revealed = !revealed"
        >
          {{ t('config.review.showSecrets') }}
        </button>
      </div>

      <template v-if="file === 'panel'">
        <p class="note">{{ t('config.running.panelNote') }}</p>
        <p v-if="libFailed" class="note note--error" role="alert">{{ t('config.running.loadError') }}</p>
        <p v-else-if="shownText === null" class="note" role="status">{{ t('config.running.loading') }}</p>
        <p v-else-if="!rendered.trim()" class="note" data-test="running-empty">{{ t('config.running.empty') }}</p>
        <pre
          v-else
          class="code"
          tabindex="0"
          :aria-label="t('config.running.label')"
          data-test="running-text"
        ><span v-for="(line, i) in lines" :key="i" class="line" :class="{ 'line--comment': line.comment }">{{ line.text }}
</span></pre>
      </template>
      <MainYamlPanel v-else :text="main" />
    </div>

    <section class="contents" :aria-labelledby="'running-contents'" data-test="running-contents">
      <h3 id="running-contents" class="contents-title">{{ t('config.running.contents') }}</h3>
      <p v-if="!groups.length && !customNames.length && lib" class="note">{{ t('config.running.contentsEmpty') }}</p>
      <div v-for="g in groups" :key="g.page" class="group" :data-test="`running-group-${g.page}`">
        <RouterLink v-if="g.link" class="group-link touch-target" :to="{ name: g.page }">{{ t(`nav.${g.page}`) }}</RouterLink>
        <span v-else class="group-name">{{ t(`nav.${g.page}`) }}</span>
        <ul class="items">
          <li v-for="item in g.rows" :key="item.key" class="item">
            <span class="item-name">{{ item.label }}</span>
            <span v-if="item.off" class="tag">{{ t('config.running.off') }}</span>
            <span v-if="item.shared" class="tag">{{ t('config.running.shared') }}</span>
          </li>
        </ul>
      </div>
      <div class="group" data-test="running-group-custom">
        <button type="button" class="group-link group-btn touch-target" data-test="running-edit-custom" @click="emit('edit-custom')">
          {{ t('config.views.custom') }}
        </button>
        <ul v-if="customNames.length" class="items">
          <li v-for="(name, i) in customNames" :key="i" class="item"><span class="item-name">{{ name }}</span></li>
        </ul>
        <p v-else class="note">{{ t('config.running.customNone') }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.running {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}

@media (min-width: 1025px) {
  .running {
    grid-template-columns: minmax(0, 1fr) minmax(14rem, 18rem);
  }
}

.viewer-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.viewer-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.files {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}

.file-btn {
  min-height: 36px;
  padding: 6px 12px;
  border: 0;
  border-radius: calc(var(--radius-sm) - 2px);
  background: transparent;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  cursor: pointer;
}

.file-btn:hover {
  color: var(--text-primary);
}

.file-btn[aria-pressed='true'] {
  background: var(--bg-surface);
  color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--border-accent);
}

.file-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

@media (max-width: 768px), (pointer: coarse) {
  .file-btn {
    min-height: 44px;
  }
}

.note {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.82rem;
  line-height: 1.5;
}

.note--error {
  color: var(--danger);
}

.code {
  margin: 0;
  max-height: clamp(18rem, 65vh, 48rem);
  padding: 12px 14px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 0.8rem;
  line-height: 1.55;
  tab-size: 2;
}

.code:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.line--comment {
  color: var(--text-muted);
}

.contents {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);
}

.contents-title {
  margin: 0;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.group {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.group-link,
.group-name {
  font-family: var(--font-display);
  font-size: 0.88rem;
  font-weight: 600;
}

.group-link {
  color: var(--accent);
}

.group-name {
  color: var(--text-primary);
}

.group-btn {
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
}

.group-btn:hover,
.group-link:hover {
  text-decoration: underline;
}

.group-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}

.items {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
}

.item-name {
  font-family: var(--font-mono);
  font-size: 0.8rem;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.tag {
  color: var(--text-muted);
  font-size: 0.74rem;
}
</style>

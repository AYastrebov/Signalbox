<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingsAccount from '../components/settings/SettingsAccount.vue'
import SettingsTokens from '../components/settings/SettingsTokens.vue'
import SettingsMcp from '../components/settings/SettingsMcp.vue'
import { useSessionStore } from '../stores/session'
import { getAppMode } from '../lib/app-mode'
import SettingsServers from '../components/settings/SettingsServers.vue'
import SettingsAuth from '../components/settings/SettingsAuth.vue'
import SettingsAppearance from '../components/settings/SettingsAppearance.vue'
import SettingsLatency from '../components/settings/SettingsLatency.vue'
import SettingsAbout from '../components/settings/SettingsAbout.vue'

const { t } = useI18n()

// The reader's own first, then what scripts and agents use.
const allSections = [
  { id: 'account', label: () => t('settings.account.title') },
  { id: 'servers', label: () => t('settings.servers.title') },
  { id: 'auth', label: () => t('settings.auth.title') },
  { id: 'appearance', label: () => t('settings.appearance.title') },
  { id: 'latency', label: () => t('settings.latency.title') },
  { id: 'tokens', label: () => t('settings.tokens.title') },
  { id: 'mcp', label: () => t('settings.mcp.title') },
  { id: 'about', label: () => t('settings.about.title') },
] as const

// Hub mode: the sidecar owns the controller and sign-in, so no Servers/vault sections.
// API tokens need a hub that offers them (spec 30).
const hub = getAppMode() === 'hub'
const session = useSessionStore()
const sections = computed(() =>
  allSections.filter((s) => {
    if (s.id === 'tokens') return hub && session.features.includes('api-tokens')
    if (s.id === 'mcp') return hub && session.features.includes('mcp')
    return hub ? s.id !== 'servers' && s.id !== 'auth' : s.id !== 'account'
  }),
)

const activeSection = ref<string | null>(null)
const sectionRefs = ref<Record<string, HTMLElement | null>>({})

onMounted(() => {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          activeSection.value = entry.target.id
        }
      }
    },
    { rootMargin: '-20% 0px -60% 0px' }
  )

  for (const el of Object.values(sectionRefs.value)) {
    if (el) observer.observe(el)
  }
})

const showToc = computed(() => typeof window !== 'undefined' && window.innerWidth >= 1024)

function scrollTo(id: string) {
  const el = sectionRefs.value[id]
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
}
</script>

<template>
  <div class="settings-view">
    <header class="page-header">
      <h1 class="page-title">{{ t('settings.title') }}</h1>
      <p class="page-subtitle">{{ t(hub ? 'settings.subtitleHub' : 'settings.subtitle') }}</p>
    </header>

    <div class="settings-layout">
      <div class="settings-stack">
        <section
          v-for="s in sections"
          :id="s.id"
          :key="s.id"
          :ref="(el) => { sectionRefs[s.id] = el as HTMLElement }"
          class="settings-section"
        >
          <SettingsAccount v-if="s.id === 'account'" />
          <SettingsTokens v-else-if="s.id === 'tokens'" />
          <SettingsMcp v-else-if="s.id === 'mcp'" />
          <SettingsServers v-else-if="s.id === 'servers'" />
          <SettingsAuth v-else-if="s.id === 'auth'" />
          <SettingsAppearance v-else-if="s.id === 'appearance'" />
          <SettingsLatency v-else-if="s.id === 'latency'" />
          <SettingsAbout v-else-if="s.id === 'about'" />
        </section>
      </div>

      <nav v-if="showToc" class="settings-toc" :aria-label="t('settings.toc.label')">
        <ul>
          <li v-for="s in sections" :key="s.id">
            <a
              :href="`#${s.id}`"
              class="toc-link"
              :class="{ active: activeSection === s.id }"
              :aria-current="activeSection === s.id ? 'location' : undefined"
              @click.prevent="scrollTo(s.id)"
            >
              {{ s.label() }}
            </a>
          </li>
        </ul>
      </nav>
    </div>
  </div>
</template>

<style scoped>
.settings-view {
  animation: fade-in 0.4s ease both;
}

.settings-layout {
  display: flex;
  gap: 32px;
  align-items: flex-start;
}

/* min-width: 0, or the widest section (a code block) widens the page on phones. */
.settings-stack {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.settings-section {
  scroll-margin-top: 24px;
}

.settings-toc {
  position: sticky;
  top: 32px;
  width: 160px;
  flex-shrink: 0;
}

.settings-toc ul {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.toc-link {
  display: block;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  font-size: 0.82rem;
  color: var(--text-secondary);
  text-decoration: none;
  transition: background-color 0.2s, color 0.2s;
}

.toc-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.toc-link:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

/* Active: tint plus accent text; no edge bar (a coloured edge over 1 px
   reads as a generic side-tab). */
.toc-link.active {
  color: var(--accent);
  background: var(--accent-glow);
}

@media (max-width: 1024px) {
  .settings-toc {
    display: none;
  }
}

@media (pointer: coarse) {
  .toc-link {
    display: flex;
    align-items: center;
    min-height: 44px;
  }
}
</style>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import SettingsAccount from '../components/settings/SettingsAccount.vue'
import { getAppMode } from '../lib/app-mode'
import SettingsServers from '../components/settings/SettingsServers.vue'
import SettingsAuth from '../components/settings/SettingsAuth.vue'
import SettingsAppearance from '../components/settings/SettingsAppearance.vue'
import SettingsAbout from '../components/settings/SettingsAbout.vue'

const allSections = [
  { id: 'account', label: 'Account' },
  { id: 'servers', label: 'Servers' },
  { id: 'auth', label: 'Authentication' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'about', label: 'About' },
] as const

// Hub mode: the sidecar owns the controller and sign-in, so no Servers/vault sections.
const hub = getAppMode() === 'hub'
const sections = allSections.filter((s) =>
  hub ? s.id !== 'servers' && s.id !== 'auth' : s.id !== 'account',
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
      <h1 class="page-title">Settings</h1>
      <p class="page-subtitle">Configure the panel and connected servers</p>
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
          <SettingsServers v-else-if="s.id === 'servers'" />
          <SettingsAuth v-else-if="s.id === 'auth'" />
          <SettingsAppearance v-else-if="s.id === 'appearance'" />
          <SettingsAbout v-else-if="s.id === 'about'" />
        </section>
      </div>

      <nav v-if="showToc" class="settings-toc">
        <ul>
          <li
            v-for="s in sections"
            :key="s.id"
            :class="{ active: activeSection === s.id }"
            @click="scrollTo(s.id)"
          >
            {{ s.label }}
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

.settings-stack {
  flex: 1;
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

.settings-toc li {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  font-size: 0.82rem;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
  border-left: 2px solid transparent;
}

.settings-toc li:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.settings-toc li.active {
  color: var(--accent);
  background: var(--accent-glow);
  border-left-color: var(--accent);
}

@media (max-width: 1024px) {
  .settings-toc {
    display: none;
  }
}
</style>

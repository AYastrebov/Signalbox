<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '../../stores/auth'
import { useSettingsStore } from '../../stores/settings'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const settings = useSettingsStore()

const showLock = computed(() => auth.mode === 'passphrase' && auth.unlocked)
const useMock = import.meta.env.VITE_MOCK === 'true'

const navItems = [
  { to: { name: 'dashboard' }, label: 'Dashboard', icon: 'grid', match: ['dashboard'] },
  { to: { name: 'peers' }, label: 'Peers', icon: 'users', match: ['peers', 'peer-detail'] },
  { to: { name: 'settings' }, label: 'Settings', icon: 'settings', match: ['settings'] },
] as const

const activeIndex = computed(() => {
  const name = route.name?.toString() ?? ''
  return navItems.findIndex((item) => item.match.includes(name as never))
})

function lockPanel() {
  auth.lock()
  router.push({ name: 'unlock' })
}

function cycleTheme() {
  const order = ['auto', 'dark', 'light'] as const
  const idx = order.indexOf(settings.theme)
  settings.setTheme(order[(idx + 1) % order.length])
}

const themeLabel = computed(() => {
  if (settings.theme === 'auto') return 'Auto'
  return settings.theme === 'dark' ? 'Light' : 'Dark'
})
</script>

<template>
  <aside class="sidebar">
    <div class="sidebar-header">
      <div class="logo-mark">
        <svg aria-hidden="true" width="28" height="28" viewBox="0 0 28 28" fill="none">
          <circle cx="14" cy="14" r="12" stroke="var(--accent)" stroke-width="1.5" opacity="0.4"/>
          <circle cx="14" cy="14" r="6" stroke="var(--accent)" stroke-width="1.5"/>
          <circle cx="14" cy="14" r="2" fill="var(--accent)"/>
          <line x1="14" y1="2" x2="14" y2="8" stroke="var(--accent)" stroke-width="1" opacity="0.5"/>
          <line x1="14" y1="20" x2="14" y2="26" stroke="var(--accent)" stroke-width="1" opacity="0.5"/>
          <line x1="2" y1="14" x2="8" y2="14" stroke="var(--accent)" stroke-width="1" opacity="0.5"/>
          <line x1="20" y1="14" x2="26" y2="14" stroke="var(--accent)" stroke-width="1" opacity="0.5"/>
        </svg>
      </div>
      <div class="logo-text">
        <span class="logo-title">AmneziaWG</span>
        <span class="logo-subtitle">Control Panel</span>
      </div>
    </div>

    <nav class="sidebar-nav">
      <RouterLink
        v-for="(item, i) in navItems"
        :key="item.label"
        :to="item.to"
        class="nav-item"
        :class="{ active: activeIndex === i }"
      >
        <svg aria-hidden="true" v-if="item.icon === 'grid'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <rect x="1" y="1" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
          <rect x="10.5" y="1" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
          <rect x="1" y="10.5" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
          <rect x="10.5" y="10.5" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
        </svg>
        <svg aria-hidden="true" v-else-if="item.icon === 'users'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <circle cx="7" cy="5.5" r="3" stroke="currentColor" stroke-width="1.4"/>
          <path d="M1.5 15.5c0-2.5 2.2-4.5 5.5-4.5s5.5 2 5.5 4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
          <circle cx="13.5" cy="6.5" r="2" stroke="currentColor" stroke-width="1.2" opacity="0.6"/>
          <path d="M14 11c1.8.3 3 1.5 3 3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" opacity="0.6"/>
        </svg>
        <svg aria-hidden="true" v-else-if="item.icon === 'settings'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <circle cx="9" cy="9" r="2.5" stroke="currentColor" stroke-width="1.4"/>
          <path d="M14.5 9.5a5.5 5.5 0 00-11 0" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M9 2v2M9 14v2M2 9h2M14 9h2M4.05 4.05l1.41 1.41M12.54 12.54l1.41 1.41M4.05 13.95l1.41-1.41M12.54 5.46l1.41-1.41" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <span class="nav-label">{{ item.label }}</span>
        <span v-if="activeIndex === i" class="nav-indicator" />
      </RouterLink>
    </nav>

    <div class="sidebar-footer">
      <button v-if="showLock" class="lock-btn" @click="lockPanel" title="Lock panel">
        <svg aria-hidden="true" class="lock-icon" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <rect x="3" y="7" width="10" height="7" rx="1.5" stroke="currentColor" stroke-width="1.3"/>
          <path d="M5 7V4.5a3 3 0 016 0V7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <span class="lock-label">Lock</span>
      </button>

      <button class="theme-toggle" @click="cycleTheme" :title="`Theme: ${settings.theme}`">
        <!-- Auto icon -->
        <svg aria-hidden="true" v-if="settings.theme === 'auto'" class="theme-icon" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="5" stroke="currentColor" stroke-width="1.3"/>
          <path d="M8 1v2M8 13v2M1 8h2M13 8h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <!-- Sun icon (shown when dark is forced or auto-resolved dark) -->
        <svg aria-hidden="true" v-else-if="settings.theme === 'dark'" class="theme-icon" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="3.5" stroke="currentColor" stroke-width="1.3"/>
          <line x1="8" y1="1" x2="8" y2="3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="8" y1="13" x2="8" y2="15" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="1" y1="8" x2="3" y2="8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="13" y1="8" x2="15" y2="8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="3.05" y1="3.05" x2="4.46" y2="4.46" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="11.54" y1="11.54" x2="12.95" y2="12.95" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="3.05" y1="12.95" x2="4.46" y2="11.54" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="11.54" y1="4.46" x2="12.95" y2="3.05" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <!-- Moon icon -->
        <svg aria-hidden="true" v-else class="theme-icon" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <path d="M13.5 9.5a5.5 5.5 0 01-7-7 5.5 5.5 0 107 7z" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="theme-label">{{ themeLabel }} mode</span>
      </button>

      <div class="footer-badge">
        <span class="badge-dot" :class="{ mock: useMock }" />
        <span class="badge-text">{{ useMock ? 'Mock Mode' : 'Live' }}</span>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  position: fixed;
  top: 0;
  left: 0;
  width: var(--sidebar-width);
  height: 100vh;
  background: var(--bg-primary);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  z-index: 100;
}

.sidebar-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 24px 20px 20px;
  border-bottom: 1px solid var(--border);
}

.logo-mark {
  flex-shrink: 0;
  width: 38px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-glow);
  border-radius: 10px;
  border: 1px solid var(--border-accent);
}

.logo-text {
  display: flex;
  flex-direction: column;
}

.logo-title {
  font-family: var(--font-mono);
  font-weight: 600;
  font-size: 0.9rem;
  color: var(--text-primary);
  letter-spacing: -0.02em;
}

.logo-subtitle {
  font-size: 0.7rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin-top: 1px;
}

.sidebar-nav {
  flex: 1;
  padding: 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: 0.87rem;
  font-weight: 450;
  transition: all 0.2s;
  position: relative;
  text-decoration: none;
}

.nav-item:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.nav-item.active {
  color: var(--accent);
  background: var(--accent-glow);
}

.nav-icon {
  flex-shrink: 0;
}

.nav-indicator {
  position: absolute;
  right: -12px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 20px;
  background: var(--accent);
  border-radius: 3px 0 0 3px;
  box-shadow: 0 0 8px var(--accent-glow-strong);
}

.sidebar-footer {
  padding: 16px 20px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.lock-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.78rem;
  cursor: pointer;
  transition: all 0.2s;
  width: 100%;
}

.lock-btn:hover {
  border-color: var(--border-accent);
  color: var(--text-primary);
  background: var(--bg-hover);
}

.lock-icon {
  flex-shrink: 0;
}

.theme-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.78rem;
  cursor: pointer;
  transition: all 0.2s;
  width: 100%;
}

.theme-toggle:hover {
  border-color: var(--border-accent);
  color: var(--text-primary);
  background: var(--bg-hover);
}

.theme-icon {
  flex-shrink: 0;
  transition: transform 0.3s;
}

.theme-toggle:hover .theme-icon {
  transform: rotate(15deg);
}

.theme-label {
  font-size: 0.75rem;
}

.footer-badge {
  display: flex;
  align-items: center;
  gap: 8px;
}

.badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--online);
}

.badge-dot.mock {
  background: var(--warning);
  animation: pulse-glow 2s ease-in-out infinite;
}

.badge-text {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

@keyframes pulse-glow {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}

@media (max-width: 768px) {
  .sidebar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    width: 100%;
    height: auto;
    flex-direction: row;
    align-items: center;
    border-right: none;
    border-bottom: 1px solid var(--border);
    padding-top: env(safe-area-inset-top, 0);
  }

  .sidebar-header {
    border-bottom: none;
    padding: 10px 14px;
    flex-shrink: 0;
  }

  .logo-mark {
    width: 36px;
    height: 36px;
  }

  .sidebar-nav {
    flex: 1;
    flex-direction: row;
    padding: 8px 4px;
    gap: 4px;
    justify-content: center;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .sidebar-nav::-webkit-scrollbar {
    display: none;
  }

  .nav-item {
    min-height: 44px;
    padding: 10px 14px;
    flex-shrink: 0;
  }

  .nav-indicator {
    display: none;
  }

  .sidebar-footer {
    padding: 8px 14px 8px 4px;
    border-top: none;
    flex-direction: row;
    flex-shrink: 0;
    gap: 8px;
  }

  .lock-btn {
    width: 44px;
    height: 44px;
    padding: 0;
    justify-content: center;
  }

  .lock-label {
    display: none;
  }

  .theme-toggle {
    width: 44px;
    height: 44px;
    padding: 0;
    justify-content: center;
  }

  .theme-label {
    display: none;
  }

  .footer-badge {
    display: none;
  }
}

@media (max-width: 480px) {
  .logo-text {
    display: none;
  }

  .sidebar-header {
    padding: 10px 6px 10px 12px;
  }
}
</style>

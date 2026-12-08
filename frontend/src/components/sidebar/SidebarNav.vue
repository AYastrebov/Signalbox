<script setup lang="ts">
import BrandMark from '../common/BrandMark.vue'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '../../stores/auth'
import { useSettingsStore } from '../../stores/settings'
import { useSessionStore } from '../../stores/session'
import { getAppMode } from '../../lib/app-mode'
import { useStreamHealth } from '../../composables/useStream'
import { useMediaQuery } from '../../composables/useMediaQuery'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const settings = useSettingsStore()

const session = useSessionStore()
const hub = getAppMode() === 'hub'
const showLock = computed(() => hub || (auth.mode === 'passphrase' && auth.unlocked))
const useMock = import.meta.env.VITE_MOCK === 'true'

const { health, error: streamError } = useStreamHealth()
const badgeLabel = computed(() => {
  const state = t(`nav.health.${health.value}`)
  return useMock ? t('nav.health.mock', { state }) : state
})
const badgeTitle = computed(() =>
  health.value === 'error' && streamError.value ? streamError.value : undefined,
)

interface NavItem {
  to: { name: string }
  label: string
  icon: string
  match: readonly string[]
  /** Hub feature that must be on offer for the item to show. */
  feature?: string
  /** The nav group it belongs to: a headed run on the desk, one folded item on phones. */
  group?: 'configure'
  /** On phones it moves into the More menu, with the footer's controls. */
  more?: true
}

const allNavItems: readonly NavItem[] = [
  { to: { name: 'dashboard' }, label: 'nav.dashboard', icon: 'grid', match: ['dashboard'] },
  { to: { name: 'connections' }, label: 'nav.connections', icon: 'connections', match: ['connections'] },
  { to: { name: 'proxies' }, label: 'nav.proxies', icon: 'proxies', match: ['proxies'] },
  { to: { name: 'rules' }, label: 'nav.rules', icon: 'rules', match: ['rules'] },
  { to: { name: 'logs' }, label: 'nav.logs', icon: 'logs', match: ['logs'] },
  { to: { name: 'listeners' }, label: 'nav.listeners', icon: 'listeners', match: ['listeners'], feature: 'forms-listeners', group: 'configure' },
  { to: { name: 'users' }, label: 'nav.users', icon: 'users', match: ['users'], feature: 'users', group: 'configure' },
  { to: { name: 'exits' }, label: 'nav.exits', icon: 'exits', match: ['exits'], feature: 'forms-exits', group: 'configure' },
  { to: { name: 'routing' }, label: 'nav.routing', icon: 'routing', match: ['routing'], feature: 'forms-routing', group: 'configure' },
  { to: { name: 'certificates' }, label: 'nav.certificates', icon: 'certificates', match: ['certificates'], feature: 'forms-certificates', group: 'configure' },
  { to: { name: 'global' }, label: 'nav.global', icon: 'global', match: ['global'], feature: 'forms-global', group: 'configure' },
  { to: { name: 'config' }, label: 'nav.config', icon: 'config', match: ['config'], feature: 'config-apply', group: 'configure' },
  { to: { name: 'settings' }, label: 'nav.settings', icon: 'settings', match: ['settings'], more: true },
]

const navItems = computed(() =>
  allNavItems.filter((item) => !item.feature || (hub && session.features.includes(item.feature))),
)

// The top bar (≤ 768 px) has room for about seven 44 px items beside the mark, so there a
// group folds into one item that opens its pages, and Settings, the theme and sign-out
// (or lock) share a More menu.
const phone = useMediaQuery('(max-width: 768px)')

/** Runs of items: a group's items sit in one labelled `role="group"` box. */
const sections = computed(() => {
  const out: { key: string; group?: string; items: { item: NavItem; i: number }[] }[] = []
  navItems.value.forEach((item, i) => {
    if (phone.value && item.more) return
    const last = out[out.length - 1]
    if (last && last.group === item.group) last.items.push({ item, i })
    else out.push({ key: item.group ?? `items-${i}`, group: item.group, items: [{ item, i }] })
  })
  return out
})

const activeIndex = computed(() => {
  const name = route.name?.toString() ?? ''
  return navItems.value.findIndex((item) => item.match.includes(name))
})
const activeItem = computed(() => navItems.value[activeIndex.value])
const moreItems = computed(() => navItems.value.map((item, i) => ({ item, i })).filter(({ item }) => item.more))

// ── Phone menus: one open at a time; Escape, a tap outside, leaving it or navigating closes it ──
const openMenu = shallowRef<string | null>(null)
const menuId = (key: string) => `nav-menu-${key}`
const menuButtonId = (key: string) => `nav-menu-${key}-button`

function toggleMenu(key: string) {
  openMenu.value = openMenu.value === key ? null : key
}

function closeMenu(refocus = false) {
  const key = openMenu.value
  openMenu.value = null
  if (refocus && key) document.getElementById(menuButtonId(key))?.focus()
}

/** Focus moved out of the menu's box (Tab past its last link, or a click elsewhere). */
function onMenuFocusOut(e: FocusEvent) {
  const box = e.currentTarget as HTMLElement
  const next = e.relatedTarget as Node | null
  if (next && !box.contains(next)) closeMenu()
}

function onPointerDown(e: PointerEvent) {
  const box = openMenu.value && document.getElementById(menuId(openMenu.value))?.parentElement
  if (box && !box.contains(e.target as Node)) closeMenu()
}

watch(openMenu, (key, was) => {
  if (key && !was) document.addEventListener('pointerdown', onPointerDown)
  else if (!key && was) document.removeEventListener('pointerdown', onPointerDown)
})
onScopeDispose(() => document.removeEventListener('pointerdown', onPointerDown))
watch(() => route.fullPath, () => closeMenu())
watch(phone, () => closeMenu())

/** A folded item names the page inside it that is open now. */
function menuLabel(label: string, current: boolean) {
  return current && activeItem.value ? t('nav.current', { label, page: t(activeItem.value.label) }) : label
}

function lockPanel() {
  auth.lock()
  router.push({ name: 'unlock' })
}

async function signOut() {
  // logout() never rejects and clears this tab's session even when the hub doesn't answer.
  await session.logout()
  await router.push({ name: 'login' })
}

function cycleTheme() {
  const order = ['auto', 'dark', 'light'] as const
  const idx = order.indexOf(settings.theme)
  settings.setTheme(order[(idx + 1) % order.length])
}

// The label names the mode the button shows, as before: "Auto", then the
// mode a forced theme switches to next.
const themeLabel = computed(() => {
  if (settings.theme === 'auto') return t('nav.theme.auto')
  return settings.theme === 'dark' ? t('nav.theme.toLight') : t('nav.theme.toDark')
})
</script>

<template>
  <aside class="sidebar">
    <div class="sidebar-header">
      <div class="logo-mark">
        <BrandMark />
      </div>
      <div class="logo-text">
        <span class="logo-title">shoes</span>
        <span class="logo-subtitle">{{ t('common.brand.role') }}</span>
      </div>
    </div>

    <nav class="sidebar-nav">
      <div
        v-for="s in sections"
        :key="s.key"
        :class="s.group ? (phone ? 'nav-menu' : 'nav-group-box') : 'nav-section'"
        @keydown.esc="s.group && openMenu === s.group && closeMenu(true)"
        @focusout="s.group && phone && onMenuFocusOut($event)"
      >
        <button
          v-if="s.group && phone"
          :id="menuButtonId(s.group)"
          type="button"
          class="nav-item nav-menu-button"
          :class="{ active: activeItem?.group === s.group }"
          :aria-expanded="openMenu === s.group"
          :aria-controls="menuId(s.group)"
          :aria-label="menuLabel(t(`nav.${s.group}`), activeItem?.group === s.group)"
          :data-test="`nav-menu-${s.group}`"
          @click="toggleMenu(s.group)"
        >
          <svg aria-hidden="true" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <path d="M2 4.5h3.2M8.8 4.5H16M2 9h8.2M13.8 9H16M2 13.5h2.2M7.8 13.5H16" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            <circle cx="7" cy="4.5" r="1.8" stroke="currentColor" stroke-width="1.4"/>
            <circle cx="12" cy="9" r="1.8" stroke="currentColor" stroke-width="1.4"/>
            <circle cx="6" cy="13.5" r="1.8" stroke="currentColor" stroke-width="1.4"/>
          </svg>
        </button>
        <div
          v-show="!s.group || !phone || openMenu === s.group"
          :id="s.group && phone ? menuId(s.group) : undefined"
          :class="s.group ? (phone ? 'nav-menu-panel' : 'nav-group-items') : 'nav-section'"
          :role="s.group ? 'group' : undefined"
          :aria-labelledby="s.group ? `nav-group-${s.group}` : undefined"
        >
        <p v-if="s.group" :id="`nav-group-${s.group}`" class="nav-group">{{ t(`nav.${s.group}`) }}</p>
        <RouterLink
          v-for="{ item, i } in s.items"
          :key="item.label"
          :to="item.to"
          class="nav-item"
          :class="{ active: activeIndex === i }"
          :aria-label="t(item.label)"
        >
          <svg aria-hidden="true" v-if="item.icon === 'grid'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <rect x="1" y="1" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
            <rect x="10.5" y="1" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
            <rect x="1" y="10.5" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
            <rect x="10.5" y="10.5" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'connections'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <path d="M2 5h9.5M2 5l2.5-2.5M2 5l2.5 2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M16 13H6.5M16 13l-2.5-2.5M16 13l-2.5 2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M11.5 5c1.5 0 2 1 2 2v1M6.5 13c-1.5 0-2-1-2-2v-1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'proxies'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <circle cx="3.5" cy="9" r="2" stroke="currentColor" stroke-width="1.4"/>
            <circle cx="14.5" cy="3.5" r="2" stroke="currentColor" stroke-width="1.4"/>
            <circle cx="14.5" cy="9" r="2" stroke="currentColor" stroke-width="1.4"/>
            <circle cx="14.5" cy="14.5" r="2" stroke="currentColor" stroke-width="1.4"/>
            <path d="M5.5 9h7M5.2 8l7.4-3.6M5.2 10l7.4 3.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'rules'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <path d="M2 4h3M2 9h3M2 14h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
            <path d="M8 4h8M8 9h6M8 14h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'logs'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <rect x="1.5" y="2" width="15" height="14" rx="2" stroke="currentColor" stroke-width="1.4"/>
            <path d="M4.5 6.5l2 1.75-2 1.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M8.5 10.5h5M4.5 13h9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'listeners'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <circle cx="4" cy="9" r="2.5" stroke="currentColor" stroke-width="1.4"/>
            <path d="M6.5 9H16M12.5 5.5L16 9l-3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'users'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <circle cx="7" cy="6" r="2.75" stroke="currentColor" stroke-width="1.4"/>
            <path d="M2 15c0-2.75 2.25-4.5 5-4.5s5 1.75 5 4.5M12 3.5a2.75 2.75 0 010 5M13.5 11c1.6.7 2.5 2.1 2.5 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'exits'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <path d="M2 9h8.5M7 5.5L10.5 9 7 12.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="14" cy="9" r="2.5" stroke="currentColor" stroke-width="1.4"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'routing'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <circle cx="3.5" cy="9" r="1.75" stroke="currentColor" stroke-width="1.4"/>
            <path d="M5.25 9H8c1.5 0 2-4.5 4-4.5h3M8 9c1.5 0 2 4.5 4 4.5h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'certificates'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <rect x="2" y="3" width="14" height="9.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
            <path d="M5 6.5h5M5 9h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            <circle cx="12.5" cy="11.5" r="2" stroke="currentColor" stroke-width="1.4"/>
            <path d="M11.5 13.3V16l1-0.7 1 0.7v-2.7" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'global'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <path d="M3 4.5h1.4M7.6 4.5H15M3 9h6.9M13.1 9H15M3 13.5h3.4M9.6 13.5H15" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            <circle cx="6" cy="4.5" r="1.6" stroke="currentColor" stroke-width="1.4"/>
            <circle cx="11.5" cy="9" r="1.6" stroke="currentColor" stroke-width="1.4"/>
            <circle cx="8" cy="13.5" r="1.6" stroke="currentColor" stroke-width="1.4"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'config'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <path d="M5.5 5L2 9l3.5 4M12.5 5L16 9l-3.5 4M10.5 3.5l-3 11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <svg aria-hidden="true" v-else-if="item.icon === 'settings'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
            <circle cx="9" cy="9" r="2.5" stroke="currentColor" stroke-width="1.4"/>
            <path d="M14.5 9.5a5.5 5.5 0 00-11 0" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M9 2v2M9 14v2M2 9h2M14 9h2M4.05 4.05l1.41 1.41M12.54 12.54l1.41 1.41M4.05 13.95l1.41-1.41M12.54 5.46l1.41-1.41" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          </svg>
          <span class="nav-label">{{ t(item.label) }}</span>
          <span v-if="activeIndex === i" class="nav-indicator" />
        </RouterLink>
        </div>
      </div>
    </nav>

    <div
      class="sidebar-footer"
      :class="{ 'nav-menu': phone }"
      @keydown.esc="openMenu === 'more' && closeMenu(true)"
      @focusout="phone && onMenuFocusOut($event)"
    >
      <button
        v-if="phone"
        :id="menuButtonId('more')"
        type="button"
        class="nav-item nav-menu-button"
        :class="{ active: !!activeItem?.more }"
        :aria-expanded="openMenu === 'more'"
        :aria-controls="menuId('more')"
        :aria-label="menuLabel(t('nav.more'), !!activeItem?.more)"
        data-test="nav-menu-more"
        @click="toggleMenu('more')"
      >
        <svg aria-hidden="true" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <circle cx="3.5" cy="9" r="1.5" fill="currentColor"/>
          <circle cx="9" cy="9" r="1.5" fill="currentColor"/>
          <circle cx="14.5" cy="9" r="1.5" fill="currentColor"/>
        </svg>
      </button>
      <div
        v-show="!phone || openMenu === 'more'"
        :id="phone ? menuId('more') : undefined"
        :class="phone ? 'nav-menu-panel' : 'footer-body'"
        :role="phone ? 'group' : undefined"
        :aria-label="phone ? t('nav.more') : undefined"
      >
      <RouterLink
        v-for="{ item, i } in phone ? moreItems : []"
        :key="item.label"
        :to="item.to"
        class="nav-item"
        :class="{ active: activeIndex === i }"
      >
        <svg aria-hidden="true" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
          <circle cx="9" cy="9" r="2.5" stroke="currentColor" stroke-width="1.4"/>
          <path d="M14.5 9.5a5.5 5.5 0 00-11 0" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M9 2v2M9 14v2M2 9h2M14 9h2M4.05 4.05l1.41 1.41M12.54 12.54l1.41 1.41M4.05 13.95l1.41-1.41M12.54 5.46l1.41-1.41" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <span class="nav-label">{{ t(item.label) }}</span>
      </RouterLink>
      <button v-if="showLock" class="lock-btn" @click="hub ? signOut() : lockPanel()" :title="hub ? t('nav.signOut') : t('nav.lockPanel')">
        <svg aria-hidden="true" class="lock-icon" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <rect x="3" y="7" width="10" height="7" rx="1.5" stroke="currentColor" stroke-width="1.3"/>
          <path d="M5 7V4.5a3 3 0 016 0V7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        <span class="lock-label">{{ hub ? t('nav.signOut') : t('nav.lock') }}</span>
      </button>

      <button class="theme-toggle" @click="cycleTheme" :title="t('nav.theme.title', { theme: t(`common.theme.${settings.theme}`) })">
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
        <span class="theme-label">{{ themeLabel }}</span>
      </button>

      <div class="footer-badge" role="status" :title="badgeTitle">
        <span class="badge-dot" :class="health" aria-hidden="true" />
        <span class="badge-text">{{ badgeLabel }}</span>
      </div>
      <p v-if="health === 'error' && streamError" class="badge-error">{{ streamError }}</p>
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
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
  position: relative;
  text-decoration: none;
}

/* The phone's menu buttons share the nav item's look. */
/* (.nav-item.active and :hover outrank it.) */
.nav-menu-button {
  border: none;
  background: none;
  font-family: var(--font-display);
  cursor: pointer;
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

/* Plain runs add no box; a group is a column (a row in the phone's top bar) with its heading. */
.nav-section {
  display: contents;
}

.nav-group-box,
.nav-group-items {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.footer-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* A group heading: in the desk sidebar, and atop the group's menu on phones. */
.nav-group {
  margin: 12px 12px 2px;
  font-size: 0.68rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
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
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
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
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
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

.badge-dot.idle {
  background: var(--offline);
}

.badge-dot.connecting,
.badge-dot.reconnecting {
  background: var(--warning);
  animation: pulse-glow 2s ease-in-out infinite;
}

.badge-dot.offline,
.badge-dot.error {
  background: var(--danger);
}

.badge-error {
  margin: 6px 0 0;
  font-size: 0.72rem;
  line-height: 1.4;
  color: var(--danger);
  overflow-wrap: anywhere;
}

.badge-text {
  font-family: var(--font-mono);
  font-size: 0.7rem;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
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
    /* `safe`: if the items ever overflow, they scroll from the first one
       instead of spilling past the left edge out of reach. */
    justify-content: safe center;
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

  /* A folded group, or More: one bar item; its panel drops below the bar at the right edge
     (the fixed bar is the panel's containing block, so the nav's scroller doesn't clip it). */
  .nav-menu {
    flex-shrink: 0;
  }

  .nav-menu-panel {
    position: absolute;
    top: 100%;
    right: max(8px, env(safe-area-inset-right, 0px));
    width: min(17rem, calc(100vw - 16px));
    max-height: calc(100vh - 100% - 16px);
    overflow-y: auto;
    margin-top: 4px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }

  .nav-menu-panel .nav-group {
    margin: 4px 12px 2px;
  }

  .lock-btn,
  .theme-toggle {
    min-height: 44px;
    padding: 0 12px;
    font-size: 0.87rem;
  }

  .footer-badge,
  .badge-error {
    padding: 4px 12px 0;
  }
}

/* As a top bar, the items don't fit with labels at any width up to 768 px
   (and Russian labels run longer still), so the bar shows icons; each keeps
   its aria-label, and the page title names the view. The menus' panels
   show their labels. */
@media (max-width: 768px) {
  .sidebar-nav > .nav-section .nav-label {
    display: none;
  }

  /* The wordmark stays; the role line ("Панель управления" runs twice as
     wide as "Control Panel") would take the nav's room. */
  .logo-subtitle {
    display: none;
  }

  .nav-item {
    padding: 10px 12px;
    justify-content: center;
    min-width: 44px;
  }

  .nav-menu-panel .nav-item {
    justify-content: flex-start;
  }
}

@media (max-width: 480px) {
  .logo-text {
    display: none;
  }

  /* The mark and seven 44 px items (five views, the Configure menu, More)
     fit a 360 px bar only without gaps; anything narrower scrolls the
     items (from the first one). */
  .sidebar-header {
    padding: 10px 2px 10px 8px;
  }

  .sidebar-nav {
    gap: 0;
    padding: 8px 0;
  }

  .sidebar-footer {
    padding: 8px max(6px, env(safe-area-inset-right, 0px)) 8px 0;
  }
}

/* The buttons' accent ring, not the browser's default. Drawn inside the item: the phone bar's
   items sit edge to edge, and a ring outside would be clipped or touch the next one. */
.nav-item:focus-visible,
.lock-btn:focus-visible,
.theme-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

/* Touch screens at any width (a touch laptop keeps the side layout). */
@media (pointer: coarse) {
  .nav-item,
  .lock-btn,
  .theme-toggle {
    min-height: 44px;
  }
}
</style>

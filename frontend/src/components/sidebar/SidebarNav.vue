<script setup lang="ts">
import BrandMark from '../common/BrandMark.vue'
import NavIcon from './NavIcon.vue'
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

type Group = 'activity' | 'advanced'

interface NavItem {
  to: { name: string }
  label: string
  icon: string
  match: readonly string[]
  /** Hub feature that must be on offer for the item to show. */
  feature?: string
  /** The headed run it belongs to in the hub's sidebar. Direct mode has one flat list. */
  group?: Group
  /** On phones it moves into the More menu, with the footer's controls. */
  more?: true
}

// By job: what the operator does most comes first (see what runs, add a listener, give people
// access), then the live views, then the pages that shape shoes' config in detail.
const allNavItems: readonly NavItem[] = [
  { to: { name: 'dashboard' }, label: 'nav.dashboard', icon: 'grid', match: ['dashboard'] },
  { to: { name: 'listeners' }, label: 'nav.listeners', icon: 'listeners', match: ['listeners'], feature: 'forms-listeners' },
  { to: { name: 'users' }, label: 'nav.users', icon: 'users', match: ['users'], feature: 'users' },
  { to: { name: 'connections' }, label: 'nav.connections', icon: 'connections', match: ['connections'], group: 'activity' },
  { to: { name: 'proxies' }, label: 'nav.proxies', icon: 'proxies', match: ['proxies'], group: 'activity' },
  { to: { name: 'rules' }, label: 'nav.rules', icon: 'rules', match: ['rules'], group: 'activity' },
  { to: { name: 'logs' }, label: 'nav.logs', icon: 'logs', match: ['logs'], group: 'activity' },
  { to: { name: 'exits' }, label: 'nav.exits', icon: 'exits', match: ['exits'], feature: 'forms-exits', group: 'advanced' },
  { to: { name: 'routing' }, label: 'nav.routing', icon: 'routing', match: ['routing'], feature: 'forms-routing', group: 'advanced' },
  { to: { name: 'certificates' }, label: 'nav.certificates', icon: 'certificates', match: ['certificates'], feature: 'forms-certificates', group: 'advanced' },
  { to: { name: 'global' }, label: 'nav.global', icon: 'global', match: ['global'], feature: 'forms-global', group: 'advanced' },
  { to: { name: 'config' }, label: 'nav.config', icon: 'config', match: ['config'], feature: 'config-apply', group: 'advanced' },
  { to: { name: 'settings' }, label: 'nav.settings', icon: 'settings', match: ['settings'], more: true },
]

const navItems = computed(() =>
  allNavItems
    .filter((item) => !item.feature || (hub && session.features.includes(item.feature)))
    .map((item, i) => ({ item: hub ? item : { ...item, group: undefined }, i })),
)
type Entry = (typeof navItems.value)[number]

const activeIndex = computed(() => {
  const name = route.name?.toString() ?? ''
  return navItems.value.findIndex(({ item }) => item.match.includes(name))
})
const activeItem = computed(() => navItems.value[activeIndex.value]?.item)
const inGroup = (group: Group) => navItems.value.filter(({ item }) => item.group === group)

// The top bar (≤ 768 px). With Listeners or Users beside the dashboard, the live views fold
// into one Activity item, so the bar holds five items and has room for their names. Without
// them (direct mode, an older hub) the views stay in the bar as icons. The Advanced pages,
// Settings, the theme and sign-out (or lock) share the More menu.
const phone = useMediaQuery('(max-width: 768px)')
const folded = computed(
  () => phone.value && inGroup('activity').length > 0 && navItems.value.filter(({ item }) => !item.group && !item.more).length > 1,
)

interface Section {
  key: string
  group?: Group
  /** `menu`: one bar item that opens its pages. `toggle`: a heading that shows and hides them. */
  kind: 'plain' | 'heading' | 'menu' | 'toggle'
  items: Entry[]
}

const sections = computed(() => {
  const out: Section[] = []
  for (const entry of navItems.value) {
    const { group, more } = entry.item
    if (phone.value && (more || group === 'advanced')) continue
    const kind = !group || (phone.value && !folded.value) ? 'plain' : phone.value ? 'menu' : group === 'advanced' ? 'toggle' : 'heading'
    const last = out[out.length - 1]
    if (last && last.kind === kind && last.group === group) last.items.push(entry)
    else out.push({ key: group ?? `items-${entry.i}`, group, kind, items: [entry] })
  }
  return out
})

/** In the phone's More menu: Settings, then the Advanced pages under their heading. */
const moreItems = computed(() => navItems.value.filter(({ item }) => item.more))
const moreAdvanced = computed(() => (phone.value ? inGroup('advanced') : []))
const moreActive = computed(() => !!activeItem.value?.more || activeItem.value?.group === 'advanced')

// ── The sidebar's Advanced group: closed until asked for, or until a page inside it is open ──
const ADVANCED_KEY = 'shoes-panel:nav-advanced'
function stored(): boolean {
  try {
    return localStorage.getItem(ADVANCED_KEY) === 'open'
  } catch {
    return false
  }
}
const advancedOpen = shallowRef(stored() || activeItem.value?.group === 'advanced')
watch(activeItem, (item) => {
  if (item?.group === 'advanced') advancedOpen.value = true
})
function toggleAdvanced() {
  advancedOpen.value = !advancedOpen.value
  try {
    localStorage.setItem(ADVANCED_KEY, advancedOpen.value ? 'open' : 'closed')
  } catch {
    // Private mode: it stays for this visit.
  }
}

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
  <aside class="sidebar" :class="{ labelled: folded }">
    <div class="sidebar-header">
      <div class="logo-mark">
        <BrandMark />
      </div>
      <div class="logo-text">
        <span class="logo-title">signalbox</span>
        <span class="logo-subtitle">{{ t('common.brand.role') }}</span>
      </div>
    </div>

    <nav class="sidebar-nav">
      <template v-for="s in sections" :key="s.key">
        <div v-if="s.kind === 'plain'" class="nav-section">
          <RouterLink
            v-for="{ item, i } in s.items"
            :key="item.label"
            :to="item.to"
            class="nav-item"
            :class="{ active: activeIndex === i }"
            :aria-label="t(item.label)"
          >
            <NavIcon :name="item.icon" />
            <span class="nav-label">{{ t(item.label) }}</span>
            <span v-if="activeIndex === i" class="nav-indicator" />
          </RouterLink>
        </div>

        <!-- A group in the sidebar: its heading (a switch, for Advanced) and its pages. -->
        <div v-else-if="s.kind !== 'menu'" class="nav-group-box">
          <button
            v-if="s.kind === 'toggle'"
            :id="`nav-group-${s.group}`"
            type="button"
            class="nav-group nav-group-toggle"
            :class="{ holds: !advancedOpen && activeItem?.group === s.group }"
            :aria-expanded="advancedOpen"
            :aria-controls="`nav-group-${s.group}-items`"
            :data-test="`nav-group-${s.group}`"
            @click="toggleAdvanced"
          >
            {{ t(`nav.${s.group}`) }}
            <svg aria-hidden="true" class="nav-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <p v-else :id="`nav-group-${s.group}`" class="nav-group">{{ t(`nav.${s.group}`) }}</p>
          <div
            v-show="s.kind !== 'toggle' || advancedOpen"
            :id="`nav-group-${s.group}-items`"
            class="nav-group-items"
            role="group"
            :aria-labelledby="`nav-group-${s.group}`"
          >
            <RouterLink
              v-for="{ item, i } in s.items"
              :key="item.label"
              :to="item.to"
              class="nav-item"
              :class="{ active: activeIndex === i }"
              :aria-label="t(item.label)"
            >
              <NavIcon :name="item.icon" />
              <span class="nav-label">{{ t(item.label) }}</span>
              <span v-if="activeIndex === i" class="nav-indicator" />
            </RouterLink>
          </div>
        </div>

        <!-- The same group in the phone's bar: one item that opens its pages. -->
        <div
          v-else
          class="nav-menu"
          @keydown.esc="openMenu === s.group && closeMenu(true)"
          @focusout="onMenuFocusOut($event)"
        >
          <button
            :id="menuButtonId(s.key)"
            type="button"
            class="nav-item nav-menu-button"
            :class="{ active: activeItem?.group === s.group }"
            :aria-expanded="openMenu === s.group"
            :aria-controls="menuId(s.key)"
            :aria-label="menuLabel(t(`nav.${s.group}`), activeItem?.group === s.group)"
            :data-test="`nav-menu-${s.group}`"
            @click="toggleMenu(s.key)"
          >
            <NavIcon name="activity" />
            <span class="nav-label">{{ t(`nav.${s.group}`) }}</span>
          </button>
          <div
            v-show="openMenu === s.group"
            :id="menuId(s.key)"
            class="nav-menu-panel"
            role="group"
            :aria-labelledby="`nav-group-${s.group}`"
          >
            <p :id="`nav-group-${s.group}`" class="nav-group">{{ t(`nav.${s.group}`) }}</p>
            <RouterLink
              v-for="{ item, i } in s.items"
              :key="item.label"
              :to="item.to"
              class="nav-item"
              :class="{ active: activeIndex === i }"
              :aria-label="t(item.label)"
            >
              <NavIcon :name="item.icon" />
              <span class="nav-label">{{ t(item.label) }}</span>
            </RouterLink>
          </div>
        </div>
      </template>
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
        :class="{ active: moreActive }"
        :aria-expanded="openMenu === 'more'"
        :aria-controls="menuId('more')"
        :aria-label="menuLabel(t('nav.more'), moreActive)"
        data-test="nav-menu-more"
        @click="toggleMenu('more')"
      >
        <NavIcon name="more" />
        <span class="nav-label">{{ t('nav.more') }}</span>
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
        <NavIcon :name="item.icon" />
        <span class="nav-label">{{ t(item.label) }}</span>
      </RouterLink>
      <div v-if="moreAdvanced.length" class="nav-more-group" role="group" aria-labelledby="nav-group-advanced">
        <p id="nav-group-advanced" class="nav-group">{{ t('nav.advanced') }}</p>
        <RouterLink
          v-for="{ item, i } in moreAdvanced"
          :key="item.label"
          :to="item.to"
          class="nav-item"
          :class="{ active: activeIndex === i }"
        >
          <NavIcon :name="item.icon" />
          <span class="nav-label">{{ t(item.label) }}</span>
        </RouterLink>
      </div>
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

/* Advanced's heading is the switch that shows its pages: the same label, as wide as an item. */
.nav-group-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 8px 0 0;
  padding: 8px 12px;
  min-height: 32px;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  font-family: var(--font-display);
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}

.nav-group-toggle:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

/* Closed over the page that is open: the heading says where you are. */
.nav-group-toggle.holds {
  color: var(--accent);
}

.nav-chevron {
  flex-shrink: 0;
  transition: transform 0.2s;
}

.nav-group-toggle[aria-expanded='true'] .nav-chevron {
  transform: rotate(180deg);
}

.nav-more-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* What follows a group (Settings) stands clear of it, so it doesn't read as its last page. */
.nav-group-box + .nav-section > .nav-item {
  margin-top: 12px;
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

/* As a top bar. Five items (the hub: three pages, Activity, More) carry their names under
   the icons. Six views don't fit with names at any width up to 768 px (and Russian runs
   longer still), so that bar shows icons; each keeps its aria-label, and the page title
   names the view. The menus' panels show their labels. */
@media (max-width: 768px) {
  .sidebar:not(.labelled) .sidebar-nav > .nav-section .nav-label,
  .sidebar:not(.labelled) .nav-menu-button .nav-label {
    display: none;
  }

  .labelled .sidebar-nav > .nav-section .nav-item,
  .labelled .nav-menu-button {
    flex-direction: column;
    gap: 3px;
    padding: 6px 8px;
    font-size: 0.7rem;
    line-height: 1.2;
  }

  /* The wordmark stays; the role line would take the nav's room. */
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

  /* The mark and the items fit a 360 px bar only without gaps: six 44 px
     icons in direct mode, five named items in the hub. Anything narrower
     scrolls the items (from the first one). */
  .sidebar-header {
    padding: 10px 2px 10px 8px;
  }

  .sidebar-nav {
    gap: 0;
    padding: 8px 0;
  }

  /* Russian's five names fit a 360 px bar only this close together. */
  .labelled .sidebar-nav > .nav-section .nav-item,
  .labelled .nav-menu-button {
    padding: 6px 5px;
  }

  .sidebar-footer {
    padding: 8px max(6px, env(safe-area-inset-right, 0px)) 8px 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nav-chevron {
    transition: none;
  }
}

/* The buttons' accent ring, not the browser's default. Drawn inside the item: the phone bar's
   items sit edge to edge, and a ring outside would be clipped or touch the next one. */
.nav-item:focus-visible,
.nav-group-toggle:focus-visible,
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

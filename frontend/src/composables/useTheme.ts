import { shallowRef, watchEffect } from 'vue'

export type Theme = 'dark' | 'light'

const STORAGE_KEY = 'awg-panel-theme'

// SSR note: this module assumes a browser. Pure SPA today; if SSR is ever
// added, guard `localStorage` / `window` access and provide a server fallback.
function getInitialTheme(): Theme {
  const stored = localStorage.getItem(STORAGE_KEY)
  if (stored === 'light' || stored === 'dark') return stored
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

const theme = shallowRef<Theme>(getInitialTheme())

// Single effect mirrors the theme ref to the DOM + localStorage. Registered
// once at module load so multiple useTheme() callers don't install duplicates.
watchEffect(() => {
  document.documentElement.setAttribute('data-theme', theme.value)
  localStorage.setItem(STORAGE_KEY, theme.value)
})

function toggle() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
}

export function useTheme() {
  return { theme, toggle }
}

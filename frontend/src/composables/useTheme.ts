import { computed } from 'vue'
import { useSettingsStore } from '../stores/settings'
import type { ThemeSetting } from '../stores/settings'

export type Theme = 'dark' | 'light'

/**
 * Compatibility shim over `useSettingsStore`.
 * Returns the *resolved* theme (never 'auto') and a toggle that cycles
 * auto → dark → light → auto.
 *
 * @deprecated Use `useSettingsStore` directly. This shim will be removed
 *             in the next minor version.
 */
export function useTheme() {
  const settings = useSettingsStore()

  const theme = computed<Theme>(() => {
    if (settings.theme !== 'auto') return settings.theme
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })

  function toggle() {
    const order: ThemeSetting[] = ['auto', 'dark', 'light']
    const idx = order.indexOf(settings.theme)
    settings.setTheme(order[(idx + 1) % order.length])
  }

  return { theme, toggle }
}

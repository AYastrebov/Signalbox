import { createApp, watch, watchEffect } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { loadRuntimeConfig } from './lib/runtime-config'
import { useSettingsStore } from './stores/settings'
import { browserLocale, i18n, setLocale } from './i18n'
import { resolveLocale } from './i18n/registry'
import { installPreloadErrorHandler } from './lib/app-update'
import { installClickFocus } from './lib/click-focus'
// Fonts are bundled, not fetched from Google: a self-hosted admin panel
// shouldn't call a third party on every open, or lose its type when that's
// blocked. unicode-range means only the scripts a page uses are downloaded.
import '@fontsource-variable/outfit'
// Outfit has no Cyrillic. Onest, a geometric grotesque drawn for Cyrillic,
// matches its weight and x-height; it sits after Outfit in --font-display,
// so it only draws the letters Outfit lacks, and only its Cyrillic files load.
import '@fontsource-variable/onest'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import './assets/main.css'

async function bootstrap() {
  // Before anything lazy loads: a chunk gone after an upgrade offers a reload instead of throwing.
  installPreloadErrorHandler()
  installClickFocus()
  await loadRuntimeConfig()
  const app = createApp(App)
  app.use(createPinia())

  // Initialize settings and wire up theme side-effect before routing
  const settings = useSettingsStore()

  const mql = window.matchMedia('(prefers-color-scheme: dark)')
  function resolveTheme() {
    return settings.theme === 'auto' ? (mql.matches ? 'dark' : 'light') : settings.theme
  }

  watchEffect(() => {
    document.documentElement.setAttribute('data-theme', resolveTheme())
  })

  mql.addEventListener('change', () => {
    if (settings.theme === 'auto') {
      document.documentElement.setAttribute('data-theme', resolveTheme())
    }
  })

  // The language is settled before mount, so the first paint is already in
  // it. `auto` follows the browser, including a change while the tab is open.
  // A locale whose files fail to download leaves the current one in place
  // (English is bundled), so the panel never fails to start over a chunk.
  app.use(i18n)
  const applyLocale = async () => {
    try {
      await setLocale(resolveLocale(settings.locale, browserLocale.value))
    } catch (e) {
      console.warn('Could not load the selected language; staying in', i18n.global.locale.value, e)
    }
  }
  await applyLocale()
  watch([() => settings.locale, browserLocale], () => void applyLocale())

  app.use(router)
  app.mount('#app')
}

bootstrap()

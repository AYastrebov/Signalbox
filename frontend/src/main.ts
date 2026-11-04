import { createApp, watchEffect } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { loadRuntimeConfig } from './lib/runtime-config'
import { useSettingsStore } from './stores/settings'
// Fonts are bundled, not fetched from Google: a self-hosted admin panel
// shouldn't call a third party on every open, or lose its type when that's
// blocked. unicode-range means only the scripts a page uses are downloaded.
import '@fontsource-variable/outfit'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-mono/600.css'
import './assets/main.css'

async function bootstrap() {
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

  app.use(router)
  app.mount('#app')
}

bootstrap()

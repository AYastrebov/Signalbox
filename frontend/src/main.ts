import { createApp, watchEffect } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { loadRuntimeConfig } from './lib/runtime-config'
import { useSettingsStore } from './stores/settings'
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

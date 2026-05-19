import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { loadRuntimeConfig } from './lib/runtime-config'
import './assets/main.css'

async function bootstrap() {
  await loadRuntimeConfig()
  const app = createApp(App)
  app.use(createPinia())
  app.use(router)
  app.mount('#app')
}

bootstrap()

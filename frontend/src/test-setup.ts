import { beforeEach } from 'vitest'
import { config } from '@vue/test-utils'
import { i18n, loadAreas, setLocale, type LazyArea } from './i18n'

// Every mount gets the app's i18n instance, so components can call useI18n()
// without each test installing it. Tests run in English unless they switch.
config.global.plugins = [...(config.global.plugins ?? []), i18n]

// Every area up front, lazy ones included (the routes load them in the app),
// so a component test can mount a form without its route. Russian picks them
// up when a test switches to it.
const AREAS = Object.keys(import.meta.glob('./i18n/locales/en/*.json')).map((p) => p.replace(/^.*\/(\w+)\.json$/, '$1'))
await loadAreas(AREAS as LazyArea[])

// And the review's YAML writer, which a page loads with its first review.
await import('./components/config/change-yaml')

beforeEach(async () => {
  await setLocale('en')
})

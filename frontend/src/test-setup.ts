import { beforeEach } from 'vitest'
import { config } from '@vue/test-utils'
import { i18n, setLocale } from './i18n'

// Every mount gets the app's i18n instance, so components can call useI18n()
// without each test installing it. Tests run in English unless they switch.
config.global.plugins = [...(config.global.plugins ?? []), i18n]

beforeEach(async () => {
  await setLocale('en')
})

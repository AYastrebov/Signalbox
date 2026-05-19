import { ref, watch, readonly } from 'vue'
import { defineStore } from 'pinia'
import { migrateThemeKey } from '../lib/migrations'

export type ThemeSetting = 'auto' | 'dark' | 'light'
export type DateFormat = 'relative' | 'iso' | 'locale'
export type ByteUnits = 'binary' | 'decimal'

const STORAGE_KEY = 'panel.settings.v1'

interface PersistedSettings {
  theme: ThemeSetting
  dateFormat: DateFormat
  byteUnits: ByteUnits
  idleTimeoutMinutes: number
}

function load(): PersistedSettings | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as PersistedSettings
  } catch {
    return null
  }
}

function getInitial(): PersistedSettings {
  const stored = load()
  if (stored) return stored

  // Migrate from old theme key if present
  const migratedTheme = migrateThemeKey()
  return {
    theme: migratedTheme ?? 'auto',
    dateFormat: 'relative',
    byteUnits: 'binary',
    idleTimeoutMinutes: 15,
  }
}

export const useSettingsStore = defineStore('settings', () => {
  const initial = getInitial()

  const theme = ref<ThemeSetting>(initial.theme)
  const dateFormat = ref<DateFormat>(initial.dateFormat)
  const byteUnits = ref<ByteUnits>(initial.byteUnits)
  const idleTimeoutMinutes = ref<number>(initial.idleTimeoutMinutes)

  // Persist to localStorage on any change
  watch(
    () => ({
      theme: theme.value,
      dateFormat: dateFormat.value,
      byteUnits: byteUnits.value,
      idleTimeoutMinutes: idleTimeoutMinutes.value,
    }),
    (state) => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    },
    { deep: true },
  )

  function setTheme(value: ThemeSetting) {
    theme.value = value
  }

  function setDateFormat(value: DateFormat) {
    dateFormat.value = value
  }

  function setByteUnits(value: ByteUnits) {
    byteUnits.value = value
  }

  function setIdleTimeoutMinutes(value: number) {
    idleTimeoutMinutes.value = value
  }

  return {
    theme: readonly(theme),
    dateFormat: readonly(dateFormat),
    byteUnits: readonly(byteUnits),
    idleTimeoutMinutes: readonly(idleTimeoutMinutes),
    setTheme,
    setDateFormat,
    setByteUnits,
    setIdleTimeoutMinutes,
  }
})

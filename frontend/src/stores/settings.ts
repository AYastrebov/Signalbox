import { ref, watch, readonly } from 'vue'
import { defineStore } from 'pinia'
import { migrateThemeKey } from '../lib/migrations'

export type ThemeSetting = 'auto' | 'dark' | 'light'
export type DateFormat = 'relative' | 'iso' | 'locale'
export type ByteUnits = 'binary' | 'decimal'

const STORAGE_KEY = 'panel.settings.v1'
/** Default target for latency tests; URL-test groups use their own `testUrl`. */
export const DEFAULT_PROBE_URL = 'https://www.gstatic.com/generate_204'

interface PersistedSettings {
  theme: ThemeSetting
  dateFormat: DateFormat
  byteUnits: ByteUnits
  idleTimeoutMinutes: number
  probeUrl: string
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
  // Settings saved before a field existed lack it; fill in its default.
  if (stored) return { ...stored, probeUrl: stored.probeUrl || DEFAULT_PROBE_URL }

  // Migrate from old theme key if present
  const migratedTheme = migrateThemeKey()
  return {
    theme: migratedTheme ?? 'auto',
    dateFormat: 'relative',
    byteUnits: 'binary',
    idleTimeoutMinutes: 15,
    probeUrl: DEFAULT_PROBE_URL,
  }
}

export const useSettingsStore = defineStore('settings', () => {
  const initial = getInitial()

  const theme = ref<ThemeSetting>(initial.theme)
  const dateFormat = ref<DateFormat>(initial.dateFormat)
  const byteUnits = ref<ByteUnits>(initial.byteUnits)
  const idleTimeoutMinutes = ref<number>(initial.idleTimeoutMinutes)
  const probeUrl = ref<string>(initial.probeUrl)

  // Persist to localStorage on any change
  watch(
    () => ({
      theme: theme.value,
      dateFormat: dateFormat.value,
      byteUnits: byteUnits.value,
      idleTimeoutMinutes: idleTimeoutMinutes.value,
      probeUrl: probeUrl.value,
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

  /** An http(s) URL, or empty to restore the default. Returns false if rejected. */
  function setProbeUrl(value: string): boolean {
    const v = value.trim()
    if (!v) {
      probeUrl.value = DEFAULT_PROBE_URL
      return true
    }
    try {
      const u = new URL(v)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    } catch {
      return false
    }
    probeUrl.value = v
    return true
  }

  return {
    theme: readonly(theme),
    dateFormat: readonly(dateFormat),
    byteUnits: readonly(byteUnits),
    idleTimeoutMinutes: readonly(idleTimeoutMinutes),
    probeUrl: readonly(probeUrl),
    setTheme,
    setDateFormat,
    setByteUnits,
    setIdleTimeoutMinutes,
    setProbeUrl,
  }
})

const OLD_THEME_KEY = 'awg-panel-theme'

/**
 * Migrate the legacy theme key (`awg-panel-theme`) to the new settings store.
 * Returns the migrated theme value, or `null` if no migration was needed.
 */
export function migrateThemeKey(): 'dark' | 'light' | null {
  try {
    const old = localStorage.getItem(OLD_THEME_KEY)
    if (old === 'dark' || old === 'light') {
      localStorage.removeItem(OLD_THEME_KEY)
      return old
    }
  } catch {
    // ignore
  }
  return null
}

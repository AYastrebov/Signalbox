/**
 * The panel's languages. Adding one means a `locales/<code>/` folder with the
 * same files as `locales/en/`, a row here, and plural rules in `index.ts` if
 * the language needs more than English's two forms.
 *
 * Names are in the language itself: someone who can't read the current
 * language still finds theirs. No flags: a language isn't a country.
 */
export const LOCALES = [
  { code: 'en', name: 'English' },
  { code: 'ru', name: 'Русский' },
] as const

export type LocaleCode = (typeof LOCALES)[number]['code']
/** `auto` follows the browser's language list. */
export type LocaleSetting = 'auto' | LocaleCode

export const DEFAULT_LOCALE: LocaleCode = 'en'

export function isLocaleCode(v: unknown): v is LocaleCode {
  return typeof v === 'string' && LOCALES.some((l) => l.code === v)
}

/** The first browser language the panel has, by primary subtag (`ru-RU` → `ru`). */
export function detectLocale(languages: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages ?? []): LocaleCode {
  for (const tag of languages) {
    const primary = tag.toLowerCase().split('-')[0]
    if (isLocaleCode(primary)) return primary
  }
  return DEFAULT_LOCALE
}

/** `auto` resolves to `browser` (the detected locale), a choice to itself. */
export function resolveLocale(setting: LocaleSetting, browser: LocaleCode = detectLocale()): LocaleCode {
  return setting === 'auto' ? browser : setting
}

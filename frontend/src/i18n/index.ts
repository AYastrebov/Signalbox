import { shallowRef } from 'vue'
import { createI18n } from 'vue-i18n'
import en from './locales/en'
import { DEFAULT_LOCALE, detectLocale, type LocaleCode } from './registry'

export type MessageSchema = typeof en

const ruRules = new Intl.PluralRules('ru')
const RU_FORM = { one: 0, few: 1, many: 2, other: 1 } as const

/**
 * Russian has three plural forms: `1 правило | 2 правила | 5 правил`
 * (one | few | many). Fractions take the "few" form (`1,5 минуты`).
 */
function russianPlural(choice: number, choicesLength: number): number {
  if (choicesLength < 3) return Math.abs(choice) === 1 ? 0 : 1
  return RU_FORM[ruRules.select(Math.abs(choice)) as keyof typeof RU_FORM] ?? 2
}

export const i18n = createI18n<[MessageSchema], LocaleCode, false>({
  legacy: false,
  locale: DEFAULT_LOCALE,
  fallbackLocale: DEFAULT_LOCALE,
  messages: { en } as Record<LocaleCode, MessageSchema>,
  pluralRules: { ru: russianPlural },
  // A missing key in a non-English file falls back to English quietly; the
  // lint rule and the parity test catch it before it ships.
  missingWarn: false,
  fallbackWarn: false,
})

// Every other locale is a lazy chunk: English stays in the main bundle, and
// the others load only when chosen.
const sources = import.meta.glob<{ default: Record<string, unknown> }>('./locales/*/*.json')
const loaded = new Set<LocaleCode>([DEFAULT_LOCALE])

export async function loadLocale(code: LocaleCode): Promise<void> {
  if (loaded.has(code)) return
  const files = Object.entries(sources).filter(([path]) => path.startsWith(`./locales/${code}/`))
  const parts = await Promise.all(files.map(([, load]) => load()))
  i18n.global.setLocaleMessage(code, Object.assign({}, ...parts.map((p) => p.default)) as MessageSchema)
  loaded.add(code)
}

// Each call takes a ticket; only the newest one applies. Picking Russian then
// English before the Russian chunk arrives must end in English.
let latest = 0

/**
 * Loads the locale if needed, then switches every `t()` and `lang` attribute
 * to it. Resolves `false` when a newer call superseded this one. Rejects if
 * the locale's files fail to load; the current locale stays.
 */
export async function setLocale(code: LocaleCode): Promise<boolean> {
  const ticket = ++latest
  await loadLocale(code)
  if (ticket !== latest) return false
  i18n.global.locale.value = code
  if (typeof document !== 'undefined') document.documentElement.lang = code
  return true
}

/**
 * The browser's preferred panel language, kept current by `languagechange`.
 * One listener for the app's lifetime, shared by every reader.
 */
export const browserLocale = shallowRef<LocaleCode>(detectLocale())
if (typeof window !== 'undefined') {
  window.addEventListener('languagechange', () => {
    browserLocale.value = detectLocale()
  })
}

/** The active locale, for code outside components (formatters). Reactive. */
export function currentLocale(): LocaleCode {
  return i18n.global.locale.value
}

/** `t` for code outside components (formatters, diagnostics). Reactive to the locale. */
export const t = i18n.global.t

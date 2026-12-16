import { shallowRef } from 'vue'
import { createI18n } from 'vue-i18n'
import en, { type LazyArea, type LazyMessages } from './locales/en'
import { DEFAULT_LOCALE, detectLocale, type LocaleCode } from './registry'

export type { LazyArea } from './locales/en'
export type MessageSchema = typeof en & LazyMessages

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

// Every other locale is a lazy chunk, one per area file: English's static
// areas stay in the main bundle, the rest loads when chosen. The lazy areas
// (forms, listeners, exits: see LazyAreas in locales/en/index.ts) load in
// every locale only with the routes that use them (`loadAreas`).
const sources = import.meta.glob<{ default: Record<string, unknown> }>('./locales/*/*.json')
// Each area file holds one top-level key named after it (the parity test checks).
const STATIC_AREAS: readonly string[] = Object.keys(en)
// Areas some route asked for. Every locale loaded from then on loads them too.
const areas = new Set<string>()
// One load per `<locale>/<area>`, shared by concurrent callers; a failed one is dropped so it can retry.
const files = new Map<string, Promise<void>>(STATIC_AREAS.map((a) => [`${DEFAULT_LOCALE}/${a}`, Promise.resolve()]))

function loadFile(code: LocaleCode, area: string): Promise<void> {
  const key = `${code}/${area}`
  const known = files.get(key)
  if (known) return known
  const source = sources[`./locales/${key}.json`]
  // A locale without the file falls back to English, key by key.
  if (!source) return Promise.resolve()
  // A chunk that didn't load resolves to undefined (lib/app-update.ts): an error the router
  // knows as one, which drops the entry as a failed load does.
  const done = source()
    .then((m: { default: Record<string, unknown> } | undefined) => {
      if (!m) throw new Error(`Couldn't load the strings of ${key}`)
      i18n.global.mergeLocaleMessage(code, m.default as MessageSchema)
    })
    .catch((e: unknown) => {
      files.delete(key)
      throw e
    })
  files.set(key, done)
  return done
}

/** Loads a locale's static areas and every area a route has loaded so far. */
export async function loadLocale(code: LocaleCode): Promise<void> {
  // An area requested while this waits joins the next round.
  for (;;) {
    const names = [...STATIC_AREAS, ...areas]
    await Promise.all(names.map((a) => loadFile(code, a)))
    if ([...areas].every((a) => names.includes(a))) return
  }
}

/**
 * Loads lazy areas in English (the fallback) and the current locale, for a
 * route that uses their keys; `setLocale` loads them for later locales. Rejects
 * if a file fails to load; the next call retries.
 */
export async function loadAreas(names: readonly LazyArea[]): Promise<void> {
  const added = names.filter((a) => !areas.has(a))
  for (const a of added) areas.add(a)
  try {
    // A locale switch that lands meanwhile has loaded them too (they're in
    // `areas` already); loop once more in case it landed after our snapshot.
    for (;;) {
      const code = currentLocale()
      await Promise.all(names.flatMap((a) => [loadFile(DEFAULT_LOCALE, a), loadFile(code, a)]))
      if (currentLocale() === code) return
    }
  } catch (e) {
    // Don't make later locale switches fetch an area no route has.
    for (const a of added) areas.delete(a)
    throw e
  }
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

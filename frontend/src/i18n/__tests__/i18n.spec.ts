import { afterEach, describe, expect, it, vi } from 'vitest'
import { i18n, setLocale } from '..'
import { LOCALES, detectLocale, resolveLocale } from '../registry'
import { formatBytes, formatDuration, formatMs, formatRate } from '../../utils/format'

// Every locale file, read the way the app's lazy loader sees them.
const files = import.meta.glob<Record<string, unknown>>('../locales/*/*.json', { eager: true, import: 'default' })
const folders = [...new Set(Object.keys(files).map((p) => p.split('/')[2]))]

function keys(obj: unknown, prefix = ''): string[] {
  if (typeof obj !== 'object' || obj === null) return [prefix]
  return Object.entries(obj).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k))
}

function load(code: string): Record<string, Record<string, unknown>> {
  const prefix = `../locales/${code}/`
  return Object.fromEntries(
    Object.entries(files)
      .filter(([p]) => p.startsWith(prefix))
      .map(([p, body]) => [p.slice(prefix.length), body] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  )
}

describe('locale files', () => {
  const en = load('en')

  it('every registry locale has a folder', () => {
    expect(folders.sort()).toEqual(LOCALES.map((l) => l.code).sort())
  })

  it.each(LOCALES.filter((l) => l.code !== 'en').map((l) => l.code))('%s has exactly the English files and keys', (code) => {
    const other = load(code)
    expect(Object.keys(other)).toEqual(Object.keys(en))
    for (const file of Object.keys(en)) expect(keys(other[file]).sort(), file).toEqual(keys(en[file]).sort())
  })

  it('each file holds one top-level key named after the file', () => {
    for (const code of LOCALES.map((l) => l.code)) {
      for (const [file, body] of Object.entries(load(code))) expect(Object.keys(body), `${code}/${file}`).toEqual([file.replace(/\.json$/, '')])
    }
  })

  it('placeholders match between English and each translation', () => {
    const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    for (const code of LOCALES.map((l) => l.code).filter((c) => c !== 'en')) {
      const other = load(code)
      for (const file of Object.keys(en)) {
        for (const key of keys(en[file])) {
          const get = (o: unknown) => key.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], o)
          const a = new Set(placeholders(String(get(en[file]))))
          const b = new Set(placeholders(String(get(other[file]))))
          expect([...b].sort(), `${code}: ${key}`).toEqual([...a].sort())
        }
      }
    }
  })
})

// Copy the stage 5 UI/UX test found wrong (spec 27, "## Stage 5" → "### Routing").
describe('stage 5 routing copy', () => {
  const at = (code: string, file: string, key: string) =>
    String(key.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown>)?.[k], load(code)[file]))

  it("the Reload notes don't build a possessive from the name", () => {
    for (const code of LOCALES.map((l) => l.code)) {
      for (const [file, key] of [['routing.json', 'routing.reload.note'], ['certificates.json', 'certificates.reload.note']]) {
        const note = at(code, file, key)
        expect(note, `${code}: ${key}`).toContain('{name}')
        expect(note, `${code}: ${key}`).not.toMatch(/\{name\}'s/)
      }
    }
  })

  it('the rule action help names the actions the form offers', () => {
    for (const key of ['forms.help.ruleAction', 'forms.rule.blockHelp']) expect(at('en', 'forms.json', key).toLowerCase(), key).not.toContain('allow')
    expect(at('en', 'forms.json', 'forms.help.ruleAction')).toMatch(/Direct.*exit.*Block/s)
    for (const key of ['forms.help.ruleAction', 'forms.rule.blockHelp']) expect(at('ru', 'forms.json', key).toLowerCase(), key).not.toMatch(/разреш/)
  })

  it("the rule-set files help doesn't send the operator to the page they're on", () => {
    expect(at('en', 'forms.json', 'forms.ruleSource.help')).not.toContain('Routing page')
    expect(at('ru', 'forms.json', 'forms.ruleSource.help')).not.toContain('«Маршрутизация»')
  })

  it('the group pickers name the YAML editor, not config keys', () => {
    for (const code of LOCALES.map((l) => l.code)) {
      for (const key of ['forms.route.rules.noGroups', 'forms.route.dns.noGroups']) expect(at(code, 'forms.json', key), `${code}: ${key}`).not.toMatch(/rule_group|dns_group/)
    }
  })
})

describe('locale detection', () => {
  it('takes the first browser language the panel has, by primary subtag', () => {
    expect(detectLocale(['ru-RU', 'en-US'])).toBe('ru')
    expect(detectLocale(['de-DE', 'ru'])).toBe('ru')
    expect(detectLocale(['de-DE', 'fr'])).toBe('en')
    expect(detectLocale([])).toBe('en')
  })

  it('auto follows the browser, a choice wins', () => {
    expect(resolveLocale('auto', 'ru')).toBe('ru')
    expect(resolveLocale('en', 'ru')).toBe('en')
  })
})

describe('switching locale', () => {
  it('sets the html lang and translates without a reload', async () => {
    await setLocale('ru')
    expect(document.documentElement.lang).toBe('ru')
    expect(i18n.global.t('nav.settings')).toBe('Настройки')
    await setLocale('en')
    expect(document.documentElement.lang).toBe('en')
    expect(i18n.global.t('nav.settings')).toBe('Settings')
  })

  it('uses three Russian plural forms', async () => {
    await setLocale('ru')
    const jump = (n: number) => i18n.global.t('logs.list.jumpNew', { n }, n)
    expect(jump(1)).toBe('К последним (1 новая)')
    expect(jump(3)).toBe('К последним (3 новые)')
    expect(jump(5)).toBe('К последним (5 новых)')
    expect(jump(11)).toBe('К последним (11 новых)')
    expect(jump(21)).toBe('К последним (21 новая)')
    expect(jump(24)).toBe('К последним (24 новые)')
  })

  it('formats numbers and units for the active locale', async () => {
    expect(formatBytes(1536)).toBe('1.5 KiB')
    expect(formatRate(1234567, 'decimal')).toBe('1.2 MB/s')
    expect(formatDuration(3725)).toBe('1h 2m')
    expect(formatMs(1234)).toBe('1,234 ms')
    await setLocale('ru')
    expect(formatBytes(1536)).toBe('1,5 КиБ')
    expect(formatRate(1234567, 'decimal')).toBe('1,2 МБ/с')
    expect(formatDuration(3725)).toBe('1 ч 2 мин')
    expect(formatMs(1234)).toMatch(/^1\s234 мс$/)
  })
})

describe('formatting edge cases', () => {
  it('formats rates below 1 B/s instead of throwing', () => {
    // A quiet connection's average: one byte over two seconds.
    expect(formatRate(0.5)).toBe('1 B/s')
    expect(formatBytes(0.01)).toBe('0 B')
  })
})

describe('locale loading', () => {
  afterEach(() => {
    vi.doUnmock('../locales/ru/nav.json')
    vi.resetModules()
  })

  it('the newest choice wins when an older locale finishes loading later', async () => {
    vi.resetModules()
    const fresh = await import('..')
    // Russian isn't loaded in this fresh module, so its chunk is still in flight
    // when English (bundled) is chosen right after.
    const ru = fresh.setLocale('ru')
    const en = fresh.setLocale('en')
    expect(await en).toBe(true)
    expect(await ru).toBe(false)
    expect(fresh.i18n.global.locale.value).toBe('en')
    expect(document.documentElement.lang).toBe('en')
  })

  it('a locale whose files fail to load rejects and leaves the current one', async () => {
    vi.resetModules()
    vi.doMock('../locales/ru/nav.json', () => {
      throw new Error('chunk failed')
    })
    const fresh = await import('..')
    await expect(fresh.setLocale('ru')).rejects.toThrow()
    expect(fresh.i18n.global.locale.value).toBe('en')
  })
})

describe('lazy areas', () => {
  afterEach(() => {
    vi.doUnmock('../locales/en/forms.json')
    vi.resetModules()
  })

  // A fresh module: nothing but English's static areas is loaded yet.
  async function fresh() {
    vi.resetModules()
    return import('..')
  }

  it('are not loaded until a route asks', async () => {
    const m = await fresh()
    expect(m.i18n.global.te('forms.field.address', 'en')).toBe(false)
    expect(m.i18n.global.te('nav.settings', 'en')).toBe(true)
  })

  it('load in English and the current locale', async () => {
    const m = await fresh()
    await m.setLocale('ru')
    await m.loadAreas(['forms'])
    expect(m.i18n.global.te('forms.field.address', 'en')).toBe(true)
    expect(m.i18n.global.te('forms.field.address', 'ru')).toBe(true)
    expect(m.i18n.global.t('forms.field.address')).not.toBe('forms.field.address')
    expect(m.i18n.global.te('listeners.title', 'en')).toBe(false)
  })

  it('a later locale switch loads the areas already loaded', async () => {
    const m = await fresh()
    await m.loadAreas(['exits'])
    expect(m.i18n.global.te('exits.title', 'ru')).toBe(false)
    expect(await m.setLocale('ru')).toBe(true)
    expect(m.i18n.global.te('exits.title', 'ru')).toBe(true)
  })

  it('an area asked for while a locale loads is in that locale when it lands', async () => {
    const m = await fresh()
    const switching = m.setLocale('ru')
    const area = m.loadAreas(['listeners'])
    await Promise.all([switching, area])
    expect(m.i18n.global.locale.value).toBe('ru')
    expect(m.i18n.global.te('listeners.title', 'ru')).toBe(true)
    expect(m.i18n.global.te('listeners.title', 'en')).toBe(true)
  })

  it('concurrent calls share one load', async () => {
    let calls = 0
    vi.doMock('../locales/en/forms.json', async () => {
      calls++
      return { default: (await vi.importActual<{ default: object }>('../locales/en/forms.json')).default }
    })
    const m = await fresh()
    await Promise.all([m.loadAreas(['forms']), m.loadAreas(['forms', 'exits']), m.loadAreas(['forms'])])
    expect(calls).toBe(1)
    expect(m.i18n.global.te('forms.field.address', 'en')).toBe(true)
  })

  it('a failed load rejects and the next call retries', async () => {
    let fail = true
    vi.doMock('../locales/en/forms.json', async () => {
      if (fail) throw new Error('chunk failed')
      return { default: (await vi.importActual<{ default: object }>('../locales/en/forms.json')).default }
    })
    const m = await fresh()
    await expect(m.loadAreas(['forms'])).rejects.toThrow()
    // The failed area doesn't hold a locale switch hostage.
    expect(await m.setLocale('ru')).toBe(true)
    fail = false
    await m.loadAreas(['forms'])
    expect(m.i18n.global.te('forms.field.address', 'en')).toBe(true)
  })
})

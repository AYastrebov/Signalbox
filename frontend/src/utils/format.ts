import { currentLocale, t } from '../i18n'

// Formatters read the active locale themselves (it's reactive), so callers
// don't thread it through and a language switch re-renders every value.
// Numbers go through Intl (`1,5` in Russian); unit labels come from the
// `units` messages (`МиБ`, `мин`), which Intl doesn't localise.

const numberFormats = new Map<string, Intl.NumberFormat>()

/** `Intl.NumberFormat` for the active locale, cached per options. */
export function formatNumber(n: number, digits = 0): string {
  const key = `${currentLocale()}:${digits}`
  let f = numberFormats.get(key)
  if (!f) {
    f = new Intl.NumberFormat(currentLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })
    numberFormats.set(key, f)
  }
  return f.format(n)
}

const BINARY = ['units.b', 'units.kib', 'units.mib', 'units.gib', 'units.tib'] as const
const DECIMAL = ['units.b', 'units.kb', 'units.mb', 'units.gb', 'units.tb'] as const

export function formatBytes(bytes: number, units: 'binary' | 'decimal' = 'binary'): string {
  const labels = units === 'decimal' ? DECIMAL : BINARY
  if (!Number.isFinite(bytes) || bytes <= 0) return t('units.size', { value: formatNumber(0), unit: t(labels[0]) })
  const base = units === 'decimal' ? 1000 : 1024
  // Clamped at both ends: a rate below 1 B/s (a quiet connection's average)
  // has a negative log, and there's no unit above the last.
  const i = Math.max(0, Math.min(Math.floor(Math.log(bytes) / Math.log(base)), labels.length - 1))
  const value = bytes / Math.pow(base, i)
  return t('units.size', { value: formatNumber(value, i === 0 ? 0 : 1), unit: t(labels[i]) })
}

/** Bytes per second, e.g. "1.2 MiB/s". */
export function formatRate(bytesPerSec: number, units: 'binary' | 'decimal' = 'binary'): string {
  return t('units.perSecond', { size: formatBytes(bytesPerSec, units) })
}

/** Milliseconds, e.g. "42 ms". */
export function formatMs(ms: number): string {
  return t('units.ms', { n: formatNumber(ms) })
}

/** Whole seconds as "3d 4h", "12m 5s", "42s". */
export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pair = (a: string, b: string) => t('units.pair', { a, b })
  if (d > 0) return pair(t('units.days', { n: d }), t('units.hours', { n: h }))
  if (h > 0) return pair(t('units.hours', { n: h }), t('units.minutes', { n: m }))
  if (m > 0) return pair(t('units.minutes', { n: m }), t('units.seconds', { n: sec }))
  return t('units.seconds', { n: sec })
}

/** A date and time in the active locale's own format. */
export function formatDateTime(d: Date): string {
  return d.toLocaleString(currentLocale())
}

/** A day and a minute, for something recent enough to need no year, from Unix seconds. */
export function formatMoment(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(currentLocale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** A day in the active locale's own format, from Unix seconds. */
export function formatDay(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString(currentLocale(), { dateStyle: 'medium' })
}

// `now` is taken as an argument so time-sensitive UI can pass a reactive
// clock (see useNow) and re-render as time passes, not only on new data.
export function formatSince(
  isoDate: string,
  now = Date.now(),
  format: 'relative' | 'iso' | 'locale' = 'relative',
): string {
  const d = new Date(isoDate)
  if (Number.isNaN(d.getTime())) return '—'
  if (format === 'iso') return d.toISOString()
  if (format === 'locale') return formatDateTime(d)
  return formatDuration((now - d.getTime()) / 1000)
}

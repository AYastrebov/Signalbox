export function formatBytes(bytes: number, units: 'binary' | 'decimal' = 'binary'): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const base = units === 'decimal' ? 1000 : 1024
  const labels = units === 'decimal' ? ['B', 'KB', 'MB', 'GB', 'TB'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(base)), labels.length - 1)
  const value = bytes / Math.pow(base, i)
  return `${value.toFixed(i === 0 ? 0 : 1)} ${labels[i]}`
}

/** Bytes per second, e.g. "1.2 MiB/s". */
export function formatRate(bytesPerSec: number, units: 'binary' | 'decimal' = 'binary'): string {
  return `${formatBytes(bytesPerSec, units)}/s`
}

/** Whole seconds as "3d 4h", "12m 5s", "42s". */
export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${sec}s`
  return `${sec}s`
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
  if (format === 'locale') return d.toLocaleString()
  return formatDuration((now - d.getTime()) / 1000)
}

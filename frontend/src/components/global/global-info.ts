// What the Global page shows of its two singletons (specs/27-protocol-forms.md, "Stage 4",
// Global): a global settings entry (`global_settings`, or the old `global_limits`) as the limits it sets, sizes in KiB or MiB, and the selection cache as
// its file, with where a relative one resolves. shoes runs in the config dir (the hub starts it
// there), so a relative `cache_file_path` is read from under it (src/control/store.rs:47-59 at
// v0.3.7 makes it absolute against the working directory).
import { globalSettingsOf } from '../../forms/entry-kinds'
import { isObj } from '../../forms/field-shape'
import { t } from '../../i18n'
import { GLOBAL_LIMIT_FIELDS } from '../../forms/registry/global'
import type { LimitField } from '../../forms/registry/types'
import type { HubDirs } from '../../types/hub'
import { formatNumber } from '../../utils/format'
import { resolvedPath } from '../../lib/paths'

type Obj = Record<string, unknown>

export type SizeUnit = 'kib' | 'mib'
export const UNIT_BYTES: Record<SizeUnit, number> = { kib: 1024, mib: 1024 * 1024 }

/** The unit a size reads best in: MiB for a whole number of MiB, else KiB. */
export const unitFor = (bytes: number): SizeUnit => (bytes >= UNIT_BYTES.mib && bytes % UNIT_BYTES.mib === 0 ? 'mib' : 'kib')

/** A size as an input's text in `unit`: a plain number, never locale-formatted, so it reads back. */
export const inUnit = (bytes: number, unit: SizeUnit) => String(bytes / UNIT_BYTES[unit])

/** A limit field's unit when it opens: its value's, else its default's, else MiB. */
export function startUnit(field: LimitField, value: unknown): SizeUnit {
  if (typeof value === 'number' && value > 0) return unitFor(value)
  return field.default !== undefined ? unitFor(field.default) : 'mib'
}

const SPANS = [
  ['units.days', 86_400],
  ['units.hours', 3_600],
  ['units.minutes', 60],
] as const

/** Seconds in the largest unit they're a whole number of: `1d`, `5m`, `90s`. */
function spanText(seconds: number): string {
  const [key, size] = SPANS.find(([, s]) => seconds >= s && seconds % s === 0) ?? (['units.seconds', 1] as const)
  return t(key, { n: formatNumber(seconds / size) })
}

/** One limit as a person reads it: `1,000`, `5m`, `4 MiB`. */
export function limitText(field: LimitField, v: unknown): string {
  if (typeof v !== 'number') return String(v)
  if (field.unit === 'seconds') return spanText(v)
  if (field.unit === 'count') return formatNumber(v)
  const unit = unitFor(v)
  const n = v / UNIT_BYTES[unit]
  return t('units.size', { value: formatNumber(n, Number.isInteger(n) ? 0 : 2), unit: t(`units.${unit}`) })
}

/** One thing a global settings entry sets, in words. */
export interface LimitLine {
  label: string
  value: string
}

/** What a global settings entry (either name) sets, in the form's order; nothing where it keeps shoes' defaults. */
export function limitLines(entry: Obj | null): LimitLine[] {
  const value = globalSettingsOf(entry)
  const limits = isObj(value) ? value : {}
  const set = GLOBAL_LIMIT_FIELDS.filter((f) => limits[f.key] !== undefined && limits[f.key] !== null)
  const lines = set.map((f) => ({ label: t(f.labelKey), value: limitText(f, limits[f.key]) }))
  // spec 28 B4: the default DNS, by its group's name (or system), else as custom.
  if (limits.default_dns !== undefined && limits.default_dns !== null) {
    const d = isObj(limits.default_dns) && Object.keys(limits.default_dns).length === 1 ? (limits.default_dns.servers ?? limits.default_dns.server) : undefined
    lines.push({ label: t('forms.field.defaultDns'), value: typeof d === 'string' ? d : t('forms.route.dns.custom') })
  }
  // spec 28 B3: the NTP server and the rule cache folder, as written.
  const ntp = isObj(limits.ntp) && typeof limits.ntp.server === 'string' ? limits.ntp.server : ''
  if (ntp) lines.push({ label: t('forms.field.ntp'), value: ntp })
  if (typeof limits.rule_cache_dir === 'string' && limits.rule_cache_dir) lines.push({ label: t('forms.field.ruleCacheDir'), value: limits.rule_cache_dir })
  return lines
}

/** A cache entry's file, with where a relative one resolves. */
export function cacheSummary(entry: Obj | null, dirs: HubDirs | null): string {
  const path = typeof entry?.cache_file_path === 'string' ? entry.cache_file_path : ''
  const resolved = resolvedPath(path, dirs)
  return resolved ? t('global.summary.resolved', { path, resolved }) : path
}

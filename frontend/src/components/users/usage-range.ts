// The periods usage is shown for (specs/31-users.md, stage 2), as `GET /usage` takes them: so many
// points of so many seconds each. Days end at midnight in the browser's time zone.
import { currentLocale } from '../../i18n'

export type UsageRange = 'day' | 'week' | 'month' | 'year'

export interface UsageSpan {
  /** When the first point begins, in unix seconds. */
  from: number
  /** Seconds. */
  step: number
  points: number
}

const HOUR = 3600
const DAY = 24 * HOUR

export const USAGE_RANGES: Record<UsageRange, Pick<UsageSpan, 'step' | 'points'>> = {
  day: { step: HOUR, points: 24 },
  week: { step: 6 * HOUR, points: 28 },
  month: { step: DAY, points: 30 },
  year: { step: 7 * DAY, points: 52 },
}

/** The period that ends with the hour (`day`) or the day that `now` (in ms) is in. */
export function usageSpan(range: UsageRange, now: number): UsageSpan {
  const { step, points } = USAGE_RANGES[range]
  const end = new Date(now)
  if (range === 'day') end.setHours(end.getHours() + 1, 0, 0, 0)
  else end.setHours(24, 0, 0, 0)
  return { from: Math.floor(end.getTime() / 1000) - step * points, step, points }
}

const FORMATS: Record<UsageRange, Intl.DateTimeFormatOptions> = {
  day: { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
  week: { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
  month: { day: 'numeric', month: 'short', weekday: 'short' },
  year: { day: 'numeric', month: 'short', year: 'numeric' },
}

/** The time that point `i` covers. */
export function pointLabel(range: UsageRange, from: number, i: number): string {
  const { step } = USAGE_RANGES[range]
  const start = new Date((from + i * step) * 1000)
  const format = new Intl.DateTimeFormat(currentLocale(), FORMATS[range])
  // A day says it all; a week ends on its last day.
  if (range === 'month') return format.format(new Date(start.getTime() + (step * 1000) / 2))
  return format.formatRange(start, new Date(start.getTime() + step * 1000 - (range === 'year' ? 1000 : 0)))
}

/** When the period begins, for the chart's axis. */
export function startLabel(range: UsageRange, from: number): string {
  const options: Intl.DateTimeFormatOptions = range === 'day' ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', ...(range === 'year' ? { year: 'numeric' } : {}) }
  return new Intl.DateTimeFormat(currentLocale(), options).format(new Date(from * 1000))
}

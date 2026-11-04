import type { TrafficFrame } from '../types/api'

export interface SeriesStats {
  peak: number
  avg: number
  now: number
}

/** Peak, mean and latest over the traffic window, per direction. */
export function trafficStats(history: readonly TrafficFrame[]): { down: SeriesStats; up: SeriesStats } {
  const stats = (key: 'up' | 'down'): SeriesStats => {
    if (history.length === 0) return { peak: 0, avg: 0, now: 0 }
    let peak = 0
    let sum = 0
    for (const s of history) {
      peak = Math.max(peak, s[key])
      sum += s[key]
    }
    return { peak, avg: sum / history.length, now: history[history.length - 1][key] }
  }
  return { down: stats('down'), up: stats('up') }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / Math.pow(1024, i)
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

export function formatUptime(uptimeStr: string): string {
  const seconds = parseFloat(uptimeStr.replace('s', ''))
  if (isNaN(seconds)) return uptimeStr

  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const mins = Math.floor((seconds % 3600) / 60)

  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  if (mins > 0) parts.push(`${mins}m`)
  return parts.length > 0 ? parts.join(' ') : '< 1m'
}

// `now` is taken as an argument so callers in time-sensitive UI can pass a
// reactive clock (see useNow). Defaults to Date.now() for one-shot callers.
export function formatHandshake(isoDate?: string, now = Date.now()): string {
  if (!isoDate) return 'Never'
  const diffSec = Math.floor((now - new Date(isoDate).getTime()) / 1000)

  if (diffSec < 60) return `${diffSec}s ago`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`
  return `${Math.floor(diffSec / 86400)}d ago`
}

export function isOnline(handshake?: string, now = Date.now()): boolean {
  if (!handshake) return false
  return now - new Date(handshake).getTime() < 180_000 // 3 minutes
}

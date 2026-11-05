import { appBasePath } from './app-mode'

// The editor's unsent text, kept per live revision so a reload (or a crash)
// doesn't lose it, and a draft written against an older revision never
// resurfaces on a newer one. Storage can be missing or throw (private
// windows, blocked site data); every access is best-effort.

const key = (liveId: number | null) => `panel.configDraft.v1:${appBasePath()}:${liveId ?? 0}`

export function loadDraft(liveId: number | null): string | null {
  try {
    return localStorage.getItem(key(liveId))
  } catch {
    return null
  }
}

export function saveDraft(liveId: number | null, text: string): void {
  try {
    localStorage.setItem(key(liveId), text)
  } catch {
    // Best effort.
  }
}

export function clearDraft(liveId: number | null): void {
  try {
    localStorage.removeItem(key(liveId))
  } catch {
    // Best effort.
  }
}

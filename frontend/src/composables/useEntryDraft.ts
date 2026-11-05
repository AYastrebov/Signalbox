import { appBasePath } from '../lib/app-mode'

// An unsaved entry form, kept in this browser so a reload or a dropped link doesn't lose it
// (specs/27-protocol-forms.md, "Drafts"). Per viewer, best effort: storage can be missing or
// throw (private windows, blocked site data), as for the editor's draft (lib/config-draft.ts).
//
// Drafts hold passwords and keys in plain text. They are scoped to the hub path and the
// signed-in user (`owner`), so another account in the same browser never sees them. They
// outlive a session expiry (a long form typed past it survives signing back in); explicit
// sign-out clears them all (clearEntryDrafts), a save or discard clears its own, the Listeners
// page drops drafts whose row is gone, and any draft older than 24 hours is dropped when read.
// The caller picks the key, such as `new` or a row id.

/** Drafts older than this are dropped when read: they hold secrets, and a day-old form is stale. */
export const ENTRY_DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000

const base = () => `panel.entryDraft.v1:${appBasePath()}:`
const ownerPrefix = (owner: string) => `${base()}${encodeURIComponent(owner)}:`

function storedKeys(prefix: string): string[] {
  const keys: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k?.startsWith(prefix)) keys.push(k)
  }
  return keys
}

/** Removes every entry draft of this panel, for every user. Sign-out calls this. */
export function clearEntryDrafts(): void {
  try {
    for (const k of storedKeys(base())) localStorage.removeItem(k)
  } catch {
    // Best effort.
  }
}

/** The draft keys `owner` has (`new`, row ids, ...). */
export function entryDraftKeys(owner = ''): string[] {
  try {
    const p = ownerPrefix(owner)
    return storedKeys(p).map((k) => k.slice(p.length))
  } catch {
    return []
  }
}

export function useEntryDraft(
  key: string,
  owner = '',
): {
  load(): Record<string, unknown> | null
  save(entry: object): void
  clear(): void
} {
  const k = `${ownerPrefix(owner)}${key}`
  return {
    load() {
      try {
        const raw = localStorage.getItem(k)
        if (raw === null) return null
        // Stored as `{ savedAt, draft }`; anything else (an older format) counts as too old.
        const stored = JSON.parse(raw) as { savedAt?: unknown; draft?: unknown } | null
        const fresh = typeof stored?.savedAt === 'number' && Date.now() - stored.savedAt <= ENTRY_DRAFT_MAX_AGE_MS
        const value = stored?.draft
        if (!fresh || !value || typeof value !== 'object' || Array.isArray(value)) {
          localStorage.removeItem(k)
          return null
        }
        return value as Record<string, unknown>
      } catch {
        return null
      }
    },
    save(entry) {
      try {
        localStorage.setItem(k, JSON.stringify({ savedAt: Date.now(), draft: entry }))
      } catch {
        // Best effort.
      }
    },
    clear() {
      try {
        localStorage.removeItem(k)
      } catch {
        // Best effort.
      }
    },
  }
}

import { appBasePath } from '../lib/app-mode'

// An unsaved entry form, kept in this browser so a reload or a dropped link doesn't lose it
// (specs/27-protocol-forms.md, "Drafts"). Per viewer, best effort: storage can be missing or
// throw (private windows, blocked site data), as for the editor's draft (lib/config-draft.ts).
//
// Drafts hold passwords and keys in plain text. They are scoped to the hub path and the
// signed-in user (`owner`), so another account in the same browser never sees them; sign-out
// and a confirmed session expiry clear them all (clearEntryDrafts); the Listeners page drops
// drafts whose row is gone. The caller picks the key, such as `new` or a row id.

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

/** Removes every entry draft of this panel, for every user. Sign-out and session expiry call this. */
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
        const value: unknown = JSON.parse(raw)
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
      } catch {
        return null
      }
    },
    save(entry) {
      try {
        localStorage.setItem(k, JSON.stringify(entry))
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

import { appBasePath } from '../lib/app-mode'

// An unsaved entry form, kept in this browser so a reload or a dropped link doesn't lose it
// (specs/27-protocol-forms.md, "Drafts"). Per viewer, best effort: storage can be missing or
// throw (private windows, blocked site data), as for the editor's draft (lib/config-draft.ts).
//
// Drafts hold passwords and keys in plain text. They are scoped to the hub path and the
// signed-in user (`owner`), so another account in the same browser never sees them. They
// outlive a session expiry (a long form typed past it survives signing back in); explicit
// sign-out clears them all (clearEntryDrafts), a save or discard clears its own, each entries
// page drops the drafts in its namespace whose row is gone, and any draft older than 24 hours is
// dropped when read.
//
// Keys are namespaced by page: `<page>:new` or `<page>:<row id>` (`listeners:3`, `exits:new`).
// Drafts saved before the namespaces were unprefixed (`new`, `3`) and all came from the Listeners
// page: an unprefixed key means its `listeners:` key, and the first read moves a stored draft
// from the old key to the new one.

/** Drafts older than this are dropped when read: they hold secrets, and a day-old form is stale. */
export const ENTRY_DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000

const base = () => `panel.entryDraft.v1:${appBasePath()}:`
const ownerPrefix = (owner: string) => `${base()}${encodeURIComponent(owner)}:`

/** The page every unprefixed key belonged to. */
const LEGACY_PAGE = 'listeners'

/** `3` → `listeners:3`; a namespaced key stays as it is. */
const namespaced = (key: string) => (key.includes(':') ? key : `${LEGACY_PAGE}:${key}`)

/** Where the draft of a `listeners:` key was stored before the namespaces, if it has such a place. */
const legacyKey = (key: string) => (key.startsWith(`${LEGACY_PAGE}:`) ? key.slice(LEGACY_PAGE.length + 1) : null)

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

/** The draft keys `owner` has on `page`, without the namespace (`new`, row ids), old unprefixed ones included. */
export function entryDraftKeys(owner = '', page = LEGACY_PAGE): string[] {
  try {
    const p = ownerPrefix(owner)
    const keys = storedKeys(p)
      .map((k) => namespaced(k.slice(p.length)))
      .filter((k) => k.startsWith(`${page}:`))
      .map((k) => k.slice(page.length + 1))
    return [...new Set(keys)]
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
  const full = namespaced(key)
  const k = `${ownerPrefix(owner)}${full}`
  const old = legacyKey(full)
  const oldK = old === null ? null : `${ownerPrefix(owner)}${old}`
  return {
    load() {
      try {
        // A draft from before the namespaces moves to its new key once.
        if (oldK !== null && localStorage.getItem(k) === null) {
          const legacy = localStorage.getItem(oldK)
          if (legacy !== null) localStorage.setItem(k, legacy)
        }
        if (oldK !== null) localStorage.removeItem(oldK)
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
        if (oldK !== null) localStorage.removeItem(oldK)
      } catch {
        // Best effort.
      }
    },
    clear() {
      try {
        localStorage.removeItem(k)
        if (oldK !== null) localStorage.removeItem(oldK)
      } catch {
        // Best effort.
      }
    },
  }
}

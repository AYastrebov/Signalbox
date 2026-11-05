import { appBasePath } from '../lib/app-mode'

// An unsaved entry form, kept in this browser so a reload or a dropped link doesn't lose it
// (specs/27-protocol-forms.md, "Drafts"). Per viewer, best effort: storage can be missing or
// throw (private windows, blocked site data), as for the editor's draft (lib/config-draft.ts).
// The caller picks the key, such as `new` or the row id with the live revision.

const storageKey = (key: string) => `panel.entryDraft.v1:${appBasePath()}:${key}`

export function useEntryDraft(key: string): {
  load(): Record<string, unknown> | null
  save(entry: object): void
  clear(): void
} {
  const k = storageKey(key)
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

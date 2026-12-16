// Where an entry is changed, and how a "Used by" list names it. A link leads to the entry's page with
// its form open (`?edit=`, useEntriesPage). One from the YAML editor is changed in the editor, and
// one from main.yaml not from here.
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import { useSessionStore } from '../../stores/session'
import type { EntryRow } from '../../types/hub'
import { rowKey, useLabel } from '../listeners/listener-info'

/** An entry that uses another, and where to go to change it (null: nowhere from here). */
export interface UseRef {
  key: string
  text: string
  source: EntryRow['source']
  to: RouteLocationRaw | null
}

const PAGES: Partial<Record<EntryRow['kind'], string>> = {
  server: 'listeners',
  tun: 'listeners',
  client_group: 'exits',
  rule_group: 'routing',
  rule_source_group: 'routing',
  dns_group: 'routing',
  certificate_source: 'certificates',
  pem: 'certificates',
  global_settings: 'global',
  cache_file: 'global',
}

/** `useEntryLink()(row)`: the link, or null where there's nowhere to go. */
export function useEntryLink(): (r: EntryRow) => RouteLocationRaw | null {
  const session = useSessionStore()
  return (r) => {
    if (r.source === 'custom') return { name: 'config' }
    const page = PAGES[r.kind]
    if (r.source !== 'panel' || r.id === undefined || !page || !session.features.includes(`forms-${page}`)) return null
    // The selection cache is a switch on its page, with no form to open.
    return r.kind === 'cache_file' ? { name: page } : { name: page, query: { edit: String(r.id) } }
  }
}

const USE_KEYS: Partial<Record<EntryRow['kind'], string>> = {
  server: 'server',
  tun: 'tun',
  client_group: 'clientGroup',
  rule_group: 'ruleGroup',
  rule_source_group: 'sourceGroup',
  dns_group: 'dnsGroup',
  global_settings: 'global',
}

/** `useUseRef()(row)`: the row as a "Used by" list shows it. Needs the `exits` strings. */
export function useUseRef(): (r: EntryRow) => UseRef {
  const { t } = useI18n()
  const link = useEntryLink()
  return (r) => ({ key: rowKey(r), text: t(`exits.usedBy.${USE_KEYS[r.kind] ?? 'other'}`, { name: useLabel(r) }), source: r.source, to: link(r) })
}

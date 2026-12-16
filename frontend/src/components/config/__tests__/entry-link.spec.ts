import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionStore } from '../../../stores/session'
import type { EntryRow } from '../../../types/hub'
import { useEntryLink } from '../entry-link'

const row = (kind: string, source: EntryRow['source'] = 'panel') => ({ source, index: 0, kind, name: null, entry: {}, ...(source === 'panel' ? { id: 7 } : {}) }) as unknown as EntryRow

describe('useEntryLink', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useSessionStore().features = ['forms-listeners', 'forms-exits', 'forms-routing', 'forms-certificates', 'forms-global']
  })

  it.each([
    ['server', 'listeners'],
    ['tun', 'listeners'],
    ['client_group', 'exits'],
    ['rule_group', 'routing'],
    ['rule_source_group', 'routing'],
    ['dns_group', 'routing'],
    ['certificate_source', 'certificates'],
    ['pem', 'certificates'],
    ['global_settings', 'global'],
  ])('opens a %s on its page, with its form', (kind, name) => {
    expect(useEntryLink()(row(kind))).toEqual({ name, query: { edit: '7' } })
  })

  it('leads to the switch of the selection cache, which has no form', () => {
    expect(useEntryLink()(row('cache_file'))).toEqual({ name: 'global' })
  })

  it('leads a YAML editor entry to the editor, and main.yaml’s nowhere', () => {
    expect(useEntryLink()(row('server', 'custom'))).toEqual({ name: 'config' })
    expect(useEntryLink()(row('server', 'main'))).toBeNull()
  })

  it('leads nowhere the hub has no page for', () => {
    useSessionStore().features = ['forms-listeners']
    expect(useEntryLink()(row('rule_group'))).toBeNull()
  })
})

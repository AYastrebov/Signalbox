// Stage 4's names (specs/27-protocol-forms.md, "Stage 4"): a rule group's, DNS group's,
// certificate source's or PEM's name is checked inline against the other entries of its kind,
// as a listener's is against the controller names (the hub's names.rs `namespace`).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { field, schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>
type Kind = 'rule_group' | 'dns_group' | 'certificate_source' | 'pem'

const ENTRIES: Record<Kind, (name: string) => Entry> = {
  rule_group: (name) => ({ rule_group: name, rules: [{ masks: 'example.com', action: 'allow' }] }),
  dns_group: (name) => ({ dns_group: name, dns_servers: ['https://9.9.9.9/dns-query'] }),
  certificate_source: (name) => ({ certificate_source: name, type: 'files', cert: '/etc/signalbox/a.crt', key: '/etc/signalbox/a.key' }),
  pem: (name) => ({ pem: name, path: '/etc/signalbox/a.pem' }),
}

function mountForm(kind: Kind, entry: Entry, existingNames: string[], fresh = true) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      kind,
      existingNames,
      usedPorts: [],
      fresh,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}
type Wrapper = ReturnType<typeof mountForm>
const problems = (w: Wrapper) => (w.emitted('problems')!.at(-1)![0] as { path: string; messageKey: string }[]).map((p) => `${p.path}:${p.messageKey}`)

describe("stage 4's name checks", () => {
  for (const kind of Object.keys(ENTRIES) as Kind[]) {
    it(`${kind}: a name another ${kind} holds is flagged inline`, async () => {
      const w = mountForm(kind, ENTRIES[kind]('a'), ['taken'])
      expect(problems(w)).not.toContain(`${kind}:forms.problem.nameTaken`)
      const input = w.get(`${field(kind)} input`)
      await input.setValue('taken')
      await input.trigger('blur')
      expect(problems(w)).toContain(`${kind}:forms.problem.nameTaken`)
      expect(w.get(`${field(kind)} .field-problem`).text()).toBe('Another entry is already named taken.')
      await input.setValue('free')
      expect(problems(w)).not.toContain(`${kind}:forms.problem.nameTaken`)
    })
  }

  it('an entry that opens with a taken name shows it at once', () => {
    const w = mountForm('dns_group', ENTRIES.dns_group('taken'), ['taken'], false)
    expect(problems(w)).toContain('dns_group:forms.problem.nameTaken')
    expect(w.get(`${field('dns_group')} .field-problem`).text()).toBe('Another entry is already named taken.')
  })
})

// A preset's short form inside EntryForm (specs/35-simpler-flows.md, "The short form"): the
// name, the port and what the preset leaves to decide; every field one click away; and no
// problem hidden.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { PRESETS } from '../../../forms/presets'
import type { QuickField } from '../../../forms/registry'
import EntryForm from '../EntryForm.vue'
import { schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate, clients: async () => [] }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, any>

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../../../../sidecar/tests/fixtures/presets')
const fixture = (id: string): Entry => JSON.parse(readFileSync(join(FIXTURES, `${id}.json`), 'utf8'))
const quickOf = (id: string) => PRESETS.find((p) => p.id === id)!.quick

function mountForm(entry: Entry, quick: readonly QuickField[] | null, extra: Record<string, unknown> = {}) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      existingNames: [],
      usedPorts: [20001],
      fresh: true,
      quick,
      full: false,
      ...extra,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
      // The form may ask for every field while it mounts, before there is a wrapper to tell.
      'onUpdate:full': (full: boolean) => void Promise.resolve().then(() => wrapper.setProps({ full })),
    },
    attachTo: document.body,
  })
  return wrapper
}
type Wrapper = ReturnType<typeof mountForm>
const $ = (w: Wrapper, test: string) => w.find(`[data-test="${test}"]`)
const last = (w: Wrapper) => (w.emitted('update:modelValue') as Entry[][]).at(-1)![0]
const problems = (w: Wrapper) => (w.emitted('problems')!.at(-1)![0] as { path: string }[]).map((p) => p.path)
const labels = (w: Wrapper) => w.findAll('[data-test="quick-fields"] .field-label').map((l) => l.text())

describe('the short form', () => {
  it.each(PRESETS.map((p) => p.id))('of %s opens short and stays short', async (id) => {
    const w = mountForm(fixture(id), quickOf(id))
    await flushPromises()
    expect($(w, 'quick-fields').exists()).toBe(true)
    expect(w.emitted('update:full')).toBeUndefined()
    // Opening it changes nothing: what's saved untouched is what the preset built.
    expect(w.emitted('update:modelValue')).toBeUndefined()
    // The protocol's own fields, the routing and the YAML are the full form's.
    expect(w.find('[data-field="protocol.type"]').exists()).toBe(false)
    expect(w.find('[data-route="rules"]').exists()).toBe(false)
    expect(w.find('.view-yaml').exists()).toBe(false)
    expect(labels(w).slice(0, 2)).toEqual(['Name', 'Port'])
  })

  it('asks a preset that needs nothing more for the name and the port only', async () => {
    const w = mountForm(fixture('ss2022'), quickOf('ss2022'))
    await flushPromises()
    expect(labels(w)).toEqual(['Name', 'Port'])
    expect(problems(w)).toEqual([])
  })

  it('changes the port on the address it has, and says when another listener uses it', async () => {
    const w = mountForm(fixture('http'), quickOf('http'))
    await flushPromises()
    await $(w, 'quick-port').setValue('20001')
    expect(last(w).address).toBe('0.0.0.0:20001')
    expect(w.get('[data-test="quick-fields"] [data-warning]').text()).toContain('20001')
    // Letters never reach the entry.
    await $(w, 'quick-port').setValue('80a')
    expect(last(w).address).toBe('0.0.0.0:80')
    // An empty port, or one no server has, is flagged here, where shoes would refuse it later.
    await $(w, 'quick-port').setValue('70000')
    await flushPromises()
    expect(problems(w)).toContain('address')
    await $(w, 'quick-port').setValue('')
    await flushPromises()
    expect(problems(w)).toContain('address')
    expect(w.get('[data-field="address"]').classes()).toContain('field--invalid')
    expect(w.emitted('update:full')).toBeUndefined()
  })

  it("renames the Reality target with its dest from one field", async () => {
    const w = mountForm(fixture('vless-reality-vision'), quickOf('vless-reality-vision'))
    await flushPromises()
    expect(($(w, 'quick-site').element as HTMLInputElement).value).toBe('www.google.com')
    await $(w, 'quick-site').setValue('www.example.org')
    const targets = last(w).protocol.reality_targets
    expect(Object.keys(targets)).toEqual(['www.example.org'])
    expect(targets['www.example.org'].dest).toBe('www.example.org:443')
    expect(problems(w)).toEqual([])
  })

  it('shows the certificate a QUIC or TLS preset lacks, flagged where it is', async () => {
    for (const id of ['hysteria2', 'trojan-tls']) {
      const w = mountForm(fixture(id), quickOf(id))
      await flushPromises()
      expect(problems(w).some((p) => p.endsWith('certificate_source'))).toBe(true)
      expect(w.find('[data-test="quick-fields"] [data-identity]').exists()).toBe(true)
      expect(w.emitted('update:full')).toBeUndefined()
      w.unmount()
    }
  })

  it("asks AmneziaWG for its first client, as the full form does", async () => {
    const w = mountForm(fixture('amneziawg'), quickOf('amneziawg'))
    await flushPromises()
    expect(w.find('[data-test="quick-fields"] [data-test="client-name"]').exists()).toBe(true)
    expect(w.find('[data-test="quick-fields"] [data-test="add-client"]').exists()).toBe(true)
    // shoes refuses a WireGuard listener with no client: the list says so, here.
    expect(problems(w)).toContain('protocol.peers')
    expect(w.emitted('update:full')).toBeUndefined()
  })
})

describe('switching between the forms', () => {
  it('shows every field with the same values, and comes back', async () => {
    const w = mountForm(fixture('vless-reality-vision'), quickOf('vless-reality-vision'))
    await flushPromises()
    await $(w, 'quick-site').setValue('www.example.org')
    await $(w, 'form-all').trigger('click')
    await flushPromises()
    expect(w.emitted('update:full')!.at(-1)).toEqual([true])
    expect($(w, 'quick-fields').exists()).toBe(false)
    expect(w.find('[data-field="protocol.type"]').exists()).toBe(true)
    expect(w.html()).toContain('www.example.org:443')
    // Focus follows to the button that switches back.
    expect(document.activeElement).toBe($(w, 'form-fewer').element)

    await $(w, 'form-fewer').trigger('click')
    await flushPromises()
    expect(w.emitted('update:full')!.at(-1)).toEqual([false])
    expect(($(w, 'quick-site').element as HTMLInputElement).value).toBe('www.example.org')
    expect(document.activeElement).toBe($(w, 'form-all').element)
  })

  it('opens the full form for a problem the short form has no field for', async () => {
    const entry = fixture('vless-reality-vision')
    delete entry.protocol.reality_targets['www.google.com'].private_key
    const w = mountForm(entry, quickOf('vless-reality-vision'))
    await flushPromises()
    expect(w.emitted('update:full')!.at(-1)).toEqual([true])
    expect($(w, 'quick-fields').exists()).toBe(false)
    expect(w.find('[data-field$="private_key"]').exists()).toBe(true)
  })

  it("offers no short form once the entry lost its preset's shape, or never had one", async () => {
    const ranged = mountForm({ ...fixture('http'), address: '0.0.0.0:20000-20010' }, quickOf('http'))
    await flushPromises()
    expect($(ranged, 'quick-fields').exists()).toBe(false)
    expect($(ranged, 'form-fewer').exists()).toBe(false)

    const plain = mountForm(fixture('http'), null)
    await flushPromises()
    expect($(plain, 'quick-fields').exists()).toBe(false)
    expect($(plain, 'form-all').exists()).toBe(false)
    expect($(plain, 'form-fewer').exists()).toBe(false)
  })

  it('leaves other kinds of entry alone', async () => {
    const w = mountForm({ name: 'tun', device_name: 'tun0', address: '10.200.0.1', netmask: '255.255.255.0' }, [], { kind: 'tun' })
    await flushPromises()
    expect($(w, 'quick-fields').exists()).toBe(false)
  })
})

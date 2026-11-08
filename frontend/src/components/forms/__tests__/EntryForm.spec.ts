import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import EntryForm from '../EntryForm.vue'
import { PUBLIC_KEY_DEBOUNCE_MS } from '../PublicKey.vue'
import { field, generate, PRIVATE_KEY, realityEntry, schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>

function mountForm(entry: Entry, props: Partial<{ existingNames: string[]; usedPorts: number[]; fresh: boolean }> = {}) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      existingNames: [],
      usedPorts: [],
      ...props,
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
    attachTo: document.body,
  })
  return wrapper
}

const last = (wrapper: ReturnType<typeof mountForm>) => {
  const events = wrapper.emitted('update:modelValue') as Entry[][] | undefined
  return events?.at(-1)?.[0]
}

beforeEach(() => {
  generate.mockReset()
  generate.mockImplementation(async (kind): Promise<Record<string, string>> => {
    if (kind === 'reality-public-key') return { public_key: 'PUB-derived' }
    if (kind === 'reality-keypair') return { private_key: `${'B'.repeat(42)}A`, public_key: 'PUB-generated' }
    if (kind === 'uuid') return { uuid: '11111111-2222-4333-8444-555555555555' }
    throw new Error(`unexpected ${kind}`)
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('EntryForm', () => {
  it('keeps an unknown key untouched when another field changes', async () => {
    const entry = { ...realityEntry(), future_knob: { nested: [1, 2] } }
    const wrapper = mountForm(entry)
    await wrapper.get(`${field('name')} input`).setValue('edge-2')
    const out = last(wrapper)!
    expect(out.name).toBe('edge-2')
    expect(out.future_knob).toEqual({ nested: [1, 2] })
    expect({ ...out, name: 'edge' }).toEqual(entry)
    // The unknown key is in the Other fields block, not lost.
    expect((wrapper.get('[data-other="root"] textarea').element as HTMLTextAreaElement).value).toContain('future_knob')
  })

  it('shows a field rule problem under its field, announced only after submit', async () => {
    const entry = realityEntry()
    const target = (entry.protocol as Entry).reality_targets as Record<string, Entry>
    target['www.example.com'].dest = ''
    const wrapper = mountForm(entry)
    await flushPromises()
    const at = field('protocol.reality_targets.www.example.com.dest')
    const problem = wrapper.get(`${at} .field-problem`)
    expect(problem.text()).toBe('This field is required.')
    expect(problem.attributes('role')).toBeUndefined()
    const input = wrapper.get(`${at} input`)
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(input.attributes('aria-describedby')).toContain(wrapper.get(`${at} .field-problems`).attributes('id'))
    const problems = wrapper.emitted('problems')!.at(-1)![0] as { path: string }[]
    expect(problems.map((p) => p.path)).toContain('protocol.reality_targets.www.example.com.dest')

    const returned = (wrapper.vm as unknown as { submit(): unknown[] }).submit()
    expect(returned.length).toBeGreaterThan(0)
    await flushPromises()
    expect(wrapper.get(`${at} .field-problem`).attributes('role')).toBe('alert')
  })

  it('keeps name and address when the protocol type changes', async () => {
    const wrapper = mountForm(realityEntry())
    await wrapper.get(`${field('protocol.type')} select`).setValue('trojan')
    const out = last(wrapper)!
    expect(out.name).toBe('edge')
    expect(out.address).toBe('0.0.0.0:443')
    expect(out.protocol).toEqual({ type: 'trojan' })
  })

  it('writes transport quic for Hysteria2 and TUIC, and shows QUIC settings only for QUIC', async () => {
    const wrapper = mountForm({ name: 'h', address: '0.0.0.0:443', protocol: { type: 'socks' } })
    expect(wrapper.find('[data-section="quic_settings"]').exists()).toBe(false)
    await wrapper.get(`${field('protocol.type')} select`).setValue('hysteria2')
    const out = last(wrapper)!
    expect(out.transport).toBe('quic')
    expect(out.quic_settings).toEqual({})
    expect(wrapper.find('[data-section="quic_settings"]').exists()).toBe(true)

    await wrapper.get(`${field('protocol.type')} select`).setValue('tuic')
    expect(last(wrapper)!.transport).toBe('quic')

    // Leaving QUIC drops what the QUIC protocol added.
    await wrapper.get(`${field('protocol.type')} select`).setValue('http')
    const back = last(wrapper)!
    expect(back.transport).toBeUndefined()
    expect(back.quic_settings).toBeUndefined()
    expect(wrapper.find('[data-section="quic_settings"]').exists()).toBe(false)
  })

  it('shows QUIC settings for an explicit quic transport (effectiveTransport)', () => {
    const wrapper = mountForm({ address: '0.0.0.0:443', transport: 'quic', protocol: { type: 'vless', user_id: 'x' } })
    expect(wrapper.find('[data-section="quic_settings"]').exists()).toBe(true)
    // And never otherwise, even when the entry carries quic_settings: it goes to Other fields.
    const tcp = mountForm({ address: '0.0.0.0:443', protocol: { type: 'vless', user_id: 'x' }, quic_settings: { cert: 'a', key: 'b' } })
    expect(tcp.find('[data-section="quic_settings"]').exists()).toBe(false)
    expect((tcp.get('[data-other="root"] textarea').element as HTMLTextAreaElement).value).toContain('quic_settings')
  })

  it('edits an alias key in place and writes it back under the same key', async () => {
    const wrapper = mountForm({ addresses: '0.0.0.0:8080', protocol: { type: 'socks' } })
    const input = wrapper.get(`${field('addresses')} input`)
    expect((input.element as HTMLInputElement).value).toBe('0.0.0.0:8080')
    await input.setValue('0.0.0.0:9090')
    const out = last(wrapper)!
    expect(out.addresses).toBe('0.0.0.0:9090')
    expect('address' in out).toBe(false)
    // The alias isn't repeated in Other fields.
    expect((wrapper.get('[data-other="root"] textarea').element as HTMLTextAreaElement).value).not.toContain('addresses')
  })

  it('shows the canonical key when both it and an alias are set, and the alias in Other fields', () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', addresses: '0.0.0.0:2', protocol: { type: 'socks' } })
    expect((wrapper.get(`${field('address')} input`).element as HTMLInputElement).value).toBe('0.0.0.0:1')
    expect((wrapper.get('[data-other="root"] textarea').element as HTMLTextAreaElement).value).toContain('addresses')
  })

  it('refuses a name another entry already has', async () => {
    const wrapper = mountForm({ name: 'taken', address: '0.0.0.0:1', protocol: { type: 'socks' } }, { existingNames: ['taken'] })
    await flushPromises()
    expect(wrapper.get(`${field('name')} .field-problem`).text()).toContain('taken')
  })

  it("refuses a name shoes' controller keeps for itself (catalog.rs:205-216)", async () => {
    const wrapper = mountForm({ name: 'GLOBAL', address: '0.0.0.0:1', protocol: { type: 'socks' } })
    await flushPromises()
    expect(wrapper.get(`${field('name')} .field-problem`).text()).toContain('shoes keeps GLOBAL for its controller')
  })

  it('edits Reality server names as the map keys, keeping their order', async () => {
    const entry = realityEntry()
    const targets = (entry.protocol as Entry).reality_targets as Record<string, Entry>
    targets['b.example.com'] = { ...targets['www.example.com'] }
    const wrapper = mountForm(entry)
    const names = wrapper.findAll('[data-target-name] input')
    expect(names.map((n) => (n.element as HTMLInputElement).value)).toEqual(['www.example.com', 'b.example.com'])
    await names[0].setValue('a.example.com')
    await names[0].trigger('change')
    const out = last(wrapper)!
    expect(Object.keys(((out.protocol as Entry).reality_targets as Entry))).toEqual(['a.example.com', 'b.example.com'])
  })

  it('nests TLS, then targets, then the inner protocol', () => {
    const wrapper = mountForm(realityEntry())
    const inner = wrapper.get(field('protocol.reality_targets.www.example.com.protocol.type'))
    // The inner picker offers only what may sit inside TLS: no TLS, no QUIC-only protocols.
    const options = inner.findAll('option').map((o) => o.attributes('value'))
    expect(options).toContain('vless')
    expect(options).not.toContain('tls')
    expect(options).not.toContain('hysteria2')
    expect(wrapper.find(field('protocol.reality_targets.www.example.com.protocol.user_id')).exists()).toBe(true)
  })

  it('shows the Reality public key when it opens on an existing entry', async () => {
    vi.useFakeTimers()
    const wrapper = mountForm(realityEntry())
    await vi.advanceTimersByTimeAsync(PUBLIC_KEY_DEBOUNCE_MS + 10)
    await flushPromises()
    expect(generate).toHaveBeenCalledWith('reality-public-key', { private_key: PRIVATE_KEY })
    expect(wrapper.get('[data-public-key] code').text()).toBe('PUB-derived')
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('fills the Reality private key and shows the returned public key without refetching', async () => {
    vi.useFakeTimers()
    const entry = realityEntry()
    ;((entry.protocol as Entry).reality_targets as Record<string, Entry>)['www.example.com'].private_key = ''
    const wrapper = mountForm(entry)
    await wrapper.get(`${field('protocol.reality_targets.www.example.com.private_key')} [data-generate]`).trigger('click')
    await flushPromises()
    const target = ((last(wrapper)!.protocol as Entry).reality_targets as Record<string, Entry>)['www.example.com']
    expect(target.private_key).toBe(`${'B'.repeat(42)}A`)
    await vi.advanceTimersByTimeAsync(PUBLIC_KEY_DEBOUNCE_MS + 10)
    await flushPromises()
    expect(wrapper.get('[data-public-key] code').text()).toBe('PUB-generated')
    expect(generate).not.toHaveBeenCalledWith('reality-public-key', expect.anything())
  })

  it("shows the hub's message when the public key can't be derived", async () => {
    vi.useFakeTimers()
    generate.mockImplementation(async () => {
      throw new Error('private_key must be 32 bytes')
    })
    const wrapper = mountForm(realityEntry())
    await vi.advanceTimersByTimeAsync(PUBLIC_KEY_DEBOUNCE_MS + 10)
    await flushPromises()
    expect(wrapper.get('[data-public-key]').text()).toContain('private_key must be 32 bytes')
  })

  it('is a single column with no fixed widths, for 375 px', () => {
    const wrapper = mountForm(realityEntry())
    expect(wrapper.get('form').classes()).toContain('entry-form--single')
  })

  it('shows the YAML that will be rendered, in schema order', async () => {
    const wrapper = mountForm({ protocol: { type: 'socks' }, address: '0.0.0.0:1080', name: 's' })
    const yaml = wrapper.get('[data-view-yaml] pre').text()
    expect(yaml.indexOf('name:')).toBeLessThan(yaml.indexOf('address:'))
    expect(yaml.indexOf('address:')).toBeLessThan(yaml.indexOf('protocol:'))
  })

  it('keeps the form value when the Other fields YAML is invalid, and reports it', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } })
    const before = wrapper.emitted('update:modelValue')?.length ?? 0
    await wrapper.get('[data-other="root"] textarea').setValue('a: [')
    expect(wrapper.emitted('update:modelValue')?.length ?? 0).toBe(before)
    expect(wrapper.get('[data-other="root"] .field-problem').text()).not.toBe('')
    const problems = wrapper.emitted('problems')!.at(-1)![0] as { messageKey: string }[]
    expect(problems.map((p) => p.messageKey)).toContain('forms.problem.yamlSyntax')
    await wrapper.get('[data-other="root"] textarea').setValue('extra: 1')
    expect(last(wrapper)!.extra).toBe(1)
  })
})

describe('EntryForm, keeping data', () => {
  const pickType = (wrapper: ReturnType<typeof mountForm>, type: string, at = 'protocol.type') => wrapper.get(`${field(at)} select`).setValue(type)

  it('keeps a transport and QUIC settings the entry already had across protocol switches', async () => {
    const quic = { cert: 'c.pem', key: 'k.pem', zzz: 1 }
    const wrapper = mountForm({ address: '0.0.0.0:443', transport: 'quic', quic_settings: quic, protocol: { type: 'vless', user_id: 'u' } })
    await pickType(wrapper, 'hysteria2')
    expect(last(wrapper)!.quic_settings).toEqual(quic)
    await pickType(wrapper, 'vless')
    const out = last(wrapper)!
    expect(out.transport).toBe('quic')
    expect(out.quic_settings).toEqual(quic)
  })

  it('keeps a transport the operator set before a QUIC protocol forced its own', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:443', transport: 'tcp', protocol: { type: 'socks' } })
    await pickType(wrapper, 'tuic')
    expect(last(wrapper)!.transport).toBe('quic')
    await pickType(wrapper, 'socks')
    expect(last(wrapper)!.transport).toBe('tcp')
    expect(last(wrapper)!.quic_settings).toBeUndefined()
  })

  it('brings QUIC settings typed for a QUIC protocol back when switching back to one', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:443', protocol: { type: 'socks' } })
    await pickType(wrapper, 'hysteria2')
    await wrapper.get(`${field('quic_settings.cert')} input`).setValue('c.pem')
    await pickType(wrapper, 'socks')
    expect(last(wrapper)!.quic_settings).toBeUndefined()
    await pickType(wrapper, 'hysteria2')
    expect(last(wrapper)!.quic_settings).toEqual({ cert: 'c.pem' })
  })

  it('brings a protocol body back after switching away and back', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'trojan', password: 'p', extra: 1 } })
    await pickType(wrapper, 'socks')
    expect(last(wrapper)!.protocol).toEqual({ type: 'socks' })
    await pickType(wrapper, 'trojan')
    expect(last(wrapper)!.protocol).toEqual({ type: 'trojan', password: 'p', extra: 1 })
  })

  it('keeps unknown keys on a target and on the protocol inside it', async () => {
    const entry = realityEntry()
    const target = ((entry.protocol as Entry).reality_targets as Record<string, Entry>)['www.example.com']
    target.future_target = 'x'
    ;(target.protocol as Entry).future_inner = { a: 1 }
    const wrapper = mountForm(entry)
    const other = (name: string) => (wrapper.get(`[data-other="${name}"] textarea`).element as HTMLTextAreaElement).value
    expect(other('reality-target')).toContain('future_target')
    expect(other('protocol.reality_targets.www.example.com.protocol')).toContain('future_inner')
    await wrapper.get(`${field('protocol.reality_targets.www.example.com.dest')} input`).setValue('other.example.com:443')
    const t = ((last(wrapper)!.protocol as Entry).reality_targets as Record<string, Entry>)['www.example.com']
    expect(t.future_target).toBe('x')
    expect((t.protocol as Entry).future_inner).toEqual({ a: 1 })
  })

  it('round-trips a field edited as YAML', async () => {
    const rules = [{ masks: '0.0.0.0/0', action: 'allow' }]
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' }, rules })
    await wrapper.get(`${field('name')} input`).setValue('s')
    expect(last(wrapper)!.rules).toEqual(rules)
    const area = wrapper.get(`${field('rules')} textarea`)
    expect((area.element as HTMLTextAreaElement).value).toContain('masks: 0.0.0.0/0')
    await area.setValue('- masks: 10.0.0.0/8\n  action: block')
    expect(last(wrapper)!.rules).toEqual([{ masks: '10.0.0.0/8', action: 'block' }])
  })

  it('moves focus to the first invalid field on submit', async () => {
    const wrapper = mountForm({ protocol: { type: 'socks' } })
    ;(wrapper.vm as unknown as { submit(): unknown[] }).submit()
    await flushPromises()
    const active = document.activeElement as HTMLElement
    expect(active.getAttribute('aria-invalid')).toBe('true')
    expect(active.closest('[data-field]')?.getAttribute('data-field')).toBe('address')
  })
})

describe('EntryForm, Generate', () => {
  it('asks before replacing a Reality private key', async () => {
    const wrapper = mountForm(realityEntry())
    const at = field('protocol.reality_targets.www.example.com.private_key')
    await wrapper.get(`${at} [data-generate]`).trigger('click')
    expect(generate).not.toHaveBeenCalledWith('reality-keypair', undefined)
    expect(wrapper.find(`${at} [data-generate-confirm]`).exists()).toBe(true)
    await wrapper.get(`${at} [data-generate-cancel]`).trigger('click')
    await flushPromises()
    expect(wrapper.find(`${at} [data-generate-confirm]`).exists()).toBe(false)
    expect(generate).not.toHaveBeenCalledWith('reality-keypair', undefined)

    await wrapper.get(`${at} [data-generate]`).trigger('click')
    await wrapper.get(`${at} [data-generate-replace]`).trigger('click')
    await flushPromises()
    expect(generate).toHaveBeenCalledWith('reality-keypair', undefined)
    const t = ((last(wrapper)!.protocol as Entry).reality_targets as Record<string, Entry>)['www.example.com']
    expect(t.private_key).toBe(`${'B'.repeat(42)}A`)
  })

  it('generates at once into an empty field, and offers to copy the half clients need', async () => {
    generate.mockResolvedValue({ decryption: 'dec', encryption: 'enc' })
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'vless', user_id: 'u' } })
    const at = field('protocol.decryption')
    await wrapper.get(`${at} [data-generate]`).trigger('click')
    await flushPromises()
    expect((last(wrapper)!.protocol as Entry).decryption).toBe('dec')
    const companion = wrapper.get(`${at} [data-companion]`)
    expect(companion.get('code').text()).toBe('enc')
    expect(companion.find('button').exists()).toBe(true)
  })
})

describe('EntryForm, targets', () => {
  function twoTargets() {
    const entry = realityEntry()
    const targets = (entry.protocol as Entry).reality_targets as Record<string, Entry>
    targets['b.example.com'] = { ...targets['www.example.com'], dest: 'b.example.com:443' }
    return entry
  }
  const nameInputs = (w: ReturnType<typeof mountForm>) => w.findAll('[data-target-name] input')

  it('refuses an empty name and a name another target has, and keeps the old key', async () => {
    const wrapper = mountForm(twoTargets())
    const before = wrapper.emitted('update:modelValue')?.length ?? 0
    await nameInputs(wrapper)[0].setValue('')
    await nameInputs(wrapper)[0].trigger('change')
    expect(wrapper.findAll('[data-target-name]')[0].get('.field-problem').text()).toBe('Enter a server name.')
    await nameInputs(wrapper)[0].setValue('b.example.com')
    await nameInputs(wrapper)[0].trigger('change')
    expect(wrapper.findAll('[data-target-name]')[0].get('.field-problem').text()).toContain('b.example.com')
    expect(wrapper.emitted('update:modelValue')?.length ?? 0).toBe(before)
  })

  it('renames to a name with dots and still matches its problems', async () => {
    const wrapper = mountForm(twoTargets())
    await nameInputs(wrapper)[1].setValue('x.y.example.com')
    await nameInputs(wrapper)[1].trigger('change')
    const targets = (last(wrapper)!.protocol as Entry).reality_targets as Record<string, Entry>
    expect(Object.keys(targets)).toEqual(['www.example.com', 'x.y.example.com'])
    await wrapper.get(`${field('protocol.reality_targets.x.y.example.com.dest')} input`).setValue('')
    expect(wrapper.get(`${field('protocol.reality_targets.x.y.example.com.dest')} .field-problem`).text()).toBe('This field is required.')
  })

  it("deletes a target, and the next card keeps its own state", async () => {
    const wrapper = mountForm(twoTargets())
    // Card 0 gets a rename error, which is card-local state.
    await nameInputs(wrapper)[0].setValue('b.example.com')
    await nameInputs(wrapper)[0].trigger('change')
    expect(wrapper.findAll('[data-target-name]')[0].find('.field-problem').exists()).toBe(true)
    await wrapper.findAll('[data-target]')[0].get('.ui-btn--danger').trigger('click')
    const targets = (last(wrapper)!.protocol as Entry).reality_targets as Record<string, Entry>
    expect(Object.keys(targets)).toEqual(['b.example.com'])
    const cards = wrapper.findAll('[data-target]')
    expect(cards).toHaveLength(1)
    expect((nameInputs(wrapper)[0].element as HTMLInputElement).value).toBe('b.example.com')
    expect(cards[0].get('[data-target-name]').find('.field-problem').exists()).toBe(false)
    // Card 0's rename error left with card 0: it no longer blocks the form.
    const problems = wrapper.emitted('problems')!.at(-1)![0] as { messageKey: string }[]
    expect(problems.map((p) => p.messageKey)).not.toContain('forms.target.nameTaken')
  })

  it("doesn't flag a new target's empty fields until they're touched or the form is submitted", async () => {
    const wrapper = mountForm({ address: '0.0.0.0:443', protocol: { type: 'tls' } })
    const add = wrapper.get('[data-targets="reality"]')
    await add.get('.targets-add input').setValue('n.example.com')
    await add.get('.targets-add .ui-btn').trigger('click')
    const dest = field('protocol.reality_targets.n.example.com.dest')
    expect(wrapper.find(dest).exists()).toBe(true)
    expect(wrapper.find(`${dest} .field-problem`).exists()).toBe(false)
    ;(wrapper.vm as unknown as { submit(): unknown[] }).submit()
    await flushPromises()
    expect(wrapper.get(`${dest} .field-problem`).text()).toBe('This field is required.')
  })
})

describe('EntryForm, review round 2', () => {
  const pickType = (wrapper: ReturnType<typeof mountForm>, type: string) => wrapper.get(`${field('protocol.type')} select`).setValue(type)
  const options = (wrapper: ReturnType<typeof mountForm>) => wrapper.get(`${field('protocol.type')} select`).findAll('option').map((o) => o.attributes('value'))

  it('keeps a type without a form in the picker, so its body comes back', async () => {
    // A type without a form (shoes 0.3.7 has sudoku_mask; spec 28 leaves its form for later).
    const mask = { type: 'sudoku_mask', password: 'p', protocol: { type: 'vless', user_id: 'u' } }
    const wrapper = mountForm({ address: '0.0.0.0:80', protocol: mask })
    expect(wrapper.get(`${field('protocol.type')} option[value="sudoku_mask"]`).text()).toContain('YAML')
    await pickType(wrapper, 'socks')
    expect(options(wrapper)).toContain('sudoku_mask')
    await pickType(wrapper, 'sudoku_mask')
    expect(last(wrapper)!.protocol).toEqual(mask)
  })

  it('opens a fresh entry without showing its problems until touched or submitted', async () => {
    const fresh = mountForm({ protocol: { type: 'socks' } }, { fresh: true })
    await flushPromises()
    expect(fresh.find('.field-problem').exists()).toBe(false)
    ;(fresh.vm as unknown as { submit(): unknown[] }).submit()
    await flushPromises()
    expect(fresh.find(`${field('address')} .field-problem`).exists()).toBe(true)

    const existing = mountForm({ protocol: { type: 'socks' } })
    await flushPromises()
    expect(existing.find(`${field('address')} .field-problem`).exists()).toBe(true)
  })

  it('masks a VLESS decryption key, which holds the server secret', () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'vless', user_id: 'u', decryption: 'mlkem768x25519plus.native.600s.x' } })
    expect(wrapper.get(`${field('protocol.decryption')} input`).attributes('type')).toBe('password')
  })

  it('drops the generated client half once the field no longer holds the generated value', async () => {
    generate.mockResolvedValue({ decryption: 'dec', encryption: 'enc' })
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'vless', user_id: 'u' } })
    const at = field('protocol.decryption')
    await wrapper.get(`${at} [data-generate]`).trigger('click')
    await flushPromises()
    expect(wrapper.find(`${at} [data-companion]`).exists()).toBe(true)
    await wrapper.get(`${at} input`).setValue('pasted')
    expect(wrapper.find(`${at} [data-companion]`).exists()).toBe(false)
  })

  it('keeps leading-zero numbers as strings in YAML blocks', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } })
    await wrapper.get('[data-other="root"] textarea').setValue('pin: 0123\ncount: 7')
    expect(last(wrapper)!.pin).toBe('0123')
    expect(last(wrapper)!.count).toBe(7)
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('custom')
    await wrapper.get('[data-route="rules"] textarea').setValue('- masks: 0123')
    expect(last(wrapper)!.rules).toEqual([{ masks: '0123' }])
  })

  it("reports a form-owned key typed into Other fields as ignored, and doesn't rewrite the text while focused", async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } })
    const area = wrapper.get('[data-other="root"] textarea')
    ;(area.element as HTMLTextAreaElement).focus()
    let typed = ''
    for (const ch of 'transport: quic') {
      typed += ch
      await area.setValue(typed)
      expect((area.element as HTMLTextAreaElement).value).toBe(typed)
      expect('transport' in (last(wrapper) ?? {})).toBe(false)
    }
    expect(wrapper.get('[data-other="root"] [data-warning]').text()).toContain('transport')
  })
})

describe('EntryForm, YAML values shoes reads differently', () => {
  it('refuses an integer too large to keep exactly, in Other fields and in a YAML block', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } })
    const before = wrapper.emitted('update:modelValue')?.length ?? 0
    await wrapper.get('[data-other="root"] textarea').setValue('id: 9007199254740993')
    expect(wrapper.get('[data-other="root"] .field-problem').text()).toBe(
      '9007199254740993 is too large a number to keep exactly. If it is a string, quote it: "9007199254740993".',
    )
    await wrapper.get('[data-route="rules"] [data-route-mode]').setValue('custom')
    await wrapper.get('[data-route="rules"] textarea').setValue('- masks: .inf')
    expect(wrapper.get('[data-route="rules"] .field-problem').text()).toContain('.inf')
    expect(wrapper.emitted('update:modelValue')?.length ?? 0).toBe(before)
  })
})

describe('ProtocolSection, a type not allowed at its depth', () => {
  it('says so in the picker', () => {
    const entry = realityEntry()
    ;((entry.protocol as Entry).reality_targets as Record<string, Entry>)['www.example.com'].protocol = { type: 'hysteria2', password: 'p' }
    const wrapper = mountForm(entry)
    const option = wrapper.get(`${field('protocol.reality_targets.www.example.com.protocol.type')} option[value="hysteria2"]`)
    expect(option.text()).toBe('Hysteria2 (not allowed here)')
  })
})

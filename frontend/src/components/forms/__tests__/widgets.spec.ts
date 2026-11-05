import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, shallowRef } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import AddressField from '../AddressField.vue'
import EntryForm from '../EntryForm.vue'
import GenerateButton from '../GenerateButton.vue'
import { useEntryDraft } from '../../../composables/useEntryDraft'
import { ApiRequestError } from '../../../lib/api-error'
import { field, generate, schema } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

type Entry = Record<string, unknown>

function mountForm(entry: Entry) {
  const wrapper = mount(EntryForm, {
    props: {
      modelValue: entry,
      schema,
      side: 'server' as const,
      existingNames: [],
      usedPorts: [],
      'onUpdate:modelValue': (next: Entry) => wrapper.setProps({ modelValue: next }),
    },
  })
  return wrapper
}
const last = (w: { emitted: (e: string) => unknown[][] | undefined }) => (w.emitted('update:modelValue')?.at(-1)?.[0] ?? undefined) as Entry | undefined

beforeEach(() => {
  generate.mockReset()
  localStorage.clear()
})

describe('AddressField', () => {
  const mountAddress = (props: Record<string, unknown>) =>
    mount(AddressField, { props: { addressKey: 'address', address: undefined, path: undefined, usedPorts: [], ...props } })

  it('warns when the port is used by another listener', async () => {
    const wrapper = mountAddress({ address: '0.0.0.0:443', usedPorts: [443] })
    expect(wrapper.get('[data-warning]').text()).toContain('443')
    await wrapper.setProps({ address: '0.0.0.0:8443' })
    expect(wrapper.find('[data-warning]').exists()).toBe(false)
  })

  it('warns on a used port inside a range and in a list', async () => {
    const wrapper = mountAddress({ address: '0.0.0.0:20000-20010', usedPorts: [20005] })
    expect(wrapper.get('[data-warning]').text()).toContain('20005')
    await wrapper.setProps({ address: ['[::]:80', '[::]:20005'] })
    expect(wrapper.get('[data-warning]').text()).toContain('20005')
  })

  it('edits a list and switches to a Unix socket path', async () => {
    const wrapper = mountAddress({ address: ['0.0.0.0:1', '0.0.0.0:2'] })
    const inputs = wrapper.findAll('[data-address-item] input')
    expect(inputs).toHaveLength(2)
    await inputs[1].setValue('0.0.0.0:3')
    expect(wrapper.emitted('update')!.at(-1)![0]).toEqual({ address: ['0.0.0.0:1', '0.0.0.0:3'], path: undefined })
    await wrapper.get('[data-mode="path"]').trigger('click')
    expect(wrapper.emitted('update')!.at(-1)![0]).toEqual({ address: undefined, path: '' })
  })
})

describe('SchemaField', () => {
  it('masks a secret by default, with a show toggle', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'trojan', password: 'hunter2' } })
    const at = field('protocol.password')
    expect(wrapper.get(`${at} input`).attributes('type')).toBe('password')
    const toggle = wrapper.get(`${at} [data-reveal]`)
    expect(toggle.attributes('aria-pressed')).toBe('false')
    await toggle.trigger('click')
    expect(wrapper.get(`${at} input`).attributes('type')).toBe('text')
  })

  it('renders a switch for a boolean and clears it back to not set', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' }, sniff: true })
    const at = field('sniff')
    const box = wrapper.get(`${at} input[type="checkbox"]`)
    expect(box.attributes('role')).toBe('switch')
    expect((box.element as HTMLInputElement).checked).toBe(true)
    await wrapper.get(`${at} [data-clear]`).trigger('click')
    expect('sniff' in last(wrapper)!).toBe(false)
  })

  it('renders an enum as a select with a not-set choice, and a string-or-list as a list', async () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } })
    const transport = wrapper.get(`${field('transport')} select`)
    expect(transport.findAll('option').map((o) => o.attributes('value'))).toEqual(['', 'tcp', 'quic', 'udp'])
    await transport.setValue('quic')
    expect(last(wrapper)!.transport).toBe('quic')
    const alpn = wrapper.get(field('quic_settings.alpn_protocols'))
    await alpn.get('[data-list-add]').trigger('click')
    await alpn.get('[data-list-item] input').setValue('h3')
    expect((last(wrapper)!.quic_settings as Entry).alpn_protocols).toEqual(['h3'])
  })

  it('ties every control to a visible label and its help text', () => {
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'socks' } })
    const input = wrapper.get(`${field('name')} input`)
    const id = input.attributes('id')!
    expect(wrapper.get(`label[for="${id}"]`).text()).toBe('Name')
    const help = wrapper.get(`${field('name')} .field-help`)
    expect(input.attributes('aria-describedby')).toContain(help.attributes('id'))
  })

  it('appends a generated short ID to the list', async () => {
    generate.mockResolvedValue({ short_id: 'abcdef0123456789' })
    const wrapper = mountForm({
      address: '0.0.0.0:443',
      protocol: { type: 'tls', reality_targets: { 'a.example.com': { dest: 'a.example.com:443', private_key: '', short_ids: ['00'], protocol: { type: 'vless' } } } },
    })
    await wrapper.get(`${field('protocol.reality_targets.a.example.com.short_ids')} [data-generate]`).trigger('click')
    await flushPromises()
    const t = ((last(wrapper)!.protocol as Entry).reality_targets as Record<string, Entry>)['a.example.com']
    expect(t.short_ids).toEqual(['00', 'abcdef0123456789'])
  })

  it('sends the cipher to the Shadowsocks password generator', async () => {
    generate.mockResolvedValue({ password: 'cGFzcw==' })
    const wrapper = mountForm({ address: '0.0.0.0:1', protocol: { type: 'shadowsocks', cipher: '2022-blake3-aes-128-gcm' } })
    await wrapper.get(`${field('protocol.password')} [data-generate]`).trigger('click')
    await flushPromises()
    expect(generate).toHaveBeenCalledWith('ss2022-password', { cipher: '2022-blake3-aes-128-gcm' })
    expect((last(wrapper)!.protocol as Entry).password).toBe('cGFzcw==')
  })
})

describe('GenerateButton', () => {
  it("emits the hub's fields, and shows the hub's message on failure", async () => {
    generate.mockResolvedValueOnce({ uuid: 'u-1' })
    const wrapper = mount(GenerateButton, { props: { kind: 'uuid', label: 'User ID' } })
    await wrapper.get('[data-generate]').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('generated')![0][0]).toEqual({ uuid: 'u-1' })

    generate.mockRejectedValueOnce(new ApiRequestError('shoes generate-vless-user-id timed out', 502))
    await wrapper.get('[data-generate]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-generate-error]').text()).toBe('shoes generate-vless-user-id timed out')
    expect(wrapper.emitted('generated')).toHaveLength(1)
  })
})

describe('useEntryDraft', () => {
  it('restores a draft after a remount', async () => {
    const Host = defineComponent({
      setup() {
        const draft = useEntryDraft('new')
        const entry = shallowRef<Entry>(draft.load() ?? { address: '0.0.0.0:1', protocol: { type: 'socks' } })
        return () =>
          h(EntryForm, {
            modelValue: entry.value,
            schema,
            side: 'server',
            existingNames: [],
            usedPorts: [],
            'onUpdate:modelValue': (next: Entry) => {
              entry.value = next
              draft.save(next)
            },
          })
      },
    })
    const first = mount(Host)
    await first.get(`${field('name')} input`).setValue('kept')
    first.unmount()
    const second = mount(Host)
    expect((second.get(`${field('name')} input`).element as HTMLInputElement).value).toBe('kept')
    useEntryDraft('new').clear()
    expect(useEntryDraft('new').load()).toBeNull()
  })

  it('survives storage that throws', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(useEntryDraft('x').load()).toBeNull()
    spy.mockRestore()
  })
})

describe('AddressField, modes', () => {
  it('brings the typed address back after trying another mode', async () => {
    const wrapper = mount(AddressField, {
      props: { addressKey: 'address', address: '0.0.0.0:443', path: undefined, usedPorts: [] },
    })
    const follow = async () => {
      const v = wrapper.emitted('update')!.at(-1)![0] as { address: unknown; path: unknown }
      await wrapper.setProps({ address: v.address, path: v.path })
    }
    await wrapper.get('[data-mode="path"]').trigger('click')
    await follow()
    await wrapper.get('input').setValue('/run/x.sock')
    await follow()
    await wrapper.get('[data-mode="single"]').trigger('click')
    await follow()
    expect((wrapper.get('input').element as HTMLInputElement).value).toBe('0.0.0.0:443')
    await wrapper.get('[data-mode="path"]').trigger('click')
    expect(wrapper.emitted('update')!.at(-1)![0]).toEqual({ address: undefined, path: '/run/x.sock' })
  })
})

describe('PublicKey', () => {
  it('shows the key for the newest private key when an older answer arrives late', async () => {
    vi.useFakeTimers()
    const { default: PublicKey, PUBLIC_KEY_DEBOUNCE_MS } = await import('../PublicKey.vue')
    let slow: (v: Record<string, string>) => void = () => {}
    generate.mockImplementationOnce(() => new Promise((resolve) => (slow = resolve)))
    generate.mockImplementationOnce(async () => ({ public_key: 'PUB-new' }))
    const wrapper = mount(PublicKey, { props: { privateKey: 'old-key' } })
    await vi.advanceTimersByTimeAsync(PUBLIC_KEY_DEBOUNCE_MS + 10)
    await wrapper.setProps({ privateKey: 'new-key' })
    await vi.advanceTimersByTimeAsync(PUBLIC_KEY_DEBOUNCE_MS + 10)
    await flushPromises()
    slow({ public_key: 'PUB-old' })
    await flushPromises()
    expect(wrapper.get('[data-public-key] code').text()).toBe('PUB-new')
    expect(wrapper.get('[data-public-key-status]').text()).toBe('Public key ready.')
    vi.useRealTimers()
  })

  it('announces a copy and resets it after a while', async () => {
    vi.useFakeTimers()
    const { default: PublicKey, COPIED_RESET_MS } = await import('../PublicKey.vue')
    const wrapper = mount(PublicKey, { props: { privateKey: 'k', primed: null } })
    await wrapper.setProps({ primed: { fingerprint: (await import('../PublicKey.vue')).keyFingerprint('k'), publicKey: 'PUB' } })
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true })
    await wrapper.get('[data-copy]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-public-key-status]').text()).toBe('Copied')
    await vi.advanceTimersByTimeAsync(COPIED_RESET_MS + 10)
    expect(wrapper.get('[data-public-key-status]').text()).toBe('')
    expect(wrapper.get('[data-copy]').text()).toBe('Copy')
    vi.useRealTimers()
  })
})

describe('AddressField, carrying the current value', () => {
  function mountFollowing(props: Record<string, unknown>) {
    const wrapper = mount(AddressField, { props: { addressKey: 'address', address: undefined, path: undefined, usedPorts: [], ...props } })
    const follow = async () => {
      const v = wrapper.emitted('update')!.at(-1)![0] as { address: unknown; path: unknown }
      await wrapper.setProps({ address: v.address, path: v.path })
      return v
    }
    return { wrapper, follow }
  }

  it('carries the edited list into Address, and back', async () => {
    const { wrapper, follow } = mountFollowing({ address: '0.0.0.0:443' })
    await wrapper.get('[data-mode="list"]').trigger('click')
    await follow()
    await wrapper.findAll('[data-address-item] input')[0].setValue('0.0.0.0:8443')
    await follow()
    await wrapper.get('[data-address-add]').trigger('click')
    await follow()
    await wrapper.findAll('[data-address-item] input')[1].setValue('[::]:8443')
    await follow()
    await wrapper.get('[data-mode="single"]').trigger('click')
    expect((await follow()).address).toBe('0.0.0.0:8443')
    // Back to Several with the first item unchanged: the extra item comes back.
    await wrapper.get('[data-mode="list"]').trigger('click')
    expect((await follow()).address).toEqual(['0.0.0.0:8443', '[::]:8443'])
    // Edited in Address, the list starts from the new value.
    await wrapper.get('[data-mode="single"]').trigger('click')
    await follow()
    await wrapper.get('input[type="text"]').setValue('0.0.0.0:9000')
    await follow()
    await wrapper.get('[data-mode="list"]').trigger('click')
    expect((await follow()).address).toEqual(['0.0.0.0:9000'])
  })

  it('writes the first typed address of a new entry, never an empty one', async () => {
    const { wrapper, follow } = mountFollowing({})
    await wrapper.get('[data-mode="list"]').trigger('click')
    await follow()
    await wrapper.findAll('[data-address-item] input')[0].setValue('')
    await follow()
    await wrapper.get('[data-address-add]').trigger('click')
    await follow()
    await wrapper.findAll('[data-address-item] input')[1].setValue('0.0.0.0:1')
    await follow()
    await wrapper.get('[data-mode="single"]').trigger('click')
    expect((await follow()).address).toBe('0.0.0.0:1')
  })
})

describe('GenerateButton, live region', () => {
  it('announces a failure through a region that exists before the error', async () => {
    const wrapper = mount(GenerateButton, { props: { kind: 'uuid', label: 'User ID' } })
    const region = wrapper.get('[data-generate-error]')
    expect(region.attributes('aria-live')).toBe('polite')
    expect(region.classes()).toContain('visually-hidden')
    generate.mockRejectedValueOnce(new ApiRequestError('boom', 502))
    await wrapper.get('[data-generate]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-generate-error]').element).toBe(region.element)
    expect(region.text()).toBe('boom')
    expect(region.classes()).not.toContain('visually-hidden')
  })
})

describe('AddressField, coming back from a Unix path', () => {
  function mountFollowing(props: Record<string, unknown>) {
    const wrapper = mount(AddressField, { props: { addressKey: 'address', address: undefined, path: undefined, usedPorts: [], ...props } })
    const follow = async () => {
      const v = wrapper.emitted('update')!.at(-1)![0] as { address: unknown; path: unknown }
      await wrapper.setProps({ address: v.address, path: v.path })
      return v
    }
    const toList = async (items: string[]) => {
      await wrapper.get('[data-mode="list"]').trigger('click')
      await follow()
      for (let i = 0; i < items.length; i++) {
        if (i > 0) {
          await wrapper.get('[data-address-add]').trigger('click')
          await follow()
        }
        await wrapper.findAll('[data-address-item] input')[i].setValue(items[i])
        await follow()
      }
    }
    return { wrapper, follow, toList }
  }

  it('restores the list typed before the path', async () => {
    const { wrapper, follow, toList } = mountFollowing({ address: 'a' })
    await toList(['x', 'y'])
    await wrapper.get('[data-mode="path"]').trigger('click')
    await follow()
    await wrapper.get('[data-mode="list"]').trigger('click')
    expect((await follow()).address).toEqual(['x', 'y'])
  })

  it("restores the list's first address when going from the path to Address", async () => {
    const { wrapper, follow, toList } = mountFollowing({ address: 'a' })
    await toList(['x', 'y'])
    await wrapper.get('[data-mode="path"]').trigger('click')
    await follow()
    await wrapper.get('[data-mode="single"]').trigger('click')
    expect((await follow()).address).toBe('x')
  })
})

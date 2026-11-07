// An ACME source's terms (specs/27-protocol-forms.md, "Stage 4", Terms of service): only an
// absolute https URL is a link or can be accepted, whether the directory named it or it was pasted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import AcmeTerms from '../AcmeTerms.vue'
import { generate } from './helpers'

vi.mock('../../../composables/useHubEntries', async () => {
  const h = await import('./helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

enableAutoUnmount(afterEach)

const DIR = 'https://acme.example/directory'

async function mountTerms(answer: Record<string, unknown> | Error) {
  if (answer instanceof Error) generate.mockRejectedValueOnce(answer)
  else generate.mockResolvedValueOnce(answer as Record<string, string>)
  const w = mount(AcmeTerms, {
    props: {
      directory: DIR,
      value: undefined as unknown,
      'onUpdate': (v: string | undefined) => w.setProps({ value: v }),
    },
  })
  await flushPromises()
  return w
}
type W = Awaited<ReturnType<typeof mountTerms>>
const updates = (w: W) => ((w.emitted('update') ?? []) as (string | undefined)[][]).map((e) => e[0])

beforeEach(() => generate.mockReset())

describe('AcmeTerms', () => {
  it('links https terms and accepts them', async () => {
    const w = await mountTerms({ terms_of_service: 'https://ca.example/tos.pdf' })
    expect(w.get('[data-acme-terms-link]').attributes('href')).toBe('https://ca.example/tos.pdf')
    await w.get('[data-acme-accept]').setValue(true)
    expect(updates(w).at(-1)).toBe('https://ca.example/tos.pdf')
  })

  for (const bad of ['javascript:alert(1)', 'http://ca.example/tos.pdf', '/tos.pdf']) {
    it(`shows ${bad} as text and offers no tick`, async () => {
      const w = await mountTerms({ terms_of_service: bad })
      expect(w.find('a').exists()).toBe(false)
      expect(w.find('[data-acme-terms-link]').exists()).toBe(false)
      expect(w.get('[data-acme-terms-unsafe]').text()).toContain(bad)
      expect(w.find('[data-acme-accept]').exists()).toBe(false)
    })
  }

  it('accepts a pasted URL only when it is https', async () => {
    const w = await mountTerms(new Error("couldn't connect"))
    expect(w.get('[data-acme-terms-error]').text()).toContain("couldn't connect")
    await w.get('[data-acme-terms-paste]').setValue('javascript:alert(1)')
    expect(w.get('[data-acme-terms-paste-error]').text()).toBe('The terms URL must start with https://.')
    expect(w.get('[data-acme-terms-paste]').attributes('aria-invalid')).toBe('true')
    expect(w.find('[data-acme-accept]').exists()).toBe(false)
    await w.get('[data-acme-terms-paste]').setValue('http://ca.example/tos')
    expect(w.find('[data-acme-accept]').exists()).toBe(false)
    await w.get('[data-acme-terms-paste]').setValue('https://ca.example/tos')
    expect(w.find('[data-acme-terms-paste-error]').exists()).toBe(false)
    await w.get('[data-acme-accept]').setValue(true)
    expect(updates(w).at(-1)).toBe('https://ca.example/tos')
  })
})

// An ACME source's terms (specs/27-protocol-forms.md, "Stage 4", Terms of service, and "Stage 5",
// Certificates): only an absolute https URL is a link or can be accepted, whether the directory
// named it or it was pasted; known terms block a save until accepted, unknown ones only warn,
// and stored terms open without a fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, shallowRef, watchEffect } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import AcmeTerms from '../AcmeTerms.vue'
import { provideForm, type FormContext } from '../context'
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

  it('says the terms are unknown, without blocking, when the fetch fails and nothing is pasted', async () => {
    const w = await mountTerms(new Error("couldn't connect"))
    expect(w.get('[data-acme-terms-unknown]').text()).toBe("The terms are unknown. The source can be saved, but shoes can't get a certificate until the CA's terms are accepted here.")
  })
})

/** AcmeTerms inside a form, as EntryForm has it: its own problems are the form's, shown as if submitted. */
async function mountInForm(answer: Record<string, unknown> | Error | null, value?: string, directory = DIR) {
  if (answer instanceof Error) generate.mockRejectedValueOnce(answer)
  else if (answer) generate.mockResolvedValueOnce(answer as Record<string, string>)
  let ctx!: FormContext
  const state = shallowRef<{ value: unknown; directory: string; cleared: boolean }>({ value, directory, cleared: false })
  const Host = defineComponent({
    setup() {
      ctx = provideForm({}, 'server')
      ctx.submitted.value = true
      watchEffect(() => (ctx.problems.value = [...ctx.locals.values()]))
      return () =>
        h(AcmeTerms, {
          directory: state.value.directory,
          value: state.value.value,
          cleared: state.value.cleared,
          onUpdate: (v: string | undefined) => (state.value = { ...state.value, value: v }),
        })
    },
  })
  const w = mount(Host)
  await flushPromises()
  const problems = () => [...ctx.locals.values()].map((p) => p.messageKey)
  const set = async (patch: Partial<typeof state.value>) => {
    state.value = { ...state.value, ...patch }
    await flushPromises()
  }
  return { w, problems, state, set }
}

describe('AcmeTerms: the save gate', () => {
  it('blocks known terms until they are accepted', async () => {
    const { w, problems } = await mountInForm({ terms_of_service: 'https://ca.example/tos.pdf' })
    expect(problems()).toEqual(['forms.problem.cert.termsUnaccepted'])
    expect(w.get('.field-problem').text()).toBe("Accept the CA's terms to save.")
    await w.get('[data-acme-accept]').setValue(true)
    expect(problems()).toEqual([])
  })

  it('lets unknown terms save, and blocks a pasted URL until it is accepted or cleared', async () => {
    const { w, problems } = await mountInForm(new Error("couldn't connect"))
    expect(problems()).toEqual([])
    await w.get('[data-acme-terms-paste]').setValue('https://ca.example/tos')
    expect(problems()).toEqual(['forms.problem.cert.termsPasted'])
    expect(w.get('.field-problem').text()).toBe('Accept the pasted terms, or clear the field, to save.')
    expect(w.find('[data-acme-terms-unknown]').exists()).toBe(false)
    await w.get('[data-acme-accept]').setValue(true)
    expect(problems()).toEqual([])
    // A paste that isn't https can't be accepted, and isn't dropped either.
    await w.get('[data-acme-terms-paste]').setValue('http://ca.example/tos')
    expect(problems()).toEqual(['forms.problem.cert.termsPasted'])
    await w.get('[data-acme-terms-paste]').setValue('')
    expect(problems()).toEqual([])
  })

  it('nothing to accept when the directory names no terms', async () => {
    const { w, problems } = await mountInForm({ terms_of_service: null })
    expect(w.find('[data-acme-terms-none]').exists()).toBe(true)
    expect(problems()).toEqual([])
  })

  it('opens stored terms as accepted without a fetch, and Check again fetches', async () => {
    const { w, problems } = await mountInForm(null, 'https://ca.example/tos-v1.pdf')
    expect(generate).not.toHaveBeenCalled()
    expect(w.get('[data-acme-terms-link]').attributes('href')).toBe('https://ca.example/tos-v1.pdf')
    expect((w.get('[data-acme-accept]').element as HTMLInputElement).checked).toBe(true)
    expect(problems()).toEqual([])
    const again = w.get('[data-acme-terms-retry]')
    expect(again.text()).toBe('Check again')
    expect(again.classes()).toContain('ui-btn')
    expect(again.classes()).not.toContain('ui-btn--small')

    // The CA moved on: shoes refuses to issue on a mismatch, so it's a problem.
    generate.mockResolvedValueOnce({ terms_of_service: 'https://ca.example/tos-v2.pdf' })
    await again.trigger('click')
    await flushPromises()
    expect(generate).toHaveBeenCalledTimes(1)
    expect(generate).toHaveBeenCalledWith('acme-terms', { directory_url: DIR })
    expect(problems()).toEqual(['forms.problem.cert.termsMismatch'])
    expect(w.get('[data-acme-terms-stale]').text()).toContain('https://ca.example/tos-v1.pdf')
    expect(w.get('[data-acme-terms-link]').attributes('href')).toBe('https://ca.example/tos-v2.pdf')
    await w.get('[data-acme-accept]').setValue(true)
    expect(problems()).toEqual([])
    expect(w.find('[data-acme-terms-stale]').exists()).toBe(false)
  })

  it('flags stored terms where the directory now names none', async () => {
    const { w, problems, state } = await mountInForm(null, 'https://ca.example/tos-v1.pdf')
    generate.mockResolvedValueOnce({ terms_of_service: null } as unknown as Record<string, string>)
    await w.get('[data-acme-terms-retry]').trigger('click')
    await flushPromises()
    expect(problems()).toEqual(['forms.problem.cert.termsNoneSet'])
    await w.get('[data-acme-terms-remove]').trigger('click')
    expect(state.value.value).toBeUndefined()
    expect(problems()).toEqual([])
  })

  it('keeps stored terms accepted when Check again fails', async () => {
    const { w, problems } = await mountInForm(null, 'https://ca.example/tos-v1.pdf')
    generate.mockRejectedValueOnce(new Error("couldn't connect"))
    await w.get('[data-acme-terms-retry]').trigger('click')
    await flushPromises()
    expect((w.get('[data-acme-terms-paste]').element as HTMLInputElement).value).toBe('https://ca.example/tos-v1.pdf')
    expect((w.get('[data-acme-accept]').element as HTMLInputElement).checked).toBe(true)
    expect(problems()).toEqual([])
  })

  it('fetches on a directory change and says the acceptance was cleared', async () => {
    const { w, set } = await mountInForm(null, 'https://ca.example/tos-v1.pdf')
    const note = () => w.get('[data-acme-terms-cleared]')
    expect(note().attributes('role')).toBe('status')
    expect(note().text()).toBe('')
    generate.mockResolvedValueOnce({ terms_of_service: 'https://other.example/tos.pdf' })
    await set({ directory: 'https://other.example/directory', value: undefined, cleared: true })
    expect(generate).toHaveBeenCalledWith('acme-terms', { directory_url: 'https://other.example/directory' })
    expect(note().text()).toBe('The directory changed, so the terms you accepted were removed.')
  })
})

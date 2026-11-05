// The hub serves the panel with `default-src 'self'` and no 'unsafe-eval'
// (sidecar/src/http/ui.rs), so the browser refuses `new Function` and `eval`. v0.3.x
// compiled the entry validator with ajv at runtime, which needs both, and the Listeners
// form rendered empty on the hub. These tests run the forms code with both refused.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { schema } from '../../components/forms/__tests__/helpers'

vi.mock('../../composables/useHubEntries', async () => {
  const h = await import('../../components/forms/__tests__/helpers')
  return { useHubEntries: () => ({ generate: h.generate }) }
})

const refuse = () => {
  throw new EvalError("Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source of script")
}

beforeEach(() => {
  // A proxy, so `instanceof Function` and Function.prototype keep working.
  vi.stubGlobal('Function', new Proxy(Function, { apply: refuse, construct: refuse }))
  vi.stubGlobal('eval', refuse)
  vi.resetModules()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const good = { name: 'edge', address: '0.0.0.0:443', protocol: { type: 'trojan', password: 'p' } }

describe('the forms under the hub CSP (no eval)', () => {
  it('the stub refuses string evaluation', () => {
    expect(() => new Function('return 1')).toThrow(EvalError)
  })
  it('validateEntry works', async () => {
    const { validateEntry } = await import('../validate')
    expect(validateEntry(good)).toEqual([])
    expect(validateEntry({ ...good, bogus: 1 }).some((p) => p.path === 'bogus')).toBe(true)
  })
  it('EntryForm renders its fields', async () => {
    const { default: EntryForm } = await import('../../components/forms/EntryForm.vue')
    const wrapper = mount(EntryForm, {
      props: { modelValue: good, schema, side: 'server' as const, existingNames: [], usedPorts: [] },
    })
    expect(wrapper.find('[data-field="name"]').exists()).toBe(true)
    expect(wrapper.find('[data-field="protocol.password"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

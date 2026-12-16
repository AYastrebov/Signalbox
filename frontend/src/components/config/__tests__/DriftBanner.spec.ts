import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'

vi.mock('../DiffView.vue', () => ({
  default: {
    props: ['base', 'next'],
    emits: ['ready'],
    mounted(this: { $emit: (e: string) => void }) {
      this.$emit('ready')
    },
    template: '<div class="diff-stub">{{ base }}|{{ next }}</div>',
  },
}))

import DriftBanner from '../DriftBanner.vue'
import { hubConfigKey, type HubConfigApi } from '../../../composables/config-context'

enableAutoUnmount(afterEach)
const drift = vi.fn()
const mountBanner = (props = {}) =>
  mount(DriftBanner, {
    props: { liveId: 7, busy: false, error: null, ...props },
    global: { provide: { [hubConfigKey as symbol]: { drift } as unknown as HubConfigApi } },
  })
async function toggle(w: VueWrapper, open: boolean) {
  // jsdom tells of it with a `toggle`, as a browser does.
  w.get<HTMLDetailsElement>('[data-test="drift-changes"]').element.open = open
  await new Promise((r) => setTimeout(r))
  await vi.waitFor(async () => {
    await flushPromises()
    expect(w.text()).not.toContain('Loading the diff')
  })
}

describe('DriftBanner', () => {
  it('names the drift and offers the two ways out', () => {
    const w = mountBanner()
    expect(w.text()).toContain('panel.shoes.yaml was changed outside the panel.')
    expect(w.find('[data-test="drift-import"]').text()).toBe('Check and apply the file on disk')
    expect(w.find('[data-test="drift-overwrite"]').text()).toBe('Overwrite with revision 7')
  })

  it('imports straight away', async () => {
    const w = mountBanner()
    await w.find('[data-test="drift-import"]').trigger('click')
    expect(w.emitted('resolve')).toEqual([['import']])
  })

  it('asks before overwriting, and can back out', async () => {
    const w = mountBanner()
    await w.find('[data-test="drift-overwrite"]').trigger('click')
    expect(w.emitted('resolve')).toBeUndefined()
    expect(w.find('[data-test="drift-confirm"]').text()).toContain('Replace the file on disk with revision 7?')
    await w.find('[data-test="drift-keep"]').trigger('click')
    expect(w.find('[data-test="drift-confirm"]').exists()).toBe(false)

    await w.find('[data-test="drift-overwrite"]').trigger('click')
    await w.find('[data-test="drift-overwrite-do"]').trigger('click')
    expect(w.emitted('resolve')).toEqual([['overwrite']])
  })

  it('shows an error and disables both actions while busy', () => {
    const w = mountBanner({ busy: true, error: 'HTTP 500' })
    expect(w.find('[role="alert"]').text()).toContain('HTTP 500')
    expect(w.find('[data-test="drift-import"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-test="drift-overwrite"]').attributes('disabled')).toBeDefined()
  })

  it('shows what changed on disk, read anew each time, with the secrets hidden until asked for', async () => {
    const entry = (port: number) => `- address: 127.0.0.1:${port}\n  protocol:\n    type: socks\n    username: u\n    password: hunter2\n`
    drift.mockResolvedValue({ written: entry(1080), on_disk: entry(1081) })
    const w = mountBanner()
    expect(drift).not.toHaveBeenCalled()
    await toggle(w, true)
    const diff = () => w.get('.diff-stub').text()
    expect(diff()).toMatch(/1080[^]*\|[^]*1081/)
    expect(diff()).not.toContain('hunter2')
    await w.get('[data-test="drift-secrets"]').trigger('click')
    expect(diff()).toContain('hunter2')
    await toggle(w, false)
    expect(w.find('.diff-stub').exists()).toBe(false)
    await toggle(w, true)
    expect(drift).toHaveBeenCalledTimes(2)
    expect(diff()).not.toContain('hunter2')
  })

  it("says when the file can't be read", async () => {
    drift.mockRejectedValue(new Error("the hub didn't answer"))
    const w = mountBanner()
    await toggle(w, true)
    expect(w.get('[data-test="drift-changes"] [role="alert"]').text()).toBe("Couldn't read the file on disk: the hub didn't answer")
  })
})

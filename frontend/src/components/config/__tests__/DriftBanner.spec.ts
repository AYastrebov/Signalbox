import { afterEach, describe, expect, it } from 'vitest'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import DriftBanner from '../DriftBanner.vue'

enableAutoUnmount(afterEach)
const mountBanner = (props = {}) => mount(DriftBanner, { props: { liveId: 7, busy: false, error: null, ...props } })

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
})

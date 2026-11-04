import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TrafficCard from '../TrafficCard.vue'

const f = (down: number, up = 0) => ({ down, up, downTotal: 0, upTotal: 0 })

enableAutoUnmount(afterEach)
beforeEach(() => setActivePinia(createPinia()))

function setup() {
  return mount(TrafficCard, {
    props: {
      traffic: { latest: f(30), history: [f(10), f(20), f(30)] },
      capacity: 5,
      status: 'open',
      uploadTotal: 0,
      downloadTotal: 0,
    },
  })
}

describe('TrafficCard keyboard inspection', () => {
  it('is a keyboard slider over the samples, with the reading as its value text', async () => {
    const w = setup()
    const chart = w.find('svg.traffic-chart')
    expect(chart.attributes('role')).toBe('slider')
    expect(chart.attributes('tabindex')).toBe('0')
    expect(chart.attributes('aria-describedby')).toBe('traffic-chart-keys')
    // capacity 5, 3 samples: indexes 2..4 are real.
    expect([chart.attributes('aria-valuemin'), chart.attributes('aria-valuemax')]).toEqual(['2', '4'])
    expect(chart.attributes('aria-valuetext')).toMatch(/^Live: 30 B\/s down/)

    await chart.trigger('keydown', { key: 'ArrowLeft' }) // starts at the newest
    const live = () => chart.attributes('aria-valuetext')
    expect(live()).toBe('Now: 30 B/s down, 0 B/s up. Paused.')
    expect(chart.attributes('aria-valuenow')).toBe('4')
    await chart.trigger('keydown', { key: 'ArrowLeft' })
    expect(live()).toBe('1s ago: 20 B/s down, 0 B/s up. Paused.')
    await chart.trigger('keydown', { key: 'Home' })
    expect(live()).toBe('2s ago: 10 B/s down, 0 B/s up. Paused.')
    await chart.trigger('keydown', { key: 'ArrowLeft' }) // can't go past the oldest sample
    expect(live()).toBe('2s ago: 10 B/s down, 0 B/s up. Paused.')
    expect(w.find('.readout').text()).toContain('paused')

    // New frames don't move the frozen chart.
    await w.setProps({ traffic: { latest: f(99), history: [f(10), f(20), f(30), f(99)] } })
    expect(live()).toBe('2s ago: 10 B/s down, 0 B/s up. Paused.')

    await chart.trigger('keydown', { key: 'Escape' })
    expect(live()).toMatch(/^Live: 99 B\/s down/)
    expect(w.find('.readout').exists()).toBe(false)
  })

  it('resumes when focus leaves the chart', async () => {
    const w = setup()
    const chart = w.find('svg.traffic-chart')
    await chart.trigger('keydown', { key: 'End' })
    expect(w.find('.readout').exists()).toBe(true)
    await chart.trigger('blur')
    expect(w.find('.readout').exists()).toBe(false)
  })
})

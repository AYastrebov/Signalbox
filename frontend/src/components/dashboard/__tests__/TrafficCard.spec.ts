import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TrafficCard from '../TrafficCard.vue'

const f = (down: number, up = 0) => ({ down, up, downTotal: 0, upTotal: 0 })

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
  it('steps through samples with the arrow keys and announces them', async () => {
    const w = setup()
    const chart = w.find('svg.traffic-chart')
    expect(chart.attributes('tabindex')).toBe('0')
    expect(chart.attributes('aria-describedby')).toBe('traffic-chart-keys')

    await chart.trigger('keydown', { key: 'ArrowLeft' }) // starts at the newest
    const live = () => w.find('[role="status"]').text()
    expect(live()).toBe('Now: 30 B/s down, 0 B/s up')
    await chart.trigger('keydown', { key: 'ArrowLeft' })
    expect(live()).toBe('1s ago: 20 B/s down, 0 B/s up')
    await chart.trigger('keydown', { key: 'Home' })
    expect(live()).toBe('2s ago: 10 B/s down, 0 B/s up')
    await chart.trigger('keydown', { key: 'ArrowLeft' }) // can't go past the oldest sample
    expect(live()).toBe('2s ago: 10 B/s down, 0 B/s up')
    expect(w.find('.readout').text()).toContain('paused')

    // New frames don't move the frozen chart.
    await w.setProps({ traffic: { latest: f(99), history: [f(10), f(20), f(30), f(99)] } })
    expect(live()).toBe('2s ago: 10 B/s down, 0 B/s up')

    await chart.trigger('keydown', { key: 'Escape' })
    expect(live()).toBe('')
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

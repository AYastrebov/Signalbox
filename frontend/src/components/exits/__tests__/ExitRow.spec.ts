import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import ExitRow, { type ExitItem } from '../ExitRow.vue'

enableAutoUnmount(afterEach)

const RouterLink = { props: ['to'], template: '<a class="link-stub"><slot /></a>' }

const item = (usedBy: ExitItem['usedBy']): ExitItem => ({
  key: 'panel:1',
  row: { source: 'panel', id: 1, enabled: true, kind: 'client_group', entry: { client_group: 'nl', client_chains: [{ chain: ['direct'] }] } } as unknown as ExitItem['row'],
  label: 'nl',
  named: true,
  typeLabel: 'Round robin',
  members: ['direct'],
  pick: null,
  usedBy,
  canUp: false,
  canDown: false,
})

describe('ExitRow', () => {
  it('lists the users with each comma against its name, read out as well', () => {
    const w = mount(ExitRow, {
      props: {
        item: item([
          { key: 'a', text: 'group auto', source: 'panel', to: null },
          { key: 'b', text: 'listener edge', source: 'panel', to: { name: 'listeners' } },
          { key: 'c', text: 'group yaml', source: 'custom', to: { name: 'config' } },
        ]),
        selected: false,
        adoptable: false,
        busy: false,
      },
      global: { stubs: { RouterLink } },
    })
    const used = w.get('[data-test="exit-used-by"]')
    // One flex item per user, so the row's gap never opens before a comma.
    expect(used.findAll('[data-test="exit-use"]').map((u) => u.text())).toEqual(['group auto,', 'listener edge,', 'group yaml'])
    expect(used.find('[aria-hidden="true"]').exists()).toBe(false)
    expect(used.findAll('.link-stub').map((a) => a.text())).toEqual(['listener edge', 'group yaml'])
  })
})

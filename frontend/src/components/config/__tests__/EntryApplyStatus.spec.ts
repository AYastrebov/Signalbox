import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import type { ApplyResponse } from '../../../composables/useHubConfig'
import type { ApplyResult } from '../../../types/hub'
import EntryApplyStatus from '../EntryApplyStatus.vue'

enableAutoUnmount(afterEach)

const result = (r: Partial<ApplyResult>): ApplyResult => ({ outcome: 'applied', revision: null, problems: [], shoes_message: null, ...r })
const revision = (id: number) => ({ id, created_at: 0, actor: 'admin', message: '', outcome: 'applied' as const, shoes_message: null, restored_from: null })
const mountStatus = (outcome: ApplyResponse | null) => mount(EntryApplyStatus, { props: { outcome }, attachTo: document.body })

describe('EntryApplyStatus', () => {
  it('keeps an empty live region on the page until an apply answers', async () => {
    const w = mountStatus(null)
    const live = w.get('[data-test="apply-status-text"]')
    expect(live.attributes('role')).toBe('status')
    expect(live.text()).toBe('')
    expect(w.find('[data-test="apply-status-dismiss"]').exists()).toBe(false)
    await w.setProps({ outcome: { status: 200, result: result({ revision: revision(17) }) } })
    // The same element speaks, so a screen reader hears the change.
    expect(w.get('[data-test="apply-status-text"]').element).toBe(live.element)
    expect(live.text()).toBe('Applied revision 17. shoes confirmed it.')
  })

  it("words every outcome as the Config page does, and marks the failures", () => {
    const cases: [ApplyResponse, string, boolean][] = [
      [{ status: 200, result: result({ outcome: 'unchanged' }) }, 'Nothing changed.', false],
      [{ status: 202, result: result({ outcome: 'unconfirmed', revision: revision(4) }) }, "shoes didn't confirm within 30 s", false],
      [{ status: 409, result: result({ outcome: 'rejected', shoes_message: 'bad /tmp/x/y' }) }, 'shoes refused the reload: bad /tmp/x/y. The previous config is running again.', true],
      [{ status: 409, result: result({ outcome: 'failed_restored' }) }, 'shoes failed to activate the config and stopped: no details.', true],
      [{ status: 409, result: result({ outcome: 'check_failed', problems: [{ source: 'shoes', line: null, entry: null, message: 'nope' }] }) }, 'shoes check found problems. Nothing was applied.', true],
    ]
    for (const [outcome, text, failed] of cases) {
      const w = mountStatus(outcome)
      expect(w.get('[data-test="apply-status-text"]').text()).toContain(text)
      expect(w.get('[data-test="apply-status"]').classes('entry-apply-status--failed')).toBe(failed)
      w.unmount()
    }
  })

  it('never takes focus, and dismisses on request', async () => {
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    const w = mountStatus(null)
    await w.setProps({ outcome: { status: 200, result: result({ revision: revision(3) }) } })
    expect(document.activeElement).toBe(outside)
    await w.get('[data-test="apply-status-dismiss"]').trigger('click')
    expect(w.emitted('dismiss')).toHaveLength(1)
    outside.remove()
  })
})

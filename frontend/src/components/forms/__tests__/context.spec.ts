import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, shallowRef, watch } from 'vue'
import { mount } from '@vue/test-utils'
import { pathOf, provideForm, useProblems, type FormContext } from '../context'

// Parents pass a fresh `segments` array on every render. A claim that took each new array as a
// change woke every reader of the claims, the form's own render among them, which re-rendered
// its children with fresh arrays again: on an empty AnyTLS form Vue's recursion guard fired.
describe('useProblems', () => {
  it('leaves the claim alone when a re-render passes the same path in a new array', async () => {
    const Child = defineComponent({
      props: { segments: { type: Array as () => string[], required: true } },
      setup(props) {
        useProblems(() => pathOf(props.segments))
        return () => h('span')
      },
    })
    let ctx!: FormContext
    const tick = shallowRef(0)
    const Parent = defineComponent({
      setup() {
        ctx = provideForm({}, 'server')
        return () => {
          void tick.value
          return h(Child, { segments: ['protocol', 'users'] })
        }
      },
    })
    mount(Parent)
    let woke = 0
    watch(() => [...ctx.claims.values()].map((c) => c.paths), () => woke++, { flush: 'sync' })
    tick.value++
    await nextTick()
    tick.value++
    await nextTick()
    expect(woke).toBe(0)
    expect([...ctx.claims.values()][0].paths).toEqual(['protocol.users'])
  })
})

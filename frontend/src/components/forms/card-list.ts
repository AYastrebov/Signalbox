// A list of cards that reorder (rule cards, rule-set file cards): the items of a value shoes
// takes as one item or a list (OneOrSome), a stable key per card, and up, down, remove and add.
// A single item stays a single value while it is the only one, as WebSocket targets and exit
// members do. Moving a card keeps the keyboard focus on the button that moved it, so Up or Down
// pressed again moves the same card on.
import { computed, nextTick, type Ref } from 'vue'

export function useCardList(opts: {
  value: () => unknown
  /** The path to the list, ending with the key it sits under. */
  segments: () => string[]
  emit: (next: unknown) => void
  /** The element holding the cards, and the card attribute (`rule` for `data-rule="<i>"`). */
  root: Ref<HTMLElement | null>
  attr: string
}) {
  const single = computed(() => {
    const v = opts.value()
    return v !== undefined && v !== null && !Array.isArray(v)
  })
  const list = computed<unknown[]>(() => {
    const v = opts.value()
    return Array.isArray(v) ? v : single.value ? [v] : []
  })
  // A single item sits right under the key; a list's under its index.
  const at = (i: number) => (single.value ? opts.segments() : [...opts.segments(), String(i)])

  // A stable key per card, so removing or moving one doesn't hand its local state to another.
  let next = 0
  const keys: number[] = []
  const keyOf = (i: number) => {
    while (keys.length <= i) keys.push(++next)
    return keys[i]
  }

  const write = (items: unknown[]) => opts.emit(single.value && items.length === 1 ? items[0] : items)
  const set = (i: number, v: unknown) => write(list.value.map((x, j) => (j === i ? v : x)))
  function remove(i: number) {
    keys.splice(i, 1)
    // An emptied list stays a list, for the checks to flag.
    opts.emit(list.value.filter((_, j) => j !== i))
  }
  function move(i: number, to: number) {
    if (to < 0 || to >= list.value.length) return
    keyOf(Math.max(i, to))
    ;[keys[i], keys[to]] = [keys[to], keys[i]]
    const items = [...list.value]
    ;[items[i], items[to]] = [items[to], items[i]]
    opts.emit(items)
    const dir = to < i ? 'up' : 'down'
    void nextTick(() => {
      const card = opts.root.value?.querySelector(`[data-${opts.attr}="${to}"]`)
      const same = card?.querySelector<HTMLButtonElement>(`[data-${opts.attr}-${dir}]`)
      const other = card?.querySelector<HTMLButtonElement>(`[data-${opts.attr}-${dir === 'up' ? 'down' : 'up'}]`)
      ;(same && !same.disabled ? same : other)?.focus()
    })
  }
  // A second item turns a single value into a list.
  const add = (item: unknown) => opts.emit([...list.value, item])

  return { single, list, at, keyOf, set, remove, move, add }
}

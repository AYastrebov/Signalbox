<script setup lang="ts" generic="T extends string">
// A row's secondary actions behind one "More" button (specs/27-protocol-forms.md, "Pages"): a
// menu button (WAI-ARIA APG) whose `role="menu"` lists the actions as menu items. The button
// opens it on the first item (ArrowUp: the last); the arrows, Home and End move focus and wrap;
// Escape, a click outside and Tab close it, Escape and the click giving focus back to the button
// and Tab moving on from it. An item that can't run now stays in its place as `aria-disabled`,
// with its reason (`hint`) tied to it. A destructive item comes last, after a separator.
//
// Choosing an item closes the menu and puts focus on the button before `select` arrives, so a
// page that records the focused control as a review's opener records the button: the items are
// gone once the review opens, and focus comes back to the button when it closes.
//
// The menu opens in the top layer (the popover API) where the browser has it, placed against the
// viewport (menu-place.ts), so a card's `overflow: hidden` never clips it and it never runs past
// a 375 px screen; elsewhere it drops below the button in the page.
import { computed, nextTick, onScopeDispose, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { placeMenu } from './menu-place'

export interface ActionMenuItem<Id extends string = string> {
  id: Id
  label: string
  /** Shown, but not choosable now (`aria-disabled`); `hint` says why. */
  disabled?: boolean
  hint?: string
  /** Destroys something: last, after a separator, in Alarm Red. */
  danger?: boolean
  /** The item's `data-test`. */
  test?: string
}

const props = defineProps<{
  /** The row's name, in the button's accessible name ("More actions for edge"). */
  name: string
  items: ActionMenuItem<T>[]
  disabled?: boolean
}>()
const emit = defineEmits<{ select: [T] }>()
const { t } = useI18n()

const uid = useId()
const buttonId = `${uid}-button`
const menuId = `${uid}-menu`
const hintId = (i: number) => `${uid}-hint-${i}`

const root = useTemplateRef<HTMLElement>('root')
const button = useTemplateRef<HTMLButtonElement>('button')
const list = useTemplateRef<HTMLElement>('list')
const open = shallowRef(false)

const topLayer = typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'

/** The items with a separator before the first destructive one, if anything comes before it. */
const entries = computed(() => {
  const out: Array<{ sep: true; key: string } | { sep: false; key: string; item: ActionMenuItem<T>; at: number }> = []
  let separated = false
  props.items.forEach((item, at) => {
    if (item.danger && !separated && at > 0) out.push({ sep: true, key: `sep-${at}` })
    if (item.danger) separated = true
    out.push({ sep: false, key: item.id, item, at })
  })
  return out
})

const itemEls = () => Array.from(list.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])

function focusItem(which: number | 'first' | 'last') {
  const els = itemEls()
  if (!els.length) return
  const at = which === 'first' ? 0 : which === 'last' ? els.length - 1 : (which + els.length) % els.length
  els[at].focus()
}

function place() {
  const m = list.value
  const b = button.value
  if (!topLayer || !m || !b) return
  const r = b.getBoundingClientRect()
  const { top, left } = placeMenu(r, { width: m.offsetWidth, height: m.offsetHeight }, { width: document.documentElement.clientWidth, height: window.innerHeight })
  m.style.top = `${top}px`
  m.style.left = `${left}px`
}

async function show(at: 'first' | 'last') {
  if (props.disabled) return
  open.value = true
  await nextTick()
  if (topLayer && list.value) {
    list.value.showPopover()
    place()
  }
  focusItem(at)
}

function close(refocus: boolean) {
  if (!open.value) return
  if (refocus) button.value?.focus()
  open.value = false
}

function onButtonClick() {
  if (open.value) close(true)
  else void show('first')
}

function onButtonKey(e: KeyboardEvent) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  void show(e.key === 'ArrowUp' ? 'last' : 'first')
}

function choose(item: ActionMenuItem<T>) {
  if (item.disabled) return
  close(true)
  emit('select', item.id)
}

function onMenuKey(e: KeyboardEvent) {
  const els = itemEls()
  const at = els.indexOf(document.activeElement as HTMLElement)
  switch (e.key) {
    case 'ArrowDown':
      focusItem(at + 1)
      break
    case 'ArrowUp':
      focusItem(at < 0 ? 'last' : at - 1)
      break
    case 'Home':
      focusItem('first')
      break
    case 'End':
      focusItem('last')
      break
    case 'Escape':
      close(true)
      e.stopPropagation()
      break
    case 'Tab':
      // From the button, so the browser's own Tab moves on from it (not prevented).
      close(true)
      return
    case 'Enter':
    case ' ': {
      const item = at >= 0 ? props.items[Number(els[at].dataset.at)] : undefined
      if (item) choose(item)
      break
    }
    default:
      return
  }
  e.preventDefault()
}

/** Focus moved to another control (a screen reader's own navigation, a click on a button elsewhere). */
function onFocusOut(e: FocusEvent) {
  const next = e.relatedTarget as Node | null
  if (open.value && next && !root.value?.contains(next)) close(false)
}

// A click outside: focus goes back to the button, unless the click gave it to another control.
let refocusAfterClick = false
function onPointerDown(e: Event) {
  if (root.value?.contains(e.target as Node)) return
  const inside = !!list.value?.contains(document.activeElement)
  close(inside)
  refocusAfterClick = inside
}
function onDocClick() {
  if (refocusAfterClick && (document.activeElement === document.body || !document.activeElement)) button.value?.focus()
  refocusAfterClick = false
}

function listen(on: boolean) {
  const fn = on ? document.addEventListener.bind(document) : document.removeEventListener.bind(document)
  fn('pointerdown', onPointerDown, true)
  fn('click', onDocClick, true)
  if (topLayer) {
    const wfn = on ? window.addEventListener.bind(window) : window.removeEventListener.bind(window)
    wfn('scroll', place, true)
    wfn('resize', place)
  }
}

watch(open, (now) => listen(now))
// A row that starts working (its review opening) takes its menu with it.
watch(
  () => props.disabled,
  (d) => d && close(false),
)
onScopeDispose(() => listen(false))
</script>

<template>
  <div ref="root" class="action-menu" @focusout="onFocusOut">
    <button
      :id="buttonId"
      ref="button"
      type="button"
      class="ui-btn ui-btn--small action-menu-button"
      aria-haspopup="menu"
      :aria-expanded="open ? 'true' : 'false'"
      :aria-controls="open ? menuId : undefined"
      :aria-label="t('common.actionMenu.label', { name })"
      :disabled="disabled"
      data-test="row-menu"
      @click="onButtonClick"
      @keydown="onButtonKey"
    >
      {{ t('common.actionMenu.more') }}
      <svg aria-hidden="true" class="action-menu-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none">
        <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <ul
      v-if="open"
      :id="menuId"
      ref="list"
      class="action-menu-list"
      :class="{ 'action-menu-list--top': topLayer }"
      role="menu"
      :aria-labelledby="buttonId"
      :popover="topLayer ? 'manual' : undefined"
      data-test="row-menu-list"
      @keydown="onMenuKey"
    >
      <template v-for="e in entries" :key="e.key">
        <li v-if="e.sep" role="separator" class="action-menu-sep" />
        <li v-else role="none" class="action-menu-entry">
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            class="action-menu-item"
            :class="{ 'action-menu-item--danger': e.item.danger }"
            :aria-disabled="e.item.disabled ? 'true' : undefined"
            :aria-describedby="e.item.hint ? hintId(e.at) : undefined"
            :data-at="e.at"
            :data-test="e.item.test"
            @click="choose(e.item)"
          >
            <span class="action-menu-label">{{ e.item.label }}</span>
          </button>
          <!-- Beside the item, not in it: the reason describes the item without becoming its name. -->
          <small v-if="e.item.hint" :id="hintId(e.at)" class="action-menu-hint" :data-test="e.item.test ? `${e.item.test}-hint` : undefined">{{ e.item.hint }}</small>
        </li>
      </template>
    </ul>
  </div>
</template>

<style scoped>
.action-menu {
  position: relative;
  display: inline-flex;
}

.action-menu-chevron {
  flex-shrink: 0;
  transition: transform 0.2s;
}

.action-menu-button[aria-expanded='true'] .action-menu-chevron {
  transform: rotate(180deg);
}

/* The phone menus' panel (DESIGN.md, Navigation): Raised Graphite, a hairline, the 10 px radius,
   no shadow. In the page it drops below the button; in the top layer the script places it. */
.action-menu-list {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 30;
  box-sizing: border-box;
  width: max-content;
  min-width: 11rem;
  max-width: min(20rem, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow-y: auto;
  margin: 0;
  padding: 4px;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--text-secondary);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}

/* The popover's own defaults (centred, framed) give way to the script's placement. */
.action-menu-list--top {
  position: fixed;
  inset: auto;
  top: 0;
  left: 0;
}

.action-menu-sep {
  height: 1px;
  margin: 3px 6px;
  background: var(--border);
}

.action-menu-item {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-height: 36px;
  padding: 6px 12px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.82rem;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}

.action-menu-item:hover:not([aria-disabled='true']),
.action-menu-item:focus:not([aria-disabled='true']) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

/* Focus moves item to item: the accent ring, drawn inside so the panel's edge never clips it. */
.action-menu-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.action-menu-item--danger,
.action-menu-item--danger:hover:not([aria-disabled='true']),
.action-menu-item--danger:focus:not([aria-disabled='true']) {
  color: var(--danger);
}

.action-menu-item[aria-disabled='true'] {
  cursor: not-allowed;
}

.action-menu-item[aria-disabled='true'] .action-menu-label {
  opacity: 0.5;
}

.action-menu-entry {
  display: flex;
  flex-direction: column;
}

.action-menu-hint {
  display: block;
  padding: 0 12px 6px;
  font-size: 0.74rem;
  font-weight: 400;
  line-height: 1.35;
  color: var(--text-muted);
  white-space: normal;
}

@media (max-width: 768px), (pointer: coarse) {
  .action-menu-item {
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .action-menu-chevron {
    transition: none;
  }
}
</style>

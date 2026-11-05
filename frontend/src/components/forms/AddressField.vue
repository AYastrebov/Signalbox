<script setup lang="ts">
// Where a listener listens: one address (ip:port, or a port range such as 0.0.0.0:20000-20010),
// a list of them, or a Unix socket path. Warns when a port is one another listener uses.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { pathOf, useProblems } from './context'
import FieldShell from './FieldShell.vue'

const props = defineProps<{
  /** The key the address sits under: `address`, or its alias `addresses`. */
  addressKey: string
  address: unknown
  path: unknown
  usedPorts: number[]
}>()
const emit = defineEmits<{ update: [{ address: string | string[] | undefined; path: string | undefined }] }>()
const { t } = useI18n()

type Mode = 'single' | 'list' | 'path'
const mode = computed<Mode>(() => (typeof props.path === 'string' ? 'path' : Array.isArray(props.address) ? 'list' : 'single'))
const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))
const list = computed(() => (Array.isArray(props.address) ? props.address.map(str) : props.address === undefined ? [] : [str(props.address)]))

const problems = useProblems(() => [pathOf([props.addressKey]), 'path'], true)

/** The ports an address covers: `host:443`, `[::]:443` or `host:20000-20010`. */
function ports(addr: string): [number, number] | null {
  const m = /:(\d{1,5})(?:-(\d{1,5}))?$/.exec(addr.trim())
  if (!m) return null
  const a = Number(m[1])
  const b = m[2] ? Number(m[2]) : a
  return a <= b ? [a, b] : null
}
const clashes = computed(() => {
  if (mode.value === 'path') return []
  const used = new Set(props.usedPorts)
  const out = new Set<number>()
  for (const addr of list.value) {
    const range = ports(addr)
    if (!range) continue
    for (const p of used) if (p >= range[0] && p <= range[1]) out.add(p)
  }
  return [...out].sort((a, b) => a - b)
})
const warning = computed(() => (clashes.value.length ? t('forms.address.portUsed', { ports: clashes.value.join(', ') }, clashes.value.length) : undefined))

function write(address: string | string[] | undefined, path: string | undefined) {
  emit('update', { address, path })
}
// What a mode switch carries: the current value first (a list's first non-empty item for
// Address, the address as a one-item list for Several). Each mode's last value is a fallback
// only: coming back from a Unix path (to the mode left just before it), or the extra items of
// a list whose first item is still the address. Per instance, so a page remounts the form for
// each entry.
const memory: { single?: string; list?: string[]; path?: string } = {}
let beforePath: 'single' | 'list' | undefined
function setMode(next: Mode) {
  if (next === mode.value) return
  const filled = list.value.filter((a) => a.trim() !== '')
  const from = mode.value
  if (from === 'path') {
    memory.path = typeof props.path === 'string' ? props.path : ''
  } else if (from === 'list') {
    memory.list = list.value
    // The list's first address is what Address would carry, so it replaces an older one.
    if (filled[0] !== undefined) memory.single = filled[0]
  } else {
    memory.single = list.value[0] ?? ''
  }
  if (next === 'path') {
    beforePath = from === 'path' ? beforePath : from
    write(undefined, memory.path ?? '')
    return
  }
  const remembered = memory.list?.filter((a) => a.trim() !== '')
  if (next === 'list') {
    if (from === 'path' && beforePath === 'list' && memory.list) return write(memory.list, undefined)
    const first = from === 'path' ? (memory.single ?? remembered?.[0]) : filled[0]
    if (remembered?.length && (first === undefined || remembered[0] === first)) write(memory.list!, undefined)
    else write(first ? [first] : [''], undefined)
  } else {
    const first = from === 'path' ? (beforePath === 'list' ? remembered?.[0] : memory.single) || memory.single || remembered?.[0] : filled[0]
    write(first || undefined, undefined)
  }
}
const setItem = (i: number, v: string) => write(list.value.map((x, j) => (j === i ? v : x)), undefined)
const removeItem = (i: number) => {
  const next = list.value.filter((_, j) => j !== i)
  write(next.length ? next : undefined, undefined)
}
const label = computed(() => t('forms.field.address'))
const help = computed(() => (mode.value === 'path' ? t('forms.help.path') : t('forms.help.address')))
</script>

<template>
  <FieldShell
    :path="pathOf([addressKey])"
    :label="label"
    :help="help"
    :problems="problems.shown()"
    @touch="problems.touch()"
    :submitted="problems.submitted.value"
    :warning="warning"
    group
  >
    <template #default="{ id, describedby, invalid }">
      <div class="modes" role="group" :aria-label="t('forms.address.mode')">
        <button type="button" class="ui-btn ui-btn--small" data-mode="single" :aria-pressed="mode === 'single'" @click="setMode('single')">
          {{ t('forms.address.single') }}
        </button>
        <button type="button" class="ui-btn ui-btn--small" data-mode="list" :aria-pressed="mode === 'list'" @click="setMode('list')">
          {{ t('forms.address.list') }}
        </button>
        <button type="button" class="ui-btn ui-btn--small" data-mode="path" :aria-pressed="mode === 'path'" @click="setMode('path')">
          {{ t('forms.address.path') }}
        </button>
      </div>

      <input
        v-if="mode === 'single'"
        :id="id"
        class="form-input"
        type="text"
        inputmode="url"
        :value="list[0] ?? ''"
        placeholder="0.0.0.0:443"
        :aria-label="label"
        :aria-describedby="describedby"
        :aria-invalid="invalid"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        @input="write(($event.target as HTMLInputElement).value || undefined, undefined)"
      />

      <template v-else-if="mode === 'list'">
        <div v-for="(item, i) in list" :key="i" class="form-row" data-address-item>
          <input
            :id="i === 0 ? id : undefined"
            class="form-input"
            type="text"
            inputmode="url"
            :value="item"
            :aria-label="t('forms.control.item', { field: label, n: i + 1 })"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            @input="setItem(i, ($event.target as HTMLInputElement).value)"
          />
          <button type="button" class="ui-btn" :aria-label="t('forms.control.removeItem', { field: label, n: i + 1 })" @click="removeItem(i)">
            {{ t('forms.control.remove') }}
          </button>
        </div>
        <div class="form-row">
          <button type="button" class="ui-btn" data-address-add @click="write([...list, ''], undefined)">{{ t('forms.control.add') }}</button>
        </div>
      </template>

      <input
        v-else
        :id="id"
        class="form-input"
        type="text"
        :value="typeof path === 'string' ? path : ''"
        :placeholder="t('forms.address.pathPlaceholder')"
        :aria-label="t('forms.field.path')"
        :aria-describedby="describedby"
        :aria-invalid="invalid"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        @input="write(undefined, ($event.target as HTMLInputElement).value)"
      />
    </template>
  </FieldShell>
</template>

<style scoped>
.modes {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>

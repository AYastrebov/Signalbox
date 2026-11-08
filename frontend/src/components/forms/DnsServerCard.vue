<script lang="ts">
import { DNS_PROTOCOLS } from '../../forms/registry'

/** A server URL as the fields edit it; `system` has no host, port or path. */
export interface UrlParts {
  scheme: string
  host: string
  /** Empty: the protocol's port. */
  port: string
  /** `https` and `h3` only; empty is shoes' `/`. */
  path: string
}

// What the fields can show: a known scheme, a host (bracketed for IPv6), a port and, for https
// and h3, a path. Anything else (a query, user info, a path on udp) stays a URL typed as it is.
const URL_RE = /^([a-z0-9]+):\/\/(\[[^\]]*\]|[^/:?#@[\]]*)(?::(\d*))?(\/[^?#]*)?$/

/** The parts of a DNS server URL, or null when the fields can't hold it exactly. */
export function splitDnsUrl(url: unknown): UrlParts | null {
  if (url === 'system') return { scheme: 'system', host: '', port: '', path: '' }
  if (typeof url !== 'string') return null
  const m = URL_RE.exec(url)
  const proto = m ? DNS_PROTOCOLS.find((p) => p.scheme === m[1] && p.scheme !== 'system') : undefined
  if (!m || !proto) return null
  const path = m[4] ?? ''
  if (proto.path === undefined && path !== '') return null
  return { scheme: proto.scheme, host: m[2].replace(/^\[(.*)\]$/, '$1'), port: m[3] ?? '', path }
}

/** The URL the parts make (the inverse of splitDnsUrl). */
export function joinDnsUrl(p: UrlParts): string {
  if (p.scheme === 'system') return 'system'
  const host = p.host.includes(':') ? `[${p.host}]` : p.host
  const port = p.port ? `:${p.port}` : ''
  const takesPath = DNS_PROTOCOLS.find((x) => x.scheme === p.scheme)?.path !== undefined
  const path = takesPath && p.path ? (p.path.startsWith('/') ? p.path : `/${p.path}`) : ''
  return `${p.scheme}://${host}${port}${path}`
}

/** A new server: DNS over HTTPS with the usual path, its host to fill in. */
export const NEW_DNS_SERVER = 'https:///dns-query'

/** An example bootstrap: a URL, not copy. */
export const BOOT_PLACEHOLDER = 'udp://9.9.9.9'
</script>

<script setup lang="ts">
// One item of a DNS group's `dns_servers` (specs/27-protocol-forms.md, "Stage 4", the DNS form;
// DnsServerSpec, src/config/types/dns.rs:34-92 at v0.3.7): another DNS group by name, whose
// servers are spliced in, or a server.
// - A server is a URL string, or an object with `url` and its options. One opened as a string
//   (or new) is written as a string while nothing but the URL is set; an edit undone gives back
//   the value it came with, the URL string as it was typed included.
// - The URL is the protocol, host, port and path (dns/parsed.rs:176-250). A URL the fields can't
//   hold exactly opens as one text field, saved as typed.
// - The route (`client_chain`, alias `client_chains`, types/dns.rs:43-44 at v0.3.7, read as
//   `NoneOrSome<ClientChain>`; forms/group-members.ts readChains): Direct (none), Through an exit
//   (a client group's name), Through a chain of exits (a plain list of hops, one chain a → b, as
//   in a rule), or One of these exits (`[{chain: [a]}, {chain: [b]}]`, alternatives shoes joins
//   into one round-robin group, dns/builder.rs:1083-1091). Anything else (an inline client, a
//   multi-hop or pooled alternative) is Route as YAML, kept as written. An alias is read; a
//   change writes `client_chain`, the schema's canonical key, in its place.
// - `system` takes no route, `udp` and `h3` direct only (validate.rs:1113-1140). An adopted
//   route those refuse is shown as it is and flagged, never rewritten; Direct takes it out.
// - A protocol switch drops what the new protocol refuses (the route, `server_name`,
//   `native_cache_secs`, the bootstrap) into the card's memory, and a protocol that takes it
//   again brings it back.
import { computed, shallowRef, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { isObj, siblingsOf, withKey, type Obj } from '../../forms/field-shape'
import { DNS_SERVER_FIELDS } from '../../forms/registry'
import { editableHop as memberHop, wrapHop } from '../../forms/group-members'
import { isUrlString } from '../../forms/routing-rules'
import { expand } from '../../lib/schema-walk'
import ChainEditor from './ChainEditor.vue'
import ExitAlternatives from './ExitAlternatives.vue'
import { pathOf, useForm, useProblems } from './context'
import FieldGroup from './FieldGroup.vue'
import FieldShell from './FieldShell.vue'
import MatchYaml from './MatchYaml.vue'
import { editableHop } from './RouteChoice.vue'

type Kind = 'server' | 'group'
type Route = 'direct' | 'exit' | 'chain' | 'one' | 'yaml'
type Boot = 'none' | 'url' | 'group'

const props = defineProps<{
  value: unknown
  /** The path to the item. */
  segments: string[]
  /** This group's own name, never offered as a member or a bootstrap. */
  own: string
}>()
const emit = defineEmits<{ update: [unknown] }>()
const { t } = useI18n()
const form = useForm()

const fp = (v: unknown) => JSON.stringify(v ?? null)
const kindOf = (v: unknown): Kind => (typeof v === 'string' && !isUrlString(v) ? 'group' : 'server')
const kind = computed(() => kindOf(props.value))
const base = computed(() => pathOf(props.segments))
const groups = computed(() => [...form.dnsGroups.keys()].filter((n) => n !== props.own))
const withCurrent = (list: string[], current: string) => (current === '' || list.includes(current) ? list : [...list, current])

// ── Server or group ──
const kindMemory: Partial<Record<Kind, unknown>> = {}
function pickKind(next: Kind) {
  if (next === kind.value) return
  kindMemory[kind.value] = props.value
  emit('update', kindMemory[next] ?? (next === 'group' ? groups.value[0] : NEW_DNS_SERVER))
}
const groupName = computed(() => (kind.value === 'group' ? (props.value as string) : ''))
const groupProblems = useProblems(() => (kind.value === 'group' ? base.value : []))

// ── The server and its shape ──
const opened = kindOf(props.value) === 'server' ? props.value : undefined
/** Written as a string while only the URL is set. */
const plainShape = opened === undefined || typeof opened === 'string'
const openedObj: Obj | null = isObj(opened) ? opened : typeof opened === 'string' ? { url: opened } : null
const server = computed<Obj>(() => (isObj(props.value) ? props.value : typeof props.value === 'string' ? { url: props.value } : { url: '' }))
const plainNow = computed(() => typeof props.value === 'string')
const at = (key: string) => (plainNow.value ? base.value : `${base.value}.${key}`)
const has = (k: string) => Object.hasOwn(server.value, k)

/** The value to write for a server object: the original itself when edits came back to it. */
function shape(next: Obj): unknown {
  const keys = Object.keys(next)
  if (plainShape && keys.length === 1 && keys[0] === 'url') return next.url
  if (openedObj && fp(next) === fp(openedObj)) return opened
  return next
}
const write = (next: Obj) => emit('update', shape(next))
const set = (key: string, v: unknown) => write(withKey(server.value, key, v))

// ── URL ──
const openedUrl = server.value.url
const openedParts = splitDnsUrl(openedUrl)
const parts = shallowRef<UrlParts | null>(openedParts)
let written = fp(openedUrl)
// Only this card writes the URL; another one (a restored draft, a kind switch back) is read again.
watch(
  () => server.value.url,
  (url) => {
    if (fp(url) === written) return
    written = fp(url)
    parts.value = splitDnsUrl(url)
  },
)
const proto = computed(() => DNS_PROTOCOLS.find((p) => p.scheme === (parts.value?.scheme ?? splitDnsUrl(server.value.url)?.scheme)))
const system = computed(() => proto.value?.scheme === 'system')
const urlFor = (p: UrlParts) => (openedParts && fp(p) === fp(openedParts) ? openedUrl : joinDnsUrl(p))
function writeUrl(next: Obj, url: unknown) {
  written = fp(url)
  write(withKey(next, 'url', url))
}
function setPart(key: keyof UrlParts, v: string) {
  if (!parts.value) return
  parts.value = { ...parts.value, [key]: v }
  writeUrl(server.value, urlFor(parts.value))
}

// What a protocol refuses, and the memory a switch keeps it in.
const memory = new Map<string, unknown>()
const refuses = (key: string, p: (typeof DNS_PROTOCOLS)[number]) =>
  (key === 'server_name' && !p.serverName) ||
  (key === 'native_cache_secs' && !p.nativeCache) ||
  ((key === 'client_chain' || key === 'client_chains') && p.route !== 'any') ||
  (key === 'bootstrap_url' && p.scheme === 'system')
function onProtocol(scheme: string) {
  const p = DNS_PROTOCOLS.find((x) => x.scheme === scheme)
  if (!p || !parts.value) return
  const nextParts = { ...parts.value, scheme }
  if (p.path !== undefined && nextParts.path === '') nextParts.path = p.path
  parts.value = nextParts
  let next = server.value
  for (const key of ['client_chain', 'client_chains', 'bootstrap_url', 'server_name', 'native_cache_secs']) {
    if (Object.hasOwn(next, key) && refuses(key, p)) {
      memory.set(key, next[key])
      next = withKey(next, key, undefined)
    } else if (!Object.hasOwn(next, key) && memory.has(key) && !refuses(key, p)) {
      next = withKey(next, key, memory.get(key))
      memory.delete(key)
    }
  }
  writeUrl(next, urlFor(nextParts))
}

const urlProblems = useProblems(() => (kind.value === 'server' ? at('url') : []))
// A server needs a host; shoes' URL parser would read `https:///x` as the host `x`.
watchEffect(() => {
  const missing = kind.value === 'server' && parts.value && parts.value.scheme !== 'system' && parts.value.host.trim() === ''
  void at('url')
  urlProblems.report(missing ? { messageKey: 'forms.problem.required' } : null)
})
const portPlaceholder = computed(() => (proto.value?.port !== undefined ? String(proto.value.port) : ''))
// What shoes only warns about here (dnsGroupWarnings): a hostname without a bootstrap.
const warning = computed(() => {
  const w = form.warnings.value.find((x) => x.path === base.value || x.path.startsWith(`${base.value}.`))
  return w ? t(w.messageKey, w.params ?? {}) : undefined
})

// ── Bootstrap ──
const bootValue = computed(() => (typeof server.value.bootstrap_url === 'string' ? server.value.bootstrap_url : undefined))
const bootOf = (v: string | undefined): Boot => (v === undefined ? 'none' : form.dnsGroups.has(v) || !isUrlString(v) ? 'group' : 'url')
const boot = shallowRef<Boot>(bootOf(bootValue.value))
watch(bootValue, (v) => {
  if (v !== undefined) boot.value = bootOf(v)
  else if (boot.value !== 'url') boot.value = 'none'
})
const bootMemory: Partial<Record<Boot, string>> = {}
function pickBoot(next: Boot) {
  if (next === boot.value) return
  if (bootValue.value !== undefined) bootMemory[boot.value] = bootValue.value
  boot.value = next
  const v = next === 'none' ? undefined : next === 'group' ? (bootMemory.group ?? groups.value[0]) : bootMemory.url
  if (v !== bootValue.value) set('bootstrap_url', v)
}
const showBoot = computed(() => (!!proto.value && !system.value) || !proto.value || has('bootstrap_url'))
const bootProblems = useProblems(() => (kind.value === 'server' && showBoot.value ? at('bootstrap_url') : []))
const bootGroups = computed(() => withCurrent(groups.value, boot.value === 'group' ? (bootValue.value ?? '') : ''))

// ── Route ──
/** The key the route sits under: `client_chain`, or the alias as written. */
const chainKey = computed(() => (!has('client_chain') && has('client_chains') ? 'client_chains' : 'client_chain'))
const chain = computed(() => server.value[chainKey.value])
/** An alternative the picker shows: `{chain: [name]}` (or `{chain: name}`) and nothing else. */
const altName = (v: unknown) => {
  const hop = memberHop(v)
  return typeof hop === 'string' ? hop : undefined
}
function routeOf(c: unknown): Route {
  if (c === undefined || c === null || (Array.isArray(c) && c.length === 0)) return 'direct'
  if (typeof c === 'string') return 'exit'
  if (!Array.isArray(c)) return 'yaml'
  if (c.every((x) => altName(x) !== undefined)) return 'one'
  // A plain list of hops is one chain; a wrapper or a list in it makes alternatives (readChains).
  if (c.every(editableHop)) return 'chain'
  return 'yaml'
}
const route = computed(() => routeOf(chain.value))
const exits = computed(() => [...form.clientGroups.keys()])
const exitName = computed(() => (typeof chain.value === 'string' ? chain.value : ''))
const exitChoices = computed(() => withCurrent(exits.value, exitName.value))
const hops = computed(() => (route.value === 'chain' ? (chain.value as unknown[]) : []))
const altNames = computed(() => (route.value === 'one' ? (chain.value as unknown[]).map((x) => altName(x)!) : []))
const routeMemory: Partial<Record<Route, unknown>> = {}
const yamlRemembered = shallowRef(route.value === 'yaml')
const takes = computed(() => proto.value?.route ?? 'any')
const ROUTES = computed<Route[]>(() => {
  const all: Route[] = takes.value === 'any' ? ['direct', 'exit', 'chain', 'one'] : ['direct']
  if (takes.value === 'any' && yamlRemembered.value) all.push('yaml')
  if (!all.includes(route.value)) all.push(route.value)
  return all
})
const showRoute = computed(() => takes.value !== 'none' || route.value !== 'direct')
const needsExits = (r: Route) => r === 'exit' || r === 'chain' || r === 'one'
const disabledRoute = (r: Route) => needsExits(r) && !exits.value.length && r !== route.value
/** The exit a route starts from: the one it names, its first hop, or its first alternative. */
function firstExit(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  if (!Array.isArray(v)) return undefined
  return typeof v[0] === 'string' ? v[0] : altName(v[0])
}
/** Writes the route under `client_chain`, in the alias's place when the server was written with it. */
function setChain(v: unknown) {
  const key = chainKey.value
  if (key === 'client_chain') return set('client_chain', v)
  const renamed = Object.fromEntries(Object.entries(server.value).map(([k, x]) => (k === key ? ['client_chain', x] : [k, x])))
  write(withKey(renamed, 'client_chain', v))
}
function pickRoute(next: Route) {
  const now = route.value
  if (next === now) return
  if (now !== 'direct') routeMemory[now] = chain.value
  // An exit carries across: an exit is a chain's first hop and an alternative, and back.
  const start = firstExit(chain.value) ?? Object.values(routeMemory).map(firstExit).find((x) => x !== undefined) ?? exits.value[0] ?? ''
  let v: unknown
  if (next === 'exit') v = typeof routeMemory.exit === 'string' ? routeMemory.exit : start
  else if (next === 'chain') v = Array.isArray(routeMemory.chain) ? routeMemory.chain : [start]
  else if (next === 'one') v = Array.isArray(routeMemory.one) ? routeMemory.one : [wrapHop(start)]
  else if (next === 'yaml') v = routeMemory.yaml
  setChain(v)
}
const chainSegments = computed(() => [...props.segments, chainKey.value])
const chainPath = computed(() => at(chainKey.value))
const routeProblems = useProblems(() => (kind.value === 'server' && showRoute.value && (route.value === 'exit' || route.value === 'direct') ? chainPath.value : []))
const routeHelp = computed(() => {
  if (takes.value === 'none') return t('forms.dnsServer.routeNone')
  if (takes.value === 'direct') return t('forms.dnsServer.routeDirectOnly', { protocol: proto.value ? t(proto.value.labelKey) : '' })
  if (needsExits(route.value) && !exits.value.length) return t('forms.route.rules.noExits')
  if (route.value === 'yaml') return t('forms.help.dnsRoute')
  return t(`forms.dnsServer.routeHelp.${route.value}`)
})

// ── The rest, through FieldGroup ──
const parts$ = computed(() => expand({ $ref: '#/$defs/dnsServerSpec' }, siblingsOf(server.value), form.root))
const skip = computed(() => {
  const out: string[] = []
  if (!proto.value?.serverName && !has('server_name')) out.push('server_name')
  if (!proto.value?.nativeCache && !has('native_cache_secs')) out.push('native_cache_secs')
  return out
})
</script>

<template>
  <div class="dns-server">
    <FieldShell path="" :label="t('forms.dnsServer.kind')" :problems="[]" :submitted="false">
      <template #default="{ id }">
        <select :id="id" class="form-input" data-dns-server-kind :value="kind" @change="pickKind(($event.target as HTMLSelectElement).value as Kind)">
          <option value="server">{{ t('forms.dnsServer.kindServer') }}</option>
          <option value="group" :disabled="!groups.length && kind !== 'group'">{{ t('forms.dnsServer.kindGroup') }}</option>
        </select>
      </template>
    </FieldShell>

    <FieldShell
      v-if="kind === 'group'"
      :path="base"
      :label="t('forms.dnsServer.group')"
      :help="t('forms.dnsServer.groupHelp')"
      :problems="groupProblems.shown()"
      :submitted="groupProblems.submitted.value"
      @touch="groupProblems.touch()"
    >
      <template #default="{ id, describedby, invalid }">
        <select
          :id="id"
          class="form-input"
          data-dns-group-ref
          :value="groupName"
          :aria-describedby="describedby"
          :aria-invalid="invalid"
          @change="emit('update', ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="g in withCurrent(groups, groupName)" :key="g" :value="g">{{ g }}</option>
        </select>
      </template>
    </FieldShell>

    <FieldGroup
      v-else
      :value="server"
      :fields="DNS_SERVER_FIELDS"
      :parts="parts$"
      :segments="segments"
      :name="`dns-${base}`"
      :custom="['url', 'bootstrap_url', 'client_chain']"
      :skip="skip"
      @update="write"
    >
      <template #field-url>
        <FieldShell
          v-if="!parts"
          :path="at('url')"
          :label="t('forms.field.dnsUrl')"
          :help="t('forms.dnsServer.rawHelp')"
          :problems="urlProblems.shown()"
          :submitted="urlProblems.submitted.value"
          :warning="warning"
          @touch="urlProblems.touch()"
        >
          <template #default="{ id, describedby, invalid }">
            <input
              :id="id"
              class="form-input"
              data-dns-url
              :value="typeof server.url === 'string' ? server.url : ''"
              autocapitalize="off"
              spellcheck="false"
              :aria-describedby="describedby"
              :aria-invalid="invalid"
              @input="writeUrl(server, ($event.target as HTMLInputElement).value)"
            />
          </template>
        </FieldShell>
        <template v-else>
          <FieldShell
            :path="system ? at('url') : ''"
            :label="t('forms.dnsServer.protocol')"
            :help="system ? t('forms.dnsServer.systemHelp') : undefined"
            :problems="system ? urlProblems.shown() : []"
            :submitted="urlProblems.submitted.value"
            @touch="urlProblems.touch()"
          >
            <template #default="{ id, describedby, invalid }">
              <select
                :id="id"
                class="form-input"
                data-dns-protocol
                :value="parts.scheme"
                :aria-describedby="describedby"
                :aria-invalid="invalid"
                @change="onProtocol(($event.target as HTMLSelectElement).value)"
              >
                <option v-for="p in DNS_PROTOCOLS" :key="p.scheme" :value="p.scheme">{{ t(p.labelKey) }}</option>
              </select>
            </template>
          </FieldShell>
          <template v-if="!system">
            <FieldShell
              :path="at('url')"
              :label="t('forms.dnsServer.host')"
              :help="t('forms.dnsServer.hostHelp')"
              :problems="urlProblems.shown()"
              :submitted="urlProblems.submitted.value"
              :warning="warning"
              @touch="urlProblems.touch()"
            >
              <template #default="{ id, describedby, invalid }">
                <input
                  :id="id"
                  class="form-input"
                  data-dns-host
                  :value="parts.host"
                  autocapitalize="off"
                  spellcheck="false"
                  :aria-describedby="describedby"
                  :aria-invalid="invalid"
                  @input="setPart('host', ($event.target as HTMLInputElement).value.trim())"
                />
              </template>
            </FieldShell>
            <div class="dns-server-row">
              <FieldShell path="" :label="t('forms.dnsServer.port')" :help="t('forms.dnsServer.portHelp')" :problems="[]" :submitted="false">
                <template #default="{ id, describedby }">
                  <input
                    :id="id"
                    class="form-input"
                    data-dns-port
                    inputmode="numeric"
                    :value="parts.port"
                    :placeholder="portPlaceholder"
                    :aria-describedby="describedby"
                    @input="setPart('port', ($event.target as HTMLInputElement).value.replace(/\D/g, ''))"
                  />
                </template>
              </FieldShell>
              <FieldShell v-if="proto?.path !== undefined" path="" :label="t('forms.dnsServer.path')" :help="t('forms.dnsServer.pathHelp')" :problems="[]" :submitted="false">
                <template #default="{ id, describedby }">
                  <input
                    :id="id"
                    class="form-input"
                    data-dns-path
                    :value="parts.path"
                    autocapitalize="off"
                    spellcheck="false"
                    :aria-describedby="describedby"
                    @input="setPart('path', ($event.target as HTMLInputElement).value.trim())"
                  />
                </template>
              </FieldShell>
            </div>
          </template>
        </template>
      </template>

      <template #field-bootstrap_url>
        <FieldShell
          v-if="showBoot"
          :path="at('bootstrap_url')"
          :label="t('forms.field.dnsBootstrap')"
          :help="t('forms.help.dnsBootstrap')"
          :problems="bootProblems.shown()"
          :submitted="bootProblems.submitted.value"
          @touch="bootProblems.touch()"
        >
          <template #default="{ id, describedby, invalid }">
            <div class="form-row">
              <select
                :id="id"
                class="form-input"
                data-dns-bootstrap
                :value="boot"
                :aria-describedby="describedby"
                :aria-invalid="invalid"
                @change="pickBoot(($event.target as HTMLSelectElement).value as Boot)"
              >
                <option value="none">{{ t('forms.dnsServer.bootNone') }}</option>
                <option value="url">{{ t('forms.dnsServer.bootUrl') }}</option>
                <option value="group" :disabled="!groups.length && boot !== 'group'">{{ t('forms.dnsServer.bootGroup') }}</option>
              </select>
              <input
                v-if="boot === 'url'"
                class="form-input"
                data-dns-bootstrap-url
                :value="bootValue ?? ''"
                :placeholder="BOOT_PLACEHOLDER"
                autocapitalize="off"
                spellcheck="false"
                :aria-label="t('forms.dnsServer.bootUrlLabel')"
                :aria-describedby="describedby"
                :aria-invalid="invalid"
                @input="set('bootstrap_url', ($event.target as HTMLInputElement).value.trim() || undefined)"
              />
              <select
                v-if="boot === 'group'"
                class="form-input"
                data-dns-bootstrap-group
                :value="bootValue ?? ''"
                :aria-label="t('forms.dnsServer.bootGroupLabel')"
                :aria-describedby="describedby"
                :aria-invalid="invalid"
                @change="set('bootstrap_url', ($event.target as HTMLSelectElement).value)"
              >
                <option v-for="g in bootGroups" :key="g" :value="g">{{ g }}</option>
              </select>
            </div>
          </template>
        </FieldShell>
      </template>

      <template #field-client_chain>
        <template v-if="showRoute">
          <FieldShell
            :path="chainPath"
            :label="t('forms.field.dnsRoute')"
            :help="routeHelp"
            :problems="routeProblems.shown()"
            :submitted="routeProblems.submitted.value"
            @touch="routeProblems.touch()"
          >
            <template #default="{ id, describedby, invalid }">
              <div class="form-row">
                <select
                  :id="id"
                  class="form-input"
                  data-dns-route
                  :value="route"
                  :aria-describedby="describedby"
                  :aria-invalid="invalid"
                  @change="pickRoute(($event.target as HTMLSelectElement).value as Route)"
                >
                  <option v-for="r in ROUTES" :key="r" :value="r" :disabled="disabledRoute(r)">{{ t(`forms.dnsServer.route.${r}`) }}</option>
                </select>
                <select
                  v-if="route === 'exit'"
                  class="form-input"
                  data-dns-route-exit
                  :value="exitName"
                  :aria-label="t('forms.route.rules.exitLabel')"
                  :aria-describedby="describedby"
                  :aria-invalid="invalid"
                  @change="setChain(($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="g in exitChoices" :key="g" :value="g">{{ g }}</option>
                </select>
              </div>
            </template>
          </FieldShell>
          <ChainEditor v-if="route === 'chain'" :hops="hops" :segments="chainSegments" @update="setChain($event)" />
          <ExitAlternatives v-if="route === 'one'" :names="altNames" :segments="chainSegments" @update="setChain($event.map(wrapHop))" />
          <div v-if="route === 'yaml'" data-route-yaml>
            <MatchYaml
              :value="chain"
              :segments="chainSegments"
              :label="t('forms.rule.routeYaml')"
              :help="t('forms.rule.routeYamlHelp')"
              @update="setChain($event)"
            />
          </div>
        </template>
      </template>
    </FieldGroup>
  </div>
</template>

<style scoped>
.dns-server {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  min-width: 0;
}

/* Port and path side by side where there is room; stacked on a phone. */
.dns-server-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(10rem, 100%), 1fr));
  gap: 14px;
  min-width: 0;
}
</style>

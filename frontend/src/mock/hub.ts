import { stringify } from 'yaml'
import { customItems, entryKind } from '../forms/custom-items'
import { withCurrentKeys } from '../forms/entry-kinds'
import { groupReferences } from '../forms/exit-rules'
import { sharedBy, takesPaths } from '../forms/user-sharing'
import { nextPeerAddress } from '../forms/wireguard'
import { mockCertificates, mockCertificateSummary, mockOutOfDate } from './certificates'
import { generateLogFrame, mockConfigs } from './data'
import { provideMockConfig } from './config'
import { demoEntries } from './demo'
import { provideMockDoors } from './doors'
import { provideMockPeers } from './peers'
import type {
  User,
  ApplyResult,
  BulkChange,
  CheckResult,
  ConfigView,
  EntriesView,
  EntryRow,
  LogLevel,
  LogLevelSetting,
  ManagedEntry,
  Problem,
  Revision,
  Quota,
  QuotaLimit,
  RecentLine,
  RevisionSummary,
  ShoesStatus,
  Traffic,
  UserUsage,
} from '../types/hub'

// An in-memory stand-in for the hub's own API (/auth, /status, /config,
// /config/reload, /entries, /generate), for
// `VITE_MOCK=true VITE_MOCK_HUB=true npm run dev` and tests. Statuses and
// bodies mirror sidecar/src/http/config.rs, entries.rs and generate.rs. Controller calls are not served
// here; they keep using the controller mock (mock/server.ts).
//
// Magic lines in the custom YAML trigger the hub's failure modes:
//   duplicate `name:` value   422, the hub's name check (no revision)
//   `type: sock`              409 check_failed (unknown protocol type)
//   `# mock: reject`          409 rejected
//   `# mock: failed-restored` 409 failed_restored
//   `# mock: silent`          202 unconfirmed
//   `# mock: drift`           the next GET reports drift; the hand edit on
//                             "disk" is the live text plus a comment
//   `# mock: drift-<marker>`  as `drift`, and the hand edit carries
//                             `# mock: <marker>`, so Import fails that way
//                             (`drift-reject`, `drift-invalid`, ...)
//   `# mock: invalid`         422 with a YAML problem
//   `# mock: shoes-down`      /status: shoes keeps exiting
//   `# mock: shoes-restarted` /status: shoes panicked and is back
//   `# mock: shoes-killed`    /status: the same by signal 9, three times today
// A word in a certificate source's name, or in the path a listener names, sets its certificate's
// state (mock/certificates.ts).
//
// Entries share the revisions with /config: a form save is a revision that
// carries the managed rows, and the editor's apply keeps the live rows. A
// name that two entries define, or `type: sock` in a managed entry, fail as
// the hub's name check and `shoes check` do, and so does a reference to a
// client group no rendered entry defines (shoes' "references unknown group").
// A second `global_settings` (counting `global_limits`, its old name) or
// `cache_file_path` in any source is the name check's "shoes allows one", and a check that adds, changes or removes the
// selection cache's path, or global_settings' rule_cache_dir, reports a restart.

const SECRET_MASK = '••••••'
const MAIN_YAML = `- clash_api_address: "127.0.0.1:19090"
  secret: "${SECRET_MASK}"
`
const INITIAL_YAML = `# Custom entries; the panel adds the controller.
- address: 0.0.0.0:8388
  transport: tcp
  protocol:
    type: shadowsocks
    cipher: aes-256-gcm
    password: example
    name: main
`

interface HubState {
  signedIn: boolean
  revisions: Revision[]
  liveId: number | null
  customYaml: string
  drift: boolean
  driftPending: boolean
  /** API tokens (spec 30), as the hub lists them. */
  tokens: Array<{ id: number; name: string; scope: 'read' | 'admin'; created_at: number; last_used_at: number | null }>
  mcpEnabled: boolean
  /** The level chosen on Logs (spec 36); null until one is. */
  logLevel: LogLevel | null
  users: MockUser[]
  /** When the last change of users has been applied, in ms. */
  usersApplied: number
  /** What the hub keeps about WireGuard clients (spec 32), by public key. */
  clients: Record<string, { name: string; private_key: string | null }>
}

/** A user (spec 31), with what they have on each shared listener, by its template id. */
interface MockUser {
  id: string
  name: string
  note: string
  disabled: 'admin' | 'expired' | 'quota' | null
  expires_at: number | null
  quota: Pick<Quota, 'bytes' | 'reset' | 'used'> | null
  created_at: number
  access: Record<string, { private_key: string | null; peer: Record<string, any> }>
  /** Which of a listener's ports for users is theirs, by its template id. */
  slots: Record<string, number>
  /** The templates of the listeners they may use; null for every one. */
  allowed: string[] | null
  secret: string
}

// The sign-in survives a dev reload, as the hub's cookie does. Storage may be
// missing or blocked; then it lasts as long as the page.
const SIGNED_IN_KEY = 'signalbox.mock-hub.signed-in'

function storedSignIn(): boolean {
  try {
    return sessionStorage.getItem(SIGNED_IN_KEY) === '1'
  } catch {
    return false
  }
}

function setSignedIn(on: boolean): void {
  state.signedIn = on
  try {
    if (on) sessionStorage.setItem(SIGNED_IN_KEY, '1')
    else sessionStorage.removeItem(SIGNED_IN_KEY)
  } catch {
    // No storage: the sign-in stays in memory only.
  }
}

let state: HubState = fresh()
// `npm run dev` starts on a config with something to show; a test fills its own.
if (import.meta.env.MODE !== 'test') {
  state.customYaml = INITIAL_YAML.replace('- address', '- name: plain-ss\n  address')
  state.liveId = record(state.customYaml, 'applied', 'Demo', null, null, demoEntries().map((entry, i) => ({ id: i + 1, enabled: true, note: '', entry }))).id
}

function fresh(): HubState {
  return {
    signedIn: storedSignIn(),
    revisions: [],
    liveId: null,
    customYaml: INITIAL_YAML,
    drift: false,
    driftPending: false,
    tokens: [],
    mcpEnabled: false,
    logLevel: null,
    users: [],
    usersApplied: 0,
    clients: {},
  }
}

/** Back to the initial state, signed out. For tests. */
export function resetMockHub(): void {
  state = fresh()
  setSignedIn(false)
}

function json(status: number, body?: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

const summary = (r: Revision): RevisionSummary => ({
  id: r.id,
  created_at: r.created_at,
  actor: r.actor,
  message: r.message,
  outcome: r.outcome,
  shoes_message: r.shoes_message,
  restored_from: r.restored_from,
})

/** The rows the live revision holds. */
const liveManaged = (): ManagedEntry[] => live()?.managed ?? []

/** The rendered config: the main file, the enabled managed rows, the custom text. */
function rendered(managed: ManagedEntry[], customYaml: string): string {
  const rows = managed
    .filter((r) => r.enabled)
    .map((r) => `# managed: ${r.id}\n${stringify([r.entry])}`)
    .join('')
  return `${MAIN_YAML}${rows}${customYaml}`
}

const live = (): Revision | null => state.revisions.find((r) => r.id === state.liveId) ?? null
const etag = () => `"${state.liveId ?? 0}"`

function problem(source: Problem['source'], line: number | null, message: string): Problem {
  return { source, line, entry: null, message }
}

/** Problems the real `shoes check` would report for the mock's mistake (`type: sock`). */
function shoesProblems(yaml: string): Problem[] {
  const out: Problem[] = []
  yaml.split('\n').forEach((text, i) => {
    const type = /^\s*(?:-\s+)?type:\s*(\S+)/.exec(text)?.[1]
    if (type === 'sock') out.push(problem('shoes', i + 1, `unknown protocol type '${type}'`))
  })
  return out
}

function yamlProblems(yaml: string): Problem[] {
  const line = yaml.split('\n').findIndex((l) => /^\s*#\s*mock:\s*invalid\b/.test(l))
  return line < 0 ? [] : [problem('yaml', line + 1, 'mapping values are not allowed here')]
}

const hasMarker = (yaml: string, marker: string) => new RegExp(`^\\s*#\\s*mock:\\s*${marker}\\b`, 'm').test(yaml)

function ifMatch(init?: RequestInit): { ok: true; id: number | null } | { ok: false; res: Response } {
  const raw = new Headers(init?.headers).get('If-Match')
  if (raw === null) return { ok: false, res: json(428, { message: 'If-Match required' }) }
  const m = /^"(\d+)"$/.exec(raw.trim())
  if (!m) return { ok: false, res: json(400, { message: 'Malformed If-Match' }) }
  const id = Number(m[1])
  return { ok: true, id: id === 0 ? null : id }
}

function body<T>(init?: RequestInit): T {
  try {
    return JSON.parse(String(init?.body ?? '{}')) as T
  } catch {
    return {} as T
  }
}

function nextId(): number {
  return state.revisions.reduce((m, r) => Math.max(m, r.id), 0) + 1
}

function record(
  customYaml: string,
  outcome: Revision['outcome'],
  message: string,
  shoesMessage: string | null,
  restoredFrom: number | null,
  managed: ManagedEntry[],
): Revision {
  const rev: Revision = {
    id: nextId(),
    created_at: Math.floor(Date.now() / 1000),
    actor: 'admin',
    message,
    outcome,
    shoes_message: shoesMessage,
    restored_from: restoredFrom,
    custom_yaml: customYaml,
    rendered_yaml: rendered(managed, customYaml),
    managed,
  }
  state.revisions.push(rev)
  return rev
}

/**
 * The apply pipeline, as far as the mock goes. `overDrift` is a drift
 * resolution: it runs over the hand edit, never answers `unchanged` (shoes
 * doesn't run the edited file) and leaves the drift standing unless it took.
 */
function apply(
  customYaml: string,
  message: string,
  restoredFrom: number | null,
  expected: number | null,
  overDrift = false,
  managed: ManagedEntry[] = liveManaged(),
): Response {
  // The real pipeline's order: drift, then a stale If-Match, then validation.
  if (state.drift && !overDrift) return json(423, { message: 'panel.shoes.yaml was changed outside the panel' })
  if (expected !== state.liveId) return stale()
  const invalid = yamlProblems(customYaml)
  if (invalid.length) return json(422, { message: 'Invalid configuration', problems: invalid })

  const clashes = nameClashes(managed, customYaml)
  if (clashes.length) return json(422, { message: 'Invalid configuration', problems: clashes })

  const current = live()
  if (
    !overDrift &&
    current &&
    current.custom_yaml === customYaml &&
    JSON.stringify(current.managed) === JSON.stringify(managed)
  ) {
    const result: ApplyResult = { outcome: 'unchanged', revision: summary(current), problems: [], shoes_message: null }
    return json(200, result)
  }

  const bad = [...shoesProblems(customYaml), ...managedShoesProblems(managed, customYaml)]
  if (bad.length) {
    const rev = record(customYaml, 'check_failed', message, bad[0].message, restoredFrom, managed)
    return json(409, { outcome: 'check_failed', revision: summary(rev), problems: bad, shoes_message: bad[0].message } satisfies ApplyResult)
  }
  if (hasMarker(customYaml, 'reject')) {
    const msg = 'Reload rejected; current servers retained: mock'
    const rev = record(customYaml, 'rejected', message, msg, restoredFrom, managed)
    return json(409, { outcome: 'rejected', revision: summary(rev), problems: [], shoes_message: msg } satisfies ApplyResult)
  }
  if (hasMarker(customYaml, 'failed-restored')) {
    const msg = 'Reload activation failed: mock; restarted on the previous file: Servers ready'
    const rev = record(customYaml, 'failed_restored', message, msg, restoredFrom, managed)
    return json(409, { outcome: 'failed_restored', revision: summary(rev), problems: [], shoes_message: msg } satisfies ApplyResult)
  }

  const silent = hasMarker(customYaml, 'silent')
  const rev = record(customYaml, silent ? 'unconfirmed' : 'applied', message, null, restoredFrom, managed)
  state.liveId = rev.id
  state.customYaml = customYaml
  state.drift = false
  state.driftPending = !overDrift && hasMarker(customYaml, 'drift')
  const result: ApplyResult = { outcome: rev.outcome, revision: summary(rev), problems: [], shoes_message: null }
  return json(silent ? 202 : 200, result)
}

/** A `# mock: drift` takes hold on the first read after the apply that carried it. */
function settleDrift() {
  if (!state.driftPending) return
  state.drift = true
  state.driftPending = false
}

function view(): ConfigView {
  settleDrift()
  const current = live()
  return {
    live: current ? summary(current) : null,
    custom_yaml: state.customYaml,
    managed: liveManaged(),
    rendered_yaml: rendered(liveManaged(), state.customYaml),
    main_yaml: MAIN_YAML,
    drift: state.drift,
    schema_version: 'panel-0.3.8-6',
  }
}

/** As the hub's: random per start, here per page load. */
const INSTANCE_ID = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')

function shoesStatus(): ShoesStatus {
  const base = { pid: 4242, restarts: 0, version: '0.3.8', last_error: null, last_exit: null }
  if (hasMarker(state.customYaml, 'shoes-down')) {
    return { ...base, state: 'exited', pid: null, restarts: 4, last_error: 'Error: failed to bind 0.0.0.0:443: Address already in use (os error 98)' }
  }
  const exit = { at: LOADED_AT - 300, code: null, signal: null, message: null, last_day: 1 }
  if (hasMarker(state.customYaml, 'shoes-killed')) return { ...base, state: 'ready', last_exit: { ...exit, signal: 9, last_day: 3 } }
  if (!hasMarker(state.customYaml, 'shoes-restarted')) return { ...base, state: 'ready' }
  const message = "thread 'main' (4242) panicked at src/tcp/tcp_server.rs:118:21: called `Option::unwrap()` on a `None` value"
  return { ...base, state: 'ready', restarts: 1, last_exit: { ...exit, code: 101, message } }
}

const LOADED_AT = Math.floor(Date.now() / 1000)

/** What shoes wrote before this page was opened: a start, then a line every few seconds. */
let written: RecentLine[] | null = null
function recentLines(): RecentLine[] {
  written ??= [
    { at: (LOADED_AT - 300) * 1000, kind: 'started', level: null, message: '' },
    { at: (LOADED_AT - 300) * 1000 + 40, kind: 'line', level: null, message: 'Servers ready' },
    ...Array.from({ length: 60 }, (_, i): RecentLine => {
      const { level, message } = generateLogFrame()
      return { at: (LOADED_AT - 290 + i * 4) * 1000 + i * 13, kind: 'line', level, message }
    }),
  ]
  return written
}

function status() {
  settleDrift()
  const current = live()
  return {
    admin_version: 'mock',
    instance_id: INSTANCE_ID,
    mode: 'hub',
    shoes: shoesStatus(),
    features: [
      'controller-proxy',
      'config-apply',
      'forms-listeners',
      'forms-adopt',
      'forms-server-all',
      'forms-exits',
      'forms-routing',
      'forms-certificates',
      'forms-global',
      'share-links',
      'wireguard-clients',
      'users',
      'user-usage',
      'user-limits',
      'user-paths',
      'api-tokens',
      'mcp',
      'certificate-status',
      'log-level',
      'recent-logs',
    ],
    certificates: mockCertificateSummary(mockCertificates(entriesView().rows)),
    config: { live_revision: state.liveId, outcome: current?.outcome ?? null, drift: state.drift },
    dirs: { config: '/etc/signalbox', data: '/var/lib/signalbox' },
  }
}

export async function mockHubFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(path, 'http://mock.hub')
  const route = url.pathname
  const method = (init.method ?? 'GET').toUpperCase()

  if (route === '/auth/login' && method === 'POST') {
    const b = body<{ username?: string; password?: string }>(init)
    if (b.username === 'admin' && b.password === 'admin') {
      setSignedIn(true)
      return json(200, { username: 'admin' })
    }
    return json(401, { message: 'Wrong username or password' })
  }
  if (route === '/auth/logout' && method === 'POST') {
    setSignedIn(false)
    return json(204)
  }
  if (route === '/auth/session') return json(200, { username: state.signedIn ? 'admin' : null })
  if (route === '/auth/me') {
    return state.signedIn ? json(200, { username: 'admin' }) : json(401, { message: 'Not signed in' })
  }
  if (!state.signedIn) return json(401, { message: 'Not signed in' })

  if (route === '/status' && method === 'GET') return json(200, status())
  if (route === '/logs/recent' && method === 'GET') return json(200, { lines: recentLines() })
  if (route === '/certificates' && method === 'GET') return json(200, { certificates: mockCertificates(entriesView().rows) })

  // API tokens (spec 30), with the hub's answers: 201 with the token once,
  // 409 for a name in use, 422 for an empty or long name, 404 for an unknown id.
  if (route === '/settings/mcp' && method === 'GET') return json(200, { enabled: state.mcpEnabled, path: '/mock/mcp' })
  if (route === '/settings/mcp' && method === 'PUT') {
    state.mcpEnabled = body<{ enabled?: boolean }>(init).enabled === true
    return json(200, { enabled: state.mcpEnabled, path: '/mock/mcp' })
  }
  if (route === '/settings/log-level' && method === 'PUT') {
    const { level } = body<{ level?: LogLevel }>(init)
    if (!level || !['error', 'warning', 'info'].includes(level)) return json(400, { message: 'Invalid request: unknown level' })
    state.logLevel = level
  }
  if (route === '/settings/log-level' && (method === 'GET' || method === 'PUT')) return json(200, logLevel())
  if (route === '/tokens' && method === 'GET') return json(200, { tokens: state.tokens })
  if (route === '/tokens' && method === 'POST') {
    const b = body<{ name?: string; scope?: string }>(init)
    const name = (b.name ?? '').trim()
    if (b.scope !== 'read' && b.scope !== 'admin') return json(400, { message: 'Invalid request body: unknown scope' })
    if (!name) return json(422, { message: 'Give the token a name' })
    if ([...name].length > 64) return json(422, { message: 'The name is longer than 64 characters' })
    if (state.tokens.some((t) => t.name === name)) return json(409, { message: 'A token with that name exists' })
    const id = Math.max(0, ...state.tokens.map((t) => t.id)) + 1
    const scope: 'read' | 'admin' = b.scope
    const row = { id, name, scope, created_at: Math.floor(Date.now() / 1000), last_used_at: null }
    state.tokens = [...state.tokens, row]
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    const token = `shp_${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
    return json(201, { token, row }, { 'Cache-Control': 'no-store' })
  }
  const tok = /^\/tokens\/(\d+)$/.exec(route)
  if (tok && method === 'DELETE') {
    const id = Number(tok[1])
    if (!state.tokens.some((t) => t.id === id)) return json(404, { message: 'Not found' })
    state.tokens = state.tokens.filter((t) => t.id !== id)
    return json(204)
  }

  if (route === '/config' && method === 'GET') {
    const v = view()
    return json(200, v, { ETag: etag() })
  }
  if (route === '/config' && method === 'PUT') {
    const m = ifMatch(init)
    if (!m.ok) return m.res
    const b = body<{ custom_yaml?: string; message?: string }>(init)
    return apply(b.custom_yaml ?? '', b.message ?? '', null, m.id)
  }
  if (route === '/config/check' && method === 'POST') {
    const yaml = body<{ custom_yaml?: string }>(init).custom_yaml ?? ''
    const invalid = yamlProblems(yaml)
    if (invalid.length) return json(422, { message: 'Invalid configuration', problems: invalid })
    const problems = [...nameClashes(liveManaged(), yaml), ...shoesProblems(yaml)]
    return json(200, {
      ok: problems.length === 0,
      problems,
      impact: problems.length ? null : impact(liveManaged(), yaml),
      certificates: problems.length ? [] : mockOutOfDate(entriesView().rows, entriesView(liveManaged(), yaml).rows),
    })
  }
  if (route === '/config/reload' && method === 'POST') return reload(init)
  if (route === '/config/revisions' && method === 'GET') {
    const before = Number(url.searchParams.get('before')) || Infinity
    const limit = Number(url.searchParams.get('limit')) || 50
    const list = state.revisions
      .filter((r) => r.id < before)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map(summary)
    return json(200, list)
  }
  const rev = /^\/config\/revisions\/(\d+)(\/restore)?$/.exec(route)
  if (rev) {
    const id = Number(rev[1])
    if (rev[2] && method === 'POST') {
      // If-Match is checked before the revision is looked up.
      const m = ifMatch(init)
      if (!m.ok) return m.res
      const found = state.revisions.find((r) => r.id === id)
      if (!found) return json(404, { message: 'Not found' })
      return apply(found.custom_yaml, `Restored revision ${found.id}`, found.id, m.id, false, found.managed ?? [])
    }
    if (!rev[2] && method === 'GET') {
      const found = state.revisions.find((r) => r.id === id)
      return found ? json(200, found) : json(404, { message: 'Not found' })
    }
  }
  if (route === '/config/drift' && method === 'GET') {
    if (!state.drift) return json(409, { message: 'No drift' })
    return json(200, { written: rendered(liveManaged(), state.customYaml), on_disk: rendered(liveManaged(), diskText()) })
  }
  if (route === '/config/drift/import' && method === 'POST') return resolveDrift('import')
  if (route === '/config/drift/overwrite' && method === 'POST') return resolveDrift('overwrite')
  if (route === '/config/schema' && method === 'GET') {
    const schema = (await import('../../../schema/shoes-config.panel-0.3.8-6.json')).default
    return json(200, schema)
  }
  const entries = /^\/entries(?:\/(check|adopt|share|\d+)(?:\/(move|to-yaml|share|users))?)?$/.exec(route)
  if (entries) return entriesRoute(entries[1], entries[2], method, init)
  if (route === '/wireguard-clients') return clientsRoute(method, init)
  if (route === '/wireguard-clients/import' && method === 'POST') return importClients(init)
  if (route === '/users/bulk' && method === 'POST') return bulkRoute(init)
  const user = /^\/users(?:\/([0-9a-f]+)(\/rotate)?)?$/.exec(route)
  if (user) return usersRoute(user[1], !!user[2], method, init)
  if (route === '/usage' && method === 'GET') return usageRoute(url.searchParams)
  const gen = /^\/generate\/([^/]+)$/.exec(route)
  if (gen && method === 'POST') return generateRoute(gen[1], init)
  return json(404, { message: 'Not found' })
}

function stale(): Response {
  const id = state.liveId
  const message = id === null
    ? 'Someone changed the configuration while you were editing'
    : `Someone applied revision ${id} while you were editing`
  return json(412, { message, live: id })
}

/**
 * Reloads shoes on the live file with no new revision (config.rs `reload`): If-Match
 * first, then drift, then a stale revision. The answer carries the live revision.
 */
function reload(init: RequestInit): Response {
  const m = ifMatch(init)
  if (!m.ok) return m.res
  if (state.drift) return json(423, { message: 'panel.shoes.yaml was changed outside the panel' })
  if (m.id !== state.liveId) return stale()
  const current = live()
  const silent = hasMarker(state.customYaml, 'silent')
  const result: ApplyResult = {
    outcome: silent ? 'unconfirmed' : 'applied',
    revision: current ? summary(current) : null,
    problems: [],
    shoes_message: silent ? 'shoes did not confirm the reload within 10s' : null,
  }
  return json(silent ? 202 : 200, result)
}

/** What the mock pretends the hand edit on disk is. */
function diskText(): string {
  const lines = state.customYaml
    .replace(/\n*$/, '\n')
    .split('\n')
    .flatMap((line) => {
      const m = /^(\s*#\s*mock:\s*)drift(?:-(\S+))?\s*$/.exec(line)
      if (!m) return [line]
      return m[2] ? [`${m[1]}${m[2]}`] : []
    })
  return `${lines.join('\n').replace(/\n*$/, '\n')}# imported from disk\n`
}

function resolveDrift(how: 'import' | 'overwrite'): Response {
  if (!state.drift) return json(409, { message: 'No drift' })
  // As the hub: both run the normal pipeline over the hand edit, so the
  // outcome is whatever "shoes" says.
  if (how === 'import') return apply(diskText(), 'Imported from disk after a hand edit', null, state.liveId, true)
  return apply(live()?.custom_yaml ?? '', 'Overwrote a hand edit', null, state.liveId, true)
}

// ---- Entries ---------------------------------------------------------------

/** Keys whose string values name an entry (sidecar/src/panel_config/names.rs). */
const NAME_KEYS = ['name', 'client_group', 'rule_source_group', 'rule_group', 'pem', 'dns_group', 'certificate_source']

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const definedNames = (entry: unknown): string[] =>
  isObject(entry) ? NAME_KEYS.flatMap((k) => (typeof entry[k] === 'string' ? [entry[k] as string] : [])) : []

/**
 * The namespace a defining key belongs to (shoes 0.3.7): `name` and `client_group` share the control
 * names; rule groups and rule-set groups share one set (src/rule_set/mod.rs:607-626); the rest are their own.
 */
const NAMESPACES: Record<string, [string, string]> = {
  name: ['control', 'name'],
  client_group: ['control', 'client group'],
  rule_group: ['rule_group', 'rule group'],
  rule_source_group: ['rule_group', 'rule-set group'],
  pem: ['pem', 'pem'],
  dns_group: ['dns_group', 'dns group'],
  certificate_source: ['certificate_source', 'certificate source'],
  global_settings: ['global_settings', 'global_settings'],
  cache_file_path: ['cache_file_path', 'cache_file_path'],
}

/**
 * The entries shoes allows once across all files (validate.rs:157, :167 at v0.3.7), each with the
 * keys that make one: `global_limits` is the old name of `global_settings`, and the two count as
 * one. As in names.rs `SINGLETONS`, the first key stands in for the name, so a second one clashes.
 */
const SINGLETONS: string[][] = [['global_settings', 'global_limits'], ['cache_file_path']]
const isSingleton = (key: string) => SINGLETONS.some((keys) => keys[0] === key)

/** The keys whose values hold inline clients: chains, pools, group members, hops (names.rs `inline_client_names`). */
const CLIENT_KEYS = new Set(['client_proxies', 'client_proxy', 'client_chains', 'client_chain', 'dest_client_chain', 'peer_client_chain', 'chain', 'pool'])

/**
 * The explicit `name` of every inline client nested in an entry (names.rs `inline_client_names`,
 * in the control namespace). A client is an object with a `protocol` inside one of CLIENT_KEYS;
 * a string hop is a group reference and names nothing. Rules with `action: block` hold none.
 */
function inlineClientNames(value: unknown, inChain = false, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => inlineClientNames(v, inChain, out))
  else if (isObject(value) && value.action !== 'block') {
    if (inChain && 'protocol' in value && !('chain' in value) && !('pool' in value)) {
      if (isObject(value.protocol)) inlineClientNames(value.protocol.peer_client_chain, true, out)
      if (typeof value.name === 'string') out.push(value.name)
    } else {
      for (const [k, v] of Object.entries(value)) inlineClientNames(v, CLIENT_KEYS.has(k), out)
    }
  }
  return out
}

/**
 * A client group's `{name, chain}` members' names (names.rs `member_names`): shoes claims them right
 * after the group's own name (src/control/catalog.rs:229-243 at v0.3.7). Rules have no named members.
 */
function memberNames(entry: Record<string, unknown>): string[] {
  if (typeof entry.client_group !== 'string') return []
  const members = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v])
  return [...members(entry.client_chains), ...members(entry.client_chain)].flatMap((m) =>
    isObject(m) && 'chain' in m && typeof m.name === 'string' ? [m.name] : [],
  )
}

/** The (namespace, label, name) triples an entry defines; `inline` marks a nested client's name. */
const namespaced = (entry: unknown): Array<{ ns: string; label: string; name: string; key: string }> =>
  isObject(entry)
    ? [
        ...NAME_KEYS.flatMap((k) =>
          typeof entry[k] === 'string' ? [{ ns: NAMESPACES[k][0], label: NAMESPACES[k][1], name: entry[k] as string, key: k }] : [],
        ),
        ...SINGLETONS.filter((keys) => keys.some((k) => k in entry))
          .slice(0, 1)
          .map(([k]) => ({ ns: NAMESPACES[k][0], label: NAMESPACES[k][1], name: k, key: k })),
        ...[...memberNames(entry), ...inlineClientNames(entry)].map((name) => ({ ns: 'control', label: 'name', name, key: 'client' })),
      ]
    : []

/** How the name check calls a managed row (names.rs `managed_place`): by its noun and name, a singleton by its noun, an unnamed listener by its address, else by id. */
function managedPlace(r: ManagedEntry): string {
  const [noun, key] = nounOf(r.entry)
  if (key === null) return `the panel's ${noun}`
  const name = r.entry[key]
  if (typeof name === 'string' && name) return `the panel's ${noun} \`${name}\``
  const address = r.entry.address
  return typeof address === 'string' && address ? `the panel's ${noun} at ${address}` : `the panel's ${noun} #${r.id}`
}

/** Every name two entries both define in one namespace, worded as the hub's (names.rs `name_clashes`); main-against-main is skipped. */
function nameClashes(managed: ManagedEntry[], custom: string): Problem[] {
  type Place = { text: string; kind: 'managed' | 'custom' | 'main'; line: number | null }
  const defs: Array<{ place: Place; names: ReturnType<typeof namespaced> }> = [
    ...managed.map((r) => ({ place: { text: managedPlace(r), kind: 'managed' as const, line: null }, names: namespaced(r.entry) })),
    ...customItems(custom).map((i) => ({ place: { text: `the custom entry at line ${i.line}`, kind: 'custom' as const, line: i.line }, names: namespaced(i.entry) })),
    ...customItems(MAIN_YAML).map((i) => ({ place: { text: `main.yaml line ${i.line}`, kind: 'main' as const, line: null }, names: namespaced(i.entry) })),
  ]
  const first = new Map<string, Place>()
  const out: Problem[] = []
  for (const def of defs) {
    // An item's own names of different keys aren't a clash (it is one kind); a nested client repeating any of its names is.
    const seen = new Map<string, string[]>()
    for (const { ns, label, name, key } of def.names) {
      const id = `${ns}\0${name}`
      const keys = seen.get(id) ?? []
      if (keys.some((k) => k !== key && k !== 'client' && key !== 'client')) continue
      seen.set(id, [...keys, key])
      // names.rs `reserved`: shoes' own controller names, and its built-in `direct` group.
      const why = ns === 'control' && ['DIRECT', 'REJECT', 'GLOBAL'].includes(name) ? "is reserved by shoes' controller" : key === 'client_group' && name === 'direct' ? "is shoes' built-in group" : null
      if (why) {
        if (def.place.kind !== 'main') out.push({ source: 'rules', line: def.place.line, entry: null, message: `${label} \`${name}\` ${why}, in ${def.place.text}` })
        continue
      }
      const other = first.get(id)
      if (!other) first.set(id, def.place)
      else if (other.kind === 'main' && def.place.kind === 'main') continue
      else if (other === def.place) {
        out.push({ source: 'rules', line: def.place.line, entry: null, message: `${label} \`${name}\` is defined more than once in ${other.text}` })
      } else {
        out.push({
          source: 'rules',
          line: def.place.kind === 'custom' ? def.place.line : other.kind === 'custom' ? other.line : null,
          entry: null,
          message: isSingleton(key)
            ? `${label} is already defined by ${other.text}; shoes allows one`
            : `${label} \`${name}\` is already defined by ${other.text}`,
        })
      }
    }
  }
  return out
}

function managedShoesProblems(managed: ManagedEntry[], custom: string): Problem[] {
  const sock = managed
    .filter((r) => r.enabled && isObject(r.entry.protocol) && r.entry.protocol.type === 'sock')
    .map((r) => ({ source: 'shoes' as const, line: null, entry: r.id, message: "unknown protocol type 'sock'" }))
  return [...sock, ...unknownGroupProblems(managed, custom)]
}

/**
 * A reference to a client group that no rendered entry defines, as the real `shoes check`
 * refuses it in 0.3.7: a group's member in validate.rs:717-723 ("Client group 'auto' references
 * unknown group 'nl'"), any other entry's chain in config/compiler.rs:154-159 ("Unknown client
 * group: nl"). A disabled row isn't rendered, so it neither defines nor refers. The real
 * check stops at the first; the mock reports one per entry.
 */
function unknownGroupProblems(managed: ManagedEntry[], custom: string): Problem[] {
  const entries = [
    ...managed.filter((r) => r.enabled).map((r) => r.entry),
    ...[...customItems(custom), ...customItems(MAIN_YAML)].flatMap((i) => (i.entry ? [i.entry] : [])),
  ]
  // validate.rs:112-120: `direct` is built in.
  const known = new Set(['direct', ...entries.flatMap((e) => (typeof e.client_group === 'string' ? [e.client_group] : []))])
  return entries.flatMap((e) => {
    const unknown = groupReferences(e).find((name) => !known.has(name))
    if (unknown === undefined) return []
    const message =
      typeof e.client_group === 'string' ? `Client group '${e.client_group}' references unknown group '${unknown}'` : `Unknown client group: ${unknown}`
    return [problem('shoes', null, message)]
  })
}

function entryRow(source: EntryRow['source'], index: number, entry: Record<string, unknown> | null): EntryRow {
  const type = isObject(entry?.protocol) ? entry.protocol.type : undefined
  return {
    source,
    index,
    kind: entry ? entryKind(entry) : 'unknown',
    ...(typeof type === 'string' ? { type } : {}),
    ...(definedNames(entry)[0] !== undefined ? { name: definedNames(entry)[0] } : {}),
    entry,
  }
}

/** shoes writes errors until told otherwise; the mock controller's /logs and /configs go by it too. */
function logLevel(): LogLevelSetting {
  const level = state.logLevel ?? 'error'
  mockConfigs['log-level'] = level
  return { level, from: state.logLevel ? 'panel' : 'default', pending: null }
}

function entriesView(managed = liveManaged(), custom = state.customYaml): EntriesView {
  const rows: EntryRow[] = managed.map((r, i) => ({
    ...entryRow('panel', i, r.entry),
    id: r.id,
    enabled: r.enabled,
    note: r.note,
    ...(r.users ? { users: state.users.filter((u) => !u.disabled && has(u, r)).length } : {}),
    ...(r.user_ports ? { user_ports: r.user_ports } : {}),
  }))
  customItems(custom).forEach((item, i) => rows.push(entryRow('custom', i, item.entry)))
  customItems(MAIN_YAML).forEach((item, i) => rows.push(entryRow('main', i, item.entry)))
  return { live: state.liveId, rows }
}

const refuse = (message: string, line: number | null = null, entry: number | null = null) =>
  json(422, { message: 'Invalid configuration', problems: [{ source: 'rules', line, entry, message }] })

const unprocessable = (message: string) => json(422, { message })

/** The kinds forms edit, through stage 4 and spec 28 (entries.rs `require_form_kind`). */
const FORM_KINDS = new Set(['server', 'tun', 'client_group', 'rule_source_group', 'rule_group', 'dns_group', 'certificate_source', 'pem', 'global_settings', 'cache_file'])

/**
 * Refuses an entry no form edits; the controller entry stays the installer's, in main.yaml. Nothing is
 * written with `global_limits`, the old name of `global_settings` in shoes 0.3.7.
 */
function requireFormKind(entry: unknown): Response | null {
  if (!isObject(entry)) return unprocessable('The entry must be a JSON object')
  if ('global_limits' in entry) return unprocessable('Write `global_settings`: `global_limits` is its old name')
  const kind = entryKind(entry)
  if (FORM_KINDS.has(kind)) return null
  if (kind === 'clash_api') return unprocessable('The controller is defined in main.yaml')
  return unprocessable(`Forms for ${kind} entries come in a later stage`)
}

const kindOf = (entry: unknown) => (isObject(entry) ? entryKind(entry) : 'server')
/** The noun and name key of an entry in revision messages (entries.rs `noun`); a singleton has no name key. */
const NOUNS: Record<string, [string, string | null]> = {
  tun: ['TUN', 'name'],
  client_group: ['exit', 'client_group'],
  rule_source_group: ['rule-set group', 'rule_source_group'],
  rule_group: ['rule group', 'rule_group'],
  dns_group: ['DNS group', 'dns_group'],
  certificate_source: ['certificate', 'certificate_source'],
  pem: ['PEM', 'pem'],
  global_settings: ['global settings', null],
  cache_file: ['selection cache', null],
}
const nounOf = (entry: unknown): [string, string | null] => NOUNS[kindOf(entry)] ?? ['listener', 'name']
/** A named entry by kind and name, a singleton by its kind, otherwise `fallback` (entries.rs `label`). */
const label = (entry: unknown, fallback: string) => {
  const [noun, key] = nounOf(entry)
  if (key === null) return noun
  const name = isObject(entry) && typeof entry[key] === 'string' ? (entry[key] as string) : null
  return name === null ? fallback : `${noun} ${name}`
}

const messageOr = (given: unknown, fallback: string) => (typeof given === 'string' && given.trim() ? given : fallback)

const nextRowId = (rows: ManagedEntry[]) => rows.reduce((m, r) => Math.max(m, r.id), 0) + 1

function entriesRoute(seg: string | undefined, action: string | undefined, method: string, init: RequestInit): Response {
  if (seg === undefined) {
    if (method === 'GET') return json(200, entriesView(), { ETag: etag() })
    if (method === 'POST') return mutateEntries(init, addEntry)
    return json(404, { message: 'Not found' })
  }
  if (seg === 'check') return method === 'POST' ? checkEntry(init) : json(404, { message: 'Not found' })
  if (seg === 'adopt') return method === 'POST' ? mutateEntries(init, adoptEntry) : json(404, { message: 'Not found' })
  if (seg === 'share') return method === 'POST' ? shareEntry(init, null) : json(404, { message: 'Not found' })
  const id = Number(seg)
  if (action === undefined && method === 'PUT') return mutateEntries(init, (ctx) => replaceEntry(ctx, id))
  if (action === undefined && method === 'DELETE') return mutateEntries(init, (ctx) => removeEntry(ctx, id))
  if (action === 'move' && method === 'POST') return mutateEntries(init, (ctx) => moveEntry(ctx, id))
  if (action === 'to-yaml' && method === 'POST') return mutateEntries(init, (ctx) => entryToYaml(ctx, id))
  if (action === 'share' && method === 'POST') return shareEntry(init, id)
  if (action === 'users' && method === 'POST') return setSharing(init, id)
  return json(404, { message: 'Not found' })
}

/**
 * `POST entries/{id}/share` (spec 29), shaped like the hub's builder (`sidecar/src/share.rs`) for
 * the protocols the presets write: an enabled listener's links, 404 for an unknown or disabled
 * row, 422 for a row that isn't a listener or a bad address. The mock can't derive a Reality
 * public key, so `pbk` is a stand-in; the real links are the hub's, with golden tests there.
 */
function shareEntry(init: RequestInit, id: number | null): Response {
  let b: Record<string, any>
  try {
    b = JSON.parse(String(init.body ?? ''))
  } catch {
    return json(400, { message: 'Invalid JSON body' })
  }
  let e: Record<string, any>
  let known = state.clients
  if (id === null) {
    // A YAML editor entry, by its item index and the live revision (`POST entries/share`).
    const m = ifMatch(init)
    if (!m.ok) return m.res
    if (m.id !== state.liveId) return stale()
    const item = entriesView().rows.filter((r) => r.source === 'custom')[Number(b.index)]
    if (!item?.entry) return json(404, { message: 'Not found' })
    e = item.entry as Record<string, any>
  } else {
    const row = liveManaged().find((r) => r.id === id)
    if (!row || !row.enabled) return json(404, { message: 'Not found' })
    e = row.entry as Record<string, any>
    if (b.user) {
      const user = state.users.find((u) => u.id === b.user)
      if (!user || !has(user, row)) return json(404, { message: 'Not found' })
      if (user.disabled) return unprocessable('The user is disabled')
    }
    const user = state.users.find((u) => u.id === b.user)
    const access = row.users && user?.access[row.users]
    if (seated(row)) {
      if (!user) return unprocessable('The listener is shared with users: each has a link of their own')
      e = copyFor(user, row)
    } else if (user && access) {
      e = { ...e, protocol: { ...e.protocol, peers: [access.peer] } }
      known = { [access.peer.public_key]: { name: user.name, private_key: access.private_key } }
    }
  }
  if (typeof e.address !== 'string' || !isObject(e.protocol)) return json(422, { message: 'only a listener has share links' })
  const host = typeof b.host === 'string' ? b.host.trim().toLowerCase() : ''
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) && !/^[0-9a-f:]+$/.test(host)) return json(422, { message: 'host must be a hostname or an IP address' })
  const ip = /^[0-9.]+$/.test(host) || host.includes(':')
  const at = `${host.includes(':') ? `[${host}]` : host}:${b.port ?? e.address.split(':').pop()}`
  const name = encodeURIComponent(typeof e.name === 'string' ? e.name : String(e.protocol.type))
  const enc = encodeURIComponent
  const insecure = b.insecure === true
  const links: Array<{ label: string; protocol: string; uri: string; assumed: string[] }> = []
  const configs: Array<{ label: string; filename: string; text: string }> = []
  const unsupported: Array<{ label: string; protocol: string; reason: string }> = []
  const p = e.protocol as Record<string, any>
  const sniOf = (given: string | null) => (given ?? (ip ? null : host))
  const isWs = (x: Record<string, any>) => x.type === 'websocket' || x.type === 'ws'
  const tlsLink = (outer: Record<string, any>, label: string, sni: string | null, reality: Record<string, any> | null) => {
    const ws = isWs(outer) ? ([outer.targets].flat()[0] as Record<string, any>) : null
    const xhttp = outer.type === 'xhttp' || outer.type === 'splithttp' ? outer : null
    const inner = ws ? ws.protocol : xhttp ? (xhttp.protocol ?? {}) : outer
    const httpHost = xhttp?.host ?? sniOf(sni)
    const type = ws
      ? `type=ws&path=${enc(ws.matching_path ?? '/')}`
      : xhttp
        ? `type=xhttp&path=${enc(xhttp.path ?? '/')}${httpHost ? `&host=${enc(httpHost)}` : ''}&mode=${enc(xhttp.mode ?? 'auto')}`
        : 'type=tcp'
    const assumed = [...(sni === null && !reality && !ip ? ['sni'] : []), 'fp']
    const name2 = label ? `${name}${enc(` · ${label}`)}` : name
    const security = reality
      ? `security=reality&sni=${enc(sni ?? '')}&pbk=MOCK-PUBLIC-KEY&sid=${enc(String(reality.short_ids?.[0] ?? ''))}&fp=chrome`
      : `security=tls${sniOf(sni) ? `&sni=${enc(sniOf(sni)!)}` : ''}&fp=chrome${insecure ? '&allowInsecure=1' : ''}`
    const vision = (reality ?? {}).vision === true && !xhttp
    if (inner.type === 'vless') links.push({ label, protocol: 'vless', uri: `vless://${enc(inner.user_id ?? '')}@${at}?encryption=none&${security}${vision ? '&flow=xtls-rprx-vision' : ''}&${type}#${name2}`, assumed })
    else if (inner.type === 'trojan') links.push({ label, protocol: 'trojan', uri: `trojan://${enc(inner.password ?? '')}@${at}?${security}&${type}#${name2}`, assumed })
    else if (inner.type === 'anytls' && !reality)
      for (const u of inner.users ?? [{ password: inner.password }])
        links.push({ label, protocol: 'anytls', uri: `anytls://${enc(u.password ?? '')}@${at}${sniOf(sni) ? `?sni=${enc(sniOf(sni)!)}` : ''}${insecure ? '&insecure=1' : ''}#${name2}`, assumed: sni === null && !ip ? ['sni'] : [] })
    else unsupported.push({ label, protocol: String(inner.type ?? ''), reason: 'no_link_format' })
  }
  const quicSni = ip ? '' : `sni=${enc(host)}`
  if (p.type === 'tls') {
    const targets = [
      ...Object.entries(p.tls_targets ?? {}).map(([sni, t]) => [sni, t, null] as const),
      ...(p.default_tls_target ? [[null, p.default_tls_target, null] as const] : []),
      ...Object.entries(p.reality_targets ?? {}).map(([sni, t]) => [sni, t, t] as const),
    ]
    for (const [sni, t, reality] of targets) tlsLink((t as any).protocol ?? {}, targets.length > 1 ? (sni ?? 'default') : '', sni, reality as any)
  } else if (isWs(p)) {
    const target = [p.targets].flat()[0] as Record<string, any>
    if (target.protocol.type === 'vless') links.push({ label: '', protocol: 'vless', uri: `vless://${enc(target.protocol.user_id ?? '')}@${at}?encryption=none&security=none&type=ws&path=${enc(target.matching_path ?? '/')}#${name}`, assumed: [] })
    else unsupported.push({ label: '', protocol: String(target.protocol.type), reason: 'no_link_format' })
  } else if (p.type === 'hysteria2') links.push({ label: '', protocol: 'hysteria2', uri: `hysteria2://${enc(p.password ?? '')}@${at}?${quicSni}${insecure ? '&insecure=1' : ''}#${name}`, assumed: ip ? [] : ['sni'] })
  else if (p.type === 'tuic') links.push({ label: '', protocol: 'tuic', uri: `tuic://${enc(p.uuid ?? '')}:${enc(p.password ?? '')}@${at}?${quicSni}${insecure ? '&allow_insecure=1' : ''}&alpn=h3&udp_relay_mode=native#${name}`, assumed: ip ? [] : ['sni'] })
  else if (p.type === 'shadowsocks') links.push({ label: '', protocol: 'ss', uri: `ss://${enc(p.cipher ?? '')}:${enc(p.password ?? '')}@${at}#${name}`, assumed: [] })
  else if (p.type === 'socks' || p.type === 'http') links.push({ label: '', protocol: p.type, uri: `${p.type}://${p.username ? `${enc(p.username)}:${enc(p.password ?? '')}@` : ''}${at}#${name}`, assumed: [] })
  else if (p.type === 'wireguard') {
    const peers = peersOf(e).filter((x) => !b.client || x.public_key === b.client)
    if (b.client && !peers.length) return json(404, { message: 'Not found' })
    if (!peers.length) unsupported.push({ label: '', protocol: 'wireguard', reason: 'no_credential' })
    for (const peer of peers) {
      const client = known[String(peer.public_key)]
      const address = String(peer.allowed_ips?.[0] ?? '')
      if (!client?.private_key) unsupported.push({ label: client?.name ?? address, protocol: 'wireguard', reason: 'client_key_unknown' })
      else {
        const amnezia = Object.entries(p.amnezia ?? {}).map(([k, v]) => `${k.replace(/(^|_)./g, (c) => c.slice(-1).toUpperCase())} = ${v === true ? 'on' : v}\n`)
        const text = `[Interface]\nPrivateKey = ${client.private_key}\nAddress = ${address}\nDNS = 1.1.1.1, 1.0.0.1\nMTU = ${p.mtu ?? 1408}\n${amnezia.join('')}\n[Peer]\nPublicKey = MOCK-PUBLIC-KEY\n${peer.pre_shared_key ? `PresharedKey = ${peer.pre_shared_key}\n` : ''}Endpoint = ${at}\nAllowedIPs = 0.0.0.0/0, ::/0\nPersistentKeepalive = 25\n`
        configs.push({ label: client.name, filename: `${client.name.replace(/[^\w=+.-]+/g, '-').slice(0, 15)}.conf`, text })
      }
    }
  } else unsupported.push({ label: '', protocol: String(p.type ?? ''), reason: 'no_link_format' })
  return json(200, { links, configs, unsupported }, { 'Cache-Control': 'no-store' })
}

const peersOf = (entry: unknown): Array<Record<string, any>> => {
  const p = isObject(entry) && isObject(entry.protocol) ? entry.protocol : {}
  return p.type === 'wireguard' && Array.isArray(p.peers) ? p.peers : []
}
const isWireguard = (entry: unknown) => isObject(entry) && 'address' in entry && isObject(entry.protocol) && entry.protocol.type === 'wireguard'

// In the order shoes reads them. A listener users have copies of runs after the others.
provideMockConfig(() => {
  const rows = liveManaged().filter((r) => r.enabled)
  return [...customItems(MAIN_YAML).map((i) => i.entry!), ...rows.filter((r) => !r.user_ports).map((r) => r.entry), ...rows.filter((r) => r.user_ports).map((r) => r.entry), ...customItems(state.customYaml).flatMap((i) => (i.entry ? [i.entry] : []))]
})
provideMockPeers(() => entriesView().rows.flatMap((r) => (isWireguard(r.entry) && r.enabled !== false ? peersOf(r.entry).map((p) => ({ inbound: r.name ?? '', publicKey: String(p.public_key) })) : [])))

/** `/wireguard-clients` (spec 32, sidecar/src/http/clients.rs): the list, one more client for an entry, and a rename. */
function clientsRoute(method: string, init: RequestInit): Response {
  const list = entriesView()
    .rows.filter((r) => r.source !== 'main' && isWireguard(r.entry))
    .map(({ id, source, index, name, enabled, entry }) => ({
      ...(id === undefined ? {} : { id }),
      source,
      index,
      ...(name === undefined ? {} : { name }),
      ...(enabled === undefined ? {} : { enabled }),
      clients: peersOf(entry).map((p) => {
        const known = state.clients[String(p.public_key)]
        return { public_key: String(p.public_key), ...(known ? { name: known.name } : {}), addresses: p.allowed_ips ?? [], has_config: !!known?.private_key }
      }),
    }))
  if (method === 'GET') return json(200, { live: state.liveId, listeners: list })
  const b = body<Record<string, any>>(init)
  const name = String(b.name ?? '').trim()
  if (!name) return unprocessable('Give the client a name')
  /** The refusal if one of these peers has the name, or undefined. */
  const taken = (keys: string[]) => {
    const other = keys.map((k) => state.clients[k]?.name).find((n) => n?.toLowerCase() === name.toLowerCase())
    return other === undefined ? undefined : unprocessable(`The listener has a client called ${other}`)
  }
  if (method === 'PUT') {
    const theirs = list.map((l) => l.clients.map((c) => c.public_key)).filter((keys) => keys.includes(b.public_key))
    if (!theirs.length) return json(404, { message: 'Not found' })
    const refused = taken(theirs.flat().filter((k) => k !== b.public_key))
    if (refused) return refused
    state.clients[b.public_key] = { private_key: state.clients[b.public_key]?.private_key ?? null, name }
    return json(204)
  }
  if (method !== 'POST') return json(404, { message: 'Not found' })
  if (!isWireguard(b.entry)) return unprocessable('Only a WireGuard listener has clients')
  const own = typeof b.public_key === 'string'
  if (own && !/^[A-Za-z0-9+/]{43}=$/.test(b.public_key)) return unprocessable('The public key must be 32 bytes as base64 (44 characters)')
  const peers = peersOf(b.entry)
  const refused = taken(peers.map((p) => String(p.public_key)))
  if (refused) return refused
  const address = nextPeerAddress(b.entry.protocol.addresses, [...peers, ...state.users.flatMap((u) => Object.values(u.access).map((a) => a.peer))])
  if (!address) return unprocessable("The listener's IPv4 network has no free address")
  const key = own ? b.public_key : b64(randomBytes(32))
  state.clients[key] = { name, private_key: own ? null : b64(randomBytes(32)) }
  const peer = { public_key: key, ...(own ? {} : { pre_shared_key: b64(randomBytes(32)) }), allowed_ips: [address] }
  return json(200, { entry: { ...b.entry, protocol: { ...b.entry.protocol, peers: [...peers, peer] } }, public_key: key })
}

function importClients(init: RequestInit): Response {
  for (const c of body<{ clients: Array<{ public_key: string; name: string; private_key?: string }> }>(init).clients) {
    const known = state.clients[c.public_key]
    state.clients[c.public_key] = { name: known?.name ?? c.name, private_key: known?.private_key ?? c.private_key ?? null }
  }
  return json(204)
}

// ---- Users (spec 31) -------------------------------------------------------

const sharedRows = () => liveManaged().filter((r) => r.users && sharedBy(r.entry))
/** Its users have copies of it or paths, not keys. */
const seated = (r: ManagedEntry) => !!r.users && sharedBy(r.entry) === 'copies'
const seatsOf = (r: ManagedEntry) => (r.user_ports ? r.user_ports.last - r.user_ports.first + 1 : 10_000)
const placed = (u: MockUser, r: ManagedEntry) => (seated(r) ? (u.slots[r.users!] ?? Infinity) < seatsOf(r) : !!u.access[r.users!])
/** The user may use the shared listener, and there is room for them. */
const has = (u: MockUser, r: ManagedEntry) => !!r.users && (u.allowed?.includes(r.users) ?? true) && placed(u, r)

/** The user's copy of a shared listener, or the listener with their path (sidecar/src/user_listeners.rs), with passwords of a sort. */
function copyFor(u: MockUser, r: ManagedEntry): Record<string, any> {
  const own = (v: unknown, key = ''): unknown =>
    !r.user_ports && key === 'matching_path' ? `${String(v).replace(/\/+$/, '')}/${u.secret}-${r.users}` : ['password', 'user_id', 'uuid'].includes(key) ? `${u.secret}-${r.users}` : Array.isArray(v) ? v.map((x) => own(x)) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, own(x, k)])) : v
  const host = String(r.entry.address).replace(/:\d+$/, '')
  return { ...r.entry, ...(r.user_ports ? { address: `${host}:${r.user_ports.first + u.slots[r.users!]}` } : {}), protocol: own(r.entry.protocol) }
}
const newUser = (details: Pick<MockUser, 'name' | 'note' | 'disabled' | 'expires_at' | 'quota' | 'allowed'>): MockUser => ({ ...details, id: hex(randomBytes(8)), created_at: Math.floor(Date.now() / 1000), access: {}, slots: {}, secret: hex(randomBytes(8)) })
const usersChanged = () => (state.usersApplied = Date.now() + 1500)

/** A key and an address, or a port, for every user on every shared listener that has none for them. */
function grantMissing() {
  for (const row of sharedRows())
    for (const u of state.users) {
      const template = row.users!
      if (seated(row)) {
        if (placed(u, row)) continue
        let slot = 0
        while (state.users.some((x) => x !== u && x.slots[template] === slot)) slot++
        if (slot < seatsOf(row)) u.slots[template] = slot
        continue
      }
      if (u.access[template]) continue
      const taken = [...peersOf(row.entry), ...state.users.flatMap((x) => (x.access[template] ? [x.access[template].peer] : []))]
      const address = nextPeerAddress((row.entry.protocol as Record<string, any>).addresses, taken)
      if (!address) continue
      u.access[template] = { private_key: b64(randomBytes(32)), peer: { public_key: b64(randomBytes(32)), pre_shared_key: b64(randomBytes(32)), allowed_ips: [address] } }
    }
}

/** What a new quota has used: made up. */
const MOCK_USED = 3e9
const isOver = (u: Pick<MockUser, 'quota'>) => !!u.quota && u.quota.used >= u.quota.bytes
/** The next midnight UTC at which a quota starts again. */
function resetsAt(reset: Quota['reset'] | undefined): number | null {
  if (!reset) return null
  const d = new Date()
  const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()]
  const next = reset === 'monthly' ? Date.UTC(y, m + 1, 1) : Date.UTC(y, m, day + (reset === 'daily' ? 1 : 7 - ((d.getUTCDay() + 6) % 7)))
  return next / 1000
}

/** `POST /users/bulk`. */
function bulkRoute(init: RequestInit): Response {
  const { users: ids, change } = body<{ users: string[]; change: BulkChange }>(init)
  const chosen = state.users.filter((u) => ids.includes(u.id))
  if (chosen.length < new Set(ids).size) return json(404, { message: 'Not found' })
  if (change.action === 'delete') {
    state.users = state.users.filter((u) => !chosen.includes(u))
    usersChanged()
    return json(200, { changed: chosen.length })
  }
  const now = Math.floor(Date.now() / 1000)
  let changed = 0
  for (const u of chosen) {
    const was = u.disabled
    if (change.action === 'add_days') {
      if (u.expires_at === null) continue
      u.expires_at = Math.max(u.expires_at, now) + change.days * 86400
      if (was === 'expired') u.disabled = isOver(u) ? 'quota' : null
    } else {
      if (!u.quota) continue
      if (change.action === 'add_quota') u.quota.bytes += change.bytes
      else u.quota.used = 0
      if (was === 'quota' && !isOver(u)) u.disabled = null
    }
    changed++
    if (was !== u.disabled) usersChanged()
  }
  return json(200, { changed })
}

const userRow = (u: MockUser) => ({
  id: u.id,
  name: u.name,
  note: u.note,
  enabled: !u.disabled,
  ...(u.disabled ? { disabled: u.disabled } : {}),
  expires_at: u.expires_at,
  quota: u.quota && { ...u.quota, resets_at: resetsAt(u.quota.reset) },
  created_at: u.created_at,
  access: u.allowed && sharedRows().flatMap((r) => (u.allowed!.includes(r.users!) ? [r.id] : [])),
  listeners: sharedRows().flatMap((r): User['listeners'] => {
    if (!has(u, r)) return []
    const named = { id: r.id, ...(definedNames(r.entry)[0] ? { name: definedNames(r.entry)[0] } : {}) }
    if (seated(r)) return [{ ...named, addresses: [], ...(r.user_ports ? { port: r.user_ports.first + u.slots[r.users!] } : { position: u.slots[r.users!] }), has_config: true }]
    const a = u.access[r.users!]
    return [{ ...named, public_key: a.peer.public_key, addresses: a.peer.allowed_ips, has_config: !!a.private_key }]
  }),
})

provideMockDoors(
  () =>
    new Map(
      sharedRows().flatMap((r) => {
        const name = definedNames(r.entry)[0] ?? `listener-${r.id}`
        const theirs = r.enabled ? state.users.filter((u) => !u.disabled && has(u, r)) : []
        // A WireGuard listener runs without users too, for its own clients.
        if (!seated(r) && !theirs.length) return []
        const doors = theirs.map((u) => {
          if (!seated(r)) return { inbound: name, address: u.access[r.users!].peer.allowed_ips[0].split('/')[0] }
          if (r.user_ports) return { inbound: `${name}.${u.id}.${u.secret.slice(0, 8)}` }
          return { inbound: `${name}.${r.users}.${r.users!.slice(0, 8)}`, position: u.slots[r.users!] }
        })
        return [[name, doors] as const]
      }),
    ),
)

/** `/users` (sidecar/src/http/users.rs). A change is answered at once and runs a moment later. */
function usersRoute(id: string | undefined, rotate: boolean, method: string, init: RequestInit): Response {
  const now = Math.floor(Date.now() / 1000)
  for (const u of state.users) if (!u.disabled && u.expires_at !== null && u.expires_at <= now) u.disabled = 'expired'
  for (const u of state.users) if (!u.disabled && isOver(u)) u.disabled = 'quota'
  const user = state.users.find((u) => u.id === id)
  if (id !== undefined && !user) return json(404, { message: 'Not found' })
  if (method === 'GET' && !id) {
    grantMissing()
    return json(200, {
      apply: { state: Date.now() < state.usersApplied ? 'pending' : 'done', message: null },
      listeners: sharedRows().map((r) => ({ id: r.id, ...(definedNames(r.entry)[0] ? { name: definedNames(r.entry)[0] } : {}), enabled: r.enabled, ...(r.user_ports ? { ports: r.user_ports } : {}), paths: seated(r) && !r.user_ports, left_out: state.users.filter((u) => (u.allowed?.includes(r.users!) ?? true) && !placed(u, r)).length })),
      users: state.users.map(userRow),
    })
  }
  if (user && method === 'DELETE') {
    state.users = state.users.filter((u) => u !== user)
    usersChanged()
    return json(204)
  }
  if (user && rotate && method === 'POST') {
    user.access = {}
    user.secret = hex(randomBytes(8))
    grantMissing()
    usersChanged()
    return json(200, userRow(user))
  }
  if (rotate || (user ? method !== 'PUT' : method !== 'POST')) return json(404, { message: 'Not found' })
  const b = body<Record<string, any>>(init)
  const name = String(b.name ?? '').trim()
  const enabled = b.enabled ?? true
  const expires_at: number | null = b.expires_at ?? null
  if (!name) return unprocessable('Give it a name')
  if (enabled && expires_at !== null && expires_at <= now) return unprocessable('The expiry has passed: give a later one')
  if (state.users.some((u) => u !== user && u.name === name)) return unprocessable('There is a user with this name')
  const asked: number[] | null = b.access ?? null
  const unknown = asked?.find((a) => !sharedRows().some((r) => r.id === a))
  if (unknown !== undefined) return unprocessable(`Listener ${unknown} isn't shared with users`)
  const limit: QuotaLimit | null = b.quota ?? null
  if (limit && !(limit.bytes > 0)) return unprocessable('The quota must be from 1 byte to 8 PiB')
  const quota = limit && { bytes: limit.bytes, reset: limit.reset ?? null, used: user?.quota?.used ?? MOCK_USED }
  const details = { name, quota, allowed: asked && sharedRows().flatMap((r) => (asked.includes(r.id) ? [r.users!] : [])), note: String(b.note ?? '').trim(), expires_at, disabled: enabled ? (user && isOver({ quota }) ? ('quota' as const) : null) : user?.disabled === 'expired' ? user.disabled : ('admin' as const) }
  const changed = user ?? newUser(details)
  if (!user || user.disabled !== details.disabled || String(user.allowed) !== String(details.allowed)) usersChanged()
  if (user) Object.assign(user, details)
  else state.users.push(changed)
  grantMissing()
  return json(user ? 200 : 201, userRow(changed))
}

/** Made up, and the same whenever it is asked for: more in the evening, and some days nothing. */
function movedInHour(user: MockUser, hour: number): number {
  const noise = (n: number) => {
    let h = 2166136261
    for (const c of `${user.name}:${n}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    return ((h ^ (h >>> 13)) >>> 0) / 2 ** 32
  }
  const day = Math.floor(hour / 24)
  return noise(day) < 0.2 ? 0 : noise(hour) * (1 + 4 * (hour % 24 >= 17 ? 1 : 0)) * 40e6 * (0.3 + noise(-day))
}

/** `GET /usage` (sidecar/src/http/users.rs). */
function usageRoute(q: URLSearchParams): Response {
  const [from, step, points] = ['from', 'step', 'points'].map((k) => Number(q.get(k)))
  if (!step || step % 60 || !points || points > 400) return unprocessable('Bad step or points')
  const only = q.get('user')
  if (only && !state.users.some((u) => u.id === only)) return json(404, { message: 'Not found' })
  const now = Date.now() / 1000
  const part = (t: Traffic, share: number): Traffic => ({ upload: Math.round(t.upload * share), download: Math.round(t.download * share) })
  const users = state.users.flatMap((u): UserUsage[] => {
    const through = sharedRows().filter((r) => has(u, r))
    if ((only && u.id !== only) || !through.length) return []
    const series = Array.from({ length: points }, (_, i): Traffic => {
      let download = 0
      for (let at = from + i * step; at < Math.min(now, from + (i + 1) * step); at += 3600) download += movedInHour(u, Math.floor(at / 3600)) * Math.min(1, step / 3600)
      return { upload: Math.round(download / 12), download: Math.round(download) }
    })
    const total = series.reduce((a, b) => ({ upload: a.upload + b.upload, download: a.download + b.download }))
    if (!total.download) return []
    const listeners = through.map((r) => ({ id: r.id, ...(definedNames(r.entry)[0] ? { name: definedNames(r.entry)[0] } : {}), traffic: part(total, 1 / through.length) }))
    return [{ id: u.id, name: u.name, total, points: series, listeners }]
  })
  return json(200, { counted: true, from, step, users })
}

/** `POST /entries/{id}/users`: shares the listener with users, or stops, and makes users of its clients. */
function setSharing(init: RequestInit, id: number): Response {
  const becoming: MockUser[] = []
  const res = mutateEntries(init, ({ b, rows, custom }) => {
    const at = rows.findIndex((r) => r.id === id)
    if (at < 0) return json(404, { message: 'Not found' })
    const row = rows[at]
    const by = sharedBy(row.entry)
    if (!by) return unprocessable("This listener can't be shared with users")
    const what = label(row.entry, `entry ${id}`)
    const peers = peersOf(row.entry)
    if (!b.shared) {
      if (by === 'clients' && !peers.length) return unprocessable('The listener has no clients of its own, and shoes runs no WireGuard listener without one: disable or delete it instead')
      const { users: _, user_ports: __, ...rest } = row
      rows[at] = rest
      return { rows, custom, message: `Stop sharing ${what} with users` }
    }
    const grace = () => {
      if (!b.reload_grace || customItems(custom).some((i) => i.entry && 'global_settings' in i.entry)) return
      const global = rows.findIndex((r) => r.enabled && 'global_settings' in r.entry)
      if (global < 0) rows.push({ id: nextRowId(rows), enabled: true, note: '', entry: { global_settings: { reload_grace_secs: 86400 } } })
      else rows[global] = { ...rows[global], entry: { global_settings: { reload_grace_secs: 86400, ...(rows[global].entry.global_settings as object) } } }
    }
    if (by === 'copies') {
      const user_ports = b.ports ?? row.user_ports
      if (user_ports && row.users && !row.user_ports) return unprocessable("The listener's users have a path each: stop sharing it to give them a port each")
      if (!user_ports && !takesPaths(row.entry)) return unprocessable('Give the ports for users')
      const other = user_ports && rows.find((r) => r !== row && r.user_ports && r.user_ports.first <= user_ports.last && user_ports.first <= r.user_ports.last)
      if (other) return unprocessable(`Some of these ports are for users of ${label(other.entry, `entry ${other.id}`)}`)
      rows[at] = { ...row, users: row.users ?? hex(randomBytes(8)), ...(user_ports ? { user_ports } : {}) }
      grace()
      return { rows, custom, message: row.users ? `Change the ports for users of ${what}` : `Share ${what} with users` }
    }
    const keys: string[] = b.clients ?? []
    if (keys.some((k) => !peers.some((p) => p.public_key === k))) return json(404, { message: 'Not found' })
    const template = row.users ?? hex(randomBytes(8))
    for (const peer of peers.filter((p) => keys.includes(p.public_key))) {
      const client = state.clients[peer.public_key]
      const base = client?.name ?? String(peer.allowed_ips?.[0] ?? peer.public_key)
      const taken = (n: string) => [...state.users, ...becoming].some((u) => u.name === n)
      let name = base
      for (let n = 2; taken(name); n++) name = `${base} ${n}`
      becoming.push({ ...newUser({ name, note: '', disabled: null, expires_at: null, quota: null, allowed: null }), access: { [template]: { private_key: client?.private_key ?? null, peer } } })
    }
    const entry = { ...row.entry, protocol: { ...(row.entry.protocol as object), peers: peers.filter((p) => !keys.includes(p.public_key)) } }
    rows[at] = { ...row, entry, users: template }
    grace()
    return { rows, custom, message: row.users ? `Make ${keys.length} clients of ${what} users` : `Share ${what} with users` }
  })
  if (res.ok) {
    state.users.push(...becoming)
    grantMissing()
  }
  return res
}

interface EntryCtx {
  b: Record<string, any>
  rows: ManagedEntry[]
  custom: string
  expected: number | null
}

type EntryMutation = (ctx: EntryCtx) => { rows: ManagedEntry[]; custom: string; message: string } | Response

/** Reads the live state a mutation is based on (412 before any lookup), runs it and applies the result. */
function mutateEntries(init: RequestInit, run: EntryMutation): Response {
  const m = ifMatch(init)
  if (!m.ok) return m.res
  if (m.id !== state.liveId) return stale()
  const next = run({ b: body(init), rows: [...liveManaged()], custom: state.customYaml, expected: m.id })
  if (next instanceof Response) return next
  return apply(next.custom, next.message, null, m.id, false, next.rows)
}

function addEntry({ b, rows, custom }: EntryCtx) {
  const refused = requireFormKind(b.entry)
  if (refused) return refused
  const position = b.position ?? rows.length
  if (!Number.isInteger(position) || position < 0 || position > rows.length) {
    return unprocessable(`Position ${position} is out of range (0 to ${rows.length})`)
  }
  const message = messageOr(b.message, `Add ${label(b.entry, nounOf(b.entry)[0])}`)
  rows.splice(position, 0, { id: nextRowId(rows), enabled: true, note: b.note ?? '', entry: b.entry })
  return { rows, custom, message }
}

function replaceEntry({ b, rows, custom }: EntryCtx, id: number) {
  const refused = requireFormKind(b.entry)
  if (refused) return refused
  const row = rows.find((r) => r.id === id)
  if (!row) return json(404, { message: 'Not found' })
  // A singleton has no name to edit: "Change global settings".
  const verb = b.enabled === false && row.enabled ? 'Disable' : b.enabled === true && !row.enabled ? 'Enable' : nounOf(b.entry)[1] === null ? 'Change' : 'Edit'
  const message = messageOr(b.message, `${verb} ${label(b.entry, `entry ${id}`)}`)
  rows[rows.indexOf(row)] = {
    ...row,
    entry: b.entry,
    note: typeof b.note === 'string' ? b.note : row.note,
    enabled: typeof b.enabled === 'boolean' ? b.enabled : row.enabled,
  }
  return { rows, custom, message }
}

function removeEntry({ b, rows, custom }: EntryCtx, id: number) {
  const at = rows.findIndex((r) => r.id === id)
  if (at < 0) return json(404, { message: 'Not found' })
  const [row] = rows.splice(at, 1)
  return { rows, custom, message: messageOr(b.message, `Delete ${label(row.entry, `entry ${id}`)}`) }
}

function moveEntry({ b, rows, custom }: EntryCtx, id: number) {
  const at = rows.findIndex((r) => r.id === id)
  if (at < 0) return json(404, { message: 'Not found' })
  const position = b.position
  if (!Number.isInteger(position) || position < 0 || position >= rows.length) {
    return unprocessable(`Position ${position} is out of range (0 to ${rows.length - 1})`)
  }
  const [row] = rows.splice(at, 1)
  rows.splice(position, 0, row)
  return { rows, custom, message: messageOr(b.message, `Move ${label(row.entry, `entry ${id}`)}`) }
}

function adoptEntry({ b, rows, custom }: EntryCtx) {
  const index = b.index
  const invalidYaml = yamlProblems(custom)
  if (invalidYaml.length) return json(422, { message: 'Invalid configuration', problems: invalidYaml })
  const item = Number.isInteger(index) ? customItems(custom)[index] : undefined
  if (!item) return refuse(`There is no custom entry ${index}`)
  if (!item.entry) {
    return refuse(`Custom entry ${index} can't be adopted: it is not a mapping JSON can hold`, item.line, index)
  }
  // entries.rs `rename_global_limits`: an adopted `global_limits` is written `global_settings`, in its place.
  const entry = withCurrentKeys(item.entry)
  const renamed = entry !== item.entry
  const refused = requireFormKind(entry)
  if (refused) return refused
  rows.push({ id: nextRowId(rows), enabled: true, note: '', entry })
  const adopted = label(entry, `entry ${index}`)
  return {
    rows,
    custom: custom.slice(0, item.from) + custom.slice(item.to),
    message: messageOr(b.message, renamed ? `Adopt ${adopted}, renaming global_limits to global_settings` : `Adopt ${adopted}`),
  }
}

function entryToYaml({ b, rows, custom }: EntryCtx, id: number) {
  const at = rows.findIndex((r) => r.id === id)
  if (at < 0) return json(404, { message: 'Not found' })
  if (rows[at].users) return unprocessable('The listener is shared with users; stop sharing it before moving it to YAML')
  if (!rows[at].enabled) return unprocessable(`Entry ${id} is disabled; enable it before moving it to YAML`)
  const [row] = rows.splice(at, 1)
  const head = custom === '' || custom.endsWith('\n') ? custom : `${custom}\n`
  return {
    rows,
    custom: head + stringify([row.entry]),
    message: messageOr(b.message, `Move ${label(row.entry, `entry ${id}`)} to YAML`),
  }
}

function checkEntry(init: RequestInit): Response {
  const b = body<{ entry?: unknown; id?: number; enabled?: boolean }>(init)
  const refused = requireFormKind(b.entry)
  if (refused) return refused
  const rows = [...liveManaged()]
  if (b.id !== undefined) {
    const at = rows.findIndex((r) => r.id === b.id)
    if (at < 0) return json(404, { message: 'Not found' })
    // Checked as it would run, even while the row is disabled, unless it's checked turned off.
    rows[at] = { ...rows[at], entry: b.entry as Record<string, unknown>, enabled: b.enabled ?? true }
  } else {
    rows.push({ id: nextRowId(rows), enabled: true, note: '', entry: b.entry as Record<string, unknown> })
  }
  const problems = [...nameClashes(rows, state.customYaml), ...managedShoesProblems(rows, state.customYaml)]
  const result: CheckResult = {
    ok: problems.length === 0,
    problems,
    impact: problems.length ? null : impact(rows, state.customYaml),
    certificates: problems.length ? [] : mockOutOfDate(entriesView().rows, entriesView(rows).rows),
  }
  return json(200, result)
}

/** The rendered config's entries: the enabled managed rows, then the custom text and main.yaml. */
function renderedEntries(managed: ManagedEntry[], custom: string): Record<string, unknown>[] {
  return [...managed.filter((r) => r.enabled).map((r) => r.entry), ...[...customItems(custom), ...customItems(MAIN_YAML)].flatMap((i) => (i.entry ? [i.entry] : []))]
}

/**
 * The keys whose change restarts shoes, as JSON (null when unset): `cache_file_path`, and
 * `global_settings`' (or `global_limits`') `rule_cache_dir`.
 */
function restartKeys(managed: ManagedEntry[], custom: string): string {
  const entries = renderedEntries(managed, custom)
  const cache = entries.find((e) => 'cache_file_path' in e)
  const settings = entries.find((e) => 'global_settings' in e || 'global_limits' in e)
  const s = settings ? (settings.global_settings ?? settings.global_limits) : undefined
  const dir = s && typeof s === 'object' ? (s as Record<string, unknown>).rule_cache_dir : undefined
  return JSON.stringify([cache?.cache_file_path ?? null, dir ?? null])
}

/**
 * What applying the candidate would do to the running shoes. The mock knows two restarts
 * (impact.rs): adding, changing or removing `cache_file_path`, which shoes refuses to reload
 * (src/control/runtime.rs:196-201 at v0.3.7), or `rule_cache_dir`. Everything else is a reload.
 */
function impact(managed: ManagedEntry[], custom: string): CheckResult['impact'] {
  const restart = restartKeys(managed, custom) !== restartKeys(liveManaged(), state.customYaml)
  // The mock's rule cache holds what the live rows already download (spec 28 B11).
  const cached = remoteUrls(liveManaged())
  const downloads = [...remoteUrls(managed)].some((url) => !cached.has(url))
  return { kind: restart ? 'restart' : 'reload', dropped: [], downloads }
}

/** The URL of every remote rule-set source (`{url, download}`) in the enabled rows. */
function remoteUrls(managed: ManagedEntry[]): Set<string> {
  const out = new Set<string>()
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      if (typeof o.url === 'string' && o.download && typeof o.download === 'object') out.add(o.url)
      else Object.values(o).forEach(walk)
    }
  }
  for (const row of managed) if (row.enabled) walk(row.entry)
  return out
}

// ---- Generators ------------------------------------------------------------

const SS2022_CIPHERS = [
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
  '2022-blake3-chacha20-ietf-poly1305',
]

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n)
  if (globalThis.crypto?.getRandomValues) {
    // getRandomValues caps one call at 64 KiB.
    globalThis.crypto.getRandomValues(out)
  } else {
    for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256)
  }
  return out
}

const b64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
const b64url = (bytes: Uint8Array) => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

function uuid(): string {
  const h = hex(randomBytes(16)).split('')
  h[12] = '4'
  h[16] = '89ab'[Math.floor(Math.random() * 4)]
  const s = h.join('')
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

/** The largest lifetime in `600s`, `600` or `300-600s`; null if malformed (generate.rs `lifetime_max`). */
function lifetimeMax(raw: string): number | null {
  const s = raw.endsWith('s') ? raw.slice(0, -1) : raw
  const num = (n: string) => (/^\d{1,5}$/.test(n) && Number(n) <= 65535 ? Number(n) : null)
  const dash = s.indexOf('-')
  if (dash < 0) return num(s)
  const a = num(s.slice(0, dash))
  const b = num(s.slice(dash + 1))
  return a === null || b === null || a > b ? null : b
}

/** shoes' rules for `generate-vless-encryption` at v0.3.7, as generate.rs mirrors them. */
function vlessEncryptionError(auth: unknown, mode: string, rtt: string, lifetime: string): string | null {
  const list = Array.isArray(auth) ? auth : []
  if (list.length > 8) return 'at most 8 auth methods'
  if (list.some((a) => a !== 'x25519' && a !== 'mlkem768')) return 'auth must be x25519 or mlkem768'
  if (!['native', 'xorpub', 'random'].includes(mode)) return 'mode must be native, xorpub or random'
  if (!['0rtt', '1rtt'].includes(rtt)) return 'rtt must be 0rtt or 1rtt'
  const max = lifetimeMax(lifetime)
  if (max === null) return 'lifetime must be seconds (600s) or a range (300-600s), at most 65535'
  if ((rtt === '0rtt') !== (max !== 0)) return 'use 1rtt with a lifetime of 0s, or 0rtt with a positive lifetime'
  return null
}

const between = (lo: number, hi: number) => lo + Math.floor(Math.random() * (hi - lo + 1))

/** An `amnezia` block in the hub's ranges (sidecar/src/amnezia.rs). */
function amneziaParams(v3: boolean): Record<string, unknown> {
  const jmin = between(40, 80)
  const s = between(12, 20)
  const header = (q: number) => {
    const lo = q * 2 ** 30 + between(5, 2 ** 30 - 50_000_000)
    return `${lo}-${lo + 49_999_999}`
  }
  return {
    jc: between(3, 8),
    jmin,
    jmax: jmin + between(50, 250),
    ...(v3 ? { s1: s, s2: s, s3: s, s4: s } : { s1: between(15, 70), s2: between(130, 150), s3: between(8, 55), s4: between(4, 20) }),
    h1: header(0),
    h2: header(1),
    h3: header(2),
    h4: header(3),
    i1: '<b 0xc3><b 0x00000001><b 0x08><r 8><b 0x00><b 0x00><b 0x449e><r 4><r 1000><r 178>',
    ...(v3 ? { header_protection_key: b64(randomBytes(32)), random_trailers: true } : {}),
  }
}

/** Well-formed fake values: nothing here is a real keypair (the public half is not derived from the private). */
function generateRoute(kind: string, init: RequestInit): Response {
  const noStore = { 'Cache-Control': 'no-store' }
  const reply = (status: number, b: unknown) => json(status, b, noStore)
  const o = body<Record<string, any>>(init)
  switch (kind) {
    case 'reality-keypair':
      return reply(200, { private_key: b64url(randomBytes(32)), public_key: b64url(randomBytes(32)) })
    case 'reality-public-key': {
      // 32 bytes as 43 base64url characters (the last one carries four zero bits).
      if (typeof o.private_key !== 'string' || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(o.private_key)) {
        return reply(422, { message: 'private_key must be 32 bytes as base64url without padding (43 characters)' })
      }
      return reply(200, { public_key: b64url(randomBytes(32)) })
    }
    case 'reality-mldsa65-keypair':
      return reply(200, { private_key: b64url(randomBytes(32)), public_key: b64url(randomBytes(1952)) })
    case 'wireguard-keypair':
      return reply(200, { private_key: b64(randomBytes(32)), public_key: b64(randomBytes(32)) })
    case 'wireguard-public-key': {
      // 32 bytes as 44 standard base64 characters.
      if (typeof o.private_key !== 'string' || !/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(o.private_key.trim())) {
        return reply(422, { message: 'private_key must be 32 bytes as base64 (44 characters)' })
      }
      return reply(200, { public_key: b64(randomBytes(32)) })
    }
    case 'ss2022-password': {
      const cipher = typeof o.cipher === 'string' ? o.cipher : ''
      if (!SS2022_CIPHERS.includes(cipher)) return reply(422, { message: `cipher must be one of ${SS2022_CIPHERS.join(', ')}` })
      return reply(200, { password: b64(randomBytes(cipher.includes('aes-128') ? 16 : 32)) })
    }
    case 'uuid':
      return reply(200, { uuid: uuid() })
    case 'short-id':
      return reply(200, { short_id: hex(randomBytes(8)) })
    case 'amnezia-params': {
      const version = o.version ?? '2.0'
      if (version !== '2.0' && version !== '3.1') return reply(422, { message: 'version must be 2.0 or 3.1' })
      return reply(200, { amnezia: amneziaParams(version === '3.1') })
    }
    case 'vless-encryption': {
      const mode = o.mode ?? 'native'
      const rtt = o.rtt ?? '0rtt'
      const lifetime = o.lifetime ?? '600s'
      const bad = vlessEncryptionError(o.auth, String(mode), String(rtt), String(lifetime))
      if (bad) return reply(422, { message: bad })
      const prefix = 'mlkem768x25519plus'
      return reply(200, {
        decryption: `${prefix}.${mode}.${lifetime}.${b64url(randomBytes(32))}`,
        encryption: `${prefix}.${mode}.${rtt}.${b64url(randomBytes(32))}`,
      })
    }
    case 'acme-terms': {
      // Not a shoes generator: the hub reads the directory's `meta.termsOfService` (acme_terms.rs).
      const url = typeof o.directory_url === 'string' ? o.directory_url : ''
      if (!/^[a-z][a-z0-9+.-]*:\/\/[^/\s]+/i.test(url)) return reply(422, { message: `not a URL: ${url}` })
      if (!/^https:\/\//i.test(url)) return reply(422, { message: `the ACME directory URL must be https: ${url}` })
      if (/^https:\/\/unreachable\.example(?:[:/]|$)/i.test(url)) {
        return reply(502, { message: "couldn't connect to unreachable.example: failed to lookup address information" })
      }
      // The hub passes on only an absolute https terms URL; this directory names a `javascript:` one.
      if (/^https:\/\/bad-terms\.example(?:[:/]|$)/i.test(url)) {
        return reply(502, { message: "the ACME directory's termsOfService isn't an https URL" })
      }
      return reply(200, { terms_of_service: 'https://letsencrypt.org/documents/LE-SA-v1.5-February-24-2025.pdf' })
    }
    default:
      return reply(404, { message: 'Not found' })
  }
}

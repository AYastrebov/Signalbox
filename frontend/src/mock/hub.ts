import type {
  ApplyResult,
  ConfigView,
  Problem,
  Revision,
  RevisionSummary,
} from '../types/hub'

// An in-memory stand-in for the hub's own API (/auth, /status, /config), for
// `VITE_MOCK=true VITE_MOCK_HUB=true npm run dev` and tests. Statuses and
// bodies mirror sidecar/src/http/config.rs. Controller calls are not served
// here; they keep using the controller mock (mock/server.ts).
//
// Magic lines in the custom YAML trigger the hub's failure modes:
//   duplicate `name:` value   409 check_failed, on the repeated line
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
}

// The sign-in survives a dev reload, as the hub's cookie does. Storage may be
// missing or blocked; then it lasts as long as the page.
const SIGNED_IN_KEY = 'shoes-panel.mock-hub.signed-in'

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

function fresh(): HubState {
  return { signedIn: storedSignIn(), revisions: [], liveId: null, customYaml: INITIAL_YAML, drift: false, driftPending: false }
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

const live = (): Revision | null => state.revisions.find((r) => r.id === state.liveId) ?? null
const etag = () => `"${state.liveId ?? 0}"`

function problem(source: Problem['source'], line: number | null, message: string): Problem {
  return { source, line, entry: null, message }
}

/** Problems the real `shoes check` would report for the mock's three mistakes. */
function shoesProblems(yaml: string): Problem[] {
  const out: Problem[] = []
  const seen = new Set<string>()
  yaml.split('\n').forEach((text, i) => {
    const name = /^\s*(?:-\s+)?name:\s*(.+?)\s*$/.exec(text)?.[1]
    if (name) {
      if (seen.has(name)) out.push(problem('shoes', i + 1, `duplicate name '${name}'`))
      seen.add(name)
    }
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
    rendered_yaml: `${MAIN_YAML}${customYaml}`,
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
): Response {
  // The real pipeline's order: drift, then a stale If-Match, then validation.
  if (state.drift && !overDrift) return json(423, { message: 'panel.shoes.yaml was changed outside the panel' })
  if (expected !== state.liveId) return stale()
  const invalid = yamlProblems(customYaml)
  if (invalid.length) return json(422, { message: 'Invalid configuration', problems: invalid })

  const current = live()
  if (!overDrift && current && current.custom_yaml === customYaml) {
    const result: ApplyResult = { outcome: 'unchanged', revision: summary(current), problems: [], shoes_message: null }
    return json(200, result)
  }

  const bad = shoesProblems(customYaml)
  if (bad.length) {
    const rev = record(customYaml, 'check_failed', message, bad[0].message, restoredFrom)
    return json(409, { outcome: 'check_failed', revision: summary(rev), problems: bad, shoes_message: bad[0].message } satisfies ApplyResult)
  }
  if (hasMarker(customYaml, 'reject')) {
    const msg = 'Reload rejected; current servers retained: mock'
    const rev = record(customYaml, 'rejected', message, msg, restoredFrom)
    return json(409, { outcome: 'rejected', revision: summary(rev), problems: [], shoes_message: msg } satisfies ApplyResult)
  }
  if (hasMarker(customYaml, 'failed-restored')) {
    const msg = 'Reload activation failed: mock; restarted on the previous file: Servers ready'
    const rev = record(customYaml, 'failed_restored', message, msg, restoredFrom)
    return json(409, { outcome: 'failed_restored', revision: summary(rev), problems: [], shoes_message: msg } satisfies ApplyResult)
  }

  const silent = hasMarker(customYaml, 'silent')
  const rev = record(customYaml, silent ? 'unconfirmed' : 'applied', message, null, restoredFrom)
  state.liveId = rev.id
  state.customYaml = customYaml
  state.drift = false
  state.driftPending = !overDrift && hasMarker(customYaml, 'drift')
  const result: ApplyResult = { outcome: rev.outcome, revision: summary(rev), problems: [], shoes_message: null }
  return json(silent ? 202 : 200, result)
}

function view(): ConfigView {
  if (state.driftPending) {
    state.drift = true
    state.driftPending = false
  }
  const current = live()
  return {
    live: current ? summary(current) : null,
    custom_yaml: state.customYaml,
    rendered_yaml: `${MAIN_YAML}${state.customYaml}`,
    main_yaml: MAIN_YAML,
    drift: state.drift,
    schema_version: '0.3.6',
  }
}

function status() {
  const current = live()
  return {
    admin_version: 'mock',
    mode: 'hub',
    shoes: { state: 'running', pid: 4242, restarts: 0, version: '0.3.6', last_error: null },
    features: ['controller-proxy', 'config-apply'],
    config: { live_revision: state.liveId, outcome: current?.outcome ?? null, drift: state.drift },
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
  if (route === '/auth/me') {
    return state.signedIn ? json(200, { username: 'admin' }) : json(401, { message: 'Not signed in' })
  }
  if (!state.signedIn) return json(401, { message: 'Not signed in' })

  if (route === '/status' && method === 'GET') return json(200, status())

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
    const problems = shoesProblems(yaml)
    return json(200, {
      ok: problems.length === 0,
      problems,
      impact: problems.length ? null : { kind: 'reload', dropped: [] },
    })
  }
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
      return apply(found.custom_yaml, `Restored revision ${found.id}`, found.id, m.id)
    }
    if (!rev[2] && method === 'GET') {
      const found = state.revisions.find((r) => r.id === id)
      return found ? json(200, found) : json(404, { message: 'Not found' })
    }
  }
  if (route === '/config/drift/import' && method === 'POST') return resolveDrift('import')
  if (route === '/config/drift/overwrite' && method === 'POST') return resolveDrift('overwrite')
  if (route === '/config/schema' && method === 'GET') {
    const schema = (await import('../../../schema/shoes-config.v0.3.6.json')).default
    return json(200, schema)
  }
  return json(404, { message: 'Not found' })
}

function stale(): Response {
  const id = state.liveId
  const message = id === null
    ? 'Someone changed the configuration while you were editing'
    : `Someone applied revision ${id} while you were editing`
  return json(412, { message, live: id })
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

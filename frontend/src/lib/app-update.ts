import { shallowRef } from 'vue'
import { ApiRequestError, isUnreachableError } from './api-error'
import { appBasePath, getAppMode } from './app-mode'
import { fetchHubStatus } from './hub-api'

// A tab left open across an upgrade (install.sh --upgrade, a new image, a swapped binary)
// still runs the old bundle. The hub serves only the new build's chunks, so the next lazy
// route or component asks for a hash that is gone and the import fails. Rather than leave a
// dead page, the shell offers a reload (`components/common/UpdateBanner.vue`). It never
// reloads by itself: the operator may be in the middle of something.
//
// The same import fails when the server is down, and a reload then loses the panel too. So a
// failed chunk asks the server first: the reload is offered for a new version only, and anything
// else says that part of the panel didn't load, with a Try again that asks before it reloads.

/** True once this tab knows its bundle is older than what the server now serves. */
export const updateOffered = shallowRef(false)

/** True while part of the panel didn't load, for another reason than an update. */
export const loadFailed = shallowRef(false)

/** The route a failed navigation was heading to, so Reload lands there instead of where it stopped. */
let reloadTarget: string | null = null

/** Show the reload banner. `target` is the app path (router `fullPath`) to open on Reload. */
export function offerReload(target?: string): void {
  if (target) reloadTarget = target
  loadFailed.value = false
  updateOffered.value = true
}

/** Hide the banner until the next failure or version change. */
export function dismissReload(): void {
  updateOffered.value = false
  loadFailed.value = false
}

/** Longer than this is no answer. */
const ANSWER_MS = 5_000

/**
 * Whether the server that has the panel's files answers, and whether it has another build than
 * this tab's. The hub says its version; without one (direct mode), a chunk that's gone from a
 * server that answers means an update.
 */
async function askServer(): Promise<'none' | 'same' | 'updated'> {
  const ask = async (): Promise<'none' | 'same' | 'updated'> => {
    if (getAppMode() === 'hub') return noteHubStatus(await fetchHubStatus()) === 'upgrade' ? 'updated' : 'same'
    const res = await fetch(appBasePath(), { method: 'HEAD', cache: 'no-store' })
    return res.status >= 500 ? 'none' : 'updated'
  }
  const late = new Promise<'none'>((done) => setTimeout(() => done('none'), ANSWER_MS))
  return Promise.race([ask(), late]).catch((e: unknown) =>
    // Signed out, or an error of the hub's own: it's there.
    e instanceof ApiRequestError && !isUnreachableError(e) ? 'same' : 'none',
  )
}

let asking: Promise<void> | null = null

/** A lazy chunk didn't load. `target` is the route it was for, when it was one. */
export function chunkFailed(target?: string): Promise<void> {
  if (target) reloadTarget = target
  asking ??= askServer()
    .then((answer) => {
      if (answer === 'updated') offerReload()
      else if (!updateOffered.value) loadFailed.value = true
    })
    .finally(() => (asking = null))
  return asking
}

/** Try again: whether the server answers now, so that a reload won't lose the panel. */
export async function serverAnswers(): Promise<boolean> {
  return (await askServer()) !== 'none'
}

/** Another page opened: the one that didn't load isn't wanted any more. */
export function forgetLoadFailure(): void {
  if (!loadFailed.value) return
  loadFailed.value = false
  reloadTarget = null
}

export function pendingReloadTarget(): string | null {
  return reloadTarget
}

// Chrome, Firefox, Safari, Vite's CSS preload, a module served as HTML, and vue-router's
// error for a lazy component that resolved to nothing (what a prevented preload error yields).
const CHUNK_ERRORS = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS/i,
  /is not a valid JavaScript MIME type/i,
  /Couldn't resolve component/i,
  // A page's strings (i18n/index.ts).
  /Couldn't load the strings of/,
]

/** Whether an error looks like a lazy chunk that could not be loaded. */
export function isChunkLoadError(e: unknown): boolean {
  const message = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  return CHUNK_ERRORS.some((re) => re.test(message))
}

/**
 * Vite's preload helper dispatches `vite:preloadError` when a dynamic import or its
 * preloaded CSS fails. Preventing it stops Vite rethrowing: the import then resolves to
 * `undefined`, which every caller treats as a failed load.
 */
export function onPreloadError(event: Event): void {
  event.preventDefault()
  void chunkFailed()
}

/** Listen for Vite's preload errors on `target`. Returns the remover. */
export function installPreloadErrorHandler(target: Window = window): () => void {
  target.addEventListener('vite:preloadError', onPreloadError)
  return () => target.removeEventListener('vite:preloadError', onPreloadError)
}

// Hub mode: the shoes-admin this bundle came from. Kept for the tab's life, sign-out
// included: signing out doesn't reload the page, so the bundle stays the same.
let baseline: { version: string; instance: string | null } | null = null
/** The newer version already offered: after Later, the poll doesn't bring the banner back for it. */
let announced: string | null = null

export type HubChange = 'first' | 'same' | 'restart' | 'upgrade'

/**
 * Compare a `/status` reply with the first one this tab saw. A new `admin_version`
 * means a new build, whose chunks this bundle doesn't have: offer the reload. A new
 * `instance_id` alone is a restart of the same build: the chunks are unchanged, so
 * nothing is shown.
 */
export function noteHubStatus(status: { admin_version?: string; instance_id?: string }): HubChange {
  const version = status.admin_version
  if (!version) return 'same'
  const instance = status.instance_id ?? null
  if (!baseline) {
    baseline = { version, instance }
    return 'first'
  }
  if (version !== baseline.version) {
    if (version !== announced) {
      announced = version
      offerReload()
    }
    return 'upgrade'
  }
  if (instance !== baseline.instance) {
    baseline = { version, instance }
    return 'restart'
  }
  return 'same'
}

/** Tests only: forget the banner, the target and the baseline. */
export function resetAppUpdate(): void {
  updateOffered.value = false
  loadFailed.value = false
  asking = null
  reloadTarget = null
  baseline = null
  announced = null
}

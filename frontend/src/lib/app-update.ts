import { shallowRef } from 'vue'

// A tab left open across an upgrade (install.sh --upgrade, a new image, a swapped binary)
// still runs the old bundle. The hub serves only the new build's chunks, so the next lazy
// route or component asks for a hash that is gone and the import fails. Rather than leave a
// dead page, the shell offers a reload (`components/common/UpdateBanner.vue`). It never
// reloads by itself: the operator may be in the middle of something.

/** True once this tab knows its bundle is older than what the server now serves. */
export const updateOffered = shallowRef(false)

/** The route a failed navigation was heading to, so Reload lands there instead of where it stopped. */
let reloadTarget: string | null = null

/** Show the reload banner. `target` is the app path (router `fullPath`) to open on Reload. */
export function offerReload(target?: string): void {
  if (target) reloadTarget = target
  updateOffered.value = true
}

/** Hide the banner until the next failure or version change. */
export function dismissReload(): void {
  updateOffered.value = false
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
  offerReload()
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
  reloadTarget = null
  baseline = null
  announced = null
}

import { beforeEach, describe, expect, it } from 'vitest'
import {
  dismissReload,
  installPreloadErrorHandler,
  isChunkLoadError,
  noteHubStatus,
  offerReload,
  pendingReloadTarget,
  resetAppUpdate,
  updateOffered,
} from '../app-update'

beforeEach(() => resetAppUpdate())

describe('vite:preloadError', () => {
  it('offers the reload and prevents the default, so Vite does not rethrow', () => {
    const remove = installPreloadErrorHandler()
    try {
      const event = new Event('vite:preloadError', { cancelable: true })
      window.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(updateOffered.value).toBe(true)
      expect(pendingReloadTarget()).toBeNull()
    } finally {
      remove()
    }
  })

  it('stops listening once removed', () => {
    installPreloadErrorHandler()()
    const event = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(updateOffered.value).toBe(false)
  })
})

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: https://hub/x/assets/ListenersView-abc.js',
    'error loading dynamically imported module: https://hub/x/assets/a.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /x/assets/a.css',
    "Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of 'text/html'. Strict MIME type checking is enforced for module scripts per HTML spec. 'text/html' is not a valid JavaScript MIME type.",
    'Couldn\'t resolve component "default" at "/listeners"',
  ])('knows %s', (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true)
  })

  it('leaves other errors alone', () => {
    expect(isChunkLoadError(new Error('boom'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
  })
})

describe('offerReload', () => {
  it('remembers the target until reset, and Later hides the banner', () => {
    offerReload('/listeners?x=1')
    expect(pendingReloadTarget()).toBe('/listeners?x=1')
    offerReload()
    expect(pendingReloadTarget()).toBe('/listeners?x=1')
    dismissReload()
    expect(updateOffered.value).toBe(false)
  })
})

describe('noteHubStatus', () => {
  it('takes the first reply as the baseline without offering anything', () => {
    expect(noteHubStatus({ admin_version: '0.3.4', instance_id: 'a' })).toBe('first')
    expect(noteHubStatus({ admin_version: '0.3.4', instance_id: 'a' })).toBe('same')
    expect(updateOffered.value).toBe(false)
  })

  it('a restart of the same version shows nothing', () => {
    noteHubStatus({ admin_version: '0.3.4', instance_id: 'a' })
    expect(noteHubStatus({ admin_version: '0.3.4', instance_id: 'b' })).toBe('restart')
    expect(noteHubStatus({ admin_version: '0.3.4', instance_id: 'b' })).toBe('same')
    expect(updateOffered.value).toBe(false)
  })

  it('a new version offers the reload once; after Later the same version does not bring it back', () => {
    noteHubStatus({ admin_version: '0.3.4', instance_id: 'a' })
    expect(noteHubStatus({ admin_version: '0.3.5', instance_id: 'b' })).toBe('upgrade')
    expect(updateOffered.value).toBe(true)
    dismissReload()
    expect(noteHubStatus({ admin_version: '0.3.5', instance_id: 'b' })).toBe('upgrade')
    expect(updateOffered.value).toBe(false)
    expect(noteHubStatus({ admin_version: '0.3.6', instance_id: 'c' })).toBe('upgrade')
    expect(updateOffered.value).toBe(true)
  })

  it('ignores a reply without a version (an older hub)', () => {
    expect(noteHubStatus({})).toBe('same')
    expect(noteHubStatus({ admin_version: '0.3.4' })).toBe('first')
  })
})

// The English messages for the static areas, imported statically: they're
// in the main bundle and, with the lazy areas below, the type schema for
// every t() key (see ../../schema.d.ts). Each area is its own file with a
// single top-level key named after the file, so features edit their own
// file. Add an area here (or to LazyAreas) and in every other locale folder.
import common from './common.json'
import nav from './nav.json'
import units from './units.json'
import auth from './auth.json'
import dashboard from './dashboard.json'
import connections from './connections.json'
import proxies from './proxies.json'
import rules from './rules.json'
import logs from './logs.json'
import settings from './settings.json'
import config from './config.json'
import errors from './errors.json'

export default {
  ...common,
  ...nav,
  ...units,
  ...auth,
  ...dashboard,
  ...connections,
  ...proxies,
  ...rules,
  ...logs,
  ...settings,
  ...config,
  ...errors,
}

/**
 * Areas that load with the routes that use them (`loadAreas` in ../../index.ts,
 * named by the routes in src/router), in English and the current locale. The
 * imports are type-only, so the files aren't bundled here; they still type
 * every key. A new lazy area is one line here, plus the routes that need it.
 * Keep keys used outside those routes (nav, sidebar, dashboard) in a static
 * area. scripts/check-bundle.mjs fails if one of these lands in the main bundle.
 */
type LazyAreas = {
  forms: typeof import('./forms.json')
  listeners: typeof import('./listeners.json')
  exits: typeof import('./exits.json')
  routing: typeof import('./routing.json')
  certificates: typeof import('./certificates.json')
  global: typeof import('./global.json')
  users: typeof import('./users.json')
}

export type LazyArea = keyof LazyAreas
// A JSON module's type is its body (or `{ default: body }`); each body is `{ <area>: … }`.
type Body<M> = M extends { default: infer D } ? D : M
export type LazyMessages = { [K in LazyArea]: Body<LazyAreas[K]> extends Record<K, infer V> ? V : never }

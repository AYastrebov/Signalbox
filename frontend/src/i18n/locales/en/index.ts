// The English messages, imported statically: they're the type schema for
// every t() key (see ../../schema.d.ts) and stay in the main bundle.
// Each area is its own file with a single top-level key, so features edit
// their own file. Add an area here and in every other locale folder.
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
import forms from './forms.json'
import listeners from './listeners.json'
import exits from './exits.json'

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
  ...forms,
  ...listeners,
  ...exits,
}

import type { MessageSchema } from './index'

// Type-checks message keys in `t()` against the English files: a mistyped key
// is a build error. Other locales are checked for the same keys by the
// `no-missing-keys-in-other-locales` lint rule and `i18n/__tests__/parity`.
declare module 'vue-i18n' {
  export interface DefineLocaleMessage extends MessageSchema {}
}

// Lint is scoped to translation: every user-visible string goes through t(),
// every key exists, and every locale has the same keys (spec 08). Formatting
// and style are not linted.
import vueParser from 'vue-eslint-parser'
import tsParser from '@typescript-eslint/parser'
import * as jsoncParser from 'jsonc-eslint-parser'
import vueI18n from '@intlify/eslint-plugin-vue-i18n'

const settings = {
  'vue-i18n': {
    localeDir: {
      pattern: './src/i18n/locales/*/*.json',
      localeKey: 'path',
      localePattern: '^.*/(?<locale>[a-z]{2})/[a-z]+\\.json$',
    },
    messageSyntaxVersion: '^11.0.0',
  },
}

export default [
  { ignores: ['dist/**', 'node_modules/**', 'src/mock/**', '**/__tests__/**', 'src/test-setup.ts', 'src/forms/*.generated.js'] },
  {
    files: ['src/**/*.vue', 'src/**/*.ts'],
    languageOptions: {
      parser: vueParser,
      parserOptions: { parser: tsParser, sourceType: 'module', extraFileExtensions: ['.vue'] },
    },
    plugins: { '@intlify/vue-i18n': vueI18n },
    settings,
    rules: {
      '@intlify/vue-i18n/no-raw-text': [
        'error',
        {
          // Visible text and the attributes people read or hear.
          attributes: { '/.+/': ['title', 'aria-label', 'placeholder', 'alt'] },
          // Commands, variables and values are shown as they are typed.
          ignoreNodes: ['code'],
          // Punctuation, separators, arrows and numbers aren't copy.
          ignorePattern: '^[\\s\\p{P}\\p{S}\\d]*$',
          // Product and protocol names stay as they are in every language.
          ignoreText: ['signalbox', 'shoes', 'shoes-admin', 'UDP', 'TCP', 'JSON', 'RUST_LOG', 'URL'],
        },
      ],
      '@intlify/vue-i18n/no-missing-keys': 'error',
      '@intlify/vue-i18n/no-v-html': 'error',
      '@intlify/vue-i18n/no-deprecated-tc': 'error',
    },
  },
  {
    files: ['src/i18n/locales/**/*.json'],
    languageOptions: { parser: vueParser, parserOptions: { parser: jsoncParser } },
    plugins: { '@intlify/vue-i18n': vueI18n },
    settings,
    rules: {
      '@intlify/vue-i18n/no-missing-keys-in-other-locales': 'error',
      '@intlify/vue-i18n/no-duplicate-keys-in-locale': 'error',
      '@intlify/vue-i18n/valid-message-syntax': 'error',
      '@intlify/vue-i18n/no-html-messages': 'error',
      '@intlify/vue-i18n/key-format-style': ['error', 'camelCase'],
    },
  },
]

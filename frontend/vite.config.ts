import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf-8'))

// The repo root (and its .git) is one level above frontend/.
let gitSha = 'dev'
try {
  const gitDir = resolve(__dirname, '..', '.git')
  let head = readFileSync(resolve(gitDir, 'HEAD'), 'utf-8').trim()
  if (head.startsWith('ref: ')) {
    head = readFileSync(resolve(gitDir, head.slice(5)), 'utf-8').trim()
  }
  gitSha = head.slice(0, 7)
} catch {
  // fall back to 'dev' (e.g. Docker builds without .git, or packed refs)
}

export default defineConfig({
  plugins: [vue()],
  base: './',
  server: {
    // The mock hub imports the shoes config schema from the repo root.
    fs: { allow: [resolve(__dirname, '..', 'schema'), resolve(__dirname)] },
  },
  build: {
    // scripts/check-bundle.mjs reads dist/.vite/manifest.json.
    manifest: true,
    rolldownOptions: {
      output: {
        // The Config editor's CodeMirror stack in one lazy chunk; check-bundle
        // fails if the entry ever imports it statically. (Rolldown's successor
        // to Rollup's manualChunks.)
        codeSplitting: {
          groups: [
            {
              // Vite's preload helper is shared with the entry: keep it in its
              // own chunk, ahead of the codemirror group, so that group's
              // dependency pull can't drag it (and the entry) into CodeMirror.
              name: 'preload-helper',
              test: /preload-helper/,
              priority: 2,
            },
            {
              name: 'codemirror',
              test: /[\\/]node_modules[\\/](?:codemirror|codemirror-json-schema|@codemirror[\\/][^\\/]+|@lezer[\\/][^\\/]+)[\\/]/,
              priority: 1,
              // Take their dependencies too (loglevel, json-schema-library,
              // shiki, …). Leaving those behind split CommonJS wrappers into
              // the YamlEditor chunk, which imports this chunk back: a cycle
              // that left `require_loglevel` undefined at load time (v0.3.0's
              // "Couldn't load the editor").
              includeDependenciesRecursively: true,
            },
            {
              // The protocol forms' schema validator. scripts/check-bundle.mjs fails
              // if the entry ever imports it statically (src/forms/validate.ts is lazy).
              name: 'ajv',
              // Above the codemirror group, which would otherwise pull ajv (a dependency of
              // codemirror-json-schema) into the editor chunk and make the forms load it.
              test: /[\\/]node_modules[\\/](?:ajv|fast-deep-equal|fast-uri|json-schema-traverse|require-from-string)[\\/]/,
              priority: 3,
            },
          ],
        },
      },
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __GIT_SHA__: JSON.stringify(gitSha),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
})

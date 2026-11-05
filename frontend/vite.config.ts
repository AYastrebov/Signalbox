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
              name: 'codemirror',
              test: /[\\/]node_modules[\\/](?:codemirror|codemirror-json-schema|@codemirror[\\/][^\\/]+|@lezer[\\/][^\\/]+)[\\/]/,
              // Only those packages: pulling in their dependencies too would
              // move Vite's preload helper (which the entry needs) in here.
              includeDependenciesRecursively: false,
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

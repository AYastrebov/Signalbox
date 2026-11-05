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
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __GIT_SHA__: JSON.stringify(gitSha),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
})

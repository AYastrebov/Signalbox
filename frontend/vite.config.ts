import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf-8'))

let gitSha = 'dev'
try {
  gitSha = readFileSync(resolve(__dirname, '.git', 'HEAD'), 'utf-8').trim()
  if (gitSha.startsWith('ref: ')) {
    gitSha = readFileSync(resolve(__dirname, '.git', gitSha.slice(5)), 'utf-8').trim()
  }
  gitSha = gitSha.slice(0, 7)
} catch {
  // fall back to 'dev'
}

export default defineConfig({
  plugins: [vue()],
  base: '/',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __GIT_SHA__: JSON.stringify(gitSha),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
})

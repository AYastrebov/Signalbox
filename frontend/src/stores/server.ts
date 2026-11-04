import { ref, computed, readonly } from 'vue'
import { defineStore } from 'pinia'
import { useAuthStore } from './auth'
import { t } from '../i18n'
import {
  loadVault,
  saveVault,
  sealToken,
  unlockToken,
  type VaultServer,
} from '../lib/vault'

export type ServerInput = {
  name: string
  url: string
  token: string
}

export const useServerStore = defineStore('server', () => {
  const servers = ref<VaultServer[]>([])
  const activeServerId = ref<string | null>(null)

  function initFromVault() {
    const vault = loadVault()
    if (vault) {
      servers.value = vault.servers
      activeServerId.value = vault.servers[0]?.id ?? null
    }
  }

  function persist() {
    const vault = loadVault()
    if (vault) {
      vault.servers = servers.value
      saveVault(vault)
    }
  }

  function addServer(input: ServerInput) {
    const id = crypto.randomUUID()
    const auth = useAuthStore()
    const vault = loadVault()
    const mode = vault?.mode ?? 'none'

    let token = input.token
    if (mode === 'passphrase' && auth.cryptoKey) {
      // seal synchronously? No, sealToken is async
      // We'll handle this async in a separate action
    }

    const server: VaultServer = { id, name: input.name, url: input.url, token }
    servers.value.push(server)
    if (!activeServerId.value) activeServerId.value = id
    persist()
    return id
  }

  async function addServerAsync(input: ServerInput) {
    const id = crypto.randomUUID()
    const auth = useAuthStore()
    const vault = loadVault()
    const mode = vault?.mode ?? 'none'

    let token = input.token
    if (mode === 'passphrase' && auth.cryptoKey) {
      token = await sealToken(input.token, auth.cryptoKey)
    }

    const server: VaultServer = { id, name: input.name, url: input.url, token }
    servers.value.push(server)
    if (!activeServerId.value) activeServerId.value = id
    persist()
    return id
  }

  function removeServer(id: string) {
    const idx = servers.value.findIndex((s) => s.id === id)
    if (idx >= 0) {
      servers.value.splice(idx, 1)
      if (activeServerId.value === id) {
        activeServerId.value = servers.value[0]?.id ?? null
      }
      persist()
    }
  }

  function updateServer(id: string, patch: Partial<Omit<VaultServer, 'id'>>) {
    const idx = servers.value.findIndex((s) => s.id === id)
    if (idx >= 0) {
      servers.value[idx] = { ...servers.value[idx], ...patch }
      persist()
    }
  }

  async function updateServerAsync(id: string, patch: Partial<Omit<VaultServer, 'id'>>) {
    const auth = useAuthStore()
    const vault = loadVault()
    const mode = vault?.mode ?? 'none'

    let token = patch.token
    if (mode === 'passphrase' && auth.cryptoKey && token !== undefined) {
      token = await sealToken(token, auth.cryptoKey)
    }

    const idx = servers.value.findIndex((s) => s.id === id)
    if (idx >= 0) {
      servers.value[idx] = { ...servers.value[idx], ...patch, ...(token !== undefined ? { token } : {}) }
      persist()
    }
  }

  function setActive(id: string) {
    if (servers.value.some((s) => s.id === id)) {
      activeServerId.value = id
    }
  }

  const activeServer = computed(() =>
    servers.value.find((s) => s.id === activeServerId.value) ?? null
  )

  async function getResolvedToken(serverId?: string): Promise<string | null> {
    const auth = useAuthStore()
    if (auth.mode === 'passphrase' && !auth.unlocked) {
      throw new AuthLockedError(t('errors.panelLocked'))
    }

    const id = serverId ?? activeServerId.value
    const server = servers.value.find((s) => s.id === id)
    if (!server) return null

    if (auth.mode === 'passphrase' && auth.cryptoKey) {
      return unlockToken(server.token, auth.cryptoKey)
    }
    return server.token
  }

  function getResolvedUrl(serverId?: string): string | null {
    const id = serverId ?? activeServerId.value
    const server = servers.value.find((s) => s.id === id)
    return server?.url ?? null
  }

  function hasServers(): boolean {
    return servers.value.length > 0
  }

  return {
    servers: readonly(servers),
    activeServerId: readonly(activeServerId),
    activeServer,
    initFromVault,
    addServer,
    addServerAsync,
    removeServer,
    updateServer,
    updateServerAsync,
    setActive,
    getResolvedToken,
    getResolvedUrl,
    hasServers,
  }
})

export class AuthLockedError extends Error {
  constructor(message = 'Auth locked') {
    super(message)
    this.name = 'AuthLockedError'
  }
}

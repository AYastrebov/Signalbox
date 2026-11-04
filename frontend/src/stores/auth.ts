import { ref, shallowRef, computed, readonly } from 'vue'
import { defineStore } from 'pinia'
import {
  loadVault,
  saveVault,
  createEmptyVault,
  deriveKey,
  createCanary,
  verifyCanary,
  migrate,
  b64encode,
  b64decode,
  type Mode,
} from '../lib/vault'
import { getRuntimeAuthMode } from '../lib/runtime-config'
import { t } from '../i18n'

export const useAuthStore = defineStore('auth', () => {
  // State
  const mode = ref<Mode | undefined>(undefined)
  const unlocked = shallowRef(false)
  const cryptoKey = shallowRef<CryptoKey | null>(null)
  const idleTimeoutMs = ref(15 * 60 * 1000) // 15 minutes

  function setIdleTimeoutMs(value: number) {
    idleTimeoutMs.value = value
    // Restart watcher if running so new timeout takes effect immediately
    if (unlocked.value && mode.value === 'passphrase') {
      stopIdleWatcher()
      startIdleWatcher()
    }
  }

  // Internal: visibility-change idle timer
  let hiddenAt: number | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null

  function startIdleWatcher() {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  function stopIdleWatcher() {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  function onVisibilityChange() {
    if (document.hidden) {
      hiddenAt = Date.now()
      idleTimer = setTimeout(() => {
        lock()
      }, idleTimeoutMs.value)
    } else {
      if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
      if (hiddenAt && Date.now() - hiddenAt > idleTimeoutMs.value) {
        lock()
      }
      hiddenAt = null
    }
  }

  // Actions
  function initFromStorage() {
    const vault = loadVault()
    if (vault) {
      mode.value = vault.mode
      if (vault.mode === 'none') {
        unlocked.value = true
      }
    } else {
      mode.value = undefined
      unlocked.value = false
    }
    // If runtime/build-time mode is forced, override
    const forced = getRuntimeAuthMode()
    if (forced === 'none' || forced === 'passphrase') {
      mode.value = forced
      if (forced === 'none') unlocked.value = true
    }
  }

  async function setupPassphrase(passphrase: string) {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const key = await deriveKey(passphrase, salt)
    const vault = createEmptyVault('passphrase')
    vault.salt = b64encode(salt)
    vault.canary = await createCanary(key)
    saveVault(vault)
    mode.value = 'passphrase'
    cryptoKey.value = key
    unlocked.value = true
    startIdleWatcher()
  }

  async function unlock(passphrase: string): Promise<boolean> {
    const vault = loadVault()
    if (!vault || vault.mode !== 'passphrase' || !vault.salt) {
      return false
    }
    const saltBytes = b64decode(vault.salt)
    const key = await deriveKey(passphrase, saltBytes)
    if (!vault.canary || !(await verifyCanary(vault.canary, key))) {
      return false
    }
    cryptoKey.value = key
    unlocked.value = true
    startIdleWatcher()
    return true
  }

  function lock() {
    cryptoKey.value = null
    unlocked.value = false
    stopIdleWatcher()
  }

  async function changeMode(next: Mode, passphrase?: string) {
    const vault = loadVault()
    if (!vault) {
      mode.value = next
      if (next === 'none') {
        unlocked.value = true
        saveVault(createEmptyVault('none'))
      }
      return
    }

    let oldKey: CryptoKey | null = null
    if (vault.mode === 'passphrase' && vault.salt) {
      if (!passphrase) throw new Error(t('auth.errors.currentPassphraseRequired'))
      const saltBytes = b64decode(vault.salt)
      oldKey = await deriveKey(passphrase, saltBytes)
      if (!vault.canary || !(await verifyCanary(vault.canary, oldKey))) {
        throw new Error(t('auth.errors.wrongPassphrase'))
      }
    }

    let newKey: CryptoKey | null = null
    let newSalt: Uint8Array | undefined
    if (next === 'passphrase') {
      if (!passphrase) throw new Error(t('auth.errors.passphraseRequired'))
      newSalt = crypto.getRandomValues(new Uint8Array(16))
      newKey = await deriveKey(passphrase, newSalt)
    }

    const newVault = await migrate(vault, next, oldKey, newKey, newSalt)
    saveVault(newVault)
    mode.value = next
    cryptoKey.value = newKey
    unlocked.value = true
    if (next === 'passphrase') {
      startIdleWatcher()
    } else {
      stopIdleWatcher()
    }
  }

  async function changePassphrase(current: string, next: string) {
    const vault = loadVault()
    if (!vault || vault.mode !== 'passphrase' || !vault.salt) {
      throw new Error(t('auth.errors.passphraseModeInactive'))
    }

    const saltBytes = b64decode(vault.salt)
    const oldKey = await deriveKey(current, saltBytes)
    if (!vault.canary || !(await verifyCanary(vault.canary, oldKey))) {
      throw new Error(t('auth.errors.wrongCurrentPassphrase'))
    }

    const newSalt = crypto.getRandomValues(new Uint8Array(16))
    const newKey = await deriveKey(next, newSalt)
    const newVault = await migrate(vault, 'passphrase', oldKey, newKey, newSalt)
    saveVault(newVault)
    cryptoKey.value = newKey
    unlocked.value = true
    startIdleWatcher()
  }

  // Getters
  const isReady = computed(() => mode.value === 'none' || unlocked.value)

  return {
    mode: readonly(mode),
    unlocked: readonly(unlocked),
    cryptoKey,
    idleTimeoutMs: readonly(idleTimeoutMs),
    isReady,
    initFromStorage,
    setupPassphrase,
    unlock,
    lock,
    changeMode,
    changePassphrase,
    setIdleTimeoutMs,
  }
})

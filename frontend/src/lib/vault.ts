import { t } from '../i18n'

export type Mode = 'none' | 'passphrase'

export type VaultServer = {
  id: string
  name: string
  url: string
  token: string // plaintext when mode=none, base64 nonce|ciphertext when mode=passphrase
}

export type VaultV1 = {
  version: 1
  mode: Mode
  salt?: string // base64, only when mode = passphrase
  canary?: string // base64 of AES-GCM-encrypted("awg-panel-ok"), used to verify passphrase
  servers: VaultServer[]
}

const VAULT_KEY = 'panel.vault.v1'
const CANARY_TEXT = 'awg-panel-ok'
const PBKDF2_ITERATIONS = 600_000

export function b64encode(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

export function b64decode(str: string): Uint8Array {
  const binary = atob(str)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length))
}

export async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const enc = new TextEncoder()
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as unknown as ArrayBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

async function encrypt(plaintext: string, key: CryptoKey): Promise<string> {
  const enc = new TextEncoder()
  const iv = randomBytes(12)
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as unknown as ArrayBuffer },
    key,
    enc.encode(plaintext)
  )
  const combined = new Uint8Array(iv.length + ciphertext.byteLength)
  combined.set(iv)
  combined.set(new Uint8Array(ciphertext), iv.length)
  return b64encode(combined.buffer)
}

async function decrypt(ciphertext: string, key: CryptoKey): Promise<string> {
  const combined = b64decode(ciphertext)
  if (combined.length < 13) throw new Error(t('errors.invalidCiphertext'))
  const iv = combined.slice(0, 12)
  const data = combined.slice(12)
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as unknown as ArrayBuffer },
    key,
    data as unknown as ArrayBuffer
  )
  return new TextDecoder().decode(plaintext)
}

export function loadVault(): VaultV1 | null {
  try {
    const raw = localStorage.getItem(VAULT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as VaultV1
    if (parsed.version !== 1) return null
    if (!Array.isArray(parsed.servers)) return null
    return parsed
  } catch {
    return null
  }
}

export function saveVault(v: VaultV1): void {
  localStorage.setItem(VAULT_KEY, JSON.stringify(v))
}

export async function sealToken(token: string, key: CryptoKey): Promise<string> {
  return encrypt(token, key)
}

export async function unlockToken(token: string, key: CryptoKey): Promise<string> {
  return decrypt(token, key)
}

export async function createCanary(key: CryptoKey): Promise<string> {
  return encrypt(CANARY_TEXT, key)
}

export async function verifyCanary(canary: string, key: CryptoKey): Promise<boolean> {
  try {
    const text = await decrypt(canary, key)
    return text === CANARY_TEXT
  } catch {
    return false
  }
}

export async function migrate(
  oldVault: VaultV1,
  newMode: Mode,
  oldKey: CryptoKey | null,
  newKey: CryptoKey | null,
  newSalt?: Uint8Array
): Promise<VaultV1> {
  const newVault: VaultV1 = {
    version: 1,
    mode: newMode,
    servers: [],
  }

  if (newMode === 'passphrase') {
    if (!newKey || !newSalt) throw new Error('Passphrase mode requires key and salt')
    newVault.salt = b64encode(newSalt)
    newVault.canary = await createCanary(newKey)
  }

  for (const server of oldVault.servers) {
    let token = server.token
    if (oldVault.mode === 'passphrase' && oldKey) {
      token = await unlockToken(server.token, oldKey)
    }
    if (newMode === 'passphrase' && newKey) {
      token = await sealToken(token, newKey)
    }
    newVault.servers.push({ ...server, token })
  }

  return newVault
}

export function createEmptyVault(mode: Mode): VaultV1 {
  return { version: 1, mode, servers: [] }
}

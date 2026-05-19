import { describe, it, expect, beforeEach } from 'vitest'
import {
  loadVault,
  saveVault,
  createEmptyVault,
  deriveKey,
  sealToken,
  unlockToken,
  createCanary,
  verifyCanary,
  migrate,
  b64encode,
  b64decode,
} from '../vault'

describe('vault', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('saves and loads a vault', () => {
    const vault = createEmptyVault('none')
    vault.servers.push({ id: '1', name: 'Test', url: 'http://localhost', token: 'abc' })
    saveVault(vault)
    const loaded = loadVault()
    expect(loaded).toEqual(vault)
  })

  it('returns null when vault is missing', () => {
    expect(loadVault()).toBeNull()
  })

  it('round-trips token encryption', async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const key = await deriveKey('test-passphrase', salt)
    const original = 'my-secret-token'
    const sealed = await sealToken(original, key)
    const unlocked = await unlockToken(sealed, key)
    expect(unlocked).toBe(original)
  })

  it('verifies a valid canary', async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const key = await deriveKey('test-passphrase', salt)
    const canary = await createCanary(key)
    expect(await verifyCanary(canary, key)).toBe(true)
  })

  it('rejects an invalid canary', async () => {
    const salt1 = crypto.getRandomValues(new Uint8Array(16))
    const salt2 = crypto.getRandomValues(new Uint8Array(16))
    const key1 = await deriveKey('test-passphrase', salt1)
    const key2 = await deriveKey('wrong-passphrase', salt2)
    const canary = await createCanary(key1)
    expect(await verifyCanary(canary, key2)).toBe(false)
  })

  it('migrates from none to passphrase', async () => {
    const vault = createEmptyVault('none')
    vault.servers.push({ id: '1', name: 'Test', url: 'http://localhost', token: 'plain' })

    const salt = crypto.getRandomValues(new Uint8Array(16))
    const key = await deriveKey('phrase', salt)

    const migrated = await migrate(vault, 'passphrase', null, key, salt)
    expect(migrated.mode).toBe('passphrase')
    expect(migrated.salt).toBe(b64encode(salt))
    expect(migrated.canary).toBeDefined()
    expect(migrated.servers[0].token).not.toBe('plain')

    const unlocked = await unlockToken(migrated.servers[0].token, key)
    expect(unlocked).toBe('plain')
  })

  it('migrates from passphrase to none', async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const key = await deriveKey('phrase', salt)

    const vault = createEmptyVault('passphrase')
    vault.salt = b64encode(salt)
    vault.canary = await createCanary(key)
    vault.servers.push({ id: '1', name: 'Test', url: 'http://localhost', token: await sealToken('secret', key) })

    const migrated = await migrate(vault, 'none', key, null)
    expect(migrated.mode).toBe('none')
    expect(migrated.salt).toBeUndefined()
    expect(migrated.canary).toBeUndefined()
    expect(migrated.servers[0].token).toBe('secret')
  })

  it('base64 round-trips bytes', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    const encoded = b64encode(bytes)
    const decoded = b64decode(encoded)
    expect(decoded).toEqual(bytes)
  })
})

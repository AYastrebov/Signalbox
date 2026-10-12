# Spec 01 — Authentication

**Status:** implemented · **Priority:** P0 · **Difficulty:** M (panel) + M (API, follow-up phase)

> **Note (2026-10-12):** shipped while this panel targeted docker-amneziawg. The implementation is backend-agnostic and carried over to shoes unchanged; AWG-specific wording below is historical.

## Goal

Stop shipping a single build-time `VITE_API_TOKEN` baked into the bundle. Replace it with a credential model that:

1. Is **optional** — the panel must run with no login at all when deployed in an isolated LAN or behind an external authentication proxy (Cloudflare Access, Authelia, OAuth2 Proxy, nginx basic auth).
2. Supports **multiple servers under a single panel login** — one unlock of the panel grants access to every registered AmneziaWG server, each of which has its own bearer token.
3. Never persists bearer tokens to disk in plaintext when an unlock passphrase is configured.

## Non-goals

- Multi-user accounts inside the panel. The panel treats whoever is in front of the browser as a single operator. Per-user accounts are a future phase that requires a panel backend.
- Replacing the AmneziaWG API's own bearer-token scheme. The token printed in `/config/server/api_token` stays the canonical machine credential — the panel just stops exposing it as an env var.
- Federated identity (SAML/OIDC/etc.) inside the panel. If those are needed, terminate them at a reverse proxy in front of the panel.

## UX

### Three operating modes (panel-level setting)

| Mode | When to use | Storage |
|---|---|---|
| `none` | LAN-only deployments, or behind external auth (Cloudflare Access). Default. | Tokens in plaintext `localStorage`. |
| `passphrase` | Public deployments without external auth. Single shared passphrase guards all server tokens. | Tokens encrypted with AES-GCM via WebCrypto, key derived from passphrase with PBKDF2 (SHA-256, ≥600k iters). |
| `oidc-proxy` *(future)* | Identity provided by an upstream proxy that injects a verified identity header. Panel reads the header, never prompts for credentials. | Tokens fetched per-session from a panel backend (out of scope here, tracked in follow-up). |

Mode is chosen on first run in the Settings view (see `04-settings.md`). It is stored in `localStorage` under `panel.auth.mode`. Switching modes triggers a re-encryption (or decryption) of the credential vault.

### First-run flow

1. User opens the panel.
2. If no servers are registered, the panel routes to `/welcome` and asks: *"Is this panel behind an authenticator (Cloudflare Access, basic auth, etc.) or in a private network?"* Yes → `mode = none`. No → `mode = passphrase` and prompt for a passphrase + confirmation.
3. After choosing mode, the user is routed to "Add server" (see `05-multi-server.md`).

### Returning user flow

- **mode = none:** panel boots straight into the last-visited route.
- **mode = passphrase:** panel shows a full-screen unlock form on every cold load. After unlock, the derived key lives in memory only (a `shallowRef<CryptoKey | null>` inside `useAuth`). On `visibilitychange = hidden` for >15 minutes, the key is wiped and the unlock screen re-appears.
- **mode = oidc-proxy:** panel calls a `/api/panel/whoami` on the panel backend (future) on cold load; 401 → redirect to the proxy login URL.

### Lock / logout

A "Lock panel" button in the sidebar footer wipes the in-memory key (mode = passphrase) or sends the user to the proxy logout URL (mode = oidc-proxy). In mode = none, the button is hidden.

## Architecture

### New Pinia store: `useAuthStore` (`src/stores/auth.ts`)

Single source of truth for auth mode and the derived encryption key. Lives in Pinia because it is consumed from non-component code (`useApi`, router guards) and must survive component unmounts. Setup-store form, returning every piece of state explicitly so DevTools and SSR pick it up (per `vue-pinia-best-practices`).

State:
- `mode: Ref<'none' | 'passphrase' | 'oidc-proxy'>`
- `unlocked: ShallowRef<boolean>` — true when usable (always true for `none`, true after passphrase entered for `passphrase`).
- `cryptoKey: ShallowRef<CryptoKey | null>` — in-memory only, never persisted. `shallow` because `CryptoKey` is opaque.
- `idleTimeoutMs: Ref<number>` — defaults to 15 min, configurable in settings.

Actions:
- `initFromStorage()` — read `panel.auth.mode` and `panel.auth.salt` from `localStorage` on app boot.
- `setupPassphrase(passphrase: string)` — generates a random 16-byte salt, derives the key, persists `mode` + `salt`, sets `unlocked = true`.
- `unlock(passphrase: string): Promise<boolean>` — re-derives the key from the stored salt, tries to decrypt a known canary (see Credential Vault) to verify, returns true/false.
- `lock()` — wipes `cryptoKey`, sets `unlocked = false`.
- `changeMode(next: Mode, passphrase?: string)` — re-encrypts the vault under the new mode.

Getters:
- `isReady` — `mode === 'none' || unlocked`.

### Credential vault — `src/lib/vault.ts`

Pure module (no Vue dependency) that handles per-server credential ciphertext. Stored in `localStorage` under `panel.vault.v1`:

```ts
type VaultV1 = {
  version: 1
  mode: 'none' | 'passphrase'
  salt?: string         // base64, only when mode = passphrase
  canary?: string       // base64 of AES-GCM-encrypted("ok"), used to verify the passphrase on unlock
  servers: Array<{
    id: string          // uuid
    name: string
    url: string         // never encrypted
    token: string       // plaintext when mode=none, base64 nonce|ciphertext when mode=passphrase
  }>
}
```

API:
- `loadVault(): VaultV1 | null`
- `saveVault(v: VaultV1): void`
- `unlockToken(server, key): Promise<string>`
- `sealToken(token, key): Promise<string>`
- `migrate(oldVault, newMode, newKey?): Promise<VaultV1>`

This module is testable without Vue (Vitest unit tests with a mocked `localStorage`).

### Composable changes: `useApi`

Today `useApi` reads `import.meta.env.VITE_API_URL` and `VITE_API_TOKEN` at module-evaluation time. After this spec:

- `useApi()` accepts an optional `serverId` argument. With no argument, it uses the *active* server from `useServerRegistry` (see `05-multi-server.md`).
- `useApi` resolves the live URL + token by calling `useServerRegistry().getResolvedToken(serverId)`. That call asks `useAuthStore` to decrypt if necessary.
- All API methods (`fetchServer`, `fetchPeers`, ...) await the token resolution.
- When the auth store is locked (mode=passphrase, unlocked=false), API calls throw a typed `AuthLockedError`. The global Axios-like error handler in `useApi` routes those errors to the router → `/unlock`.

This keeps the existing "props down, events up" feel of the component layer — views don't see auth, they just call `fetchPeers()`.

### Router

Add two layout routes:

- `/welcome` — first-run mode setup. Rendered without the sidebar (use a separate root layout component `BlankLayout.vue`, swap via `<RouterView v-slot>`).
- `/unlock` — passphrase prompt. Same blank layout.

Add a global `router.beforeEach` guard in `src/router/index.ts`:

```ts
router.beforeEach(async (to) => {
  const auth = useAuthStore()
  await auth.initIfNeeded()
  if (auth.mode === undefined) return { name: 'welcome' }
  if (!auth.isReady && to.name !== 'unlock' && to.name !== 'welcome') {
    return { name: 'unlock', query: { redirect: to.fullPath } }
  }
})
```

Follow the `vue-router-best-practices` reference rules: the guard is `async` (awaits `initIfNeeded`), does not use the deprecated `next()` callback, and returns a route location object to redirect.

### Components

New components (each in its own directory):

```
src/components/auth/
├── UnlockForm.vue         <input type="password"> + submit, used on /unlock
├── ModeChooser.vue        Radio group: "no auth / passphrase", used in welcome + settings
└── PassphraseSetup.vue    New + confirm passphrase, used in welcome and on mode change
```

`src/views/`
- `WelcomeView.vue`
- `UnlockView.vue`

Each view is a thin composition surface around the components above (per `vue-best-practices`). Each component has one responsibility, typed `defineProps<T>` / `defineEmits<E>` contracts.

### Crypto details

- **KDF:** PBKDF2 with SHA-256, 600k iterations (OWASP-2023 baseline). Configurable in settings if a slower device needs it lowered.
- **Cipher:** AES-GCM-256.
- **Salt:** 16 random bytes, stored in the vault.
- **Nonce:** 12 random bytes per ciphertext, prepended to ciphertext.
- **Canary:** the literal string `"awg-panel-ok"`, encrypted under the derived key, stored in the vault. Used to verify the passphrase on unlock without trying to decrypt every server token.
- **No password hashing on the server.** This is purely client-side credential-at-rest protection. An attacker with DOM access (XSS) can still read tokens once the panel is unlocked — passphrase only protects the case where someone copies `localStorage` from disk.

### Configuration

A new optional env var lets self-hosters lock the mode at build time:

| Env | Effect |
|---|---|
| `VITE_AUTH_MODE=none` | Forces mode to `none`, hides the welcome + mode chooser. |
| `VITE_AUTH_MODE=passphrase` | Forces mode to `passphrase`, still prompts for the passphrase on first run. |
| *(unset)* | User chooses on first run. |

`VITE_API_TOKEN` is removed from `.env.production`. The compat shim: if it is set, the panel auto-creates a single server entry using that token on first boot, then deletes the env var reference. Drop the shim after one release.

## API contract

### Phase 1 (this spec) — no API changes

The panel still uses the existing long-lived bearer token. Auth is purely a client-side credential-at-rest concern.

### Phase 2 (follow-up, tracked separately)

For true multi-user / token-rotation support, the AmneziaWG API needs:

- `POST /api/v1/sessions` — body `{ username, password }`, returns `{ token, expires_at }`.
- `DELETE /api/v1/sessions/current` — revokes the current session.
- `GET /api/v1/sessions/current` — sanity check / `whoami`.
- An `API_USERS` config knob (path to an htpasswd-like file, or an env-loaded user list) on the container.
- Token list with revocation support (so leaked tokens can be invalidated without rotating the master one).

Phase 2 is out of scope for this spec. It is listed here so the panel-side architecture (vault, auth store, lock screen) can be extended to handle short-lived session tokens without rewriting.

## Implementation steps

1. **Vault module** (`src/lib/vault.ts`) — pure TS, Vitest tests for encrypt/decrypt round-trip, mode migration.
2. **Auth store** (`src/stores/auth.ts`) — Pinia setup store consuming the vault. Tests with a mocked vault.
3. **Router guard** wired into `src/router/index.ts` with `welcome` + `unlock` routes.
4. **WelcomeView, UnlockView, three components** — full unlock + setup flow. UI shipped with mock vault so it runs in dev (`VITE_MOCK=true`).
5. **Refactor `useApi`** to resolve token through the store. Update `useWebSocket` similarly (it currently appends the token as a query param).
6. **Remove `VITE_API_TOKEN`** from `.env.production` and `.env`. Add the compat shim. Update README.
7. **Lock button** in `SidebarNav.vue` (conditional on `mode !== 'none'`).

## Risks & open questions

- **WebCrypto availability over HTTP.** WebCrypto requires a secure context (HTTPS or `localhost`). Mode `passphrase` will not work over plain `http://` to a LAN IP. The mode chooser must detect `window.isSecureContext === false` and disable the passphrase option, falling back to `none` with a warning.
- **`localStorage` corruption** on multi-tab edits. The vault is rewritten on every change; use a `storage` event listener to refresh other tabs.
- **Migration story** if we later add Phase 2. Reserving `version: 1` in the vault schema and a `mode: 'oidc-proxy'` enum value so future schemas can extend without breaking old data.
- **`crypto.subtle` is async.** Every code path that resolves a token becomes async. Existing `useApi` is already async, so this is just a propagation cost.

## Acceptance criteria

- [ ] Panel boots with no `VITE_API_TOKEN`, presents the welcome flow.
- [ ] Choosing `none` lets the user immediately add a server (manual URL + token entry) and reach the dashboard.
- [ ] Choosing `passphrase` requires unlock on every cold load; tokens never appear unencrypted in `localStorage`.
- [ ] Wrong passphrase shows a clear error and does not partially mutate state.
- [ ] Lock button wipes the in-memory key and routes to `/unlock`.
- [ ] Idle auto-lock fires after the configured timeout.
- [ ] Switching modes in Settings re-encrypts every server token correctly.
- [ ] `useApi` and `useWebSocket` throw `AuthLockedError` when locked; router catches it and redirects.
- [ ] All new modules covered by Vitest unit tests (vault round-trip, store mode transitions, guard redirect logic).

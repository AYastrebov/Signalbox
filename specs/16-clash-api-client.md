# Spec 16 — Controller client hardening

**Status:** implemented ([#40](https://github.com/AYastrebov/shoes-panel/issues/40)) · **Priority:** P1 · **Difficulty:** S · **Depends on:** [15-shoes-pivot.md](15-shoes-pivot.md)

## Goal

Spec 15 shipped a working client (`useApi`, `useStream`, `streams.ts`). This spec closes the gaps that will hurt once more views use it:

- connection diagnostics an operator can act on;
- a single source of truth for each stream's status;
- tests for the reconnect and retargeting logic.

## Non-goals

- New views. Those are specs 17–20.
- Chunked (NDJSON) transport. Browsers can't set headers on a WebSocket, but `?token=` covers that, so WebSocket stays the only transport. Chunked is only worth adding if a reverse proxy in the wild strips upgrades. Revisit if that's reported.

## Scope

### 1. "Test connection" in the server form

`ServerForm` and `ServerSetup` get a **Test** button. It calls `GET /version` against the URL and secret as typed, before saving, and maps each failure to a sentence the operator can act on:

| Result | Message |
|---|---|
| 200 with `hello`/`version` | "Connected — shoes 0.3.6" (the `version` string as-is) |
| 401 | "Wrong secret." |
| 403 | "The controller refused this origin. Add `<panel origin>` to `cors_origins` in the `clash_api_address` entry, then restart shoes." |
| TypeError (fetch failed) with an `http:` URL from an `https:` page | "Mixed content: this panel is served over HTTPS and can't call an http:// controller. Put the controller behind TLS." |
| TypeError otherwise | "Can't reach the controller. Check the URL, and that `cors_origins` includes `<panel origin>` (CORS)." |
| 404 on `/version` | "Something answered, but it isn't a shoes controller." |

The panel origin is `window.location.origin`, shown verbatim so it can be pasted into the config.

Two more outcomes: a timeout (8 s) reads as unreachable, and any other status shows "The controller answered HTTP <n>: <message>."

**The 403 row is rarely seen from a browser.** shoes rejects a disallowed origin with a 403 that carries no `Access-Control-Allow-Origin` header (`src/clash_api/router.rs`, `auth.rs`), so the browser reports a network `TypeError` instead. In practice a refused origin lands on the "Can't reach… (CORS)" row; that's why that message names `cors_origins`. The 403 mapping stays for same-origin setups and reverse proxies. Verified against shoes 0.3.6.

The form test only exists in direct mode: hub mode has no server forms.

### 2. Stream status in the shell

Add a `useStreamHealth()` that summarises every live channel's `status` into one state: `open` / `reconnecting` / `error`. The sidebar footer badge, which shows "Mock Mode" or "Live" today, becomes:

- **Live:** every channel is open.
- **Reconnecting:** at least one channel is in backoff.
- **Offline:** the controller has been unreachable for 30 s or more.

As built, three more states fill the gaps: **Idle** (no stream is open, e.g. on Settings), **Connecting** (the first attempt) and **Error** (a channel stopped, see §3; the message shows under the badge). In mock mode the label is prefixed with "Mock ·". The badge is hidden below 768 px, as before.

Colour is always paired with text.

### 3. Auth failures stop the backoff loop

A WebSocket upgrade rejected with 401 shows in the browser as an immediate close. That's indistinguishable from a network blip, so the loop retries forever. Fix: after 3 consecutive closes that never reached `open`, probe `GET /version` with the header.

- On 401/403, set the channel to `error` with that message and stop retrying.
- Retry again only when the server entry changes.

This applies to direct mode. In hub mode the browser never holds the secret, and a dropped socket already re-checks the session through `confirmSignedOut()`.

### 4. Tests (Vitest, jsdom)

- `useStream`:
  - two consumers share one socket;
  - the last dispose closes it;
  - the backoff sequence is correct;
  - changing the active server resets state and reconnects;
  - frames from a superseded socket are ignored (the generation guard).
- `streams.ts`: the traffic reducer drops the initial `{0,0}` and caps history; the logs reducer caps at `LOG_HISTORY`.
- `mockFetch`: status codes for unknown routes and wrong methods. shoes has no 405: both are 404, and Mihomo-only controls are 501. `mock/__tests__/server.spec.ts` already pins this, so no new test was needed.

Use a fake WebSocket class injected through a small seam: `setSocketFactory()` in `useStream.ts`.

## Implementation steps

1. Add `testConnection(url, secret)` to `useApi`. It must not go through the server store, so it can test before saving.
2. Wire the Test button into `ServerForm` and `ServerSetup`.
3. Add `useStreamHealth` and update the sidebar badge.
4. Add the auth-failure probe to `useStream`.
5. Add the tests.

## Acceptance criteria

- [x] Each failure row above produces its message. Verify against a real shoes instance with and without a secret, and with a wrong origin.
- [x] Killing the controller flips the badge to Reconnecting. Restarting it flips back to Live within one backoff step.
- [x] A wrong secret ends in a clear error, not an endless reconnect.
- [ ] New tests pass in CI.

Verified locally against upstream shoes 0.3.6 with a headless browser: each reachable row produced its message (mixed content is covered by unit tests); a wrong secret stopped with "Wrong secret." after about 3.4 s; a killed controller went Reconnecting, then Offline after 30 s, then Live 16.5 s after restart (within the current backoff step).

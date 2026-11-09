# Spec 25 — Sidecar foundation

**Status:** implemented · **Priority:** P1 · **Difficulty:** XL · **Issue:** #33

Milestone 1 of [24-deep-integration.md](24-deep-integration.md) (§12). Detailed plan: [docs/superpowers/plans/2026-11-04-sidecar-foundation.md](../docs/superpowers/plans/2026-11-04-sidecar-foundation.md). Research: [research/shoes-runtime.md](research/shoes-runtime.md).

## Goal

A single host runs `shoes-admin` as a hub. It:

- supervises stock shoes as a child process;
- stores one admin account in SQLite;
- serves the panel under a random path over HTTPS;
- proxies the Phase 1 controller views (REST and live streams) to the local shoes controller;
- installs with Docker Compose or `install.sh`.

The frontend gains a hub mode, read from `config.json`: the browser vault, welcome and unlock flows are skipped, the user signs in with a cookie session, and the single implicit server is the hub's controller proxy. Direct mode (today's panel image) is unchanged.

## Non-goals

- Remote agents, config writes, TOTP, ACME, users, sharing.
- Encryption of secrets at rest. No secret other than password hashes enters the DB in this milestone. The controller secret lives in the `0600` files `shoes-admin.toml` and `main.yaml`.

## Implementation steps

1. Crate scaffold, config file and CI (plan Task 2)
2. SQLite and migrations (plan Task 3)
3. Accounts, sessions, audit and the `init` / `reset-password` commands (plan Task 4)
4. shoes supervisor (plan Task 5)
5. HTTP server, SPA under the panel path, TLS (plan Task 6)
6. Sign-in API, session extractor, rate limit, origin check (plan Task 7)
7. Status endpoint (plan Task 8)
8. Controller proxy (REST and WebSocket) (plan Task 9)
9. Frontend hub mode: mode detection, router base, endpoint (plan Task 10)
10. Frontend sign-in, guards and session expiry (plan Task 11)
11. Frontend settings and sidebar in hub mode (plan Task 12)
12. Docker image and Compose (plan Task 13)
13. Bare install script and systemd unit (plan Task 14)
14. Release artifacts and docs (plan Task 15)

## Acceptance criteria

- [x] A single host runs `shoes-admin` as a hub: it supervises stock shoes (pinned `v0.3.6`) as a child process, stores one admin account in SQLite, serves the panel under a random path over HTTPS, and proxies the controller (REST and WebSocket) to the local shoes controller.
- [x] It installs with Docker Compose and with `install.sh` (systemd). Image smoke test and `test-install.sh` pass locally; the install-script and multi-arch image jobs run in CI (`sidecar.yml`), and the release jobs (`sidecar-binary`, `package-sidecar`, `sidecar-image`) ran for v0.1.0.
- [x] The proxy strips `Origin`, `Cookie`, any client `Authorization` header and the `token` query parameter, then adds `Authorization: Bearer <secret>`; shoes never sees browser headers (tested).
- [x] A shoes that fails at startup (port taken, bad operator file) does not cause a tight restart loop: status shows `state: "exited"`, the restart count and the last stderr line, and the backoff caps at 30 s (tested).
- [x] `GET /<p>/settings` (and `GET /<p>/index.html`) returns index.html with `<base href="/<p>/">`; `GET /<p>` redirects 308 to `/<p>/`; static assets never fall back to index.html, and hidden files (any path component starting with `.`) are never served (tested). Nothing is served outside `/<p>/`.
- [x] Changing the password ends every other session; logout ends the current one; a cookie used afterwards gets a 401 (tested).
- [x] In hub mode a REST 401 sends the user to the login view with a `redirect` back; a WebSocket closed by session expiry stops reconnecting once `/auth/me` returns 401, and redirects too (tested).
- [x] Direct mode is unchanged; `npm test` and `npm run build` pass.

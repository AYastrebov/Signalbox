# Spec 02 — Docker Image Builds (GitHub Actions → GHCR)

**Status:** implemented · **Priority:** P0 · **Difficulty:** S

> **Note (2026-10-12):** shipped while this panel targeted docker-amneziawg. The implementation is backend-agnostic and carried over to shoes unchanged; AWG-specific wording below is historical.

## Goal

The panel ships as a static `dist/` bundle today. Operators want a one-command deployment: `docker run ghcr.io/ayastrebov/docker-amneziawg-web-panel:latest`. This spec defines the CI workflow that builds, tags, and publishes those images.

## Non-goals

- Embedding the panel inside the `docker-amneziawg` container. The panel ships separately to keep API and UI release cycles independent.
- Serving the API and the panel from the same hostname out of the box. Reverse-proxy guidance lives in the README, not in the image.
- Building binaries for non-Docker hosts.

## Image design

### Two-stage build

The `Dockerfile` (new, repo root) has two stages:

1. **`builder`** — `node:24-alpine`, runs `npm ci && npm run build` against `frontend/`. Output: `frontend/dist/`.
2. **`runtime`** — `nginx:1.29-alpine` with a custom `nginx.conf` that serves `/usr/share/nginx/html` and falls back to `/index.html` for SPA routing.

Why nginx instead of Caddy/static-web-server: smallest image, well-known, gzip/brotli built-in, easy to swap with a reverse proxy in front.

### Runtime configuration via env vars

Vite bakes env vars at build time, so the image needs an entry-point shim that rewrites a small `config.json` at container start. Approach:

- Build the SPA with placeholders: `VITE_API_URL=__API_URL__`, `VITE_MOCK=false`, `VITE_AUTH_MODE=__AUTH_MODE__`.
- Ship a tiny `docker-entrypoint.sh` that runs `envsubst` on a template `/etc/nginx/templates/config.json.template` → `/usr/share/nginx/html/config.json` before exec'ing nginx.
- The SPA reads `/config.json` on boot (new `src/lib/runtime-config.ts`) and overlays it onto `import.meta.env`. Without this, every config change requires a rebuild.

Recognized env vars:

| Var | Default | Notes |
|---|---|---|
| `PANEL_API_URL` | empty | Default API URL preloaded in the server registry. Empty means user adds servers manually. |
| `PANEL_AUTH_MODE` | empty | `none` / `passphrase` to force mode at deploy time (see `01-auth.md`). |
| `PANEL_BASE_PATH` | `/` | Sub-path mount for reverse proxies (`/panel/`). |
| `PANEL_PORT` | `80` | nginx listen port inside the container. |

These map 1:1 to runtime fields the SPA consumes; no rebuild needed when they change.

### Multi-arch

Targets: `linux/amd64`, `linux/arm64`. Same set as `docker-amneziawg`. Use `docker/setup-qemu-action` + `docker/setup-buildx-action`.

### Image tags

| Trigger | Tags |
|---|---|
| Push to `master` | `edge`, `master-<short-sha>` |
| Tag `v*.*.*` | `latest`, `<full-version>`, `<major>.<minor>`, `<major>` |
| Pull request | `pr-<number>` (only when the PR is from the same repo, no GHCR push for forks — build only) |

Mirrors the convention in `docker-amneziawg/.github/workflows/docker-build.yml`.

### Image labels

Standard OCI labels populated from build metadata:

- `org.opencontainers.image.source` → repo URL
- `org.opencontainers.image.revision` → commit SHA
- `org.opencontainers.image.version` → release tag or `edge`
- `org.opencontainers.image.title` → `docker-amneziawg-web-panel`
- `org.opencontainers.image.description` → one-liner from README
- `org.opencontainers.image.licenses` → `MIT`

Set via `docker/metadata-action`.

## Workflow file

Path: `.github/workflows/docker-build.yml` (new — no `.github/` exists in this repo yet).

Triggers:

```yaml
on:
  push:
    branches: [master]
    tags: ['v*.*.*']
  pull_request:
    branches: [master]
  workflow_dispatch:
```

Jobs:

### `lint-and-typecheck`

Runs on every trigger. Pulls Node 24, `npm ci`, runs `npm run build` (which already includes `vue-tsc --noEmit`). Output cached for the `build-and-push` job to reuse via `actions/cache`. Optional `npm run lint` once ESLint is configured (tracked separately).

### `build-and-push`

`needs: [lint-and-typecheck]`. Steps:

1. `actions/checkout@v4`
2. `docker/setup-qemu-action@v3`
3. `docker/setup-buildx-action@v3`
4. `docker/login-action@v3` — only when `github.event_name != 'pull_request'` or `github.event.pull_request.head.repo.full_name == github.repository`.
5. `docker/metadata-action@v5` to compute tags and labels.
6. `docker/build-push-action@v5` with `platforms: linux/amd64,linux/arm64`, GHA cache (`type=gha`), `push: ${{ github.event_name != 'pull_request' || same-repo }}`.

Permissions:

```yaml
permissions:
  contents: read
  packages: write
  id-token: write
```

`id-token: write` is needed for the cosign signing step below.

### `sign` (optional, gated behind `if: github.event_name != 'pull_request'`)

Uses `sigstore/cosign-installer` + keyless OIDC signing. Signature lands alongside the image in GHCR. Worth adding because the panel ships executable JS that talks to a VPN server — supply-chain attestation matters to security-conscious operators.

## Files to add

```
.github/
  workflows/
    docker-build.yml
  dependabot.yml          (weekly bumps for actions and npm)
Dockerfile
.dockerignore
nginx.conf
docker-entrypoint.sh
config.json.template
```

`.dockerignore`: exclude `node_modules`, `dist`, `.git`, `specs`, `*.md` except `README.md`, the `.claude/` skill bundle.

## SPA changes required to consume runtime config

Single new module:

```
src/lib/runtime-config.ts
```

Pseudocode:

```ts
type RuntimeConfig = {
  apiUrl?: string
  authMode?: 'none' | 'passphrase'
  basePath?: string
}

let cached: RuntimeConfig | null = null
export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  if (cached) return cached
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' })
    cached = res.ok ? await res.json() : {}
  } catch {
    cached = {}
  }
  return cached
}
```

`main.ts` calls `loadRuntimeConfig()` before mounting the app and stashes the result on a Pinia store (`useRuntimeConfigStore`) that auth, settings, and the API client read from.

Dev mode (`VITE_MOCK=true`) skips the fetch and uses `import.meta.env` values, so `npm run dev` behavior is unchanged.

## Verification

Local smoke test before merge:

```bash
docker buildx build --platform linux/amd64 --load -t panel:test .
docker run --rm -p 8080:80 \
  -e PANEL_API_URL=http://localhost:8081 \
  -e PANEL_AUTH_MODE=none \
  panel:test
curl -fsSL http://localhost:8080/ | grep -q "<title>"
curl -fsSL http://localhost:8080/config.json | jq -e '.apiUrl == "http://localhost:8081"'
```

In CI, the workflow itself acts as the smoke test — `docker/build-push-action` fails the job on any build error. Add an explicit `docker run` step after the build that hits `/` and `/config.json` against the built image (loaded with `load: true` for single-arch on a PR; skip for the matrix multi-arch publish).

## Risks & open questions

- **CORS is the deployment's job, not the image's.** The docker-amneziawg API doesn't set CORS headers itself (per `docker-amneziawg/API.md` § Deployment notes). Operators serving the panel and the API on different origins must put a reverse proxy in front and add the headers there. The panel README ships a copy-pasteable nginx + Caddy snippet; the image itself stays origin-agnostic.
- **Runtime-config approach vs. multiple builds.** Building once and templating at runtime is simpler than baking N flavors of the image. The tradeoff: dev (`import.meta.env`) and prod (`/config.json`) read config from different sources. The `loadRuntimeConfig` shim hides that, but contributors need to know.
- **Cache invalidation for `/config.json`.** Operators who change env vars on a running container need to restart it (entrypoint regenerates the file). Document this.
- **First-time GHCR push permissions.** The repo owner must enable "Inherit access from source repository" on the GHCR package after the first push, otherwise it stays private.
- **No backend health check in the image.** Adding `HEALTHCHECK CMD wget -q -O- http://localhost/ || exit 1` is enough — no API roundtrip from the image itself.

## Acceptance criteria

- [ ] `.github/workflows/docker-build.yml` builds on push, PR, and tag.
- [ ] Image is `linux/amd64` and `linux/arm64`.
- [ ] Tags follow the table above on each trigger.
- [ ] Image runs with no env vars and shows the welcome screen.
- [ ] Setting `PANEL_API_URL` at run-time is picked up by the SPA without a rebuild.
- [ ] Image size under 50 MB compressed (nginx-alpine baseline + bundled SPA assets).
- [ ] OCI labels populated; cosign signature attached on non-PR builds.
- [ ] README in the panel repo gets a "Run with Docker" section pointing at `ghcr.io/ayastrebov/docker-amneziawg-web-panel`.

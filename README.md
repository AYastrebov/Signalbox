# shoes-panel

Web UI for [shoes](https://github.com/AYastrebov/shoes), the multi-protocol proxy server. Watch traffic, listeners and connections on one or more shoes instances from the browser.

Vue 3 and TypeScript. The panel talks to shoes' Clash-compatible controller (the `clash_api` block). It runs standalone with a built-in mock controller if you just want to work on the UI.

![GitHub Release](https://img.shields.io/github/v/release/AYastrebov/shoes-panel)

> **Status:** Phase 1, read-only. Config editing, users and share links come later through a `shoes-admin` sidecar. See [ROADMAP.md](ROADMAP.md).

## What's in it

- Live dashboard
  - Traffic card: current up/down rate, session totals, and a 2-minute chart streamed from `/traffic`
  - Instance card: shoes version, controller address, memory (RSS), open and untracked connections, log level, TUN state
  - Active listeners: open connections grouped by the inbound that accepted them
- Multi-server registry: add several controllers and switch between them. Live streams reconnect to the new server on switch.
- Optional passphrase mode: secrets are encrypted in the browser (WebCrypto, AES-GCM) and unlocked once per session
- Dark and light themes (or follow the OS), remembered between sessions
- Mock mode: an in-browser stand-in for the controller, so the UI runs without a shoes instance

## Run with Docker

Images are published to GitHub Container Registry for every release, for `linux/amd64` and `linux/arm64`:

```bash
docker run -d \
  --name shoes-panel \
  -p 8080:80 \
  ghcr.io/ayastrebov/shoes-panel:latest
```

Open `http://localhost:8080`. On first visit you pick an auth mode (none or passphrase) and add a server: a name, the controller URL, and the `clash_api.secret`.

### Environment variables

The entrypoint writes these into `/config.json` at container start, so you don't need to rebuild.

| Variable | Default | Description |
|---|---|---|
| `PANEL_API_URL` | empty | Default controller URL. Today it only pre-registers a server when the image was also built with `VITE_API_TOKEN`, which the published image is not; leave it empty and add servers in the UI. |
| `PANEL_AUTH_MODE` | empty | Force the auth mode: `none` or `passphrase`. Empty lets the user choose. |
| `PANEL_BASE_PATH` | `/` | Written to `config.json` as `basePath`. Not yet applied by the router, so serve the panel at the root of its origin for now. |
| `PANEL_PORT` | `80` | Port nginx listens on inside the container. |

### Verify the image signature

Every release image is signed with cosign:

```bash
cosign verify ghcr.io/ayastrebov/shoes-panel:<version> \
  --certificate-identity https://github.com/AYastrebov/shoes-panel/.github/workflows/docker-build-reusable.yml@refs/tags/v<version> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Setting up shoes

shoes must be built with the `clash-api` Cargo feature (`cargo build --release --features clash-api`). The release binaries published today are built without features, so they have no controller. Its config also needs a controller block:

```yaml
- clash_api:
    listen: 0.0.0.0:9090
    secret: "change-me"                          # required unless listen is loopback
    allow_origins: ["https://panel.example.com"] # optional, see below
```

The controller is strict about browsers. The rules that matter for the panel:

- **If the panel is served from a different origin than the controller, set a `secret`.** Without one, the controller only accepts requests whose Host is loopback (or the listen IP) and whose Origin is listed or equal to `http://<Host>`. Anything else gets 403.
- With a secret set, leave `allow_origins` empty to allow any origin (`Access-Control-Allow-Origin: *`), or list the panel's exact origin to lock it down.
- The controller speaks plain HTTP. If the panel is served over HTTPS, put the controller behind a TLS reverse proxy too, or the browser blocks it as mixed content.
- REST calls send the secret as `Authorization: Bearer <secret>`. WebSocket streams send it as `?token=<secret>`, since browsers can't set headers on a WebSocket handshake.

The full controller reference (routes, CORS table, stream formats, differences from mihomo) is in [`.claude/skills/shoes-panel/references/clash-api.md`](.claude/skills/shoes-panel/references/clash-api.md).

## Development

```bash
cd frontend
npm install
npm run dev     # http://localhost:5173 with mock data
npm test        # vitest
npm run build   # type-check (vue-tsc) + production build into frontend/dist/
```

`frontend/.env` sets `VITE_MOCK=true`, so the dev server runs against the mock controller. To point it at a real shoes instance:

```bash
VITE_MOCK=false npm run dev
```

You'll go through the welcome flow and add the controller URL and secret there. For local development, a `clash_api` listening on `127.0.0.1:9090` works without a secret, because loopback passes the controller's browser guard.

## Project layout

```
.
├── Dockerfile, docker-entrypoint.sh,     nginx image; PANEL_* env vars → /config.json
│   config.json.template, nginx.conf
├── specs/                                Numbered feature specs (archive/ holds the AWG-era ones)
├── ROADMAP.md
└── frontend/
    ├── .env                              VITE_MOCK=true for development
    ├── .env.production                   Build-time defaults for the Docker image
    └── src/
        ├── assets/main.css               Theme tokens, global page chrome, animations
        ├── components/
        │   ├── auth/                     Welcome and unlock flows
        │   ├── common/                   DataCard, BrandMark, StatusBadge, TrafficDisplay
        │   ├── dashboard/                TrafficCard, TrafficChart, InstanceCard, ListenersCard
        │   ├── settings/                 Servers, authentication, appearance, about
        │   └── sidebar/                  SidebarNav
        ├── composables/                  useApi (REST), useStream + streams (WebSocket), useNow, useTheme
        ├── lib/                          Runtime config, passphrase vault, storage migrations
        ├── mock/                         Mock controller (data.ts + server.ts)
        ├── router/                       Routes: /, /settings, /welcome, /unlock
        ├── stores/                       Pinia: auth, server, settings
        ├── types/api.ts                  Controller types, field names as shoes serializes them
        ├── utils/                        Formatting and log-payload parsing
        └── views/                        DashboardView, SettingsView, WelcomeView, UnlockView
```

## Tech stack

| What | Notes |
|---|---|
| Vue 3, Composition API | `<script setup lang="ts">` throughout |
| TypeScript | Controller types in `src/types/api.ts` |
| Vite 8 | Dev server and build |
| Vue Router 5 | Lazy-loaded routes |
| Pinia 3 | Auth, server registry and settings stores |
| Vitest | Unit tests (`npm test`) |
| CSS custom properties | Dark/light themes, no component library |

IBM Plex Mono for data, Outfit for UI text, chartreuse on near-black (dark green on off-white in light mode).

## Roadmap

See [ROADMAP.md](ROADMAP.md). Each planned feature has a numbered spec in [`specs/`](specs/), starting with [`specs/15-shoes-pivot.md`](specs/15-shoes-pivot.md).

## License

MIT. See [LICENSE](LICENSE).

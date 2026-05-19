# AmneziaWG Web Panel

Web UI for [docker-amneziawg](https://github.com/AYastrebov/docker-amneziawg) VPN containers. Monitor peers, grab configs, check traffic and system health.

Vue 3, TypeScript, talks to the container's REST API. Runs standalone with mock data if you just want to work on the UI.

![GitHub Release](https://img.shields.io/github/v/release/AYastrebov/docker-amneziawg-web-panel)
![Dark theme](https://img.shields.io/badge/theme-dark-0a0e17) ![Light theme](https://img.shields.io/badge/theme-light-f0f2f5)

## What's in it

- Dashboard: server info, live tunnel stats over WebSocket, CPU/RAM/swap/disk gauges
- Peers list with online/offline indicators, traffic counters, last handshake
- Peer detail page: config viewer, `.conf` download, QR code for the AmneziaVPN app
- Dark and light themes, remembered between sessions
- Mock API baked in so you can work on the UI without a running VPN server

## Getting started

```bash
cd frontend
npm install
npm run dev
```

Opens at [http://localhost:5173](http://localhost:5173) with mock data. No backend needed.

### Connecting to a real container

Make sure the container has `USE_API=true` and port 8081 exposed.

In development you can still point the panel at a live API:

```bash
VITE_MOCK=false npm run dev
```

The first time you open the panel you'll be asked to choose an authentication mode and add your server URL + API token. The token is generated on first container start and printed in the logs (also saved at `/config/server/api_token` inside the container).

For backwards compatibility, setting `VITE_API_URL` and `VITE_API_TOKEN` at build time will auto-register a single server on first boot.

## Project layout

```
frontend/
├── src/
│   ├── composables/     State and API logic (useApi, useWebSocket, useTheme)
│   ├── components/
│   │   ├── common/      Shared pieces: DataCard, StatusBadge, TrafficDisplay
│   │   ├── dashboard/   Server info, tunnel stats, system gauges
│   │   ├── peers/       Peer card for the grid view
│   │   └── sidebar/     Navigation and theme toggle
│   ├── views/           Route-level pages (Dashboard, Peers, Peer Detail)
│   ├── mock/            Mock API server and test data
│   ├── types/           TypeScript interfaces matching the Go API
│   └── utils/           Formatting helpers (bytes, uptime, etc.)
├── .env                 VITE_MOCK=true by default
└── .env.production      Template for real API connection
```

## Tech stack

| What | Why |
|---|---|
| Vue 3 + Composition API | Reactive UI with typed composables |
| TypeScript | Type errors surface before runtime, especially around API contracts |
| Vite | Quick dev server, quick builds |
| Vue Router 4 | Three routes, all lazy-loaded |
| CSS custom properties | Dark/light theme switching without a runtime CSS-in-JS library |

No component library. Custom CSS with IBM Plex Mono for data, Outfit for headings, teal on dark charcoal (or whites in light mode).

## API compatibility

The panel expects the REST API from the [feat/api branch](https://github.com/AYastrebov/docker-amneziawg/tree/feat/api) of docker-amneziawg. Endpoints used:

| Endpoint | What for |
|---|---|
| `GET /api/v1/server` | Server mode, version, AWG params |
| `GET /api/v1/tunnels` | Live tunnel stats |
| `GET /api/v1/peers` | Peer list |
| `GET /api/v1/peers/:id` | Single peer detail with stats |
| `GET /api/v1/peers/:id/config` | Download `.conf` file |
| `GET /api/v1/peers/:id/qr` | QR code PNG |
| `WS /api/v1/ws/stats` | Real-time stats stream (2s interval) |

All endpoints except `/health` need a Bearer token in the `Authorization` header.

## Building for production

```bash
cd frontend
npm run build
```

Output goes to `frontend/dist/`. Serve it with any static file server, or mount it into the docker-amneziawg container behind the API reverse proxy.

## Run with Docker

The image is published to GitHub Container Registry for every release:

```bash
docker run -d \
  --name awg-panel \
  -p 8080:80 \
  -e PANEL_API_URL=http://your-amneziawg-api:8081 \
  ghcr.io/ayastrebov/docker-amneziawg-web-panel:latest
```

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `PANEL_API_URL` | — | Default API URL preloaded in the server registry. Leave empty to let users add servers manually. |
| `PANEL_AUTH_MODE` | — | Force auth mode: `none` or `passphrase`. |
| `PANEL_BASE_PATH` | `/` | Sub-path when running behind a reverse proxy. |
| `PANEL_PORT` | `80` | nginx listen port inside the container. |

### Multi-arch

Images are built for `linux/amd64` and `linux/arm64`.

### Verify the image signature

Every release image is signed with cosign:

```bash
cosign verify ghcr.io/ayastrebov/docker-amneziawg-web-panel:latest \
  --certificate-identity https://github.com/AYastrebov/docker-amneziawg-web-panel/.github/workflows/docker-build-reusable.yml@refs/tags/v0.1.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## License

MIT. See [LICENSE](LICENSE).

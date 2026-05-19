# AmneziaWG Web Panel

Web UI for [docker-amneziawg](https://github.com/AYastrebov/docker-amneziawg) VPN containers. Monitor peers, grab configs, check traffic and system health.

Vue 3, TypeScript, talks to the container's REST API. Runs standalone with mock data if you just want to work on the UI.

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

## License

MIT. See [LICENSE](LICENSE).

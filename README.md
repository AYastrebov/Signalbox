# shoes-panel

Web UI for [shoes](https://github.com/cfal/shoes) ([docs](https://shoes-rs.github.io/)), the multi-protocol proxy server. Watch traffic, listeners and connections on one or more shoes instances from the browser.

Vue 3 and TypeScript. The panel talks to shoes' Clash-compatible controller (the `clash_api` block). It runs standalone with a built-in mock controller if you just want to work on the UI.

![GitHub Release](https://img.shields.io/github/v/release/AYastrebov/shoes-panel)

> **Status:** Phase 1 (read-only dashboard) plus the `shoes-admin` sidecar: install, sign-in, a supervised shoes, a checked and revisioned YAML editor, and forms for the listener protocols of shoes 0.3.8 (all but `sudoku_mask`), exits (client groups, and routing a listener through an exit or a chain of exits), routing and DNS, certificates and global settings. Listeners have share links, AmneziaWG listeners have clients with QR codes, and there is an API with an MCP server. People get access of their own as users, with an expiry and a quota, and the panel shows how much each one uses. See [ROADMAP.md](ROADMAP.md).

## What's in it

- Live dashboard
  - Traffic card: current up/down rate, session totals, peak and average, and a 2-minute chart streamed from `/traffic` with a hover crosshair
  - Instance card: shoes version, controller address, memory (RSS), open connections, config generation (goes up on every reload), log level
  - Route flow: live listener → group → exit diagram sized by bytes/s or connections, idle listeners included. Every node opens the Connections view filtered to it; ranked lists on phones
  - Top destinations: the busiest hosts right now and the exit they leave through
- Connections: a live table of every open connection with its listener, rule → group → exit route, per-connection rates, totals and age. Filters and sort live in the URL; pause, a details drawer with setup notes and raw JSON, close one or close all (typed confirmation). Cards on phones; virtualized past 200 rows
- Proxies: group cards with selector switching, URL-test health and latency tests (per member or per group, at most 8 at once), exits with live traffic; Rules: rules per listener with live hits and search
- Logs: a live tail of shoes' log stream with a level filter, search, follow-tail, pause and wrap; addresses in a line open the matching connections
- Listeners (hub mode): add, edit, disable, reorder and delete listeners from forms and presets for the common protocols, with generated keys; adopt a listener from the YAML editor or move it back. Mock: `VITE_MOCK_HUB=true`
- Routing (hub mode): rule groups (rules, or rule-set files on the hub's disk) and DNS groups (blank or from the Cloudflare, Google, Quad9 and fake IP presets), with the entries that use each; **Reload shoes** reads replaced rule-set files again
- Certificates (hub mode): certificate sources (a certificate and key on disk, or ACME with Let's Encrypt and its terms fetched for you) and PEMs, with the listeners that use each; TLS targets and QUIC listeners pick a source or a certificate and key, with PEM names offered
- Global (hub mode): the process-wide limits (connections, streams, UDP destinations, QUIC sizes in KiB or MiB, the drain time after a reload) and a switch that remembers selector picks across restarts
- "Test connection" in the server forms explains wrong secrets, CORS and mixed content; the sidebar badge shows stream health
- Multi-server registry: add several controllers and switch between them. Live streams reconnect to the new server on switch.
- Optional passphrase mode: secrets are encrypted in the browser (WebCrypto, AES-GCM) and unlocked once per session
- Dark and light themes (or follow the OS), remembered between sessions
- Mock mode: an in-browser stand-in for the controller, so the UI runs without a shoes instance (`VITE_MOCK_CONNECTIONS=4000` load-tests the Connections view, `VITE_MOCK_LOG_RATE=50` the Logs view)

## Run with Docker

Images are published to GitHub Container Registry for every release, for `linux/amd64` and `linux/arm64`:

```bash
docker run -d \
  --name shoes-panel \
  -p 8080:80 \
  ghcr.io/ayastrebov/shoes-panel:latest
```

Open `http://localhost:8080`. On first visit you pick an auth mode (none or passphrase) and add a server: a name, the controller URL, and the controller's `secret`.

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

## Install with shoes-admin

`shoes-admin` is a small Rust sidecar. It runs shoes (pinned to [panel-0.3.8-4](https://github.com/AYastrebov/shoes/releases/tag/panel-0.3.8-4): upstream shoes with AmneziaWG, Phobos, WireGuard listeners that survive reloads, traffic totals per listener and WireGuard client, and ending one user's connections) as a child process, keeps one admin account in SQLite, serves this panel over HTTPS under a random URL path, and proxies the shoes controller so the controller secret never reaches the browser. Linux x86_64 and aarch64.

### Docker Compose

On a Linux server with Docker and its Compose plugin, put the release's `compose.yaml` in a folder of its own and start it (releases have the file from 0.4.3 on; until then it's `deploy/compose.yaml` in this repository):

```bash
mkdir shoes-panel && cd shoes-panel
curl -fsSLO https://github.com/AYastrebov/shoes-panel/releases/latest/download/compose.yaml
docker compose up -d
docker compose logs shoes-admin
```

While the repository is private, download with `gh release download -R AYastrebov/shoes-panel -p compose.yaml`, and first run `docker login ghcr.io` with a token that has `read:packages`.

The first start creates the config and the admin account. Look for this block in the log:

```
shoes-admin initialized.
Panel:    https://<host>:8443/<random-path>/
Username: admin
Password: <20 characters>          (shown once)
TLS SHA-256 fingerprint: <fingerprint>
```

It stays in the container's log, so change the password after signing in. If it's lost, `docker compose exec shoes-admin shoes-admin reset-password` makes a new one.

The container uses the host's network, so a listener you add is reachable at once; let its port and the panel's (TCP 8443) through your firewall. It runs as an unprivileged user with a read-only filesystem, and may do nothing special but open ports below 1024. The image is `ghcr.io/ayastrebov/shoes-admin` (`linux/amd64`, `linux/arm64`, signed with cosign).

**Settings** go in a `.env` file beside `compose.yaml`; [`env.example`](deploy/env.example) lists them. Anything else goes in a `compose.override.yaml`, which Compose reads on its own.

**Upgrade.** A release's `compose.yaml` is pinned to that release. Set the new one in `.env` (`SHOES_ADMIN_VERSION=0.4.4`), or download the new file, then:

```bash
docker compose pull && docker compose up -d
```

This restarts shoes, which cuts off its clients for a moment. Coming from 0.4.2 or older, put `COMPOSE_PROJECT_NAME=deploy` in `.env` before the first start with the new file, or the panel starts empty: the volumes used to be named after the `deploy` folder.

**Back up.** The archive holds every key and password, so keep it safe:

```bash
docker compose stop
docker run --rm -v shoes-panel_shoes-admin-data:/data:ro -v shoes-panel_shoes-config:/config:ro -v "$PWD":/backup \
  alpine sh -c 'umask 077; tar -czf /backup/shoes-panel.tar.gz /data /config'
docker compose start
```

To restore it on a new server, with `compose.yaml` and the archive in the folder:

```bash
docker compose create
docker run --rm -v shoes-panel_shoes-admin-data:/data -v shoes-panel_shoes-config:/config -v "$PWD":/backup:ro \
  alpine tar -xzf /backup/shoes-panel.tar.gz -C /
docker compose up -d
```

**Remove.** `docker compose down` keeps the data; `docker compose down -v` deletes it.

**Host folders instead of volumes.** The container's user, uid and gid 65532, must own them:

```bash
sudo install -d -m 0700 -o 65532 -g 65532 /srv/shoes-admin/data /srv/shoes-admin/config
```

```yaml
# compose.override.yaml (with SELinux, add :Z to each line)
services:
  shoes-admin:
    volumes:
      - /srv/shoes-admin/data:/var/lib/shoes-admin
      - /srv/shoes-admin/config:/etc/shoes
```

**Docker Desktop.** To try the panel there, add [`compose.bridge.yaml`](deploy/compose.bridge.yaml) and put `COMPOSE_FILE=compose.yaml:compose.bridge.yaml` in `.env`. The panel is then at `https://localhost:8443/<random-path>/`, and only listeners on ports 20000 to 20009 are reachable.

**From a checkout,** in `deploy/`: `docker compose -f compose.yaml -f compose.build.yaml up -d --build`.

### Bare install (systemd)

```bash
curl -fsSL https://github.com/AYastrebov/shoes-panel/releases/latest/download/install.sh | sudo sh
```

Pass flags after `-s --`, for example `... | sudo sh -s -- --listen 0.0.0.0:9443`:

| Flag | Effect |
|---|---|
| `--listen ADDR` | Panel address, first install only. Default `0.0.0.0:8443`. Once a config exists it is ignored with a warning; to move the panel later, set `listen` in `/var/lib/shoes-admin/shoes-admin.toml` and restart `shoes-admin`. |
| `--upgrade` | Replace the binaries and restart the service; keeps your data and config. |
| `--uninstall` | Remove the service and binaries; keeps `/var/lib/shoes-admin` and `/etc/shoes`. |
| `--uninstall --purge` | Also delete the data, the config files it wrote and the `shoes` user if it created it. |
| `--no-systemd` | Install the unit but do not enable or start it. |

The script verifies the pinned shoes release and the shoes-admin tarball against their SHA-256 checksums, refuses a tarball with an absolute path, a `..` path or a link out of its folder, creates the `shoes` system user (in an existing `shoes` group if there is one, which `--purge` then keeps), runs `init` (it prints the same block as above) and starts the `shoes-admin` service. Running it again without `--upgrade` restarts a running service only if a binary or the unit changed. shoes' licence files go to `/usr/local/share/licenses/shoes/`. It refuses to take over a non-empty `/etc/shoes`, or a `/usr/local/bin/shoes`, `/usr/local/bin/shoes-admin`, `/usr/local/share/licenses/shoes` or `shoes-admin.service` unit it did not install, and records what it created in the root-owned `/var/lib/shoes-admin-installer/installed` so uninstall removes only that. Logs: `journalctl -u shoes-admin`. Lost the password? Run `sudo -u shoes shoes-admin reset-password`.

### Upgrading and going back

An upgrade that changes the hub's database schema first copies `admin.db` to `admin.db.pre-v<N>` (N is the schema version it upgrades from) next to it in `/var/lib/shoes-admin`, and keeps the newest three copies. A shoes-admin refuses to start, or to reset the password, on a database newer than it knows, and the error names both versions. To go back to an older release after such an upgrade, stop the service, put the old binary (or image tag) back, and restore the matching copy: `admin.db.pre-v<N>` becomes `admin.db`, and `admin.db-wal` and `admin.db-shm` are deleted. Changes made in the panel since the upgrade are lost.

### First sign-in

Open the `Panel:` URL from the log, sign in as `admin` with the printed password, and change the password under Settings > Account. The path in the URL is random on purpose: any other path on that port returns an empty 404.

### Self-signed certificate

Unless you configure your own certificate, `init` generates a self-signed one, so the browser warns on first visit. Compare the SHA-256 fingerprint in the certificate details with the `TLS SHA-256 fingerprint:` line from `init` before you accept it. The server falls back to plain HTTP only when the listen address is loopback, or when you pass `--insecure-http` to `shoes-admin init`.

### Listeners

In hub mode the **Listeners** page (under **Configure**) lists every listener shoes runs, whether it came from the panel, the YAML editor or `main.yaml`, with its protocol, address and live connection count. **Add listener** starts from a preset (VLESS + Reality + Vision, AmneziaWG, Hysteria2, TUIC v5, Trojan + TLS, Shadowsocks 2022, AnyTLS, SOCKS5, HTTP), an empty form for any server protocol shoes 0.3.7 has (VLESS, Hysteria2, TUIC, Trojan, Shadowsocks, AnyTLS, SOCKS, HTTP, Mixed, VMess, Snell, NaiveProxy, WireGuard, Port forward, and the WebSocket and XHTTP wrappers), a WireGuard or AmneziaWG server's own `.conf`, or a TUN device. TLS listeners take TLS, Reality and ShadowTLS targets, and a wrapper offers only the protocols shoes accepts inside it. Keys, UUIDs and passwords are generated, and the address gets a free port. A WireGuard listener's **Clients** adds people's devices by name: the hub makes each one's keys and shows its config as a QR code or a `.conf` file for the WireGuard or AmneziaWG app. An imported server, such as docker-amneziawg's, brings its clients along, and they keep the configs they have. Its **AmneziaWG** switch generates the values that hide the tunnel from networks that block WireGuard, and **Addresses clients can't reach** keeps clients off the server's localhost and private networks. Each listener's routing is everything direct, block everything, a rule group, or your own rules in YAML, and its DNS is the system resolver, a DNS group, or YAML. Hysteria2, TUIC, Trojan and AnyTLS need a TLS certificate, which the panel can't make: fill in the flagged field. The Reality preset borrows `www.google.com` as its target; choose a site of your own. A listener's **Share…** gives a QR code and a link per credential for the address your clients reach the server by, made by the hub in the formats client apps import (VLESS, Trojan, AnyTLS, Shadowsocks, Hysteria2, TUIC, SOCKS5, HTTP).

Saving goes through the same review, check and apply as the Config page. You can disable, enable, reorder and delete listeners. **Adopt** turns a listener you wrote in the YAML editor into a form-managed one (the comments directly above it and inside it are dropped), and **Edit as YAML** moves it back. Fields a form doesn't know stay in its "Other fields" box. An unsaved form is kept in your browser for 24 hours, passwords and keys included; signing out clears it.

### Users

A **user** is a person with access of their own. **Share with users…**, in a listener's More menu, opens it to everyone on the **Users** page. Adding someone there shows their config or link as a QR code. You can set the last day of their access and a quota, choose which listeners they may use, disable them, delete them, or give them new keys and passwords, and the others stay connected (except on Hysteria2, TUIC and other QUIC listeners, where each such change briefly disconnects everyone).

- **A WireGuard or AmneziaWG listener** takes users as clients, all on its one port, each config for one device. The clients it has can become users, and keep the configs they have.
- **A WebSocket listener**, with or without TLS, can keep its one port and give each user a secret path and a password of their own. Links you gave out before stop working while it's shared.
- **Any other listener** is copied for each user, with a password and a port of their own. You choose the range of ports, and open it in the server's firewall. While the listener is shared it doesn't run itself, so links you gave out before stop working.

**Usage:** each person's row shows what they downloaded and uploaded in the last 30 days. Open it for the last day, week or year, and for how much went through each listener. The hub keeps a year of it.

A **quota** is how much someone may download and upload together: in total, or per day, week or month. Who uses theirs up is cut off, within half a minute or so, until it starts again at midnight UTC (on Mondays, or on the 1st) or you raise it. **Select** on the Users page adds days or quota to several people at once, or deletes them.

Users aren't part of the config's history. Changing one makes no revision, and restoring a revision neither brings back a deleted user nor removes one.

### Editing the config

In hub mode the **Config** page edits the part of shoes' config that the panel owns. It is a YAML editor for advanced scenarios: anything you would rather type than click, or that the forms don't cover yet. Completion and hover help come from a schema of the shoes the hub runs, and the schema only gives hints: `shoes check` decides.

shoes runs two files. `main.yaml` holds the controller entry, is written by `init` and is shown read-only (the secret is hidden). `panel.shoes.yaml` is rendered by shoes-admin from the listeners, exits, groups and certificates you manage on the Listeners, Exits, Routing, Certificates and Global pages and your text in the editor. Don't edit it by hand.

Apply opens a review with a diff and says whether shoes reloads or restarts (a reload drops the sessions of every QUIC and TUN listener, and of a WireGuard listener whose own settings changed). Then the hub:

1. checks the candidate with `shoes check`;
2. swaps the file and reloads shoes with SIGHUP (or restarts it when the change needs that);
3. waits for shoes to say it is ready, up to 30 seconds;
4. puts the previous file back if shoes refuses the change.

The outcome is one of:

- **Applied:** shoes confirmed the new config.
- **Unchanged:** the text renders to what is already live; nothing was recorded.
- **Check failed:** `shoes check` refused it. Nothing changed; the problems are listed with their lines.
- **Rejected** or **Failed, restored:** shoes could not start the new config (a port already in use, for example). The previous file is back and shoes runs it again.
- **Unconfirmed:** shoes did not answer within 30 seconds. It may be running the new config, so look at Logs.

If someone edits `panel.shoes.yaml` on disk, the page shows a drift banner and Apply stays locked until you choose **Check and apply the file on disk** or **Overwrite with revision N**. shoes doesn't watch the file, so a hand edit only takes effect through the panel: the first button runs the file's entries through `shoes check` and applies them as a new revision, reloading shoes. If shoes refuses the file, the panel keeps the running config and records the attempt in History. The second puts the live revision back on disk. If the file already held entries when you first upgraded, it is imported as revision 1.

Every attempt, including the failed ones, is kept as a revision (the latest 200) with who made it, when, and shoes' message. History lets you view a revision, diff it against the live one and restore it through the same review. If another session applies a change while you edit, Apply tells you and offers to load it; your text is kept as a draft in the browser. On a phone the editor is read-only.

### API tokens

Settings → **API tokens** makes a token for a script or an agent, shown once. A **read-only** token sees status, the controller's live data (traffic, connections, logs) and the configuration with every password, key and token-bearing URL hidden; an **admin** token can change the configuration as you can, but can't manage tokens or your password. The hub stores only a hash, and History names the token that made a change.

```bash
curl -H "Authorization: Bearer shp_…" https://hub.example:8443/<panel-path>/api/v1/status
```

Settings → **MCP server** lets AI agents manage the hub through the Model Context Protocol. Turn it on, make a token, and give your MCP client the endpoint and the token; the section shows a configuration to copy:

```json
{ "mcpServers": { "shoes": { "type": "http", "url": "https://hub.example:8443/<panel-path>/mcp",
  "headers": { "Authorization": "Bearer shp_…" } } } }
```

An agent gets two tools and sends JavaScript to them, which the hub runs in a sandbox that can reach nothing but the hub's own operations. `read` can't change anything, so you can let your client run it without asking; `execute` can, and needs an admin token. An agent never sees a password, key or token over MCP, and each change it makes is checked by shoes, recorded in History under the token's name, and can be undone by restoring a revision.

`api/v1/openapi.json` describes every route of the hub's API (OpenAPI 3.1); load it into any OpenAPI viewer or client generator.

### Hub mode and direct mode

Served by shoes-admin, the panel runs in **hub mode**: cookie sign-in, one local shoes, the controller reached through `/<path>/api/v1`. The standalone Docker image and `npm run dev` run in **direct mode**: no sign-in, you add controller URLs and secrets in the browser, as described above.

### Ports

The panel listens on 8443 by default; change it with `--listen` at install time. The shoes controller listens on `127.0.0.1:19090` and is not exposed. Your proxy listeners are separate and defined in shoes' own config.

## Setting up shoes

Any recent [shoes](https://github.com/cfal/shoes) release works (tested with 0.3.8). The controller is built in; add an entry for it to your config:

```yaml
- clash_api_address: "0.0.0.0:9090"
  secret: "long-random-secret"                  # required
  cors_origins: ["https://panel.example.com"]   # this panel's exact origin

- cache_file_path: "./cache.db"                 # optional: remember selector choices
```

The rules that matter for the panel:

- **List the panel's origin in `cors_origins`.** With the default empty list, the controller rejects every browser request (403). `["*"]` allows any origin, but then any website can try your secret.
- The controller speaks plain HTTP. If the panel is served over HTTPS, put the controller behind a TLS reverse proxy too, or the browser blocks it as mixed content.
- REST calls send the secret as `Authorization: Bearer <secret>`. WebSocket streams send it as `?token=<secret>`, since browsers can't set headers on a WebSocket handshake.
- The listener, secret and origins only change on a shoes restart. Everything else hot-reloads.
- shoes logs at `error` by default, and the log stream only carries what shoes logs. Run it with `RUST_LOG=info` if you want a useful log view.

The full controller reference (routes, CORS table, stream formats, differences from mihomo) is in [`.claude/skills/shoes-panel/references/clash-api.md`](.claude/skills/shoes-panel/references/clash-api.md).

## Development

```bash
cd frontend
npm install
npm run dev     # http://localhost:5173 with mock data
npm test        # vitest
npm run build   # type-check (vue-tsc) + production build into frontend/dist/
```

The sidecar (Rust 1.99.1) embeds `frontend/dist`, so build the panel first:

```bash
cd sidecar
cargo test
cargo clippy --all-targets -- -D warnings
```

The full set of checks, conventions and the release process are in [AGENTS.md](AGENTS.md).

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
├── sidecar/                              shoes-admin (Rust): hub server, shoes supervisor
├── deploy/                               Dockerfile, compose, install.sh, systemd unit, tests
├── specs/                                Numbered feature specs (archive/ holds the AWG-era ones)
├── tools/                                Release helpers (packaging, version and changelog checks)
├── AGENTS.md                             Guide for coding agents (also frontend/, sidecar/)
├── ROADMAP.md
└── frontend/
    ├── .env                              VITE_MOCK=true for development
    ├── .env.production                   Build-time defaults for the Docker image
    └── src/
        ├── assets/main.css               Theme tokens, global page chrome, animations
        ├── components/
        │   ├── auth/                     Welcome and unlock flows
        │   ├── common/                   DataCard, BrandMark, ActionMenu
        │   ├── proxies/                  GroupCard, MemberRow, ExitCard, DelayBadge, DelaySparkline, ProtocolBadge
        │   ├── rules/                    RulesSection, RuleTargetChip
        │   ├── dashboard/                TrafficCard, TrafficChart, InstanceCard, RouteFlow, TopDestinationsCard
        │   ├── settings/                 Servers, authentication, account (hub), appearance, about
        │   └── sidebar/                  SidebarNav
        ├── composables/                  useApi (REST), useStream + streams (WebSocket), useNow, useTheme
        ├── lib/                          App mode, endpoints, hub session, runtime config, vault, migrations
        ├── mock/                         Mock controller (data.ts + server.ts)
        ├── router/                       Routes: /, /settings, /login (hub), /welcome, /unlock
        ├── stores/                       Pinia: auth, server, session, settings
        ├── types/api.ts                  Controller types, field names as shoes serializes them
        ├── utils/                        Formatting and log-payload parsing
        └── views/                        DashboardView, SettingsView, LoginView, WelcomeView, UnlockView
```

## Tech stack

| What | Notes |
|---|---|
| Vue 3, Composition API | `<script setup lang="ts">` throughout |
| TypeScript | Controller types in `src/types/api.ts` |
| Vite 8 | Dev server and build |
| Vue Router 5 | Lazy-loaded routes |
| Pinia 4 | Auth, server registry, hub session and settings stores |
| Vitest | Unit tests (`npm test`) |
| CSS custom properties | Dark/light themes, no component library |

IBM Plex Mono for data, Outfit (Onest for Cyrillic) for UI text, chartreuse on near-black (dark green on off-white in light mode).

## Roadmap

See [ROADMAP.md](ROADMAP.md). Each planned feature has a numbered spec in [`specs/`](specs/), starting with [`specs/15-shoes-pivot.md`](specs/15-shoes-pivot.md).

## License

MIT. See [LICENSE](LICENSE).

# Spec 33 — Docker Compose

**Status:** built, all three stages (issue #157) · **Priority:** P1 · **Difficulty:** M · **Depends on:** [25](25-sidecar-foundation.md) (merged). Refines [24](24-deep-integration.md) §8a.

"Measured" below means: on 2026-12-08, Docker 29.10.1 and Compose 5.8.1 (both current), arm64, with the image built from f75803c. The commands are in [How it was checked](#how-it-was-checked).

## Goal

An operator with Docker on a Linux server copies one file, runs `docker compose up -d`, and has a panel and a proxy that hold up in production: least privilege, no silent limits, a health status, upgrades and backups that are written down. HTTPS with a real certificate is one more file.

## Where it stands

Compose support shipped in v0.1.0 and the image still builds and starts. What's wrong with it:

| # | Problem | Evidence |
|---|---|---|
| 1 | **The documented install can't work.** `:latest` is **0.2.0** (2026-11-05), the `0.4.2` in the README was never pushed, and the package is private. | GHCR; every release run from v0.3.4 to v0.4.2 failed. `:master` is current. |
| 2 | **Docker 29 limits a container to 1024 open files**, and shoes doesn't raise its limit. At two per proxied connection, that's about 500 connections. | Measured: `Accept failed: No file descriptors available`. [Release notes](https://docs.docker.com/engine/release-notes/29/). `signalbox.service` sets no `LimitNOFILE`, so systemd installs likely have it too (not checked). |
| 3 | **`no-new-privileges` breaks ports below 1024**, and only once someone adds such a listener. | Measured: shoes loops on `Permission denied`. The image relies on `setcap` on `shoes`, which that flag disables. |
| 4 | **No `HEALTHCHECK`**, so Docker can't tell a hung hub from a good one. | `deploy/Dockerfile` |
| 5 | **Logs grow without limit.** | Docker's `json-file` default |
| 6 | **Moving the panel's port means editing a file inside a volume.** | No environment variables |
| 7 | **A reverse proxy makes the hub less safe.** Five wrong passwords from anyone lock everyone out, API tokens stop being rate-limited (loopback is exempt), and the cookie loses `Secure`. | Measured: the owner's correct password gets a 429; `set-cookie` without `Secure`. `auth.rs:118,158`, `actor.rs:166` |
| 8 | **The project is called `deploy`** (its folder), and so are its volumes. | Compose's default |

## Decision 1: one container, not a stack

The hub stays one image, `signalbox`: the `signalbox` binary with the panel embedded, running `shoes` as its child. One optional sidecar, Caddy, adds a real certificate.

| Split out | Gain | Cost | Verdict |
|---|---|---|---|
| **Frontend** (nginx) | None: the files are in the binary, and can't be a different version from the API | A second origin or a proxy for the random path, `<base href>` and cookie scope | No |
| **Database** (Postgres) | None with one writer on one machine | A rewrite of seven migrations, `Db` and the pre-upgrade snapshots; a password, a healthcheck and ordering to run | No |
| **shoes** | **Real: upgrading the panel wouldn't cut off the proxy's clients** | The hub signals shoes, reads its output to confirm every apply, and runs `shoes check` and the generators. Across containers that takes the Docker socket (root on the host), or a shared PID namespace plus a new way to read its output | Not here. M6's agents are this split, done properly |
| **TLS** (Caddy) | A certificate browsers trust | Optional, and stage 3 makes it safe | **Yes, optional** |

### What similar projects do

From their own compose files, 2026-12-08:

| Project | Containers by default | Network | Database | Added privileges |
|---|---|---|---|---|
| wg-easy 15 | 1 | bridge | SQLite | `NET_ADMIN`, `SYS_MODULE` |
| 3x-ui | 1 (Postgres behind a profile) | bridge | SQLite | `NET_ADMIN`, `NET_RAW` |
| s-ui | 1 | bridge | SQLite | none (root) |
| WGDashboard | 1 | bridge | in its volume | `NET_ADMIN` |
| Marzban, PasarGuard | 1 | **host** | SQLite | none added |
| Remnawave panel | 3: API, Postgres, Valkey | bridge, on 127.0.0.1 | Postgres | none |
| Remnawave node | 1 | **host** | none | `NET_ADMIN`, raised `nofile` |

- **None has a frontend container.** The one multi-container panel doesn't run the proxy: it manages nodes on other machines.
- **The ones made for many ports or users use the host network.** The bridge ones publish a port or two and leave the rest to the operator.
- **None drops capabilities, sets `no-new-privileges` or mounts its root read-only.** We can do all three, because shoes' AmneziaWG runs in userspace.
- Taken from them: raised `nofile` and log rotation (Remnawave), a Unix socket on a shared volume (Remnawave's Valkey), Caddy as a separate file (wg-easy's docs).

## Decision 2: the host network by default

Listeners come and go in the panel, and Docker can't publish a port on a running container. Bridge mode also costs more than it looks (measured):

| | Host | Bridge |
|---|---|---|
| A new listener | Works at once | Edit the file, recreate the container, cut everyone off |
| 500 ports, TCP and UDP | Free | **2,000 `docker-proxy` processes, 2.4 GB, 9 s to start** |
| A client's address | Real | IPv4 real; **every IPv6 client is `172.18.0.1`**, which breaks the sign-in limit, source rules and Connections |
| The server's own `127.0.0.1` | **Reachable by a proxy's users** unless the listener's rules forbid it ([32](32-amneziawg.md) stage 1) | Out of reach |
| Docker Desktop | Opt-in since 4.34 | Works |

The last-but-one row is the price, and it's the same as the systemd install's. Spec 31's listener per user is what makes the second row decisive. Bridge stays as an overlay for trying the panel on a laptop.

## The files

```
deploy/
├── compose.yaml          the hub (was docker-compose.yml)
├── compose.caddy.yaml    + a real certificate            (stage 3)
├── compose.bridge.yaml   bridge network, for Docker Desktop
├── compose.build.yaml    build the image from this checkout
├── Caddyfile             for it; beside it, since a release's files have no folders
└── env.example           every setting, commented out (no dot: GitHub renames release files that start with one)
```

Overlays, not profiles: a profile can't change a service's network. `COMPOSE_FILE` in `.env` picks them once, and every later command is a plain `docker compose`:

```bash
COMPOSE_FILE=compose.yaml:compose.caddy.yaml
```

### `compose.yaml`

```yaml
name: signalbox

services:
  signalbox:
    image: ${SIGNALBOX_IMAGE:-ghcr.io/ayastrebov/signalbox:${SIGNALBOX_VERSION:-latest}}
    # Listeners are added in the panel, so their ports can't be listed here.
    network_mode: host
    restart: unless-stopped
    stop_grace_period: 30s
    # Passed on only when set, here or in .env.
    environment:
      - SIGNALBOX_LISTEN
      - RUST_LOG
    volumes:
      - signalbox-data:/var/lib/signalbox
      - signalbox-config:/etc/signalbox
    # Runs as uid 65532. Don't add `init: true`: the hub must be the first
    # process, or shoes can't use ports below 1024.
    read_only: true
    tmpfs: [/tmp] # SQLite's temporary files
    cap_drop: [ALL]
    cap_add: [NET_BIND_SERVICE]
    security_opt: ["no-new-privileges:true"]
    # Docker 29 allows 1024 open files unless told otherwise.
    ulimits:
      nofile: { soft: 524288, hard: 524288 } # systemd's own maximum, so safe anywhere
    logging:
      driver: json-file
      options: { max-size: 10m, max-file: "3" }

volumes:
  signalbox-data:
  signalbox-config:
```

`security_opt` and `SIGNALBOX_LISTEN` came with stage 2: an image from before it loses ports below 1024 under this file.

No memory limit: the kernel would kill the proxy for everyone at its busiest. `name:` renames the volumes, so a Compose install made before this must put `COMPOSE_PROJECT_NAME=deploy` in `.env`, or it starts empty (measured: with it, the old data comes along). No such install is known; that makes now the time.

### `compose.caddy.yaml`

```yaml
services:
  signalbox:
    environment:
      SIGNALBOX_LISTEN: unix:/run/signalbox/hub.sock
    volumes:
      - hub-socket:/run/signalbox

  caddy:
    image: caddy:2-alpine # pinned by digest in the file; Dependabot moves it
    network_mode: host
    restart: unless-stopped
    depends_on: [signalbox]
    environment:
      PANEL_DOMAIN: ${PANEL_DOMAIN:?set PANEL_DOMAIN in .env}
      PANEL_PORT: ${PANEL_PORT:-8443}
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - hub-socket:/run/signalbox:ro
      - caddy-data:/data
      - caddy-config:/config
    read_only: true
    cap_drop: [ALL]
    cap_add: [NET_BIND_SERVICE]
    security_opt: ["no-new-privileges:true"]

volumes:
  hub-socket:
  caddy-data:
  caddy-config:
```

```
{
	admin off
}

https://{$PANEL_DOMAIN}:{$PANEL_PORT} {
	tls {
		issuer acme {
			disable_tlsalpn_challenge
		}
	}
	reverse_proxy unix//run/signalbox/hub.sock
}
```

- **443 stays free for shoes.** The panel is on 8443, and the certificate comes over port 80, which must be reachable.
- **A socket, not `127.0.0.1`.** A proxy's users can reach the server's loopback, so on a TCP port one of them could pose as Caddy and choose the address the sign-in limit sees. They can't reach a socket.
- **A mounted Caddyfile:** Compose refuses inline `configs` on a read-only service (measured).

### `compose.bridge.yaml`

```yaml
services:
  signalbox:
    network_mode: !reset null
    hostname: localhost # for the URL in the log; otherwise it's the container's id
    ports:
      - "127.0.0.1:8443:8443"
      - "20000-20009:20000-20009/tcp"
      - "20000-20009:20000-20009/udp"
```

### `compose.build.yaml`

```yaml
services:
  signalbox:
    image: signalbox:dev
    build:
      context: ..
      dockerfile: deploy/Dockerfile
```

## Stage 1 — A Compose file that holds up (no Rust)

1. The files above, without Caddy. The README's section rewritten: install, settings, upgrade, backup, remove.
2. **Publish images that exist:** release 0.4.3 (the owner's call; it was built by hand, without images, so this is still open), and settle [question 1](#open-questions).
3. `release.yml` attaches `compose.yaml`, with the image pinned to the release, `compose.bridge.yaml` and `env.example` (`tools/bake-compose.sh`).
4. The image gets OCI labels. No SBOM: the binaries are static Rust, so it would list only Alpine's packages.
5. `.dockerignore` gains `**/*.local`: Vite reads `.env.local`, so a local build bakes a developer's tokens into the image.
6. Dependabot gains `docker` and `cargo` (`docker-compose` with Caddy, the first image it could update); base images are pinned by digest, which only makes sense once something updates them.
7. CI: `deploy/test-compose.sh` checks every combination, and `test-image.sh` runs the shipped file instead of its own `docker run`: the hardening, the open files, a listener below 1024, and that `down` and `up` keep the data.

## Stage 2 — A hub that suits a container (Rust)

1. **Open files:** at startup the hub raises its soft limit to the hard one; shoes inherits it. This also fixes systemd installs, and the file's `ulimits` becomes a second guard.
2. **Low ports under `no-new-privileges`:** `setcap cap_net_bind_service=p` moves from `shoes` to `signalbox`, which puts the capabilities it was given into its ambient set before it starts any thread. shoes inherits them. `=p` and not `=ep`, so a container without the capability still starts. Needs Docker 24.0.6 or later ([moby#46221](https://github.com/moby/moby/pull/46221)). Measured with a stand-in for the hub: shoes binds 443 with `cap_drop: ALL`, `no-new-privileges` and a read-only root. Under systemd, which sets these itself, it changes nothing.
3. **`serve --init`** runs `init` when there's no config yet. `docker-entrypoint-admin.sh` goes; the image has `ENTRYPOINT ["signalbox"]` and `CMD ["serve", "--init"]`. Item 2 needs the hub to be the first process.
4. **`signalbox healthcheck`** asks the running hub for its `config.json` and exits 0 or 1. The address has the panel's secret path, so over TLS it accepts only the certificate in `tls_cert`. It's the hub's health, not shoes': a bad listener must not get the panel you'd fix it in restarted.
5. **`SIGNALBOX_LISTEN`** overrides `listen` on every start, not only the first. `init` still writes the default address and makes its certificate, so taking the variable away leaves a hub that starts.

The image stays on Alpine. Both binaries would run on distroless, but a shell is worth 4 MB to whoever debugs this, and TUN will need `nft`.

## Stage 3 — Caddy

1. **`listen = "unix:/path"`**, which `axum-server` supports. Plain HTTP; the socket is 0666 in a folder only the two containers mount, which the image creates for uid 65532 (a new volume takes its owner from there).
2. **On the socket, and nowhere else, the hub believes** the last address in `X-Forwarded-For` (both limiters and the audit log; a client the proxy doesn't name is 0.0.0.0) and `X-Forwarded-Proto` (the cookie's `Secure`). There's no trusted-proxies list to get wrong.
3. The overlay and its Caddyfile. The README covers other proxies (Traefik, nginx) in a line: point them at the socket.

## Operating it

| | |
|---|---|
| **First sign-in** | `docker compose logs signalbox` has the URL and password. The log keeps them: change the password, or `docker compose exec signalbox signalbox reset-password`. |
| **Upgrade** | Set the version in `.env`, then `docker compose pull && docker compose up -d`. It cuts clients off for a moment. |
| **Go back** | The old version, plus `admin.db.pre-v<N>` if the schema changed, as the README says now. |
| **Back up** | `docker compose stop`, archive both volumes, `docker compose start`. The archive holds every key. Spec 24 §9's `backup` command would make it work without stopping. |

## Non-goals

- **Automatic updates.** Watchtower was [archived](https://github.com/containrrr/watchtower) in December 2025, and an unattended update cuts off every user.
- **Kubernetes, Swarm, Podman.** Nothing here should break Podman, but it isn't tested.
- **TUN.** After stage 2 it's an overlay with `NET_ADMIN` and `/dev/net/tun`; managed TUN also needs `nft`. When someone asks.
- **A password from a secret.** Compose ignores `uid` and `mode` on file secrets, so uid 65532 can't read a root-owned 0600 one (measured). `reset-password` covers it.
- **Direct mode.** Its image has a bug of its own: the healthcheck asks port 80 whatever `PANEL_PORT` is.

## Open questions

1. **Who can pull the image?** The repo and both packages are private. *Public package, private repo* makes the install one command; it publishes the compiled hub and panel, and `compose.yaml` needs a public home too, since a private repo's release files need a token. *Private* needs `docker login ghcr.io` with a token on every server. **Recommended: public**, if the panel is meant for anyone else.

## Acceptance criteria

- [x] On a clean Linux server with Docker: download, `docker compose up -d`, sign in, add a listener on 443, connect through it. *In the VM below, with the image built here rather than a released one: VLESS + Reality on 443, mihomo through it.*
- [x] `docker inspect` shows: read-only root, every capability dropped but `NET_BIND_SERVICE`, `no-new-privileges`, uid 65532, healthy. *`deploy/test-image.sh`.*
- [x] shoes' soft limit on open files is above 1024 in Docker **and** under systemd. *`test-image.sh`; and `signalbox.service` under systemd 257 (Debian 13), whose own soft limit is 1024: shoes had 1,048,576.*
- [x] `docker compose down` and `up -d` keep the account, the panel's path and the listeners.
- [x] With Caddy: a trusted certificate, a `Secure` cookie, the real client address in the audit log, and five wrong passwords from one address don't lock out another. *`test-image.sh`, with Caddy's own authority; once by hand with Pebble, Let's Encrypt's test server: the certificate came through port 80 with the shipped Caddyfile told of another directory, nothing held 443, and the audit log had the client's address, not the one in its forged `X-Forwarded-For`.*
- [x] Without Caddy, `X-Forwarded-For` is ignored. *`sidecar/tests/http_serve.rs`.*
- [x] Every combination of files passes `docker compose config` in CI, and the image test runs the shipped file.

## How it was checked

Docker in an Apple `container` VM (the Mac has no Docker):

```bash
container run -d --name dind --cap-add ALL --memory 10g --cpus 6 -v "$PWD":/repo:ro --entrypoint sh docker:29-dind \
  -c 'mount -o remount,rw /proc/sys; mount -o remount,rw /sys/fs/cgroup; mount -t tmpfs tmpfs /run; exec dockerd --host=unix:///var/run/docker.sock'
container exec dind docker build -f /repo/deploy/Dockerfile -t signalbox:lab /repo
```

Stages 2 and 3 were checked the same way on 2026-12-18 (Docker 29.10.2, Compose 5.8.1), systemd in an Apple `container` VM of its own.

Not checked: a certificate from Let's Encrypt itself, which needs a domain that points to the machine, and Docker on a systemd host.

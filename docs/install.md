# Install the hub

Signalbox's hub, `signalbox`, runs shoes for you and serves the panel with sign-in. It needs a Linux server, x86_64 or aarch64. To watch a shoes that is already running somewhere, without the hub, see [Direct mode](direct-mode.md).

## Docker Compose

On a Linux server with Docker and its Compose plugin, put the release's `compose.yaml` in a folder of its own and start it:

```bash
mkdir signalbox && cd signalbox
curl -fsSLO https://github.com/AYastrebov/signalbox/releases/latest/download/compose.yaml
docker compose up -d
docker compose logs signalbox
```

The first start creates the config and the admin account. Look for this block in the log:

```
signalbox initialized.
Panel:    https://<host>:8443/<random-path>/
Username: admin
Password: <20 characters>          (shown once)
TLS SHA-256 fingerprint: <fingerprint>
```

It stays in the container's log, so change the password after signing in. If it's lost, `docker compose exec signalbox signalbox reset-password` makes a new one.

The container uses the host's network, so a listener you add is reachable at once; let its port and the panel's (TCP 8443) through your firewall. It runs as an unprivileged user with a read-only filesystem, and may do nothing special but open ports below 1024. `docker compose ps` shows whether the panel answers (`healthy`); a shoes that can't start doesn't change that, since the panel is where you fix it. The image is `ghcr.io/ayastrebov/signalbox` (`linux/amd64`, `linux/arm64`, signed with cosign).

**Settings** go in a `.env` file beside `compose.yaml`; [`env.example`](../deploy/env.example) lists them. Anything else goes in a `compose.override.yaml`, which Compose reads on its own. To move the panel to another port, set `SIGNALBOX_LISTEN=0.0.0.0:9443`.

**A trusted certificate.** Caddy can stand in front of the panel with a certificate from Let's Encrypt, so the browser has nothing to warn about. You need a domain that points to the server, and port 80 free and reachable: the certificate comes that way, and port 443 stays free for your listeners. Put two more files beside `compose.yaml` (releases after 0.4.5 have them):

```bash
curl -fsSLO https://github.com/AYastrebov/signalbox/releases/latest/download/compose.caddy.yaml
curl -fsSLO https://github.com/AYastrebov/signalbox/releases/latest/download/Caddyfile
```

and in `.env`:

```bash
COMPOSE_FILE=compose.yaml:compose.caddy.yaml
PANEL_DOMAIN=panel.example.com
```

After `docker compose up -d` the panel is at `https://panel.example.com:8443/<random-path>/`; `PANEL_PORT` changes the port. Caddy reaches the panel through a Unix socket that only the two containers share. `docker compose logs caddy` says why a certificate didn't come.

**Upgrade.** A release's `compose.yaml` is pinned to that release. Set the new one in `.env` (`SIGNALBOX_VERSION=0.4.5`), or download the new file, then:

```bash
docker compose pull && docker compose up -d
```

This restarts shoes, which cuts off its clients for a moment. Coming from 0.4.2 or older, download the new file (the image was called `shoes-admin` then), and put `COMPOSE_PROJECT_NAME=deploy` in `.env` before the first start with the new file, or the panel starts empty: the volumes used to be named after the `deploy` folder.

**Back up.** The archive holds every key and password, so keep it safe:

```bash
docker compose stop
docker run --rm -v signalbox_signalbox-data:/data:ro -v signalbox_signalbox-config:/config:ro -v "$PWD":/backup \
  alpine sh -c 'umask 077; tar -czf /backup/signalbox.tar.gz /data /config'
docker compose start
```

To restore it on a new server, with `compose.yaml` and the archive in the folder:

```bash
docker compose create
docker run --rm -v signalbox_signalbox-data:/data -v signalbox_signalbox-config:/config -v "$PWD":/backup:ro \
  alpine tar -xzf /backup/signalbox.tar.gz -C /
docker compose up -d
```

**Remove.** `docker compose down` keeps the data; `docker compose down -v` deletes it.

**Host folders instead of volumes.** The container's user, uid and gid 65532, must own them:

```bash
sudo install -d -m 0700 -o 65532 -g 65532 /srv/signalbox/data /srv/signalbox/config
```

```yaml
# compose.override.yaml (with SELinux, add :Z to each line)
services:
  signalbox:
    volumes:
      - /srv/signalbox/data:/var/lib/signalbox
      - /srv/signalbox/config:/etc/signalbox
```

**Docker Desktop.** To try the panel there, add [`compose.bridge.yaml`](../deploy/compose.bridge.yaml) and put `COMPOSE_FILE=compose.yaml:compose.bridge.yaml` in `.env`. The panel is then at `https://localhost:8443/<random-path>/`, and only listeners on ports 20000 to 20009 are reachable.

**From a checkout,** in `deploy/`: `docker compose -f compose.yaml -f compose.build.yaml up -d --build`.

## Bare install (systemd)

```bash
curl -fsSL https://github.com/AYastrebov/signalbox/releases/latest/download/install.sh | sudo sh
```

Pass flags after `-s --`, for example `... | sudo sh -s -- --listen 0.0.0.0:9443`:

| Flag | Effect |
|---|---|
| `--listen ADDR` | Panel address, first install only. Default `0.0.0.0:8443`. Once a config exists it is ignored with a warning; to move the panel later, set `listen` in `/var/lib/signalbox/signalbox.toml` and restart `signalbox`. |
| `--upgrade` | Replace the binaries and restart the service; keeps your data and config. |
| `--uninstall` | Remove the service and binaries; keeps `/var/lib/signalbox` and `/etc/signalbox`. |
| `--uninstall --purge` | Also delete the data, the config files it wrote and the `signalbox` user if it created it. |
| `--no-systemd` | Install the unit but do not enable or start it. |

The script verifies the pinned shoes release and the signalbox tarball against their SHA-256 checksums, refuses a tarball with an absolute path, a `..` path or a link out of its folder, creates the `signalbox` system user (in an existing `signalbox` group if there is one, which `--purge` then keeps), runs `init` (it prints the same block as above) and starts the `signalbox` service. Running it again without `--upgrade` restarts a running service only if a binary or the unit changed. shoes' licence files go to `/usr/local/share/licenses/shoes/`. It refuses to take over a non-empty `/etc/signalbox`, or a `/usr/local/bin/shoes`, `/usr/local/bin/signalbox`, `/usr/local/share/licenses/shoes` or `signalbox.service` unit it did not install, and records what it created in the root-owned `/var/lib/signalbox-installer/installed` so uninstall removes only that. Logs: `journalctl -u signalbox`. Lost the password? Run `sudo -u signalbox signalbox reset-password`. `sudo -u signalbox signalbox healthcheck` exits with 0 if the panel answers.

## First sign-in

Open the `Panel:` URL from the log, sign in as `admin` with the printed password, and change the password under Settings > Account. The path in the URL is random on purpose: any other path on that port returns an empty 404.

## Self-signed certificate

Unless you configure your own certificate, `init` generates a self-signed one, so the browser warns on first visit. Compare the SHA-256 fingerprint in the certificate details with the `TLS SHA-256 fingerprint:` line from `init` before you accept it. The server falls back to plain HTTP only when the listen address is loopback, or when you pass `--insecure-http` to `signalbox init`.

For a certificate browsers trust, put its files' paths in `tls_cert` and `tls_key` in `signalbox.toml` and restart the hub, or put a reverse proxy in front.

## Behind a reverse proxy

With Docker Compose and no proxy yet, use [the Caddy files](#docker-compose). To use a proxy you already run, let the hub listen on a Unix socket and point the proxy there. With systemd, run `sudo systemctl edit signalbox` and add:

```ini
[Service]
Environment=SIGNALBOX_LISTEN=unix:/run/signalbox/hub.sock
RuntimeDirectory=signalbox
RuntimeDirectoryMode=0750
```

Then let the proxy's user into that folder (for Caddy, `sudo usermod -aG signalbox caddy`) and restart both. Whoever can open the socket can tell the hub who the client is, so keep others out of the folder. Run by hand, `signalbox healthcheck` needs the same `SIGNALBOX_LISTEN`, since the file still has the old address.

The proxy has to pass on `Host` with its port, `X-Forwarded-For` and `X-Forwarded-Proto`, and let WebSockets through. Caddy's `reverse_proxy unix//run/signalbox/hub.sock` does all of it by itself.

Don't point a proxy at a TCP port of the hub, not even on `127.0.0.1`. The hub ignores those headers there, because people who use your listeners may reach that address too. To the hub, everyone would then be the proxy: five wrong passwords from a stranger would lock you out as well.

## Ports

The panel listens on 8443 by default; change it with `--listen` at install time, or later with `SIGNALBOX_LISTEN` in the hub's environment, which wins over `listen` in `signalbox.toml`. The shoes controller listens on `127.0.0.1:19090` and is not exposed. Your proxy listeners are separate and defined in shoes' own config.

## Upgrading and going back

An upgrade that changes the hub's database schema first copies `admin.db` to `admin.db.pre-v<N>` (N is the schema version it upgrades from) next to it in `/var/lib/signalbox`, and keeps the newest three copies. The hub refuses to start, or to reset the password, on a database newer than it knows, and the error names both versions. To go back to an older release after such an upgrade, stop the service, put the old binary (or image tag) back, and restore the matching copy: `admin.db.pre-v<N>` becomes `admin.db`, and `admin.db-wal` and `admin.db-shm` are deleted. Changes made in the panel since the upgrade are lost.

## Verify the image signature

Every release image is signed with cosign. The identity is case-sensitive:

```bash
cosign verify ghcr.io/ayastrebov/signalbox:<version> \
  --certificate-identity https://github.com/AYastrebov/Signalbox/.github/workflows/signalbox-image-reusable.yml@refs/tags/v<version> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

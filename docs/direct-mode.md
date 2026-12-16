# Direct mode

Signalbox can also run without its hub: the browser talks straight to the controller of one or more shoes servers you already run. There is no sign-in and no configuring; you get the dashboard, connections, exits, each listener's rules and logs. The controller's secret is kept in the browser, encrypted with a passphrase if you choose one.

## Run with Docker

Images are published to GitHub Container Registry for every release, for `linux/amd64` and `linux/arm64`:

```bash
docker run -d \
  --name signalbox-panel \
  -p 8080:80 \
  ghcr.io/ayastrebov/signalbox-panel:latest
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

Every release image is signed with cosign. The identity is case-sensitive:

```bash
cosign verify ghcr.io/ayastrebov/signalbox-panel:<version> \
  --certificate-identity https://github.com/AYastrebov/Signalbox/.github/workflows/docker-build-reusable.yml@refs/tags/v<version> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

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
- shoes logs at `error` by default, and the log stream only carries what shoes logs. Run it with `RUST_LOG=info` if you want a useful log view. Released builds have no `debug` or `trace` messages.

The full controller reference (routes, CORS table, stream formats, differences from mihomo) is in [`.claude/skills/signalbox/references/clash-api.md`](../.claude/skills/signalbox/references/clash-api.md).

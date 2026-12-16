# Roadmap

What Signalbox does today, what comes next, and what it needs from [shoes](https://github.com/cfal/shoes). Each feature has a numbered spec in [`specs/`](specs/) and a tracking issue; what changed in each release is in the [changelog](CHANGELOG.md).

## Shipped

| Area | What it does | Design |
|---|---|---|
| Monitoring | Dashboard with traffic and the route flow, connections, logs | – |
| The hub | `shoes-admin` supervises shoes, serves the panel with sign-in and keeps the controller's secret. Docker Compose or `install.sh` | [24](specs/24-deep-integration.md), [25](specs/25-sidecar-foundation.md) |
| Safe changes | Every change is checked by shoes, reviewed as a diff, applied, confirmed and rolled back if it fails. History with restore, and a YAML editor | [26](specs/26-apply-pipeline.md) |
| Forms | Every server protocol of shoes but `sudoku_mask`, exits and chains, routing, DNS, certificates and global settings | [27](specs/27-protocol-forms.md), [28](specs/28-shoes-0.3.7.md) |
| Sharing a listener | A standard link and a QR code per credential | [29](specs/29-share-links.md) |
| API and MCP | API tokens, an OpenAPI document, and an MCP server for AI agents | [30](specs/30-panel-api.md), [34](specs/34-mcp-code-mode.md) |
| AmneziaWG servers | Clients with QR codes and `.conf` files, traffic per client, import of existing servers. Not yet tried with the phone app ([#149](https://github.com/AYastrebov/signalbox/issues/149)) | [32](specs/32-amneziawg.md) |
| Users | Access per person on any listener, with expiry, usage and quotas | [31](specs/31-users.md) |
| Shorter flows | A start dialog with four recommended presets and a short form for each, which an existing listener opens in too, a review that says the change in words, and the link or QR code right after a new listener. Sharing a listener from the Users page, and one access button per person. Not yet checked with a screen reader | [35](specs/35-simpler-flows.md) |
| Exits and Routing | One page for every way out, with its latency, traffic and switch, and one for where each listener's traffic goes, with its rules and their groups | [37](specs/37-exits-and-routing.md) |
| Server health | Until when certificates are valid, with warnings above every page, and one that expired stops only its own listeners. When and why shoes last stopped. Logs opens with earlier lines, and changes what shoes writes without a restart | [36](specs/36-server-health.md) |

## Next

### Sharing · spec to write

One link per user that keeps itself up to date: a subscription the client app refreshes, and a page with the person's links, configs and QR codes, for AmneziaWG too.

### Fleet · spec to write

One hub for several servers: agents that enroll with it, a server switcher and an overview, listeners placed on groups of hosts, and usage collected from all of them. The design so far is in [24](specs/24-deep-integration.md).

### Docker Compose · [33](specs/33-docker-compose.md)

Stage 1, the Compose files, is in the repository since 0.4.3, which was published without them and without images. The next release built by `release.yml` publishes both. Left: a hub that suits a container better, with a health status, and Caddy as an option, for a real certificate.

## Later

- Prometheus metrics from the hub.
- Notifications when the server can't be reached, a reload failed or a group is down, in the browser and through a Telegram bot.
- The country of connection sources and destinations.

## Changes to shoes

The hub runs shoes from the `panel` branch of [a fork](https://github.com/AYastrebov/shoes), so a feature may need a change there. The rules:

- **Small and upstreamable.** Each change is its own branch, proposed to cfal/shoes when it's useful there, and dropped from the fork once merged. The case for it is written in a spec first (24 §10).
- **Direct mode keeps working with upstream shoes.** What needs the fork is hub-only or detected.
- **Released by tag.** A `panel-<upstream version>-<n>` release, then the pin in `deploy/shoes-pins.env` with its schema and fixtures.

| Change | For | State |
|---|---|---|
| AmneziaWG and Phobos | AmneziaWG | in panel-0.3.8-1; cfal/shoes#275 |
| Traffic totals per listener and scope | Users | in panel-0.3.8-1; cfal/shoes#294 |
| A reload that keeps WireGuard listeners running and changes their peers in place | AmneziaWG, users | in panel-0.3.8-2; not proposed yet |
| Traffic and last handshake per WireGuard peer (`shoesPeerTotals`) | AmneziaWG, users | in panel-0.3.8-2; not proposed yet |
| Ending every tunnel of one listener from the controller (`DELETE /inbounds/NAME/connections`, [31](specs/31-users.md#stage-1b)) | Users | in panel-0.3.8-3; not proposed yet |
| The same for one scope of it (`DELETE /inbounds/NAME/scopes/SCOPE/connections`, [31](specs/31-users.md#stage-4)) | Users | in panel-0.3.8-4; not proposed yet |
| A certificate file that is out of date fails its own handshakes, not the whole config ([36](specs/36-server-health.md#f1-an-expired-certificate-file-isnt-an-invalid-config)) | Server health | in panel-0.3.8-5; not proposed yet |
| The log level from the controller (`PATCH /configs`, [36](specs/36-server-health.md#f2-the-log-level-without-a-restart)) | Server health | in panel-0.3.8-5; not proposed yet |

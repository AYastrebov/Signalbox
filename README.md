<div align="center">

<img src="frontend/public/favicon.svg" width="88" alt="">

# Signalbox

**Run a multi-protocol proxy server from your browser or your phone.**

A self-hosted control panel for [shoes](https://github.com/cfal/shoes): VLESS + Reality, AmneziaWG, Hysteria2, TUIC,<br>
Trojan, Shadowsocks and more, with users, quotas, QR codes and live traffic.

[![Release](https://img.shields.io/github/v/release/AYastrebov/shoes-panel?color=5a8f00)](https://github.com/AYastrebov/shoes-panel/releases)
[![Panel](https://github.com/AYastrebov/shoes-panel/actions/workflows/docker-build.yml/badge.svg?branch=master)](https://github.com/AYastrebov/shoes-panel/actions/workflows/docker-build.yml)
[![Sidecar](https://github.com/AYastrebov/shoes-panel/actions/workflows/sidecar.yml/badge.svg?branch=master)](https://github.com/AYastrebov/shoes-panel/actions/workflows/sidecar.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-5a8f00)](LICENSE)

[Quick start](#quick-start) · [Features](#features) · [Docs](#documentation) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png">
  <img src="docs/images/dashboard-light.png" alt="The dashboard: download and upload over the last two minutes, and a diagram of traffic flowing from each listener through its group to an exit">
</picture>

<sub>Every screenshot here comes from the built-in demo. The servers, people and traffic in them are made up.</sub>

</div>

## Why Signalbox

- **Changes are safe to make.** You see each one as a diff, and shoes checks it before it goes live. If shoes still won't run it, the previous config comes back on its own. Any earlier version can be restored.
- **One panel for every protocol.** Start from a preset with its keys generated, fill in a form, or write YAML.
- **Give people access, and take it back.** Each person has their own keys and link, with an end date and a quota if you like.
- **It works on a phone.** Every page is usable at 375 px, in English and Russian, in a dark and a light theme.
- **Secrets stay on the server.** The panel is behind HTTPS, a random path and a sign-in, and the browser never gets the controller's secret.

## Quick start

You need a Linux server, x86_64 or ARM64. With Docker:

```bash
mkdir shoes-panel && cd shoes-panel
curl -fsSLO https://github.com/AYastrebov/shoes-panel/releases/latest/download/compose.yaml
docker compose up -d
docker compose logs shoes-admin
```

Or as a systemd service, without Docker:

```bash
curl -fsSL https://github.com/AYastrebov/shoes-panel/releases/latest/download/install.sh | sudo sh
```

Either way, the first start prints the panel's address and the admin password:

```
Panel:    https://<host>:8443/<random-path>/
Username: admin
Password: <20 characters>          (shown once)
```

Open it, sign in, and choose **Listeners → Add listener**. The VLESS + Reality and AmneziaWG presets need no domain or certificate. Let the panel's port (TCP 8443) and the listener's through your firewall.

The certificate is self-signed unless you bring your own, so the browser warns on the first visit. [Installing](docs/install.md) covers that, settings, upgrades, backups and moving to another server.

**Just looking?** The demo runs in your browser, with no server behind it. Sign in as `admin` / `admin`:

```bash
git clone https://github.com/AYastrebov/shoes-panel && cd shoes-panel/frontend
npm install && VITE_MOCK_HUB=true npm run dev
```

## Features

### Users with their own access

Share a listener, and everyone on the Users page gets access of their own: a client on a WireGuard or AmneziaWG listener, a secret path on a WebSocket one, a port and a password on the rest. Set the last day, a quota per day, week or month, and see what each person uses.

![The Users page: five people, each with a traffic chart, a quota bar and buttons for their links](docs/images/users.png)

### A QR code for every client

Links in the formats client apps import, and `.conf` files for WireGuard and AmneziaWG.

![A dialog with a QR code and a link for one user](docs/images/share.png)

### Forms that know the protocol

Presets come with keys, UUIDs and passwords generated. Forms follow the config schema of the shoes release the hub runs, and flag what it would refuse. Bring an existing server along by importing its WireGuard or AmneziaWG `.conf`: its clients keep the configs they have.

![The form for a new VLESS + Reality listener, beside the list of listeners](docs/images/form.png)

### Every change reviewed, checked and reversible

The review shows the diff, with secrets hidden, and says whose connections would drop. The hub then checks the config, applies it, waits for shoes to confirm, and puts the old one back if it doesn't start. History keeps the last 200 changes.

![The review: a diff of the config and what applying it does to connections](docs/images/review.png)

### Live connections, and why each went where it did

Each connection shows its listener, the rule it matched, its group and its exit, with rates and age. Filter, pause, look closer, or close it.

![The Connections page: a table of open connections with their routes and rates](docs/images/connections.png)

### The same panel on a phone

<p align="center"><img src="docs/images/phones.png" width="820" alt="Three phones: the dashboard, the Users page, and a QR code with an AmneziaWG config"></p>

### And also

- **Exits and routing:** chains of servers, selectors and URL tests, rule groups, rule sets by file or URL, DNS groups.
- **Certificates:** your own files, or Let's Encrypt.
- **A YAML editor** with completion, for whatever the forms don't cover.
- **An API** with read-only and admin tokens, and an [OpenAPI document](schema/hub-openapi.json).
- **An MCP server,** so an AI agent can manage the hub without ever seeing a password or key.

## Supported protocols

| | |
|---|---|
| **Listeners** | VLESS, VMess, Trojan, Shadowsocks (2022 too), Hysteria2, TUIC v5, AnyTLS, NaiveProxy, Snell, WireGuard, AmneziaWG, SOCKS5, HTTP, port forwarding, TUN |
| **Around them** | TLS, Reality, Vision, ShadowTLS, WebSocket, XHTTP |
| **Share links** | VLESS, Trojan, Shadowsocks, Hysteria2, TUIC, AnyTLS, SOCKS5, HTTP; `.conf` for WireGuard and AmneziaWG |

## How it works

```mermaid
flowchart LR
  you["You<br>browser or phone"] -- "HTTPS, sign-in" --> hub
  subgraph server["Your server"]
    hub["shoes-admin<br>panel, API, users, history"] -- "runs, checks, reloads" --> shoes["shoes<br>the proxy"]
  end
  people["Your users'<br>client apps"] -- "VLESS, AmneziaWG, …" --> shoes
  shoes --> exits["Internet,<br>or another server"]
```

Signalbox is the panel's name; the repository and images are called `shoes-panel`, and the program on your server is `shoes-admin`. It is one Rust binary with the panel inside and an SQLite database beside it. It runs shoes as a child process and is the only thing that writes the part of the config you manage in the panel. The shoes it runs is a [pinned release](deploy/shoes-pins.env) of [a fork](https://github.com/AYastrebov/shoes): upstream plus AmneziaWG and per-user traffic, among [a few other changes](ROADMAP.md#changes-to-shoes).

Already running shoes, and only want to watch it? The panel also works on its own, against the controller of any recent shoes: see [direct mode](docs/direct-mode.md).

| | Hub | Direct mode |
|---|:---:|:---:|
| Dashboard, connections, proxies, rules, logs | ✓ | ✓ |
| Listeners, users, exits, routing, certificates, history | ✓ | – |
| API and MCP | ✓ | – |
| Sign-in | ✓ | optional passphrase |
| Several servers | [planned](ROADMAP.md#next) | ✓ |
| Works with upstream shoes | runs its own | ✓ |

## Project status

Signalbox is young (0.x) and has one maintainer. It is tested against the real shoes binary in CI, but expect changes between releases, and read the [changelog](CHANGELOG.md) before upgrading. AmneziaWG passes shoes' own checks and hasn't been tried with the phone app yet ([#149](https://github.com/AYastrebov/shoes-panel/issues/149)).

Next are subscriptions (one link per user that keeps itself up to date), then one hub for several servers. See the [roadmap](ROADMAP.md).

## Documentation

| | |
|---|---|
| [Install the hub](docs/install.md) | Docker Compose, systemd, upgrades, backups, verifying a release |
| [Using the panel](docs/guide.md) | The pages, listeners, users and the YAML editor |
| [API and MCP](docs/api.md) | Tokens, the OpenAPI document, connecting an AI agent |
| [Direct mode](docs/direct-mode.md) | The panel without the hub, for a shoes you already run |
| [shoes' own docs](https://shoes-rs.github.io/) | What each protocol option means |

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the checks; the panel runs without a server, on a built-in mock. Please report security problems [privately](SECURITY.md).

## Credits

- [shoes](https://github.com/cfal/shoes) by cfal, the proxy that does the work.
- [AmneziaWG](https://github.com/amnezia-vpn/amneziawg-go), the WireGuard variant by the Amnezia team.

## License

[MIT](LICENSE). Use it where the law allows; you are responsible for what you run on it.

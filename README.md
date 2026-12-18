<div align="center">

<img src="frontend/public/favicon.svg" width="88" alt="">

# Signalbox

**Run a multi-protocol proxy server from your browser or your phone.**

A self-hosted control panel for [shoes](https://github.com/cfal/shoes): VLESS + Reality, AmneziaWG, Hysteria2, TUIC,<br>
Trojan, Shadowsocks and more, with users, quotas, QR codes and live traffic.

[![Release](https://img.shields.io/github/v/release/AYastrebov/signalbox?color=5a8f00)](https://github.com/AYastrebov/signalbox/releases)
[![Panel](https://github.com/AYastrebov/signalbox/actions/workflows/docker-build.yml/badge.svg?branch=master)](https://github.com/AYastrebov/signalbox/actions/workflows/docker-build.yml)
[![Sidecar](https://github.com/AYastrebov/signalbox/actions/workflows/sidecar.yml/badge.svg?branch=master)](https://github.com/AYastrebov/signalbox/actions/workflows/sidecar.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-5a8f00)](LICENSE)

[Quick start](#quick-start) · [Features](#features) · [Docs](#documentation) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png">
  <img src="docs/images/dashboard-light.png" alt="The dashboard: download and upload over the last two minutes, and a diagram of traffic flowing from each listener through its group to an exit">
</picture>

<sub>Every screenshot here comes from the built-in demo. The servers, people and traffic in them are made up.</sub>

</div>

## What it does for you

- You see what every change does before it goes live, down to the diff, and shoes checks it first. If shoes still won't run it, the previous config comes back on its own. Any of the last 200 versions can be restored.
- To add a listener, start from a preset with its keys generated, fill in a form, or write YAML. One panel covers every protocol.
- Each person has their own keys and link, with an end date and a quota if you like, and you can take their access back at any time.
- Every page works on a phone, in English and Russian, in a dark and a light theme. Only the YAML editor is read-only there.
- The panel is behind HTTPS, a random path and a sign-in, and the browser never gets the controller's secret.

## Quick start

You need a Linux server, x86_64 or ARM64. With Docker:

```bash
mkdir signalbox && cd signalbox
curl -fsSLO https://github.com/AYastrebov/signalbox/releases/latest/download/compose.yaml
docker compose up -d
docker compose logs signalbox
```

Or as a systemd service, without Docker:

```bash
curl -fsSL https://github.com/AYastrebov/signalbox/releases/latest/download/install.sh | sudo sh
```

Either way, the first start prints the panel's address and the admin password:

```
Panel:    https://<host>:8443/<random-path>/
Username: admin
Password: <20 characters>          (shown once)
```

Open it, sign in, and choose **Listeners → Add listener**. The VLESS + Reality and AmneziaWG presets need no domain or certificate of your own. Open the panel's port (TCP 8443) and each listener's port in your firewall.

The certificate is self-signed unless you bring your own, so the browser warns on the first visit. [Installing](docs/install.md) covers that, settings, upgrades, backups and moving to another server.

To look around without a server, run the demo in your browser and sign in as `admin` / `admin`:

```bash
git clone https://github.com/AYastrebov/signalbox && cd signalbox/frontend
npm install && VITE_MOCK_HUB=true npm run dev
```

## Features

### Users with their own access

Share a listener, and everyone on the Users page gets access of their own: a client on a WireGuard or AmneziaWG listener, a secret path on a WebSocket one, a port and a password on the rest. You can set the last day of someone's access and a quota per day, week or month, and see how much each person uses.

![The Users page: the shared listeners, and five people, each with a traffic chart, a quota bar and a button for their access](docs/images/users.png)

### A QR code for every client

Each person gets a link in the format their client app imports, or a `.conf` file for WireGuard and AmneziaWG.

![A dialog with a QR code and a link for one user](docs/images/share.png)

### Forms that know the protocol

Presets come with keys, UUIDs and passwords generated. Forms follow the config schema of the shoes release the hub runs, and flag what it would refuse. Bring an existing server along by importing its WireGuard or AmneziaWG `.conf`: its clients keep the configs they have.

![The form for a new VLESS + Reality listener, beside the list of listeners](docs/images/form.png)

### Every change reviewed, checked and reversible

The review says what changes and whose connections would drop, with the diff one click away, secrets hidden. The hub then checks the config, applies it, waits for shoes to confirm, and puts the old one back if it doesn't start. History keeps the last 200 changes.

![The review of a new listener: what it is, what applying does to connections, and the diff of the config](docs/images/review.png)

### Live connections, and why each went where it did

Each connection shows its listener, the rule it matched, its group and its exit, with rates and age. On a listener you share with users, it also says whose it is. Filter or pause the list, look closer at a connection, or close it.

![The Connections page: a table of open connections with their routes and rates](docs/images/connections.png)

### The same panel on a phone

<p align="center"><img src="docs/images/phones.png" width="820" alt="Three phones: the dashboard, the Users page, and a QR code with an AmneziaWG config"></p>

### Also in the panel

- Exits through chains of servers, selectors and URL tests, with routing by rule groups, rule sets from files or URLs, and DNS groups.
- Certificates from your own files or Let's Encrypt, with the day each one ends and a warning on every page before it does.
- When shoes stops, a line on every page says when and why. The log opens with what shoes wrote before you came.
- A YAML editor with completion, for whatever the forms don't cover.
- An HTTP API with read-only and admin tokens, and an [OpenAPI document](schema/hub-openapi.json).
- An MCP server, so an AI agent can manage the hub without ever seeing a password or key.

## Supported protocols

| | |
|---|---|
| **Listeners** | VLESS, VMess, Trojan, Shadowsocks (2022 too), Hysteria2, TUIC v5, AnyTLS, NaiveProxy, Snell, WireGuard, AmneziaWG, SOCKS5, HTTP, port forwarding, TUN |
| **Around them** | TLS, Reality, Vision, ShadowTLS, WebSocket, XHTTP |
| **Share links** | VLESS and Trojan (over TCP, WebSocket or XHTTP), Shadowsocks, Hysteria2, TUIC, AnyTLS, SOCKS5, HTTP; `.conf` for WireGuard and AmneziaWG |

## How it works

```mermaid
flowchart LR
  you["You<br>browser or phone"] -- "HTTPS, sign-in" --> hub
  subgraph server["Your server"]
    hub["signalbox<br>panel, API, users, history"] -- "runs, checks, reloads" --> shoes["shoes<br>the proxy"]
  end
  people["Your users'<br>client apps"] -- "VLESS, AmneziaWG, …" --> shoes
  shoes --> exits["Internet,<br>or another server"]
```

The program on your server is called `signalbox`. It is one Rust binary with the panel inside and an SQLite database beside it. It runs shoes as a child process and is the only thing that writes the part of the config you manage in the panel. The shoes it runs is a [pinned release](deploy/shoes-pins.env) of [a fork](https://github.com/AYastrebov/shoes): upstream plus AmneziaWG and per-user traffic, among [a few other changes](ROADMAP.md#changes-to-shoes).

Already running shoes, and only want to watch it? The panel also works on its own, against the controller of any recent shoes: see [direct mode](docs/direct-mode.md).

| | Hub | Direct mode |
|---|:---:|:---:|
| Dashboard, connections, exits (latency, switching), where each listener's traffic goes, logs | ✓ | ✓ |
| Listeners, users, editing exits and rules, DNS, certificates, history | ✓ | – |
| Warnings when shoes stops or a certificate is about to expire | ✓ | – |
| API and MCP | ✓ | – |
| Sign-in | ✓ | optional passphrase |
| Several servers | [planned](ROADMAP.md#next) | ✓ |
| Works with upstream shoes | runs its own | ✓ |

## Project status

Signalbox hasn't reached 1.0 and has one maintainer. Every release is tested against the real shoes binary, but things still change between releases, so read the [changelog](CHANGELOG.md) before upgrading. VLESS + Reality has been used from a phone. The AmneziaWG, AmneziaVPN and KVN apps connect from the panel's AmneziaWG QR code, tried on an emulated Android phone. AmneziaWG, Hysteria2, and VLESS over WebSocket and XHTTP have carried traffic on a live server with desktop clients: amneziawg-go, Xray and shoes itself. TUIC, Trojan, AnyTLS and Shadowsocks 2022 have done it in a lab, with mihomo.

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

# Spec 32 — AmneziaWG servers

**Status:** all four stages built, released in 0.4.3 (issue #149); tried with the Android apps on an emulated phone · **Priority:** P1 · **Difficulty:** XL (panel, hub and the shoes fork) · **Depends on:** [27](27-protocol-forms.md), [29](29-share-links.md), [30](30-panel-api.md) (all merged), the shoes pin panel-0.3.8-1 (panel-0.3.8-2 for stage 3) · **Milestone:** 8 of [ROADMAP](../ROADMAP.md), ahead of milestone 4 ([31](31-users.md))

Facts about shoes are from the fork at tag `panel-0.3.8-1` (`docs/src/content/docs/protocols/wireguard.md`, `src/wireguard/mod.rs`, `src/process.rs`). Facts about AmneziaWG parameters are from the owner's docker-amneziawg (`.agents/skills/amneziawg-config/references/`, `.agents/skills/deploy-amneziawg/scripts/gen-awg-params.sh`).

## Goal

An operator runs an AmneziaWG server from the panel: make the listener from a preset, add a client by name, and hand over a QR code or a `.conf` file that the AmneziaWG app imports. No parameter is typed by hand and no YAML is read.

**Why now:** the shoes the hub runs speaks AmneziaWG since panel-0.3.8-1, and the panel can only write it as YAML. One listener on one UDP port serves every client, so it is also the cheapest way to give each person their own access (spec 31).

## What shoes' AmneziaWG server is, and isn't

| | |
|---|---|
| **No privileges** | It runs in userspace: no `NET_ADMIN`, network interface, NAT or firewall rule. The host only has to let the UDP port in. |
| **TCP and UDP only** | shoes proxies a client's connections; it doesn't route packets. Ping doesn't work through the tunnel, and clients can't reach each other. A site-to-site or LAN-between-clients tunnel needs docker-amneziawg or the kernel module. |
| **Routed like any listener** | Its connections go through the listener's rules, groups and exits, so AmneziaWG in and VLESS out works. They carry the client's tunnel address as the source. |
| **One obfuscation block** | `amnezia` applies to the whole listener. Changing a value that both ends must share cuts off every client until it has the new config. |
| **Versions 2.0, 3.0 and 3.1** | A 1.x config is refused when it has 1.x's own packets (`J1` to `J3`, `Itime`). Without them it means the same in 2.0. |
| **MTU must match** | shoes drops tunnel packets above its own MTU, so the client's config must state the listener's. |
| **Limits are per listener** | 256 TCP connections and 128 MiB of TCP buffers by default, shared by all clients. The 128 KiB buffer also caps one connection at about 15 Mbit/s at 50 ms. Both are low for a server several people use. |
| **A reload restarts it** | Every reload, for any change to any entry, stops every WireGuard listener and drops what runs through it. Stage 3 changes this. |

## Non-goals

- Ping, traffic between clients, and tunnels between sites (above).
- A Phobos server: shoes has only the client side.
- AmneziaWG 1.x, and plain WireGuard as a separate feature. The client configs here work for a WireGuard listener with no `amnezia` block too, since it is the same entry.
- Expiry, quotas and usage per person: spec 31, which builds on this spec's clients.
- The Amnezia app's own `vpn://` links. Add them if the apps turn out not to take a `.conf`.

## Anti-goals

- **An obfuscation field a person has to understand.** The preset and the generator give a working set; the fields are there for someone matching an existing server.
- **A valid config that runs at 2% of its speed.** Some parameters interact (below), and the tunnel still connects when they are wrong. The generator never makes such a set, and the form warns about one.
- **A client's private key in a log, the audit log, a revision, a read token's answer or an MCP result.**

## Stage 1 — Forms, preset and generator

- **Fields** for `amnezia` on WireGuard listeners and exits, `phobos` on exits, and `wireguard_socket_buffer` on the Global page, in English and Russian. This removes their exceptions from `coverage.spec.ts`. On a listener the block is a switch, "AmneziaWG", with **Generate** beside it; the values sit under More options in groups: junk packets, prefixes and headers, signature packets, version 3.
- **Generator** `amnezia-params` `{ version: "2.0" | "3.1" }` in `sidecar/src/generate.rs`, default 2.0. Its ranges are those of `gen-awg-params.sh`:
  - `h1` to `h4` one range in each quarter of the 32-bit space, so they can't overlap; `s1 + 56 ≠ s2`; `s4` at most 20; `i1` a QUIC Initial;
  - 3.1 adds `header_protection_key` and `random_trailers`, with `s1` to `s4` one value from 12 to 20: with trailers on and wide `h` ranges, unequal prefixes make a client drop about 3.5% of packets and upload collapse;
  - never `content_padding_addition` (about 22% of download speed) or `disable_cookies`.
- **Rules,** checked against `shoes check`: ranges overlap, `jmin` above `jmax`, a prefix under 12 with header protection, `phobos` with `amnezia`. **Warnings,** where shoes accepts a bad idea: trailers with unequal prefixes, trailers with content padding.
- **Preset "AmneziaWG":**
  - a key pair, `wireguard_name`, a UDP port, generated 2.0 parameters, no clients yet. shoes refuses a WireGuard listener without one, so until stage 2 the form opens on the missing peer, with a note;
  - a `/24` that no other listener uses, IPv4 only;
  - `mtu: 1280`, which gets through mobile and PPPoE paths;
  - sniffing on, since a tunnel's connections name only IP addresses and domain rules would never match;
  - rules that block loopback and link-local addresses, as shoes' example does, and private networks, then allow the rest. The form shows the block as a choice, "Addresses clients can't reach" (none, the server's localhost, or that and private networks), since a home server may want its LAN reachable;
  - higher limits, chosen by measuring (below): 512 KiB buffers, 512 connections, 1 GiB of TCP memory.
- **Editing a listener that has clients:** a change to its keys, port or any shared `amnezia` value says in the review that every client needs a new config.
- **Measure, and write the result here:** one download and four at once through the preset, against a VLESS listener on the same host, with 128 KiB and larger buffers; and how long a client is cut off by a reload.

### Measurements

2026-12-07, shoes panel-0.3.8-1 in one arm64 Linux VM on a Mac: server and client in separate network namespaces over a link with an added delay and no loss, shoes as the client too, with large buffers. Not yet repeated on the VPS or with an AmneziaWG app.

**Speed, Mbit/s, one download / four at once:**

| Round trip | 128 KiB (shoes' default) | 256 KiB | 512 KiB | 1 MiB | VLESS |
|---|---|---|---|---|---|
| 20 ms | 42 / 180 | 83 / 330 | 157 / 730 | 309 / 1510 | 1143 / 4503 |
| 50 ms | 15 / 70 | 28 / 136 | 52 / 277 | 91 / 542 | 457 / 1799 |
| 100 ms | 6 / 33 | 10 / 64 | 15 / 121 | 19 / 237 | 219 / 854 |

The buffer is the limit: one connection gets about a buffer per round trip or less, and several at once add up. VLESS has the kernel's TCP, whose buffers grow on their own.

**Memory:** shoes takes it as connections move data, so the ceiling is rarely met. The server's memory with 450 connections open at once:

| Buffers | Each moved 20 kB | Each moved 2 MB |
|---|---|---|
| 256 KiB | 64 MiB | 338 MiB |
| 512 KiB | 64 MiB | 571 MiB |
| 1 MiB | 65 MiB | 1015 MiB |

With shoes' defaults, 194 of the 450 were refused: 256 is a hard limit. So the preset has 512 KiB buffers, which a 1 GiB server survives in the worst of these cases, and 512 connections.

**A reload** cuts a client off for 15 to 16 s (three of three): the new listener doesn't know the client's session, and WireGuard clients wait 15 s without an answer before they shake hands again. No setting of the preset shortens it, which is what stage 3's F1 is for.

**Loopback:** through the preset a client couldn't reach a service on the server's 127.0.0.1 or the controller; through a plain VLESS listener it reached the service.


## Stage 2 — Clients

- **A client** is one peer of a WireGuard listener, plus what the hub remembers about it: a name and, when the hub made the key, its private key. Migration 6 adds `wireguard_clients`, keyed by the public key, so Adopt, Edit as YAML and restoring a revision keep names and configs. A record is dropped once neither the config nor a kept revision has its public key.
- **The last client** can't be removed on its own, since shoes refuses a listener without one: Remove then offers to disable the listener.
- **Adding one** takes a name. The hub makes the key pair and a pre-shared key and picks the next free address, then the peer goes through the normal review and apply. An advanced choice takes a public key instead, and such a client has no config to show.
- **The config** comes from spec 29's builder in `sidecar/src/share.rs`, through the same Share routes: the answer gains `configs: [{label, filename, text}]` beside `links`. The text is the client's private key, address, DNS and MTU, every `amnezia` value under its `.conf` name (`Jc`, `HeaderProtectionKey`, …), the server's public key, the pre-shared key, the endpoint, `AllowedIPs = 0.0.0.0/0, ::/0` (IPv6 goes into the tunnel rather than around it) and `PersistentKeepalive = 25`. Golden tests cover plain WireGuard, 2.0 and 3.1.
- **Panel:** a WireGuard listener's row gets **Clients**: names and addresses, with Show config, Rename and Remove, and **Add client**. Show config is the Share dialog with a QR code, Copy and Download; it can be opened again later.
- **Access:** session or admin token. Read tokens see names and addresses. Over MCP a client can be listed, added and removed, and its config is never in the answer.
- **Feature flag:** `wireguard-clients` in `/status`.

### As built

- **Adding is two steps.** `POST /api/v1/wireguard-clients` takes an entry (saved or not) and a name, makes the keys, keeps the private one, and answers the entry with the new peer and nothing applied. The panel reviews and saves that entry like any change, so a client can be added to a listener that isn't saved yet: the preset's form adds its first one by name. Over MCP, `add_client` does both at once.
- **A name is one client's on its listener,** compared as users' names are (ASCII letters in either case are the same): adding or renaming to a name another client there has is refused, so a request sent again adds no second client (spec 34). Only peers of the entry count, so a review given up doesn't keep its name. Imports and restored revisions aren't held to it: a moving server may have two alike.
- **Records outlive a change by a day.** One whose public key is in no kept revision is dropped after 24 hours, checked when a config is applied, so a review left open keeps its client.
- **Routes:** `GET` lists every listener's clients, `PUT` renames one (no revision; audited as `client_renamed`). Public keys go in bodies, since base64 has slashes. The Share routes take `client`, a public key, for one client's config.
- **DNS** in a config is `1.1.1.1, 1.0.0.1`, reached through the tunnel. `MTU` is the listener's, or what shoes uses without one. A 3.x key that sets nothing is left out, since an older client refuses a config that names it.
- **A listener in the YAML editor** shows its clients and their configs, and renames them. Adopt it to add or remove one.
- On a WireGuard row, **Clients** takes Share's place.

Checked 2026-12-07 in a Linux VM with shoes panel-0.3.8-1, the hub and amneziawg-go v3.1.20261116 as the client, given the hub's configs as they came (2.0, 3.1 and plain WireGuard; a 2.0 config also through amneziawg-tools v1.0.20260618-2, from before 3.x): two clients connected at once and Connections showed each one's tunnel address; a removed client was cut off; restoring brought back its name and the same config, which connected again. The clients' private keys were in the hub's table of them and in no log, audit row, revision or read token's answer.

Checked 2026-12-18 with the apps people use, on Android 16 in the emulator (a Pixel 9a whose camera looks into a drawn room, with the panel's QR code on its wall) and a fresh hub from master (b457807) in a VM. In the panel, only the client's name was typed. Each app scanned that one code and connected, and shoes' own count for the client grew with each:

| App | Through the tunnel |
|---|---|
| AmneziaWG 3.1.20260814 | 5 MB |
| AmneziaVPN 5.1.1.10 ("AmneziaWG (version 2)") | 5 MB |
| KVN 0.4.0-dev+5997da6 | 18 MB |

AmneziaWG's scanner needs the code closer than KVN's: it didn't read it across the room, where KVN did, and did a step nearer, where AmneziaVPN was tried too. Not checked: a phone in the hand, iOS, and a 3.1 listener with these apps (amneziawg-go covers 3.1).

**Automated** on 2026-12-11 (`sidecar/tests/e2e_amneziawg.rs`): amneziawg-go v3.1.20261116 connects to the preset with the hub's 2.0 and 3.1 configs as they come and moves data both ways. With 3.1 also: traffic and last handshake per client, a client that stays connected while another is added and removed, the removed one cut off, a wrong header protection key refused, and private networks out of reach.

## Stage 3 — The fork: clients that survive a change

Until this stage, adding a client, or saving any other listener, interrupts every AmneziaWG client. It comes before spec 31, where users come and go without anyone watching. Two changes to shoes, each on its own branch of the fork and written so it can be proposed upstream, as 24 §10 asks:

| # | Change | Why it's feasible |
|---|---|---|
| F1 | A reload keeps a WireGuard listener running when only its peers, rules or other entries changed, and adds or removes peers in place | gotatun already has `add_peer`, `remove_peer` and `update_peer` on a running device. The work is in shoes' reload, which rebuilds the rules and resolver that a running listener holds |
| F2 | The controller reports, per peer, payload bytes (open and closed connections) and the last handshake | shoes already reads each peer's counters for its periodic log, and `shoesScopeTotals` already counts per listener |

Then a new `panel-` release and pin, the impact review stops naming listeners that survive, and Clients shows each one's traffic and when it was last seen.

**As built**, in panel-0.3.8-2, from the fork's branches `feat/wireguard-reload` and `feat/wireguard-peer-totals`:

- A listener survives a reload that changes only its peers, name, rules, DNS or sniffing, or other entries. It restarts, and the review names it, when its key, addresses, port, MTU, AmneziaWG values, limits or `wireguard_name` change, when the global WireGuard UDP buffer does, or when it has a `peer_client_chain`.
- A removed client's connections end at once. One whose pre-shared key changed has to shake hands again.
- Other open connections keep the rules they began with, and have `reload_grace_secs` (300 s unless set) to finish, as a TCP listener's do. So a download that outlasts it is cut after a reload, and the client itself stays connected. Spec 31 sets the grace to a day.
- WireGuard exits still restart on every reload.
- If shoes rejects a config, clients that config removed shake hands again after the rollback.
- `/connections` has `shoesPeerTotals`: `inbound`, `publicKey`, `upload`, `download` and, once there was one, `lastHandshake`. The counts last until shoes restarts, as `shoesScopeTotals` do. Clients says "Connected" for three minutes after a handshake, which is how long a WireGuard session lasts.

**Measured** (the stage 2 lab with the released panel-0.3.8-2, two AmneziaWG 2.0 clients of one listener, through the hub): with one downloading 400 MiB, adding the second and saving another listener paused it by at most 0.12 s; on panel-0.3.8-1 the same download died. The counts were 0.2 to 0.3% above the bytes the clients received, probably what was in flight when they stopped. Removing a client stopped its download and its count at once, the other's didn't notice, and added back it was through in 1 s.

## Stage 4 — Import

A `.conf` becomes an entry: a client's becomes an exit, and a server's becomes a listener with its peers, keys and parameters, so a docker-amneziawg server moves over without touching its clients. 1.x files are refused with the reason.

### As built

- **The panel reads the file** (`frontend/src/forms/wireguard-conf.ts`), chosen or pasted, and opens the usual form on the entry, with a note of what the file said that has no place in it (`PostUp`, `DNS`, …). The hub gets an ordinary entry. A file with one `Endpoint` is a client's; one whose peers have none is a server's; in the wrong place, the dialog says where it goes. A problem names a key and a line and never quotes a value.
- **Exits:** Add exit takes a client's file and names the exit after it.
- **Listeners:** Add listener takes a server's file. What makes its clients keep working:
  - *MTU 1420,* unless the file says otherwise: wg-quick's usual one. shoes' own default is smaller and drops the larger packets of clients that have 1420.
  - *DNS:* docker-amneziawg's clients ask the server's tunnel address, where nothing would answer. A rule ahead of the others sends those queries to 1.1.1.1; the form's routing says so and keeps it. It's left out when the clients' own files name another resolver.
  - *The server's networks* stay reachable, so only localhost is blocked, where the preset also blocks private networks.
  - *The port* is the file's `ListenPort`, and the form's note asks to check it, since a container's published port is only in the clients' files.
- **Names** come from the comments tools leave at a `[Peer]` (docker-amneziawg, wg-easy, PiVPN, Amnezia and others). `POST /api/v1/wireguard-clients/import` (session or admin token) has the hub remember them before the listener is added; a name it already has stays, and like a prepared client an unused one is dropped in a day.
- **The clients' own files,** chosen along with the server's, add what the server never knew: their private keys, so the hub can show their configs again, and the port they connect to.
- **1.x:** only `J1`, `J2`, `J3` and `Itime` are refused. docker-amneziawg's `AWG_VERSION=1.5` files don't have them, and work.
- **Left out:** a network behind a client, which shoes wouldn't route to (the note says so), and a second address of one family.

Checked 2026-12-08 in the stage 2 lab with shoes panel-0.3.8-2: an amneziawg-go server and client from docker-amneziawg-style files, then the server stopped and the imported listener started in its place. The client, not touched, was through after 16 s (it waits 15 s before it shakes hands again), with DNS answered at the old address, and UDP packets of 1420 bytes inside the tunnel arrived; without the MTU, ones of 1408 already didn't. The other client's file, imported as an exit, connected too. Not yet checked: a real docker-amneziawg host.

Each stage is its own PR. Stages 1 and 2 ship together.

## Acceptance criteria

- [x] From a fresh hub: the preset, one client, its QR code scanned by the AmneziaWG app on a phone, and traffic through the tunnel, with nothing typed but names. The same config imported by the AmneziaVPN app and by KVN. *All three by QR code on an emulated Android phone, 2026-12-18 (above).*
- [x] Every set the generator makes, a thousand of each version, satisfies its constraints, and `shoes check` accepts a sample of each.
- [x] Two clients on one listener work at once, and Connections tells them apart.
- [x] A client can't reach the hub's own loopback services through the preset.
- [x] Removing a client ends its access, and restoring the earlier revision brings back its name and config.
- [x] No client key appears in a log line, an audit row, a revision summary, a read token's answer or an MCP result.
- [x] Stage 1's measurements are in this spec and the preset's limits follow from them.
- [x] Stage 3: with one client downloading, adding a second and saving another listener interrupt nothing, and the counts match the bytes moved within 2%.
- [x] Stage 4: a server's file becomes a listener that its clients, unchanged, connect to.
- [x] Every screen at 375, 768 and 1280 px, in both languages and themes; panel and sidecar checks pass.

## Implementation steps

To be written per stage when the draft is agreed, as spec 30 did.

## Decisions

**The owner's (2026-12-07):** stage 3's changes to shoes go ahead. They are the first that touch how the fork runs rather than add to it, so each rebase costs more until upstream takes them; without F1, managing users means interrupting everyone.

**Still open, for the owner:** a UDP port on the test VPS for the real-client checks.

**Mine, open to challenge:**

- AmneziaWG 2.0 by default and 3.1 on request: a client that doesn't know 3.x can't connect at all, and no list says which do.
- The hub keeps clients' private keys. It already holds every other listener's credentials, and a config that can be shown once is a config made again.
- IPv4 inside the tunnel first.

# Spec 29 — Share link and QR for a listener

**Status:** proposed ([#114](https://github.com/AYastrebov/shoes-panel/issues/114)) · **Priority:** P1 · **Difficulty:** M · **Depends on:** [27](27-protocol-forms.md) (merged), [28](28-shoes-0.3.7.md) (merged) · **Part of:** milestone 5 (Sharing) of [24](24-deep-integration.md), its first slice

Protocol facts are from [research/shoes-protocols.md](research/shoes-protocols.md) (each protocol's "Share link" line) and [24](24-deep-integration.md) §7. The link formats are client conventions, not shoes'; none is checked by `shoes check`.

## Goal

An operator who has made a listener with the panel can hand it to a client app without reading YAML: the listener's row offers **Share**, which shows a QR code and a copyable link for that listener.

**Why now:** on 2026-11-10 a real client connected through the VLESS + Reality preset on the test VPS, but only after the config was read over SSH, the Reality public key derived from the private key by hand, and a `vless://` link assembled and rendered with `qrencode`. Every value needed was already in the hub.

## Non-goals

- Users, per-user links, limits and usage: milestone 4.
- Subscription URLs, the landing page, and the sing-box, Clash Meta and shoes client formats: the rest of milestone 5. This spec builds the one link builder they will share.
- A stored public address per listener (24 §7's "public address overrides"). The dialog asks for the address; see "The server address".
- Links for entries written by hand in the YAML editor or `main.yaml`. Adopt the entry first.
- Links for client groups (exits), TUN entries, or protocols with no link convention.

## Anti-goals

- **A second link builder.** 24 §7 allows one, in the hub, with golden tests. The panel never assembles a link.
- **Links in logs, the audit log or revisions.** A link is a credential.
- **A guess presented as fact.** Where the builder had to choose a value the listener doesn't state (the address, the TLS fingerprint), the dialog says so.

## What a link needs

| Protocol (as the form writes it) | Link | From the entry | Not in the entry |
|---|---|---|---|
| VLESS in a Reality target, Vision on or off | `vless://<uuid>@<host>:<port>?encryption=none&security=reality&sni=<target name>&pbk=<public key>&sid=<short id>&fp=chrome&type=tcp[&flow=xtls-rprx-vision]#<name>` | `user_id`, the Reality target's name, its first `short_ids` item, `vision` | host; `pbk`, derived from `private_key` (the hub's `reality-public-key` generator already does this); `fp` |
| VLESS in a TLS target | the same with `security=tls&sni=<target name>` and no `pbk`/`sid` | `user_id`, the target's name, `alpn_protocols` | host; `fp` |
| VLESS or Trojan over WebSocket in TLS | adds `type=ws&path=<matching_path>&host=<sni>`, and `ed=<max_early_data>` when early data rides `Sec-WebSocket-Protocol` | the WebSocket target | host |
| Trojan in a TLS target | `trojan://<password>@<host>:<port>?sni=<target name>#<name>` | `password`, the target's name | host |
| Shadowsocks, 2022 ciphers included | `ss://<base64url(cipher:password)>@<host>:<port>#<name>` (SIP002; percent-encoded userinfo for 2022 ciphers) | `cipher`, `password` | host |
| Hysteria2 | `hysteria2://<password>@<host>:<port>/?sni=<name>[&obfs=salamander&obfs-password=…]#<name>` | `password`, `obfs` | host; `sni` |
| TUIC | `tuic://<uuid>:<password>@<host>:<port>?sni=<name>&alpn=h3&udp_relay_mode=native#<name>` | `uuid`, `password` | host; `sni` |
| AnyTLS in a TLS target | `anytls://<password>@<host>:<port>?sni=<target name>#<name>` | each user's `password` | host |
| SOCKS5, HTTP | `socks://…`, `http://user:pass@host:port` | `username`, `password` | host |

No link: Snell, ShadowTLS, WireGuard, `sudoku_mask`, port forward, Mixed, NaiveProxy behind anything but plain TLS, XHTTP (its `extra` JSON isn't portable), VMess (stage 2 of this spec if wanted). The dialog names the protocol and says there is no link convention for it, as 24 §7 asks.

**Several credentials.** A listener with several TLS or Reality targets, or an AnyTLS or NaiveProxy `users` list, gives one link per target and user. The dialog lists them by target name and user name.

**Self-signed certificates.** A TLS, Hysteria2 or TUIC listener whose certificate the client can't verify needs `insecure=1` (or `allowInsecure=1`) in the link. The hub can't tell whether a certificate is publicly trusted, so the dialog has an "The certificate is self-signed" switch, off by default, that adds it. A certificate source of type ACME leaves the switch hidden.

## The server address

The hub knows where it listens, not the name clients reach it by. The dialog has a **Server address** field:

- it starts as the host in the browser's address bar (the operator reached the panel by it), unless that is `localhost` or a loopback address, when it starts empty and must be filled;
- the last value used is remembered in this browser (`localStorage`, not a secret), per hub;
- the link's port is the listener's, with an optional **Port** override for NAT and port-forward setups.

The address is sent with the request; the hub stores nothing. A stored per-listener public address arrives with milestone 4's templates.

## Hub

`POST /api/v1/entries/{id}/share` with `{ "host": "…", "port": 2083?, "insecure": false? }`. Session required, same-origin guard as every mutating route (a POST so the address and the answer stay out of URLs and logs), `Cache-Control: no-store`.

Answer:

```json
{
  "links": [
    { "label": "www.google.com", "protocol": "vless", "uri": "vless://…", "assumed": ["fp"] }
  ],
  "unsupported": [ { "label": "…", "reason": "no_link_format", "protocol": "snell" } ]
}
```

- `assumed` names the parameters the builder chose rather than read (`fp`, `sni` for QUIC listeners without a named target), so the dialog can say so.
- 404 for an unknown or disabled row, 422 for a row that isn't a server entry or a `host` that isn't a hostname or IP literal.
- Nothing about the request or its answer is logged or audited, as for the generators (`http/generate.rs`).
- A new feature flag, `share-links`, in `/status` `features`; the panel shows Share only with it.

`sidecar/src/share.rs` is the builder: the stored entry (JSON) in, links out, no I/O. It reuses the Reality public key derivation already in `generate.rs`. Golden tests cover every row of the table above from the fixtures the forms already write (`tests/fixtures/presets/*.json` and stage 2's), one expected URI per fixture, plus percent-encoding cases (a password with `@`, `#`, `/` and non-ASCII; an IPv6 host in brackets).

## Panel

- **Share** in a panel row's More menu (`row-menu.ts`), on the Listeners page, for server entries, when the hub offers `share-links`. Disabled rows show it `aria-disabled` with "Enable the listener first".
- `ShareDialog.vue` (lazy, with the Listeners route): the address and port fields, the self-signed switch where it applies, then one block per link: its label, the QR code, the link in a read-only field with **Copy**, and a line naming what was assumed. The links are fetched when the dialog opens and again when a field changes (debounced); they live only in the dialog's state and are dropped when it closes.
- **The QR code** is drawn in the browser as inline SVG, so the link never leaves the page. Its module colours are fixed dark-on-light in both themes (scanners need the contrast), on a light plate with a quiet zone of four modules. `role="img"` with an `aria-label` that names the listener, never the link.
- The link field is masked like other secrets until **Show**, since a shoulder-surfed link is a leaked credential; the QR is shown at once, since showing it is the point.
- English and Russian; phone-first: at 375 px the QR is at least 240 px wide and the Copy target 44 px.
- The mock hub answers `share` with a builder-shaped fake for the presets.

## Acceptance criteria

- [ ] For each of the eight stage 1 presets, the hub's link for the preset's fixture equals its golden URI.
- [ ] A real client imports the QR for VLESS + Reality + Vision from the panel and connects through the test VPS, with no value typed by hand. The same for at least one of Hysteria2 or TUIC and one of Trojan or AnyTLS, as the VPS's open ports allow. This also closes spec 27's open real-client criterion for those presets.
- [ ] A listener with two Reality targets and an AnyTLS listener with two users each give two links, labelled.
- [ ] A protocol with no link convention says so, and offers no QR.
- [ ] The request and the links appear in no log line, audit row or revision; the response is `no-store`.
- [ ] The dialog at 375, 768 and 1280 px, in both languages and themes: no horizontal overflow, the QR scannable from a phone in both themes, focus returns to the row's More button on close.
- [ ] `cd frontend && npm run lint && npm test && npm run build && npm run check:bundle` and `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` pass.

## Implementation steps

1. `share.rs`: the builder and its golden tests, from the existing fixtures.
2. The route, the feature flag, and HTTP tests (auth, same-origin, 404/422, no-store, nothing logged).
3. The QR encoder for the panel (see the open decision), with tests against known vectors.
4. `ShareDialog`, the row menu item, the mock hub, locales.
5. The design pass at 375 px in both languages; the check on the VPS with real clients.
6. Docs: `ROADMAP.md`, the three `AGENTS.md` files, the skill references, `CHANGELOG.md`.

## Decisions to make

**Mine, open to challenge:**

- The builder lives in the hub, as 24 §7 says, even though the browser already holds every value in the form. One builder, one set of golden tests, and milestone 5's subscriptions need it there anyway.
- The address is asked for and remembered in the browser; nothing is stored on the hub in this spec.
- `fp=chrome` on every TLS and Reality link, named as an assumption.
- VMess and XHTTP are left out of the first cut.

**The owner's:**

1. **The QR encoder.** A small dependency loaded only with the dialog (for example `qrcode-generator`, about 10 KB), or a hand-written encoder in the repo (no dependency, a few hundred lines to own and test). The panel has no UI or chart library so far; I'd take the dependency here, since QR encoding is a fixed standard and a subtle bug means a code that silently won't scan.
2. **Where Share lives.** The row's More menu only, or also a button in the form's header after a save.
3. **Masking the link text.** Masked until Show, as proposed, or shown at once like the QR.

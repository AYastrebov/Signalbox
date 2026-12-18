# Spec 29 — Share link and QR for a listener

**Status:** built; proven with real clients: VLESS + Reality from a phone on the test VPS, every stage 1 preset with mihomo in a lab ([#114](https://github.com/AYastrebov/signalbox/issues/114)) · **Priority:** P1 · **Difficulty:** M · **Depends on:** [27](27-protocol-forms.md) (merged), [28](28-shoes-0.3.7.md) (merged) · **Part of:** milestone 5 (Sharing) of [24](24-deep-integration.md), its first slice

Protocol facts are from [research/shoes-protocols.md](research/shoes-protocols.md) (each protocol's "Share link" line) and [24](24-deep-integration.md) §7. The link formats are client conventions, not shoes'; none is checked by `shoes check`.

## Goal

An operator who has made a listener with the panel can hand it to a client app without reading YAML: the listener's row offers **Share**, which shows a QR code and a copyable link for that listener.

**Why now:** on 2026-11-10 a real client connected through the VLESS + Reality preset on the test VPS, but only after the config was read over SSH, the Reality public key derived from the private key by hand, and a `vless://` link assembled and rendered with `qrencode`. Every value needed was already in the hub.

## Non-goals

- Users, per-user links, limits and usage: milestone 4.
- Subscription URLs, the landing page, and the sing-box, Clash Meta and shoes client formats: the rest of milestone 5. This spec builds the one link builder they will share.
- A stored public address per listener (24 §7's "public address overrides"). The dialog asks for the address; see "The server address".
- Links for entries in `main.yaml`, which the panel never reads secrets back from. (Entries written in the YAML editor were a non-goal at first, "adopt the entry first"; the first real use hit exactly that, so they are served too: see "As built".)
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
| VLESS or Trojan over XHTTP: in TLS or Reality, on QUIC (HTTP/3) or in the clear | adds `type=xhttp&path=<path>&host=<host or sni>&mode=<mode>`, and `extra=<JSON>` when the server requires headers (`matching_headers`, the first value of each) or sizes (`x_padding_bytes`, `sc_max_each_post_bytes`) of its clients; on QUIC `security=tls&alpn=h3`; never `flow` (shoes has no Vision over XHTTP) | the XHTTP layer; `mode` is `auto` when it's not set | host |
| Trojan in a TLS target | `trojan://<password>@<host>:<port>?sni=<target name>#<name>` | `password`, the target's name | host |
| Shadowsocks, 2022 ciphers included | `ss://<base64url(cipher:password)>@<host>:<port>#<name>` (SIP002; percent-encoded userinfo for 2022 ciphers) | `cipher`, `password` | host |
| Hysteria2 | `hysteria2://<password>@<host>:<port>/?sni=<name>[&obfs=salamander&obfs-password=…]#<name>` | `password`, `obfs` | host; `sni` |
| TUIC | `tuic://<uuid>:<password>@<host>:<port>?sni=<name>&alpn=h3&udp_relay_mode=native#<name>` | `uuid`, `password` | host; `sni` |
| AnyTLS in a TLS target | `anytls://<password>@<host>:<port>?sni=<target name>#<name>` | each user's `password` | host |
| SOCKS5, HTTP | `socks://…`, `http://user:pass@host:port` | `username`, `password` | host |

No link: Snell, ShadowTLS, WireGuard, `sudoku_mask`, port forward, Mixed, NaiveProxy behind anything but plain TLS, VMess (stage 2 of this spec if wanted). The dialog names the protocol and says there is no link convention for it, as 24 §7 asks. ([Spec 32](32-amneziawg.md) plans config files with a QR code for WireGuard and AmneziaWG.)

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

- **Share** on a panel row of the Listeners page (in its More menu until December 2026, spec 35), for server entries, when the hub offers `share-links`. A disabled row has it in the menu (`row-menu.ts`), `aria-disabled` with "Enable the listener first".
- `ShareDialog.vue` (lazy, with the Listeners route): the address and port fields, the self-signed switch where it applies, then one block per link: its label, the QR code, the link in a read-only field with **Copy**, and a line naming what was assumed. The links are fetched when the dialog opens and again when a field changes (debounced); they live only in the dialog's state and are dropped when it closes.
- **The QR code** is drawn in the browser as inline SVG, so the link never leaves the page. Its module colours are fixed dark-on-light in both themes (scanners need the contrast), on a light plate with a quiet zone of four modules. `role="img"` with an `aria-label` that names the listener, never the link.
- The link field is masked like other secrets until **Show**, since a shoulder-surfed link is a leaked credential; the QR is shown at once, since showing it is the point.
- English and Russian; phone-first: at 375 px the QR is at least 240 px wide and the Copy target 44 px.
- The mock hub answers `share` with a builder-shaped fake for the presets.

## Acceptance criteria

- [x] For each of the eight stage 1 presets, the hub's link for the preset's fixture equals its golden URI. *`presets_have_golden_links` (`sidecar/src/share.rs`), which also fails when a preset fixture has no golden link.*
- [x] A real client imports the QR for VLESS + Reality + Vision from the panel and connects through the test VPS, with no value typed by hand. The same for at least one of Hysteria2 or TUIC and one of Trojan or AnyTLS, as the VPS's open ports allow. This also closes spec 27's open real-client criterion for those presets. *VLESS + Reality + Vision: done on 2026-11-10, on a hub built from master ee9fff9. The owner adopted the listener (it was a YAML editor entry, which has no Share), opened Share, scanned the panel's QR and connected; shoes' log then showed the listener's connections rising from 0 with none refused. The others: done on 2026-12-18 in a lab, since the VPS has no TCP port open for Trojan or AnyTLS. mihomo 1.19.35 got a file with the links Share gave for the six presets that serve clients over the internet (VLESS + Reality + Vision, Hysteria2, TUIC, Trojan + TLS, AnyTLS, Shadowsocks 2022) and nothing else about them, and downloaded 3 MB through each. The links were read as text; no phone scanned these QR codes. With a self-signed certificate and the switch on, five of the six still work: mihomo ignores `allow_insecure` in a TUIC link on purpose, so TUIC needs a trusted certificate there (the guide says so).*
- [x] A listener with two Reality targets and an AnyTLS listener with two users each give two links, labelled. *`one_link_per_target_and_user_labelled`.*
- [x] A protocol with no link convention says so, and offers no QR. *`names_what_has_no_link` (hub); "offers the self-signed switch … and what has no link" (`ListenersView.spec.ts`).*
- [x] The request and the links appear in no log line, audit row or revision; the response is `no-store`. *`share_gives_a_listeners_links` (`sidecar/tests/entries.rs`): the header, the audit log and the revision count. The handler writes no log line; the panel keeps the links only in the dialog's state.*
- [x] The dialog at 375, 768 and 1280 px, in both languages and themes: no horizontal overflow, the QR scannable from a phone in both themes, focus returns to the row's More button on close. *1280 px light and 375 px dark at build time (QR decoded, focus return checked); later, against the mock hub with a two-target TLS listener: 768 px in Russian, dark, and 375 px in English, light: two labelled links, no horizontal overflow, the code 272 px wide on the phone, controls 44 px but the bare checkbox (its label is the target).*
- [x] `cd frontend && npm run lint && npm test && npm run build && npm run check:bundle` and `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` pass. *On macOS, apart from `dropping_the_last_handle_stops_shoes`, which reads `/proc` and fails there with or without this change.*

## As built

- **Hub.** `sidecar/src/share.rs` is the builder; `POST /api/v1/entries/{id}/share` (`http/entries.rs`) serves it for an enabled panel row; `/status` offers `share-links`. A disabled or unknown row is a 404, a row that isn't a listener or a bad `host` a 422.
- **What differs from the table above.** SOCKS5 uses v2rayN's `socks://<base64(user:pass)>@host:port`. A default TLS target, Hysteria2 and TUIC name no server name, so the link's `sni` is the server address when that is a hostname (listed in `assumed`) and absent when it is an IP. `reason` codes beyond `no_link_format`: `needs_tls` (Trojan or AnyTLS outside TLS), `vless_encryption` (the client's key can't be derived from the server's `decryption`), `reality_mldsa65` (only shoes derives the verify key), `trojan_shadowsocks`, `bad_key`, `no_credential`. Early data becomes `ed=` only when it rides `Sec-WebSocket-Protocol`.
- **YAML editor listeners** (added after the first real use, where the listener to share had to be adopted first). `POST /api/v1/entries/share` with `{ "index": n, "host": …, "port"?, "insecure"? }` and `If-Match` gives the links of item `n` of the YAML editor's text, numbered as the list and Adopt number it; a stale revision is a 412, so a text that moved can't answer for another item. Such an entry runs as written, so there is nothing to enable. On the Listeners page a YAML editor server row has **Share…** beside Adopt.
- **Panel.** `ShareDialog.vue` and `ShareQr.vue` load on the first Share, in a chunk of their own (about 10 KB gzip with the encoder, `qrcode-generator` 2.0.4); `listenerMenuItems` (`row-menu.ts`) adds Share ahead of Edit as YAML; `listener-info.ts` `mayBeSelfSigned` decides whether the self-signed switch shows. The address is remembered under `signalbox:share-host`.
- **Checked in Chromium against the mock hub** at 1280 px (light) and 375 px (dark): the QR images cut from both screenshots decode back to the exact link (`zbarimg`), the code is 272 px wide on the phone, inputs and buttons are 44 px there, no horizontal overflow, no console errors, focus returns to the row's More button.
- **Not done yet:** the rest of the real-client criterion (a QUIC preset and a TLS one). The 768 px width, the Russian pass and the dialog with two links were checked later (above).
- **Found in use:** the first listener the owner wanted to share was a YAML editor entry, so it had to be adopted first, as the non-goals say. The hub already reads those entries into the same shape for the list, so Share now serves them too ("YAML editor listeners" above).

## Implementation steps

1. `share.rs`: the builder and its golden tests, from the existing fixtures.
2. The route, the feature flag, and HTTP tests (auth, same-origin, 404/422, no-store, nothing logged).
3. The QR encoder for the panel: a small dependency in the dialog's lazy chunk, with a test of the drawn symbol's structure; in the browser check the rendered code is decoded back to the link.
4. `ShareDialog`, the row menu item, the mock hub, locales.
5. The design pass at 375 px in both languages; the check on the VPS with real clients.
6. Docs: `ROADMAP.md`, the three `AGENTS.md` files, the skill references, `CHANGELOG.md`.

## Decisions to make

**Mine, open to challenge:**

- The builder lives in the hub, as 24 §7 says, even though the browser already holds every value in the form. One builder, one set of golden tests, and milestone 5's subscriptions need it there anyway.
- The address is asked for and remembered in the browser; nothing is stored on the hub in this spec.
- `fp=chrome` on every TLS and Reality link, named as an assumption.
- VMess and XHTTP are left out of the first cut. *XHTTP links came in December 2026, in Xray's form; `extra` is only there when the server requires it, since not every client reads it.*

**The owner's (answered 2026-11-10, taking the recommendations):**

1. **The QR encoder** is a small dependency loaded only with the dialog, not a hand-written one.
2. **Share lives** in the row's More menu only. *Since December 2026 it's a button on the row: the menu hid what a listener is for (spec 35, "After the stages").*
3. **The link text** is masked until Show; the QR is shown at once.

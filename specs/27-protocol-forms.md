# Spec 27 — Protocol forms

**Status:** stages 1 and 2 merged; stage 3 done, in review (stages 4–5 remain) · **Priority:** P1 · **Difficulty:** XL · **Depends on:** [26](26-apply-pipeline.md) (shipped in v0.3.0)

Milestone 3 of [24-deep-integration.md](24-deep-integration.md) (§5, §12). What shoes accepts, field by field: [research/shoes-protocols.md](research/shoes-protocols.md) and [research/shoes-config-model.md](research/shoes-config-model.md). Everything here targets the pinned shoes (`deploy/shoes-pins.env`, 0.3.6 today); master-only fields from the research stay out until the pin moves.

## Goal

An operator configures shoes from forms instead of YAML. They can:

1. add a listener by picking a protocol (or a preset such as "VLESS + Reality + Vision"), filling a short form whose keys and IDs are generated for them, and applying it;
2. edit, reorder, disable and delete what they made, from a phone as well as a desk;
3. do the same for exits, chains and groups, then rules, DNS, TUN, certificates and global settings;
4. turn an entry they wrote in the YAML editor into a form-managed one (**Adopt**), and back (**Edit as YAML**), without losing a field.

Every change goes through the M2 pipeline (`shoes check`, swap, SIGHUP, confirm, roll back, revision), so a form never reports success shoes didn't confirm.

**Why now:** M2 made applying safe; the editor is still the only way in, and it assumes the operator knows shoes' YAML. Forms are what make the panel the way to run shoes ([24](24-deep-integration.md) §1), and M4 (users) and M5 (sharing) build on listeners the panel understands.

## Non-goals

- Users, limits and share links (M4, M5). A listener form takes the protocol's own credential fields (a password, a UUID, a user list where shoes has one), nothing more.
- Operator files beyond `main.yaml`. shoes still runs `main.yaml panel.shoes.yaml`. `main.yaml`'s entries are shown read-only and can't be adopted: it holds the controller, and the panel never writes it ([24](24-deep-integration.md) §4).
- A hub-side schema check. The panel checks fields before sending; `shoes check` stays the authority. (Revises [24](24-deep-integration.md) §5, which listed the agent's field-name check as a schema consumer.)
- `device_fd` TUN (mobile only), `clash_api_*` entries (the controller is the installer's), remote agents (M6).
- Scheduled applies. Every form apply is a deliberate click, as in M2.

## Anti-goals

- **Losing fields.** Saving a form, adopting an entry or moving it back to YAML never drops or rewrites a field the form doesn't know. Comments are lost only with the one item being adopted (the ones directly above it and inside it), and the dialog says so.
- **A form that disagrees with shoes.** A form never writes something its own checks accept but `shoes check` will refuse for a reason the research already documents (§ "Field rules" below).
- **Hiding shoes' limits.** Where shoes can't do something (Hysteria2 server obfuscation, UDP through a Trojan or SOCKS exit), the form says so instead of offering a switch that does nothing ([24](24-deep-integration.md) §5).
- **Two sources of field truth.** Field names, types, enums and defaults come only from the generated JSON Schema. The panel's own metadata may add labels and layout, never a field the schema lacks.
- **Desk-only forms.** Unlike the editor, every form works at 375 px (PRODUCT.md).

## Config model

`panel.shoes.yaml` keeps M2's two parts. M3 fills the first.

1. **Managed entries:** one row per entry, in the operator's order, kept in each revision's `managed_json` beside the custom text. The live revision is the desired state. Each row holds the entry **exactly as shoes reads it** (the same object the YAML would parse to, stored as JSON), plus panel metadata: a stable id, an optional note and `enabled`. Each revision records who made the change.
2. **Custom entries:** the editor's text, verbatim, as in M2.

**Rendering.** The hub renders each enabled managed row as one YAML sequence item, in order, each preceded by a comment line naming its id (`# managed: 7`), then the M2 marker and the custom text. Rendering is deterministic: keys keep the stored JSON order, and the panel sorts them in schema order before it sends a row. So an unchanged row renders byte-identically and an unchanged desired state hashes the same (M2's no-op rule).

**Disabled entries** aren't rendered at all. That is the only way to stop a listener without deleting it; shoes has no per-entry off switch.

**Unique names.** A name must be defined once within its kind, across managed rows (enabled or not), custom entries and `main.yaml`, exactly as shoes 0.3.6 requires: rule groups, PEMs, DNS groups and certificate sources each have their own namespace (`validate.rs`, `certificates/mod.rs:572-581`), and client groups and the explicit `name` of servers and TUNs share the controller's control names (`claim`, `control/catalog.rs:210-260`). A `rule_group: x` and a `client_group: x` don't clash. The hub refuses a duplicate with a 422 naming the other entry before running `shoes check`, so the message is the panel's, not a line number in a file the operator never saw. A duplicate inside `main.yaml` alone is left to `shoes check`.

**Revisions.** A revision now snapshots the whole desired state: the managed rows (as JSON) and the custom text. Restore brings back both. History shows which entries a revision added, changed or removed, by name (`#<id>` for an unnamed one: a past revision can't know main.yaml as it was, so it can't give the controller's `inbound-N`), beside the existing rendered diff. A known limit: a new row's id is the largest live id plus one, so deleting the top row frees its id for the next add. History compares rows by id, so across a restore it can show "changed" where one listener was removed and another, given the same id later, was added. Adjacent revisions read correctly.

**Drift import** is unchanged: an edited file on disk comes back as custom text. Managed rows aren't guessed from it.

## Registry

**The JSON Schema is the field authority.** `tools/gen-shoes-schema.mjs` already generates it from shoes' serde types, and the hub serves it. The forms read the same file. (Spec 24 had a TS registry generating the schema; the generator came first in M2, so it stays the source, and the registry becomes an overlay on it.)

**The overlay** (`frontend/src/forms/registry/`) adds what a schema can't say, keyed by entry kind and protocol `type`:

- **Labels and help** in English and Russian (vue-i18n keys), and the shoes docs URL for the page.
- **Layout:** which fields show by default, which sit under "More options", and their order. A field the overlay doesn't place still appears, under "More options", rendered from the schema alone.
- **Widgets** for fields a plain input serves badly: address (single, list, ranges, Unix path), certificate picker, rules editor, user list, key-and-ID generators, the modifier toggles (Vision, H2mux, XUDP).
- **Wrap rules:** which protocols can sit inside which wrapper, and which must be outermost or first in a chain ([24](24-deep-integration.md) §5). The picker offers only legal combinations.
- **Presets:** named starting points that fill several layers at once.
- **Field rules:** the cross-field checks from [research/shoes-config-model.md](research/shoes-config-model.md) §8 that apply to the kinds the stage covers, each with its source citation in a comment and a test. Two that bite in stage 1: VLESS-level `vision` needs native `decryption` (`validate.rs:1797-1803`), while the wrapper's `vision` lives on the TLS or Reality target, needs VLESS as the protocol immediately inside it and refuses native decryption there.

**Coverage test.** For every kind and protocol a stage claims, a test walks the schema and fails on a property the overlay neither places nor marks "More options", and on a label missing in either locale. When the shoes pin moves, the regenerated schema shows exactly what the forms must catch up on.

## Forms

**One form component per entry kind,** driven by the overlay, with protocol bodies chosen from the registry by `type` and a `direction: 'server' | 'client'` prop, so client sides reuse server-side components where shoes' fields match. Wrappers (TLS with its `tls_targets` / `reality_targets` / `shadowtls_targets`, WebSocket, XHTTP, the Sudoku mask) are their own components and nest as shoes nests them. Hand-written components only where the overlay can't express the behaviour (Reality keys, the Shadowsocks cipher and password pair, WireGuard peers).

**Every form has:**

- **Unknown fields kept.** Fields the form doesn't render (from a newer shoes, or added in YAML) sit in an "Other fields" YAML block at the bottom of the form, edited as text and merged back on save. This is what makes Adopt always possible.
- **"View YAML"**, showing exactly what will be rendered for this entry, read-only.
- **A docs link** to the matching shoes-rs.github.io page.
- **Inline checks** from the schema (types, enums, required) and the field rules, as the operator types. A form with errors can be saved as a draft but not applied.
- **Generate buttons** where shoes has a generator (below).

**Saving** opens M2's review dialog: the rendered diff, the reload impact (which QUIC, WireGuard and TUN listeners drop), an optional message, Apply. One click applies one change; the batch window from M2 isn't used for form saves.

**Drafts.** An unsaved form survives a reload in the browser (per-viewer storage, as the editor's draft does), so a long form isn't lost on a flaky link. Drafts live in the browser's `localStorage`, per hub path and signed-in user, and hold passwords and keys in plain text there. Each page keeps its drafts in its own namespace (`listeners:`, `exits:`); a row's draft is keyed by the row id and records the row it was made from, and a draft saved before the namespaces (an unprefixed key) is read as a Listeners one and moved to its new key; if the row has changed since, the form stays read-only until the operator uses the draft or discards it. Drafts survive a session expiry (a long form typed past it survives signing back in). A save or a discard clears its draft, explicit sign-out clears them all, each page drops the drafts in its namespace whose row is gone, and any draft older than 24 hours is dropped when drafts are read or the list loads.

## Pages

New pages under a **Configure** group in the nav, hub mode only, each gated on its feature flag. On a phone each is a list with a full-screen form; on a desk, list and form side by side.

| Page | Stage | Lists |
|---|---|---|
| **Listeners** (`/listeners`) | 1–2 | server entries and TUN |
| **Exits** (`/exits`) | 3 | `client_group` (chains live in rules; see "Stage 3") |
| **Routing** (`/routing`) | 4 | `rule_group`, `dns_group` |
| **Certificates** (`/certificates`) | 4 | `certificate_source`, `pem` |
| **Global** (`/global`) | 4 | `global_limits`, `cache_file_path` |

Each list shows every entry of its kinds from all three sources, labelled **Panel**, **YAML editor** or **main.yaml**, in render order. A row shows the name, the protocol and its layers (`VLESS · Reality · Vision`), the address, and for listeners the live connection count from the controller. Panel rows open the form; YAML-editor rows offer Adopt; `main.yaml` rows are read-only. The YAML editor (`/config`) stays as it is, and its entries link to their form once adopted.

**Adding a listener:**

1. Pick a preset or a protocol. Presets in stage 1: VLESS + Reality + Vision, Hysteria2, TUIC v5, Trojan + TLS, Shadowsocks 2022, AnyTLS, SOCKS5, HTTP.
2. The address, prefilled with a free port. The form warns when the port is taken by another listener in any source.
3. The protocol's fields, with keys and IDs generated on open, so the defaults form a working listener.
   Presets behind TLS or QUIC (Hysteria2, TUIC, Trojan + TLS, AnyTLS) can't make a certificate: they come without an identity (`cert` and `key`, or `certificate_source`), and the form opens with that field flagged until the operator fills it. Stage 1 presets name their listener (`hysteria2`, `trojan`, …, made unique), so its controller name doesn't depend on its position; passwords are generated UUIDs, and SOCKS5 and HTTP get a username and password rather than run open. Trojan + TLS and AnyTLS use `default_tls_target`, so any server name reaches them. VLESS + Reality + Vision borrows `www.google.com` as its Reality target (server name and `dest: www.google.com:443`) so it works as generated; the form opens with a note to choose a `dest` site of one's own, and that the server name and `dest` change together.
4. Routing: everything direct (the default, no `rules` key) or an existing policy rule group, written `rules: [name]`. Groups of rule-set files aren't offered: shoes uses them only through a mask.
5. Review and apply.

## Generators

`POST generate/{kind}` on the hub runs the pinned shoes' generator and parses its fixed output ([research/shoes-runtime.md](research/shoes-runtime.md) §5):

| Kind | Source |
|---|---|
| `reality-keypair`, `reality-mldsa65-keypair` | `shoes generate-reality-keypair`, `generate-reality-mldsa65-keypair` |
| `reality-public-key` `{ private_key }` | the hub, with `x25519-dalek`: the public key of a stored Reality private key, which a listener doesn't keep (shoes derives it the same way, `src/reality/reality_config.rs:113-131` at v0.3.6). A malformed key is a 422 that doesn't repeat it. |
| `ss2022-password` `{ cipher }` | `shoes generate-shadowsocks-2022-password <cipher>` |
| `uuid` (VLESS, VMess, TUIC) | `shoes generate-vless-user-id` |
| `vless-encryption` `{ auth, mode, rtt, lifetime }` | `shoes generate-vless-encryption …` |
| `wireguard-keypair` | the hub, with `x25519-dalek` (shoes has no command) |
| `wireguard-public-key` `{ private_key }` | the hub, with `x25519-dalek`: the public key of a stored WireGuard private key (standard base64, as `wg pubkey` reads it), so a WireGuard listener's form shows the key its clients need. A malformed key is a 422 that doesn't repeat it. Added in stage 2. |
| `short-id` (Reality) | the hub: 8 random bytes as hex |

Each runs with a 5 s timeout and a fixed argument list (no shell). Output that doesn't parse is a 502 with shoes' text. Generated private keys are returned once to the browser that asked and are never logged.

## Adopt and Edit as YAML

**Adopt** turns one custom entry into a managed row:

1. The hub parses the custom text, takes item N's value as the row, and removes exactly that item's lines from the text. Every other line, comments included, stays byte-identical.
2. The dialog shows the custom text's diff and the entry as the form will show it, and notes that the comment lines directly above the item and the comments inside it are dropped (at the top of the text, the first item takes the leading comments too).
3. The new row goes last among the managed rows. Managed entries render before custom ones, so the entry may move ahead of custom entries, and the dialog says so. In 0.3.6 position decides no entry's routing, references or validity, only the default names of unnamed entries (below), so Adopt doesn't refuse the move. Checked in shoes `v0.3.6`:
   - `create_server_configs` (`src/config/validate.rs:127-208`) walks the merged list once, sorting each entry into a map or a list by kind. Names are keyed (client groups `:159`, rule groups `:173`, PEMs `:194`, DNS groups `:203`; a repeat is an error, never "last one wins"), and `cache_file_path` and `global_limits` may appear only once (`:138`, `:147`). References resolve after the whole list is read: client groups by topological sort (`:213`), DNS groups by bootstrap order (`:322`). So a rule can name a group defined later in the list, and moving an entry changes nothing a reference sees.
   - Servers and TUNs keep their relative order (`:177-181`), and each binds its own address. The order changes only startup sequence, not routing.
   - What position does change is **default names** for unnamed entries. The controller catalog calls an unnamed server `inbound-<N>`, an unnamed TUN `tun-<N>` and an unnamed client `client-<N>-<k>`, where N is the entry's 1-based position in the merged list (`src/control/catalog.rs:234`, `:238`, `:255`). The rule projection uses `inbound-<index>` (`src/control/rules.rs:201`). Inline DNS groups are numbered in server order, `__inline_dns_<n>` (`validate.rs:774`), but that name is internal. The catalog also lists client groups in source order (`catalog.rs:202`, `:222`). So moving an unnamed listener renames it in the controller's connections and stats. Default names are claimed in the same namespace as explicit control names (`claim` in `catalog.rs:210-217`), so moving an unnamed server can make its default name clash with a listener explicitly named, say, `inbound-3`. `shoes check` or the reload refuses that clash (409), so nothing broken runs. This isn't specific to Adopt: any add, move or delete of a managed row shifts the positions of everything after it. For that reason the adopt dialog and the listener form should suggest a `name`.
4. Apply. The rendered file differs only in comments and that move, so `shoes check` and the reload see the same config.

Adopt is offered for any entry whose kind has a form in the current stage. Fields the form doesn't know go to its "Other fields" block.

**Edit as YAML** is the reverse: it removes the row and appends the entry, rendered as above, to the end of the custom text. It's the escape hatch for a form that can't express what the operator wants. A disabled row is refused (422): the custom text has no off switch, so the entry would start running. Enable it first, or delete it.

**Which lines go.** An item's lines run from its `-` to its last value line (a `#` line inside a block scalar is a value; saphyr's spans locate it). The comment and blank lines directly above the item go with it, back to the previous item's last value line; comments after its last value line read as the next item's and stay. Adopting the first item takes the comments at the top of the text with it. The blank lines a keep-chomped block scalar (`|+`, `>+`) ends with are part of its value. After cutting, the hub reads the text back and refuses (422) unless every other item is unchanged; an item whose anchor another item uses is refused the same way, with a message naming the anchor. Edit as YAML drops a trailing `...` document-end line (keeping any comments after it) before appending. **Scalars are read the way shoes reads them.** shoes 0.3.6 loads its config with serde_yaml 0.9, and saphyr resolves some plain scalars differently. So the hub loads entries with scalars unresolved (saphyr's loader driven by `saphyr-parser`, a direct dependency for this) and applies serde_yaml's rules (YAML 1.2 core names, with its exceptions): `0123` and `00112233` stay strings (saphyr reads 123 and 112233); `0b11`, `+0x1F` and `-0o17` are numbers; integers fill u64 before i64; an integer beyond 64 bits, `.inf`, `.nan` and tags other than the core five are refused. So is a key that repeats once resolved (`a` and `'a'`), as serde_yaml refuses it, and an anchor or alias whose name uses anything but letters, digits, `-` and `_`: libyaml, under serde_yaml, ends a name at `:`, `?`, `%`, `@` or a backtick, so it reads `&b:x` as the anchor `b` and the text `:x`, where saphyr reads the anchor `b:x` (such an item is listed as `unknown` and can't be adopted). The same reading feeds `GET entries`, the name check and the reload-impact comparison, and the renderer quotes every string serde_yaml would read as something else, so a stored value renders and reads back unchanged.

## Hub API

Under `/<p>/api/v1/`, with M2's session, same-origin guard, body cap and error shape. Every mutating route takes `If-Match: "<live revision id>"` and answers like M2's `PUT config` (200 / 202 / 409 / 412 / 422 / 423), with the revision it made.

| Route | Purpose |
|---|---|
| `GET entries` | `{ live, rows }` (`live` is the live revision id, also the `ETag`): every entry from all sources as `{ id?, source: "panel" \| "custom" \| "main", index, kind, type?, name?, enabled?, note?, entry }`, in render order; an item JSON can't hold, or whose anchors libyaml would read differently, has `kind: "unknown"` and a null `entry`. Secrets in `main.yaml` entries are redacted as in M2. `no-store`. |
| `POST entries/check` `{ entry, id? }` | The M2 check with this entry added or replaced: problems and impact. The panel calls it once, when the operator presses Save, and lists shoes' problems above the form (they aren't mapped to fields). Takes no `If-Match` (it changes nothing); 404 for an unknown `id`, 422 for a non-server entry. |
| `POST entries` `{ entry, note?, position?, message? }` | Add and apply. |
| `PUT entries/{id}` `{ entry, note?, enabled?, message? }` | Replace and apply. |
| `DELETE entries/{id}` | Remove and apply. |
| `POST entries/{id}/move` `{ position }` | Reorder and apply. |
| `POST entries/adopt` `{ index, message? }` · `POST entries/{id}/to-yaml` `{ message? }` | As above. |
| `POST generate/{kind}` | Generators (below): 422 for bad arguments, 404 for an unknown kind, 502 when shoes' output doesn't parse or times out; every response is `no-store`. |

A mutation whose `If-Match` isn't the live revision is a 412 before any id or index is looked up; an unknown row id is a 404. A `position` out of range is a 422: for an add it must be at most the number of rows, and for a move less than it. In stage 1 every entry sent or adopted must be a server entry; from stage 2 a TUN entry is accepted too. Any other kind is a 422 ("Forms for … entries come in a later stage"). A new row's id is the largest live id plus one, from 1. `POST entries/check` checks a disabled row as if it were enabled. Without a `message`, the revision gets one naming the entry: "Add listener edge", "Disable listener edge", "Add TUN vpn", "Adopt entry 2" for an unnamed one. Private keys never go into it. `DELETE` and `to-yaml` take an optional body.

`GET config` and `PUT config` keep working for the editor; `PUT config` refuses a name that clashes with a managed row (422). `GET config` also returns the live revision's `managed` rows, and `GET config/revisions/{id}` returns that revision's. `PUT config` changes only the custom text and keeps the live rows; a restore brings back the restored revision's rows with its text; a drift import moves everything in the file, managed items included, into the custom text.

`/status` gains feature flags, so a newer panel against an older hub hides what the hub can't do. Stage 1 adds `forms-listeners` (the Listeners page and the entries and generate routes) and `forms-adopt` (Adopt and Edit as YAML); stage 2 adds `forms-server-all` (TUN entries in the entries routes, and the `wireguard-public-key` generator); later stages add `forms-exits` and `forms-routing` as they ship. The stage 2 protocol forms need no flag: a stage 1 hub already takes any server entry.

## Storage

Migration `0003`:

- `config_revisions` gains `managed_json`: the managed rows (`id`, `enabled`, `note`, `entry`) in order, as they were at that revision. There is no `managed_entries` table: the live revision is the desired state, so a failed apply needs no table rollback. Revisions from before `0003` have none, which means "no managed entries".

## Stages

One tracking issue for M3 and one PR per stage, each leaving master shippable. A stage's PR updates this spec where reality diverged.

1. **Listeners, the common protocols.** Storage, the entries API, rendering, revisions with managed state; the registry overlay and coverage test; the form framework (unknown fields, view YAML, drafts, checks); the Listeners page; server forms and presets for VLESS (with TLS, Reality, Vision), Hysteria2, TUIC, Trojan, Shadowsocks, AnyTLS, SOCKS, HTTP and Mixed; the generators; Adopt and Edit as YAML for server entries.
2. **Every server protocol and wrapper.** Snell, VMess, NaiveProxy, Port forward, WireGuard (with peers), ShadowTLS, WebSocket, XHTTP; per-listener rules and `dns`; TUN on the Listeners page. The Sudoku mask moves out: it is on shoes master only, not in the pinned 0.3.6 (its schema has no `sudoku_mask`), so it comes when the pin moves. See "Stage 2" below.
3. **Exits.** Client sides of every protocol, `client_group` (round-robin, selector, url-test, fallback), and chains of exits (with the hop rules) in a listener's routing. See "Stage 3" below.
4. **Routing, certificates, global.** `rule_group` (rules or files), `dns_group` (including fake DNS), `certificate_source` (files and ACME), `pem`, `global_limits`, `cache_file_path`; the certificate picker uses them.
5. **Polish.** The design pass (`/impeccable critique` and `polish`) across all forms at 375 px and desk, Russian copy review, and the coverage test extended to every kind, so the schema has no unplaced field.

## Stage 2

What stage 2 built, and where it settled what the sections above leave open. Every rule cites shoes 0.3.6 (`src/config/validate.rs`, `src/config/types/xhttp.rs`, `wireguard.rs`, `server.rs`), and each was checked against the pinned `shoes check`: every case the panel flags, shoes refuses with the same reason.

**Registry.** `SERVER_PROTOCOLS` holds every server type in the 0.3.6 schema (VMess, Snell, NaiveProxy, WireGuard, Port forward, WebSocket and XHTTP join stage 1's), and the coverage test now fails if the schema has a server type without one. It also walks the WebSocket target, ShadowTLS target and both handshake forms, the WireGuard peer and the TUN entry.

**Wrap rules** (`ProtocolSpec.wrappers`, one list of parents per protocol; the picker offers `protocolsFor(parent)`):

| Inside | Offered |
|---|---|
| TLS target (and `default_tls_target`) | every stream protocol, NaiveProxy, WebSocket, XHTTP |
| Reality target | the same |
| ShadowTLS target | stream protocols and WebSocket; not NaiveProxy (TLS or Reality only, `validate.rs:1772-1778`), not XHTTP (`xhttp.rs:553-556`) |
| WebSocket target | stream protocols; not XHTTP (`xhttp.rs:567-570`), NaiveProxy or WebSocket |
| XHTTP | stream protocols |
| Never nested | TLS, Hysteria2, TUIC, WireGuard |

Stream protocols are VLESS, VMess, Trojan, Shadowsocks, Snell, AnyTLS, SOCKS, HTTP and Port forward. Mixed stays top level, as in stage 1.

**Wrappers.** ShadowTLS targets are a third target map on the TLS body, with the handshake as a remote/local choice (remote, a real server's `address`, unless `cert` or `key` is set). A new ShadowTLS target starts with a remote handshake against its own server name on 443 and Shadowsocks inside. WebSocket targets are a list of cards; a single target written as one object stays one object until a second is added. XHTTP nests one protocol.

**WireGuard.** A peers editor: "Add peer with new keys" asks the hub for a keypair, stores the public half, shows the private half once for the client's config, and gives the peer the next free /32 in the interface's IPv4 network. The interface's public key is derived from the stored private key (`wireguard-public-key`), as Reality's is. Field rules: one literal `ip:port` with a nonzero port, or no address with `peer_client_chain` (then every peer needs an endpoint and a keepalive, and no `bind_interface`); UDP only, no TCP or QUIC settings; explicit, nonempty `rules`; MTU 1280–1420; at most one interface address per family.

**Other field rules:** XHTTP's `http_version` against where it sits (h3 only top level on QUIC, whose ALPN must be `h3` alone; auto or h2 inside Reality; inside TLS the target's ALPN must fit the version); VMess `force_aead: false` is refused; one server name can't have two kinds of target (TLS, ShadowTLS, Reality); the walk now enters WebSocket, ShadowTLS and XHTTP bodies, so stage 1's checks apply to protocols nested there.

**Routing and DNS.** `rules` moves out of "More options" and becomes a choice: everything direct (no key), block everything (`block-all`), one policy rule group (`rules: [name]`), or custom rules in YAML. For WireGuard, which has no implicit routing, direct is written `allow-all-direct`, and its empty form starts with it. `dns` is the system resolver (no key), one `dns_group` (`dns: { servers: name }`), or custom YAML. A value the choices can't express opens as custom, unchanged.

**TUN.** The Listeners page adds a TUN device from the Add dialog (behind `forms-server-all`: a free `tunN`, its own private /24), edits a panel TUN row in a TUN form (the same form component, `kind: 'tun'`, checked against `tunEntry`), and adopts a TUN from the YAML editor. Field rules for Linux: a device name and an address unless `device_fd` is set; ICMP needs TCP (it defaults on, so turning TCP off needs ICMP off too); segmentation offload needs a created device without packet information. The form says shoes needs root or CAP_NET_ADMIN for it.

**Not in stage 2:** new presets (the empty forms cover the new protocols), structured editors for `override_rules`, NaiveProxy and AnyTLS user lists, XHTTP limits and `resource_limits` (they stay YAML blocks), and the Sudoku mask (above).

## Stage 3

What stage 3 builds: the Exits page, where the operator makes the servers shoes connects out through, and the routing choice that sends a listener's traffic through them. Everything below was read from shoes `v0.3.6` (`src/config/types/client.rs`, `groups.rs`, `validate.rs`, `health.rs`, `src/control/catalog.rs`, `src/control/store.rs`). The builder runs each refused case through the pinned `shoes check`, as stage 2 did.

**What an exit is in 0.3.6.** shoes has no standalone client entry. A client exists only inline: as a member of a `client_group` (`client_proxies`, each member a group name or an inline client) or inside a rule's `client_chain`. A group member can't be a multi-hop chain at 0.3.6; that is master only. So the panel's unit is the **client group**. An exit is a named group, and listeners, rules and other groups refer to it by name. Chains are lists of exits, written in a rule's `client_chain`. There are no Hysteria2, TUIC or Sudoku clients in 0.3.6; they come when the pin moves.

**The Exits page** (`/exits`, under Configure, behind `forms-exits`) lists every `client_group` from the three sources, in render order, with Panel, YAML editor and main.yaml rows as on the Listeners page. A row shows:
- the name and type (Round robin, Selector, URL test, Fallback);
- the members, one line each: an inline client as `name · protocol · layers · address` (`nl · VLESS · Reality · 203.0.113.7:443`), another group by its name;
- the live pick from the controller's `/proxies` where shoes has one (a selector's `now`, a URL test's choice with its delay, a fallback's current member), with a link to that group on the Proxies page;
- which entries use it, from every source ("used by listener edge, group auto"). The panel finds a reference by its shape: a `client_chain`/`client_chains`/`client_proxies` value, a pool, or a `dest_client_chain`/`peer_client_chain`, in every row's entry.

**Adding an exit.** The Add dialog offers:
1. **One server:** a protocol picker over the client protocols. It makes `{client_group: <name>, client_proxies: [<one inline client>]}`, type round-robin, so the group name is the exit's name. The inline client gets `name: <group>-1`, because inline client names claim controller names (below) and an unnamed one would take a position-based `client-<N>-<k>`.
2. **A group of exits:** selector, URL test, fallback or round robin, with members picked from existing groups (and `direct`). New inline members can be added inside the group form as well.

**The group form** (`EntryForm` with `kind: 'client_group'`, checked against `$defs/clientGroupEntry`):
- name and type. Changing the type keeps the members and drops the fields the new type refuses: `default` (selector only), `url`, `interval`, `timeout`, `tolerance` and `lazy` (URL test only), `health_check` (fallback only). A dropped value goes to the form's memory, as stage 1's protocol switch does, so switching back restores it (`groups.rs:100-117`).
- a members editor. Each member is a card: either a group reference (a picker over every `client_group` name from all sources, plus `direct`) or an inline client. Members reorder. A single member written as one value stays one value until a second is added, as WebSocket targets do.
- **URL test** prefills `url: https://www.gstatic.com/generate_204` and `interval: 300` (shoes' default, written out) and shows `interval` (1–86400 s), `timeout` (1–60000 ms and at most `interval`·1000), `tolerance` and `lazy`. **Fallback** prefills `health_check: {url: https://www.gstatic.com/generate_204, interval_secs: 300}` and shows `timeout_ms` (1–32767) and `expected_status`. The probe URL must be http(s), with no credentials or fragment, at most 2048 bytes, and not loopback, link-local, `198.18.0.0/15`, unspecified or multicast (`groups.rs`, the probe policy). **Selector** has `default`, a picker over the member names.

**The client form** is the inline client inside a member card: `name`, `address` (host:port, required unless the protocol is `direct`; `shoes check` accepts a client without one, but it can never connect, so the form keeps it required), `transport` (tcp by default; udp only for WireGuard, which defaults to it; quic; the picker offers udp only for WireGuard, and an adopted client of another protocol with `transport: udp` isn't flagged, because shoes 0.3.6 dials it over TCP anyway and only XHTTP refuses it), `bind_interface`, `tcp_settings`, `quic_settings` (with `transport: quic`), and the protocol. Protocol bodies come from a client registry (`CLIENT_PROTOCOLS`, the client half of the overlay), which reuses stage 1–2's field specs where shoes' client and server fields match, through `ProtocolSection`'s `direction` prop. The coverage test walks `$defs/client`, every `clientProtocol` branch and `clientQuicSettings`. Credentials come from the server's operator, so the client form has no generators except WireGuard's: "Generate keys" makes the client's own key pair (`wireguard-keypair`) and shows the public half for the server's peer list.

**Client wrap rules** (`ProtocolSpec.clientWrappers`; `wrappers` stays the server's):

| Inside | Offered |
|---|---|
| TLS (`tls`), Reality, ShadowTLS, WebSocket, XHTTP | every client protocol except `direct` and WireGuard (`validate.rs:1306-1343`), and XHTTP only directly inside TLS or Reality (`xhttp/connector.rs:118-210`) |
| Top level only | `direct`, WireGuard |

Vision (on TLS or Reality) needs VLESS directly inside, and refuses VLESS with native encryption there (`validate.rs:1275-1300`). VLESS-level `vision` needs native encryption and refuses H2mux. Reality needs `sni_hostname` and a valid `public_key`; with no `short_id`, shoes only warns, and so does the form. Snell refuses the 2022 ciphers. A client TLS `cert` needs a `key` and the reverse. `key_exchange_groups` aren't allowed with `shadowtls_password`. The builder confirms each against `validate.rs:1461-1560` and `client.rs`.

**Field rules for groups and names:**
- Inline client names, explicit or default, claim controller names, in the same namespace as client groups and the names of servers and TUNs (`catalog.rs:210-265`). `DIRECT`, `REJECT` and `GLOBAL` are reserved as any controller name (`catalog.rs:205-216`, "invalid or duplicate control name: GLOBAL"), and `direct` as a group name, since it is shoes' built-in group (`validate.rs:98-101`, `:153-160`, "client group already exists: direct"). The form flags them on a listener's, TUN's or group's name and on an inline client's (`nameRules` and `clientGroupRules` in `exit-rules.ts`), and the hub's name check refuses them with a 422 naming the entry. A name is 1–256 characters with no control characters (`store.rs:123`). The hub's name check (`names.rs`) gains inline client names from anywhere in an entry (group members, rule chains, pools), so a clash is the panel's 422 naming both entries, as in stages 1–2.
- Selector members that are inline clients need a `name` (`catalog.rs:301-304`). Selector and URL test members must be distinct. Fallback members must be non-empty and distinct (`catalog.rs:286-289`). Round robin allows repeats, which act as weight.
- A fallback can't use a WireGuard exit that has a `peer_client_chain` with more than one path, nor a NaiveProxy exit behind more than one chain prefix (`health.rs:16-50`).
- A group can't refer to itself, and references can't form a cycle (`validate.rs`, topological sort). A reference to an unknown group is refused. The form flags both, using the names from every source.
- Selector picks persist by member name (`control/store.rs`), so renaming a selector member or its group drops the saved pick. The form says so on rename, both when the renamed group is a selector's member and when it is a selector itself.
- The panel's own name check counts inline client names too, so a listener named like an exit's inline client is flagged on the Listeners and the Exits page alike, before the hub's 422.

**Deleting, disabling and renaming.** shoes refuses a group that other entries still name once it's gone: `Client group 'auto' references unknown group 'nl'` for a group's member (`validate.rs:460-470`), `Unknown client_group in chain: nl` for a chain (`validate.rs:2329-2335`). So deleting, disabling or renaming a group in use never applies while those entries name it, and the panel says so with the list of them. Disabling counts as deleting: a disabled panel row isn't rendered. Deleting and disabling warn in the review dialog: change those entries first (panel rows in their forms, custom ones in the YAML editor), then delete or disable the group. Renaming doesn't rewrite the references (my call, kept small for this stage). The hub's check refuses the rename before the review dialog opens, so the warning shows in the form pane next to shoes' refusal, whether the check passes or not, with the workaround: add the exit again under its new name, move its users to it, then delete the old one.

**Routing a listener through exits.** The rules choice from stage 2 gains two modes:
- **Through an exit:** one group, written `rules: [{masks: 0.0.0.0/0, action: allow, client_chain: <name>}]`. `0.0.0.0/0` is shoes' own match-all, and its default rule matches every destination, hostnames included (`rules/compile.rs`, the "universal" mask).
- **Through a chain of exits:** hops in order, each hop one group or a pool of groups (`{pool: [a, b]}`), written as `client_chain: [hop, …]`. Hops name groups, never inline clients (my call: an exit gets made once on the Exits page and reused, and the chain stays readable). The editor never writes an empty chain or pool, and one that arrives is flagged. Here the panel is stricter than shoes: a rule's `client_chain: []` reads as no chain at all, which is direct (`rules.rs:278-310` turns an empty value into the unspecified default), so `shoes check` accepts it, and `validate.rs:2200`'s "client_chains cannot be empty" is never reached from a rule. An empty chain editor never means direct, so the panel flags it. An empty pool can't be parsed (`OneOrSome` needs one element).

Hop rules, checked after expanding each named group to its members from every source: `direct`, WireGuard and XHTTP over H3 only at hop 0 (`validate.rs:2233-2295`), and QUIC `key_exchange_groups` only on a non-direct QUIC client at hop 0 (`client.rs:395`). A group whose members break a hop's rule is flagged on that hop. The Add Listener dialog's routing step offers "Through exit <name>" beside the rule groups. The two modes are recognised by their shape, so a rule of that shape opens in its mode even when it is wrong there: a reference to an unknown group opens flagged on the exit or the hop, and an empty chain opens in chain mode, flagged. (Rule-group mode differs: an unknown rule group opens as custom.) A `rules` value of any other shape still opens as custom, unchanged.

**The hub.** The entries routes, check, Adopt and Edit as YAML take `client_group` entries. Default revision messages read "Add exit nl" and "Edit exit auto", the verb listener messages already use. `/status` lists `forms-exits`. A client group change reloads shoes. It never restarts it, since no QUIC, WireGuard or TUN listener changes, and the review dialog's impact reads so. The name check extends as above.

**UDP.** The form says where an exit can't carry UDP instead of offering a switch that does nothing (anti-goals): a SOCKS client is CONNECT only, and the other protocols without `udp_enabled` are listed from each client handler's UDP support in 0.3.6. In 0.3.6 those are SOCKS, HTTP, Trojan (unless H2mux is on, which carries UDP itself), NaiveProxy and Port forward: their handlers keep shoes' no-UDP default (`tcp/tcp_handler.rs:139`; `ProtocolSpec.noUdp`, cited per protocol in the registry). The wrappers pass on their inner protocol's UDP; `direct` and WireGuard carry it.

**Not checked in stage 3:**
- A real client through an exit on the test VPS; `shoes check` accepts every fixture, but no traffic has gone through one yet.
- Inline clients inside a chain hop: the chain editor writes group names only, so an inline hop comes only from a hand-written rule, which opens as custom; the panel doesn't run the client checks on it (the pinned `shoes check` still does).
- The length and character rule for controller names (1–256 characters, no control characters, `store.rs:123`, `valid_name` in `catalog.rs:211`): neither the panel nor the hub checks it; shoes refuses the name when it builds the controller's names.
- A chain with a fallback in it may have at most 256 concrete paths (`validate.rs:2390`, `health.rs:20`); the form doesn't count them, `shoes check` does.
- The design pass used no screen reader, and reduced motion was read from the CSS.

**Not in stage 3:** rule forms with per-rule chains (stage 4 brings `rule_group` and reuses the chain editor), `dest_client_chain` on Reality targets and `peer_client_chain` on WireGuard (they stay in "Other fields"), DNS server chains (stage 4), multi-hop group members and `client_chains` on groups (shoes master only), importing an exit from a share link (M5), and presets for exits (the one-server form is short; a URL test prefills its probe).

## Acceptance criteria

Ticked boxes are met by stages 1 to 3 and say how they are checked.

- [ ] Stage 1's presets each produce a listener that `shoes check` accepts and real clients connect to on the test VPS: VLESS + Reality + Vision, Hysteria2, TUIC, Trojan + TLS, Shadowsocks 2022, AnyTLS. *`shoes check` half is met: `presets_pass_shoes_check` (`sidecar/tests/e2e_config.rs`, against the pinned shoes, with a throwaway certificate filled into the presets that come without one) runs all eight fixtures that `frontend/src/forms/__tests__/presets.spec.ts` writes. Real clients on the VPS haven't been tried; that check happens on the test VPS after merge.*
- [x] A form save, an Adopt and an Edit as YAML each record one revision; restoring the revision before it brings back both the managed rows and the custom text. *`add_edit_disable_delete` and `adopt_then_to_yaml_records_two_revisions` (`sidecar/tests/entries.rs`), `restore_brings_back_managed` (`sidecar/tests/config_managed.rs`).*
- [x] Adopting an entry keeps every other line of the custom text byte-identical, and the adopted entry's fields round-trip: Adopt then Edit as YAML yields an equivalent entry. *`adopt_keeps_neighbours_comments`, `adopt_then_to_yaml_round_trips` and `adopt_then_to_yaml_keeps_shoes_values` in `sidecar/src/panel_config/adopt.rs`.*
- [x] An unknown field on an adopted entry survives a form save. *`keeps an unknown key untouched when another field changes` and `keeps unknown keys on a target and on the protocol inside it` (`EntryForm.spec.ts`).*
- [x] An unchanged form save is a no-op (no revision, no reload). *`unchanged_save_is_a_no_op` (`sidecar/tests/entries.rs`), `same_desired_state_is_unchanged` (`sidecar/tests/config_managed.rs`).*
- [x] A name defined twice within one kind (or twice among control names) across managed, custom and `main.yaml` is refused with the panel's own message; the same name in different kinds is accepted, as in shoes. *Unit tests in `sidecar/src/panel_config/names.rs`, `apply_refuses_duplicate_name` and `check_reports_a_name_clash_without_running_shoes_check` (`sidecar/tests/config_managed.rs`), `check_reports_a_clash_and_passes_a_good_entry` (`sidecar/tests/entries.rs`).*
- [x] Every form is usable at 375 px in both languages, meets the accessibility floor, and the coverage test passes for the stage's kinds. *The coverage test (`forms/registry/__tests__/coverage.spec.ts`) and the English and Russian key checks pass. In the design pass, every stage-1 form (the eight presets and the nine empty protocol forms) was opened in Chromium at 375 px, with every "More options" open, in English and Russian and in both themes: no horizontal overflow, every focusable control at least 44 × 44 px, every input labelled, every SVG `aria-hidden`, and no console errors. The page itself (list, Add dialog, review, Adopt, the 412 and draft-conflict banners, disabled rows, long names) was looked at in screenshots at 375 and 1280 px, in both languages and both themes. By hand with the keyboard: the Add dialog and four forms (Reality, Hysteria2, AnyTLS, Shadowsocks 2022) tabbed through, every stop showing a focus ring or the accent border; the phone menus' Tab, Escape and focus return. By test: labels tied to inputs, focus return after a save or close, the menus' keyboard handling. Not checked: a screen reader, and reduced motion in a browser (read from the CSS only). Stage 2's forms got the same check in Chromium at 375 and 1280 px, in English and Russian and both themes, scripted: VMess, Snell, NaiveProxy, WireGuard (with a peer added), Port forward, WebSocket (with targets), XHTTP, TUN, and TLS with TLS, Reality and ShadowTLS targets added, every "More options" open. No horizontal overflow, no control under 44 × 44 px (the TUN docs link reaches 44 px through `.touch-target`), every input labelled, every SVG `aria-hidden`, no console errors. One fix came out of it: the protocol picker kept squeezing "TLS, Reality и ShadowTLS" next to its docs link at 375 px, so the picker now keeps room for the name and the link wraps below. The same caveats apply (no screen reader, reduced motion read from the CSS). Stage 3 got the same scripted check in Chromium against the mock hub, at 375 and 1280 px, in English and Russian and both themes: the Exits page (panel, YAML editor and long-named rows, live picks, "used by"), the Add dialog in both modes, one-server exits for VLESS, Reality, Trojan, Shadowsocks, WireGuard, XHTTP and SOCKS, selector, URL test and fallback groups with two members and a new inline server added, every "More options" open, and the Listeners form in exit mode and in chain mode with a three-exit pool; the phone top bar at 360 px still holds the mark and seven 44 px items with its Configure menu listing Listeners, Exits and Config. No horizontal overflow, no control under 44 × 44 px, every input labelled, every SVG `aria-hidden`, no console errors, and `impeccable detect` finds nothing in the changed components. Two fixes came out of it: the chain editor's selects sat outside a field frame and rendered as bare 19 px browser selects, so they now take the form's control style and full height (and a hop's problem describes its selects, `a hop's problem describes the hop's selects` in `RouteChoice.spec.ts`); and the "used by" line put a gap before each comma, so each user and its comma are one item now, and the commas are read out (`ExitRow.spec.ts`).*
- [x] Generated private keys never appear in logs, the audit log or revision summaries. *`keys_never_logged`, `errors_are_no_store_too`, `reality_public_key_422s_never_echo_the_key` and `wireguard_public_key_route` (`sidecar/tests/generate.rs`); a default revision message names only the listener. A WireGuard peer's private key is shown once in the form and never stored (`stage2.spec.ts`).*
- [x] Stage 2: the coverage test places every property of every server protocol, wrapper target, WireGuard peer and TUN entry in the 0.3.6 schema, in both languages, and the picker offers only legal combinations. *`coverage.spec.ts`. The new field rules are in `rules.spec.ts`; each refused case and a sound entry per new protocol were also run through the pinned `shoes check` by hand while building (VMess over WebSocket in TLS, Snell, NaiveProxy, Port forward, WireGuard, XHTTP in TLS and on QUIC, ShadowTLS with WebSocket inside, TUN).*
- [x] Stage 2: TUN entries are added, edited and adopted on the Listeners page, and the hub takes them in its forms routes. *`tun_entries_have_forms_too` (`sidecar/tests/entries.rs`), `adds a TUN device through its own form` (`ListenersView.spec.ts`), `AddListenerDialog.spec.ts`.*
- [x] Each stage: `cd frontend && npm run lint && npm test && npm run build && npm run check:bundle`, and `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` (with `SHOES_BIN` for the e2e) pass. *All passed on cb70307: 790 panel tests, 349 sidecar tests with the pinned shoes 0.3.6 (both e2e tests ran), bundle check, shellcheck. After the design-pass follow-ups the frontend checks were re-run on 6895d27: lint, 792 panel tests, build and bundle check pass (the sidecar is unchanged since cb70307). Stage 3, on the branch's docs commit: lint, 1013 panel tests, build and bundle check (initial JS +5.3 KB gzip over the baseline, within the 10 KB budget), 369 sidecar tests with the pinned shoes 0.3.6 (the e2e tests ran, the exits fixtures among them), fmt, clippy and shellcheck pass.*
- [x] Stage 3: the coverage test places every property of `$defs/client`, every client protocol branch, `clientQuicSettings` and `clientGroupEntry` in the 0.3.6 schema, in both languages, and the client picker offers only legal nesting. *"client registry coverage against the shoes 0.3.6 schema" in `coverage.spec.ts` (`<type> (client) places every schema property`, `client picker offers only legal nesting`, `wrappers carry one inner protocol on the client side`); `client picker inside TLS has no direct or WireGuard` (`stage3.spec.ts`).*
- [x] Stage 3: each group type saves an entry `shoes check` accepts (sidecar e2e fixtures written by the panel's tests, as the presets are), and each refused case in "Stage 3" (selector inline member without a name, duplicate fallback members, a cycle, an unknown reference, direct, WireGuard or XHTTP over H3 past hop 0, a name clash with an inline client, a reserved controller name, a group named `direct`) is flagged by the form and refused by the pinned `shoes check` for the same reason. *`exit-fixtures.spec.ts` writes an accepted fixture per group type, routing mode and client protocol (`sidecar/tests/fixtures/exits/`, each passing the schema and the panel's rules) and one per refused case (`exits-refused/`, each flagged by the panel for shoes' reason and only that); `exits_pass_shoes_check` and `exit_refusals_match_shoes` (`sidecar/tests/e2e_config.rs`) run them through the pinned shoes 0.3.6, the refusals matched on the substring of shoes' error. The rules themselves: `clientRules`, `clientGroupRules` and `chainRules` in `exit-rules.spec.ts`, each test citing its shoes source.*
- [x] Stage 3: a listener routed through an exit or a chain of exits renders the rule as written in "Stage 3", reopens in the same mode, and an unrecognised `rules` value still opens as custom. *`writes and reopens the exit mode`, `writes and reopens a two-hop chain with a pool`, `a rule with another mask or with block stays custom, unchanged`, `an exit or chain naming an unknown group opens in its own mode, flagged there` and `an empty chain opens in chain mode, flagged` (`RouteChoice.spec.ts`); `Add dialog offers Through exit for each client group` (`AddListenerDialog.spec.ts`); the `route-exit` and `route-chain` fixtures pass the pinned `shoes check`.*
- [x] Stage 3: deleting or renaming a group in use warns with the entries that use it, from every source. *`warns before deleting a group a listener uses, naming it`, `warns before disabling a group in use, as before deleting it`, `warns on renaming a group in use in the form pane, beside the refusal the hub check gives` and `shows a passing rename warning in the form pane and in the review dialog` (`ExitsView.spec.ts`, with the mock hub refusing an unknown group reference as shoes does: `refuses a reference to a client group no rendered entry defines, in check and apply, as shoes does` in `hub-entries.spec.ts`); `finds the entries that use a group, from every source, not the group itself` (`exit-info.spec.ts`) and `collects names in chain and member positions` (`exit-rules.spec.ts`) for the references.*
- [x] Stage 3: client groups are added, edited, adopted and moved back to YAML; the hub takes them in its entries routes and its name check covers inline client names. *`client_group_entries_have_forms` (`sidecar/tests/entries.rs`: add, edit, adopt, to-yaml, the "Add exit"/"Edit exit" messages); the inline-name tests in `sidecar/src/panel_config/names.rs` (`inline_member_clashes_with_server_name`, `inline_rule_client_clashes_with_group`, `pool_and_wireguard_chain_clients_are_named`, `inline_name_clashes_with_its_own_item`, …) and `check_reports_a_nested_client_name_clash` (`sidecar/tests/config_managed.rs`); on the panel, `adds a one-server exit named <group>-1 and saves through the review dialog`, `adds a URL test group of existing exits` and `adopts a client group from the YAML editor and moves it back` (`ExitsView.spec.ts`), and the mock hub's `accepts client groups and names their revisions` (`hub-entries.spec.ts`).*

## Implementation steps (stage 3)

1. Sidecar: `client_group` in the entries routes, check, Adopt and Edit as YAML; inline client names in the name check; the `forms-exits` flag; revision messages for exits.
2. Panel: the client registry (`CLIENT_PROTOCOLS`, client wrap rules, UDP notes with citations) and the coverage test over the client defs.
3. Panel: `ProtocolSection` for the client direction, the inline client card, the members editor and the group form with its type rules; the field rules for groups, names and hops.
4. Panel: the Exits page (list, live picks from `/proxies`, references, Add dialog, Adopt), the nav item, the mock hub.
5. Panel: the rules choice's exit and chain modes, the chain editor with hop checks, the Add Listener dialog's "Through exit" step.
6. Fixtures through the pinned `shoes check` for every group type and routing mode; the design pass at 375 px in both languages (done).

## Implementation steps (stage 2)

1. Sidecar: TUN entries in the forms routes, the `forms-server-all` flag, the `wireguard-public-key` generator.
2. Panel: the registry for every 0.3.6 server protocol, the wrap rules, the coverage test over the new lists.
3. Panel: ShadowTLS targets and handshake, WebSocket targets, XHTTP's inner protocol, the WireGuard peers editor and public key.
4. Panel: the routing and DNS choices; the field rules for the new kinds.
5. Panel: TUN on the Listeners page (Add dialog, TUN form, Adopt), the mock hub, the layer labels.
6. Design pass at 375 px in both languages for the new forms (done). The VPS check with real clients is open, as for stage 1.

## Implementation steps (stage 1)

Steps 1–5 and the design pass are done. The check with real clients on the test VPS is open and happens after merge.

1. Sidecar: migration `0003`, managed rows in the store, deterministic rendering, revisions with `managed_json` and restore, the name check.
2. Sidecar: the entries routes on the existing pipeline, Adopt and Edit as YAML on the custom text with saphyr spans, the generators, the feature flags.
3. Panel: `mock/hub.ts` gains entries and generators (the mock stays the first backend; it mirrors the hub's checks, name clashes, status codes and feature flags, and `# mock:` lines still trigger the apply failures), and a `useHubEntries` composable.
4. Panel: the registry overlay, the coverage test, the form framework, the address and generator widgets.
5. Panel: the Listeners page, the stage-1 protocol forms and presets, Adopt and Edit as YAML.
6. Design pass (done), then the VPS check of the acceptance criteria with real clients (after merge).

Later stages get their steps in their own PRs.

## Decisions

**My calls (open to challenge):**

- One spec for all of M3, shipped in five stages, rather than one spec per stage.
- Managed rows store shoes' own entry shape, not a panel model, so forms, "View YAML", Adopt and the rendered file never translate between two shapes.
- The generated JSON Schema stays the field authority, with a UI overlay; spec 24's "registry generates the schema" is reversed.
- Unknown fields live in a per-form YAML block, so any entry can be adopted on day one.
- Disabled entries are simply not rendered.
- Managed rows live in the revision (`managed_json`), not in a table. Key order is the stored JSON order; the panel sorts keys in schema order before sending.
- Form saves apply at once, through the review dialog; the batch window stays for M4's automated changes.
- `main.yaml` entries are read-only, with no Adopt.
- Stage 1's protocol set follows spec 22's wizard presets plus SOCKS, HTTP and Mixed for testing.

**Left to the builder:**

- The overlay's exact format and file layout.
- Which JSON-schema validator the panel uses for inline checks (it must stay out of the main bundle, like the editor). Settled in stage 1: ajv, loaded only with the lazy forms (`check:bundle` fails if it reaches the entry chunk). The validator is compiled ahead of time (`tools/gen-entry-validator.mjs`, ajv's standalone code), because the hub's CSP refuses the `new Function` that ajv's runtime compile needs.
- How problems from `shoes check` map to form fields when shoes names a nested path. Stage 1 lists them as text above the form, unmapped.

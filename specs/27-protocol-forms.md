# Spec 27 — Protocol forms

**Status:** stages 1 to 4 merged (stage 5 remains) · **Priority:** P1 · **Difficulty:** XL · **Depends on:** [26](26-apply-pipeline.md) (shipped in v0.3.0)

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

**Unique names.** A name must be defined once within its kind, across managed rows (enabled or not), custom entries and `main.yaml`, exactly as shoes 0.3.6 requires: rule groups, PEMs, DNS groups and certificate sources each have their own namespace (`validate.rs`, `certificates/mod.rs:572-581`), and client groups and the explicit `name` of servers and TUNs share the controller's control names (`claim`, `control/catalog.rs:210-260`). A `rule_group: x` and a `client_group: x` don't clash. The hub refuses a duplicate with a 422 naming the other entry before running `shoes check`, so the message is the panel's, not a line number in a file the operator never saw. A duplicate inside `main.yaml` alone is left to `shoes check`. Every form flags a duplicate inline before that, against the other entries of its namespace from every source (disabled panel rows included, the edited row's previous version excluded): a server, TUN or client group against the control names, and a rule group, DNS group, certificate source or PEM against the other entries of its kind.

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
| `acme-terms` `{ directory_url }` | the hub: fetches the ACME directory over HTTPS and returns its `meta.termsOfService`. Added in stage 4. |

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
| `POST entries/check` `{ entry, id?, enabled? }` | The M2 check with this entry added or replaced: problems and impact. With `id`, `enabled: false` checks the row turned off (stage 5: the Disable and Delete reviews' impact). The panel calls it once, when the operator presses Save, and lists shoes' problems above the form (they aren't mapped to fields). Takes no `If-Match` (it changes nothing); 404 for an unknown `id`, 422 for a non-server entry. |
| `POST entries` `{ entry, note?, position?, message? }` | Add and apply. |
| `PUT entries/{id}` `{ entry, note?, enabled?, message? }` | Replace and apply. |
| `DELETE entries/{id}` | Remove and apply. |
| `POST entries/{id}/move` `{ position }` | Reorder and apply. |
| `POST entries/adopt` `{ index, message? }` · `POST entries/{id}/to-yaml` `{ message? }` | As above. |
| `POST config/reload` | Stage 4: check the live file, SIGHUP and confirm, with no revision (rule-set and PEM files changed on disk). |
| `POST generate/{kind}` | Generators (below): 422 for bad arguments, 404 for an unknown kind, 502 when shoes' output doesn't parse or times out; every response is `no-store`. |

A mutation whose `If-Match` isn't the live revision is a 412 before any id or index is looked up; an unknown row id is a 404. A `position` out of range is a 422: for an add it must be at most the number of rows, and for a move less than it. In stage 1 every entry sent or adopted must be a server entry; from stage 2 a TUN entry is accepted too. Any other kind is a 422 ("Forms for … entries come in a later stage"). A new row's id is the largest live id plus one, from 1. `POST entries/check` checks a disabled row as if it were enabled, unless `enabled: false` asks for it turned off. Without a `message`, the revision gets one naming the entry: "Add listener edge", "Disable listener edge", "Add TUN vpn", "Adopt entry 2" for an unnamed one. Private keys never go into it. `DELETE` and `to-yaml` take an optional body.

`GET config` and `PUT config` keep working for the editor; `PUT config` refuses a name that clashes with a managed row (422). `GET config` also returns the live revision's `managed` rows, and `GET config/revisions/{id}` returns that revision's. `PUT config` changes only the custom text and keeps the live rows; a restore brings back the restored revision's rows with its text; a drift import moves everything in the file, managed items included, into the custom text.

`/status` gains feature flags, so a newer panel against an older hub hides what the hub can't do. Stage 1 adds `forms-listeners` (the Listeners page and the entries and generate routes) and `forms-adopt` (Adopt and Edit as YAML); stage 2 adds `forms-server-all` (TUN entries in the entries routes, and the `wireguard-public-key` generator); stage 3 adds `forms-exits`, and stage 4 adds `forms-routing`, `forms-certificates` and `forms-global`. The stage 2 protocol forms need no flag: a stage 1 hub already takes any server entry.

## Storage

Migration `0003`:

- `config_revisions` gains `managed_json`: the managed rows (`id`, `enabled`, `note`, `entry`) in order, as they were at that revision. There is no `managed_entries` table: the live revision is the desired state, so a failed apply needs no table rollback. Revisions from before `0003` have none, which means "no managed entries".

## Stages

One tracking issue for M3 and one PR per stage, each leaving master shippable. A stage's PR updates this spec where reality diverged.

1. **Listeners, the common protocols.** Storage, the entries API, rendering, revisions with managed state; the registry overlay and coverage test; the form framework (unknown fields, view YAML, drafts, checks); the Listeners page; server forms and presets for VLESS (with TLS, Reality, Vision), Hysteria2, TUIC, Trojan, Shadowsocks, AnyTLS, SOCKS, HTTP and Mixed; the generators; Adopt and Edit as YAML for server entries.
2. **Every server protocol and wrapper.** Snell, VMess, NaiveProxy, Port forward, WireGuard (with peers), ShadowTLS, WebSocket, XHTTP; per-listener rules and `dns`; TUN on the Listeners page. The Sudoku mask moves out: it is on shoes master only, not in the pinned 0.3.6 (its schema has no `sudoku_mask`), so it comes when the pin moves. See "Stage 2" below.
3. **Exits.** Client sides of every protocol, `client_group` (round-robin, selector, url-test, fallback), and chains of exits (with the hop rules) in a listener's routing. See "Stage 3" below.
4. **Routing, certificates, global.** `rule_group` (rules or files), `dns_group` (including fake DNS), `certificate_source` (files and ACME), `pem`, `global_limits`, `cache_file_path`; the certificate picker uses them. See "Stage 4" below.
5. **Polish.** The design pass (`/impeccable critique` and `polish`) across all forms at 375 px and desk, Russian copy review, and the coverage test extended to every kind, so the schema has no unplaced field; and the fixes from the UI/UX test on the real hub. See "Stage 5" below.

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

## Stage 4

What stage 4 builds: three Configure pages for the entries that aren't listeners or exits. **Routing** holds rule groups and DNS groups, **Certificates** holds certificate sources and PEMs, and **Global** holds the limits and the selection cache. The listener forms' certificate and routing fields then pick from them. Everything below was read from shoes `v0.3.6` (`src/config/types/groups.rs`, `rules.rs`, `dns.rs`, `global.rs`, `src/config/validate.rs`, `src/rules/`, `src/rule_set/mod.rs`, `src/dns/`, `src/certificates/`, `src/control/`, `src/process.rs`). Paths are under `src/`. The builder runs each refused case below through the pinned `shoes check`, as in stage 3.

### Routing (`/routing`, behind `forms-routing`)

The page lists every `rule_group` and `dns_group` from the three sources, in two sections, with Panel, YAML editor and main.yaml rows as on the other pages. Groups are named, never placed, so their rows have no Up or Down. A row shows the name and kind (Rules, Rule-set files or DNS), a one-line summary (`3 rules · 1 through nl`, `2 files · geosite`, `https://1.1.1.1/dns-query · fake IP`) and the entries that use it. Uses are found by shape, as the Exits page does: a name in a server's, TUN's or target's `rules`/`override_rules`, a `{rule_group: name}` mask, a `dns: {servers: name}`, a DNS group's member or `bootstrap_url`. The Observe page **Rules** (`/rules`, spec 19) stays as it is. The controller expands rule groups before it projects rules (`control/rules.rs:52-78`), so it can't attribute live hits to a group, and the Routing page shows none.

**What a rule group is in 0.3.6.** `{rule_group: <name>, rules: […]}` (alias `rule`, `deny_unknown_fields`, `types/groups.rs:430-436`) is one of two kinds, decided by its items (`groups.rs:445-497`). A string or a mapping with `path` is a rule-set file source, and anything else is a rule object. A group that mixes them is refused: "rule group cannot mix policies with file sources" (`groups.rs:480-481`).
- A **policy group** (all rule objects) is named in a server's, TUN's or target's `rules:`. It can't contain another group's name, because a bare string would be read as a file path. So policy groups don't nest, and cycles can't arise.
- A **source group** (all files) is used only as a mask, `masks: {rule_group: <name>}`, inside a rule with its own action. Naming one in `rules:` is refused: "rule group '<name>' contains file sources; reference it with masks: {rule_group: <name>} and an action" (`rule_set/mod.rs:189-190`). Naming a policy group as a mask is refused the other way round (`rules/compile.rs:156-160`).
- Names need only be non-empty and unique among rule groups, `allow-all-direct` and `block-all` included: "duplicate or empty rule group name" (`rule_set/mod.rs:169-179`). There is no character rule, unlike certificate sources.

**The rules form** (`EntryForm` with `kind: 'rule_group'`, checked against `$defs/ruleGroupEntry`) is a name and a list of rule cards that reorder. Order matters: shoes takes the first rule that matches (`client_proxy_selector.rs:670-698`). Each card has:
- **Match:** a list of conditions, any of which matches. Each condition is a type and its values:

  | Condition | Written | Values |
  |---|---|---|
  | Domain and its subdomains | `domain_suffix` | names |
  | Exact domain | `domain` | names |
  | Subdomains only | `subdomains` | names |
  | Domain pattern | `domain_pattern` | wildcard patterns |
  | Domain keyword | `domain_keyword` | words |
  | Domain regex | `domain_regex` | regexes |
  | IP range | `ip_cidr` | CIDRs |
  | Port | `destination_port` | 1–65535 |
  | Port range | `destination_port_range` | `start:end`, ascending, within 1–65535 (`rules/compile.rs:132-148`) |
  | Rule-set group | `rule_group` | one source group |
  | Rule-set file | `{path, …}` | one file, as in a source group |
  | Everything | `any_destination: true` | none |
  | Address masks | legacy strings | hostnames, CIDRs, `ip:port`, as written |

  One condition is written as a single predicate object, and several as a list, which shoes reads as `any` (`rules/config.rs:13-60`). The editor never writes an empty list, which shoes refuses as "masks cannot be empty". "Address masks" keeps shoes' legacy strings as they are: a hostname there matches as a domain suffix, and `*.x` or `.x` is refused, "use subdomains or domain_pattern" (`rules/compile.rs:279-325`). The form flags both. A mask that uses `all` or `not`, or an `any` nested inside a list, opens as a **Match as YAML** block on that card, and the rest of the card stays a form. Rule strings must be ASCII and at most 64 KiB (`compile.rs:65-66`). The form also flags a condition value left empty; that check is the panel's own, not shoes'.
- **Action:** Direct, Through an exit, Through a chain of exits, or Block. These reuse stage 3's chain editor and hop checks, and are written as `action: allow` plus `client_chain`, or as `action: block`. shoes silently ignores `client_chain` and `override_address` on a block rule (`types/rules.rs:263`). The form drops them when Block is picked and keeps them in its memory, as a type switch does. A chain with an inline client opens the action as YAML, as stage 3's routing choice does.
- **More options:** `override_address` (`host` or `host:port`, allow only, `types/rules.rs:266-271`) and `no_resolve`. Without `no_resolve`, an IP condition on a hostname resolves the connection's target with the listener's DNS. With it, the condition doesn't match and the next rule is tried (`client_proxy_selector.rs:670-698`). shoes warns that a block rule with `no_resolve` IP conditions can let traffic fall through (`types/rules.rs:50-56`), and so does the form.

**The rule-set files form** (same kind, the "Rule-set files" type) is a name and a list of sources. Each source has a `path` and optional `format`, `behavior`, `code` and `attributes` (`rule_set/mod.rs:40-51`):
- `format` is Detect (no key) or one of `srs`, `mrs`, `singbox_json`, `mihomo_yaml`, `mihomo_text`, `geosite_dat`, `geoip_dat`. Detection reads magic bytes, then the extension (`.srs`, `.mrs`, `.json`, `.yaml`/`.yml`, `.txt`), and otherwise fails (`rule_set/mod.rs:93-116`). A `.dat` file never detects, so the form asks for a format when the path ends in `.dat`.
- `behavior` (`domain`, `ipcidr`, `classical`) is shown only for the Mihomo formats. It is required for YAML and text (`rule_set/mod.rs:257-302`), and MRS takes no `classical` (`rule_set/mrs.rs:50-58`). `code` (required) and `attributes` are shown only for DAT (`:264-309`), with `attributes` for `geosite_dat` alone ("GeoIP has no attribute filters", `rule_set/geodata.rs:106`).
- A relative path is anchored to the directory of the file that declares it (`rule_set/mod.rs:153-163`). For a panel row that is the hub's config dir, and the form shows the resolved path. `shoes check` opens and decodes every file (`process.rs:605-606` → `validate.rs:84`), so a missing or bad file is a check problem before anything applies. The panel doesn't upload files (below).
- shoes watches source files and reloads when one changes, but not under `--no-reload` (`process.rs:655-666`, `cli.rs:24`), which is how the hub runs it. An unchanged apply is a no-op (M2), so applying again wouldn't load a replaced file. The row offers **Reload shoes** instead (`POST config/reload`, below), from every source, since the files are on disk whoever declares them, and the form says when that's needed. The review dialog asks first with no diff and no message (a reload makes no revision), then stays on the outcome: reloaded and confirmed, unconfirmed, refused, or a stop the supervisor recovers from, with a 412 and a 423 as for any apply. A file that no longer parses fails that reload, and shoes keeps the servers it has ("Reload rejected; current servers retained", `process.rs:689-700`).

**The listener's routing choice** (stage 2) keeps its modes. Its rule-group picker now lists policy groups only, and links to the Routing page. A rule group in use warns before it's deleted, disabled or renamed, as an exit does. shoes refuses an unknown name with "unknown rule group: <name>", and a source group named there as above (`rule_set/mod.rs:184-195`); the listener form flags both, using the rule groups from every source. `override_rules` on TLS, Reality, ShadowTLS and WebSocket targets (`server.rs:400`, `:453`, `:463`, `:679`), which replace the listener's rules for that target when set (`control/rules.rs:72-84`), stays in the targets' "Other fields".

**What a DNS group is in 0.3.6.** `{dns_group: <name>, fake_ip?, dns_servers: …}` (alias `dns_server`, `types/dns.rs:189-198`). Each item in `dns_servers` is one of three things:
- a URL string;
- a server object with `url`, `client_chain`, `server_name`, `bootstrap_url`, `ip_strategy`, `timeout_secs`, `connect_timeout_secs`, `attempts` and `native_cache_secs` (`dns.rs:35-76`);
- the name of another DNS group, whose servers are spliced in (composition, `dns.rs:81-93`, `validate.rs:655-712`).

An empty list passes validation but fails when shoes builds the resolver, "no DNS servers configured" (`dns/builder.rs:857-858`), so the form requires at least one item.

**The DNS form** (`kind: 'dns_group'`, checked against `$defs/dnsGroupEntry`) is a name, a list of server cards that reorder, and Fake IP.
- **A server card** is either another DNS group (a picker over every DNS group name; an unknown one is refused as "DNS group '<g>' references unknown group '<r>'", and a cycle as "Circular dependency detected in DNS groups (composition)", `validate.rs:643-675`) or a server:
  - **Protocol** `system`, `udp`, `tcp`, `tls`, `https` or `h3`, then host, port (default 53, 53, 853, 443, 443) and, for `https` and `h3`, the path (default `/dns-query` in the form; shoes uses the URL's path, `dns/parsed.rs:180-250`). There is no `quic://`. A host is required, as an IP or a hostname. A blank server is `https:///dns-query`, which shoes' URL parser reads as the host `dns-query`; the form refuses a URL with nothing between `://` and the path, so the empty Host field is flagged rather than saved.
  - `server_name` (`tls`, `https`, `h3`; it defaults to the host).
  - `bootstrap_url`: None, an IP-only URL, or a DNS group. A hostname there is refused, "must use IP address or dns_group name" (`validate.rs:926-937`), and so is a bootstrap through a WireGuard-routed group (`validate.rs:424-433`). A hostname server with no bootstrap passes `shoes check` (no rule enforces the IP-only comment at `dns.rs:39`), and the form only warns, since resolving it needs another resolver.
  - **Route:** Direct, Through an exit or Through a chain (stage 3's editor). `system` takes no chain (`validate.rs:889-891`). `udp` and `h3` take direct only (exactly one hop of `direct` members, `validate.rs:899-908`, `:974-993`), so for them the form shows Direct alone. An adopted route these refuse is shown as it is and flagged, not rewritten, and Direct takes it out. A protocol switch holds the route, `server_name`, `native_cache_secs` and the bootstrap that the new protocol refuses in the form's memory, and a protocol that takes them brings them back.
  - **More options:** `ip_strategy` (`ipv4_then_ipv6` by default, also `ipv4_only`, `ipv6_only`, `ipv4_and_ipv6`, `ipv6_then_ipv4`, `dns/parsed.rs:14-28`), `timeout_secs` (5; 0 turns it off), `connect_timeout_secs` (5), `attempts` (1), and `native_cache_secs` for `system` only (`validate.rs:863-866`; an explicit `null` is refused, `dns.rs:26-31`).
  - A server written as a plain URL with every default stays a string. A URL with parts the fields can't hold (a query, user info) is edited as text and saved as typed.
- **Fake IP:** Off (no key; an adopted `fake_ip: false`, which counts as a policy for composition, stays `false`), On (`fake_ip: true`, shoes' defaults) or Custom. Custom shows `ipv4_range` (default `198.18.0.0/15`), `ipv6_range`, `max_entries` (65536), `bypass_domains`, `missing_family` (`forward`/`nodata`), `https_records` (`forward`/`suppress`) and `state_file` (`dns/fake_ip/options.rs:6-63`). Field rules, from `dns/fake_ip/pool.rs:28-192` and `responder.rs:132-149`:
  - a range with host bits, or an IPv6 range overlapping IPv4-mapped addresses, is refused;
  - Custom needs at least one family;
  - `max_entries` must fit the ranges;
  - `state_file` can't be empty or end in `.lock`.

  The form flags a TUN `address` or `destination` inside the range ("TUN interface/gateway overlaps…", `config/fake_dns.rs:13-45`) and a DNS server IP inside it (`dns/builder.rs:716-725`), using the TUN entries from every source. Composing a group that has fake IP needs a fake IP policy of its own (`validate.rs:295-313`), and the form says to name the group directly instead.
- **Restart.** A reload keeps fake IP pools. Changing a live group's `ipv4_range`, `ipv6_range`, `max_entries` or `state_file` fails the reload, "changes fake IP pool ownership/range/capacity; explicit restart required" (`dns/builder.rs:31-46`, `:739-751`). The hub already counts those four keys as restart-only (`impact.rs`), so the review dialog says the apply restarts shoes. Turning fake IP off is a reload, and shoes keeps the old range reserved until it restarts (`builder.rs:668-686`, `:772-776`).

**Presets** in the Add DNS group dialog, each with literal IPs so no bootstrap is needed: Cloudflare (`https://1.1.1.1/dns-query`), Google (`https://8.8.8.8/dns-query`) and Quad9 (`https://9.9.9.9/dns-query`), plus "Fake IP for TUN": Cloudflare with `fake_ip: true`. The listener's DNS choice (stage 2) keeps its modes, and its DNS-group picker links here. An inline `dns: {fake_ip, servers}` on a listener still opens as custom.

### Certificates (`/certificates`, behind `forms-certificates`)

The page lists every `certificate_source` and `pem` from the three sources. A row shows the name, the type (Files, ACME or PEM), the domains or paths, and the TLS targets and QUIC listeners that use it. shoes' controller exposes nothing about certificates (no expiry, no ACME state, `control/` at v0.3.6), so the page states no certificate status of its own. An ACME row links to Logs searching for `certificate source <name>`, where shoes reports "issued and persisted", a failed attempt with its retry, or "has no usable cached certificate" (`certificates/acme.rs:533`, `:730`, `:1049`). Checked against the pinned shoes: a source failing against an unreachable directory logged `Certificate source le ACME attempt failed (state_dir 'acme/le'): ACME connection failed; retry in 72 seconds; …` at `error`, and the line reached a client reading the controller's `/logs`. The stream is live only (`control/logs.rs` broadcasts to the connected subscribers and keeps no history), so the Logs page shows the lines logged while it is open; the search is case-insensitive, so "Certificate source" matches.

**A certificate source** is `{certificate_source: <name>, type: files | acme, …}` (`certificates/mod.rs:27-37`, `deny_unknown_fields`). Its name is 1–128 characters from `[A-Za-z0-9-_.]` and unique: "invalid or duplicate certificate_source name" (`mod.rs:573-582`). The form checks the characters and the length. The hub's name check already refuses a duplicate.
- **Files:** `cert` and `key`, both file paths. Inline PEM is refused: "requires a file path, not inline material" (`mod.rs:40-52`). A PEM entry's name isn't resolved there: shoes reads it as a path, and the check fails to open it (`mod.rs:587-597`), so the form flags it too. `shoes check` reads both files and refuses a missing file, a chain out of order, a certificate that isn't valid now, and a key that doesn't match (`mod.rs:98-101`, `:170-235`). shoes watches the files and rotates to new ones without a reload (`certificates/runtime.rs:335-395`), and the form says so.
- **ACME:** the fields are listed below (`mod.rs:69-86`, `:426-480`; `acme.rs:32-67`).
  - `domains`: 1–100 unique lowercase DNS names, each with a dot and no wildcards or IPs.
  - `directory_url`: Let's Encrypt, Let's Encrypt staging (a new source's default since stage 5), or Other. It must be HTTPS, or plain HTTP to a numeric loopback address.
  - `contacts`: email addresses, written as `mailto:` URLs.
  - `challenge`: HTTP-01 (`listen`: 1–16 addresses with nonzero ports; the form fills `0.0.0.0:80`) or TLS-ALPN-01.
  - `state_dir`: required, and distinct across sources (`mod.rs:602`; the runtime also refuses two that canonicalize to one directory, `runtime.rs:165-170`). The form compares the paths resolved against the config dir, `.`, `..` and trailing slashes folded, so `./acme/le` and `acme/le` clash; the fake IP `state_file` check and the cache's overlap check compare the same way, through one resolver (`lib/paths.ts`).
  - `terms_of_service` and `ca_cert`, as below.
- **Terms of service.** shoes checks `terms_of_service` against the directory's `meta.termsOfService` when it orders, and a mismatch, or a missing value where the CA has terms, fails issuance rather than `shoes check` (`acme.rs:135-152`). shoes compares the two as exact strings, so terms where the CA names none fail as well (`acme.rs:132-155`). So the form fetches the terms URL through the hub (`POST generate/acme-terms`, below), shows it as a link, and writes it only when the operator ticks "I accept these terms". If the fetch fails, the operator can paste the URL. Since stage 5, known terms that aren't accepted block Save, unknown ones only warn, and a source that opens with terms shows them without a fetch (Stage 5, Certificates). Only an absolute `https:` URL is shown as a link or can be accepted: the hub refuses a directory whose terms are anything else, and the panel checks again, showing any other value as plain text with no tick and flagging a pasted one that isn't https.
- **state_dir** defaults to `<data dir>/acme/<name>`, which the hub reports in `/status`. shoes creates it owner-only at start (`acme.rs:404-427`). The hub's data dir is already private to the service user, and both `install.sh`'s unit and the image can write there. `shoes check` neither contacts the CA nor needs the directory (`acme.rs:479-485`). If `state.json` exists, though, the check refuses a source whose `directory_url` or `domains` differ from it: "use a distinct state_dir when changing CA or domains" (`acme.rs:466-468`). So when the operator changes either, the form proposes a new `state_dir`.
- `ca_cert` is a path (`mod.rs:58-59`) and is read by the check.
- **Cross-entry rules** the form flags, using every source:
  - HTTP-01 listen addresses that overlap each other or a TCP listener (`mod.rs:622`, `:631`; the same port with the same or an unspecified IP);
  - a TLS target bound to an ACME source whose server name isn't in its `domains` (`mod.rs:689`; the default target is exempt);
  - TLS-ALPN-01 without an outer TCP TLS target, by name or the default, bound to the source for every domain (`mod.rs:720-734`).
- A source change is a reload. Unchanged sources keep their worker, and a changed ACME source with the same `state_dir` keeps its current certificate (`certificates/runtime.rs:27-150`).

**A PEM** is `{pem: <name>, path | data}`, exactly one of the two (`types/groups.rs:537-577`). Its name is only unique, "named pem already exists" (`mod.rs:566-567`). `path` is read as is, so a relative path resolves against shoes' working directory (`pem.rs:515-519`; see the supervisor fix below). `data` is pasted PEM text. One PEM can hold a chain. A PEM with a private key in `data` is a secret: its value never appears in logs, the audit log or revision summaries, as with generated keys.

**The certificate picker.** A TLS target's and a server `quic_settings`' identity (`server.rs:406`, `transport.rs:72`) becomes a choice: **Certificate source** (a picker over every source, with the ACME domain rule above) or **Certificate and key**. The second keeps stage 1's `CertificateField`, whose reference mode now offers PEM names from every source beside a path. Combining a source with `cert`/`key` is refused, and so is giving only one of `cert`/`key` (`mod.rs:649-663`). The choice switches between the two and keeps the other in memory; a target that came with both keeps both, flagged, until the operator picks one. A ShadowTLS local handshake's `cert`/`key`, which take PEMs but no source (`server.rs:468-482`), and client-side `cert`/`key` get the PEM-aware `CertificateField` too, and a `client_ca_certs` list (`server.rs:425`) offers the PEM names in each item. Stage 1's presets that come without an identity open on the source picker when a source exists. The default TLS target (`default_tls_target`), which Trojan + TLS and AnyTLS use, gets a target card like a named one (no server name, so no ACME domain check, `mod.rs:684-694`), so its identity is the same picker rather than a YAML block.

### Global (`/global`, behind `forms-global`)

shoes allows one `global_limits` and one `cache_file_path` across all files ("may only be specified once across all config files", `validate.rs:138`, `:147`). The page shows one form for each. If the entry already exists in the YAML editor, the page shows that entry with Adopt instead. If it exists in `main.yaml`, the page shows it read-only. The hub's name check refuses a second one before `shoes check`, with the panel's message.

**Limits** (`{global_limits: {…}}`, `types/global.rs:6-110`, `deny_unknown_fields`; `global_limits:` with no value is all defaults, `groups.rs:686`). The form shows sizes in KiB or MiB and writes bytes.

| Field | Default | Range |
|---|---|---|
| `max_connections`, `max_connections_per_ip`, `max_streams`, `max_udp_destinations`, `quic_memory_bytes` | unlimited (no key) | ≥ 1 |
| `max_streams_per_connection` | unlimited | 1–65535 |
| `quic_receive_window`, `quic_send_window` | 2 MiB | 64 KiB – 64 MiB |
| `quic_stream_window` | 256 KiB | 16 KiB – 64 MiB |
| `quic_dns_memory_bytes` | 16 MiB | 1 MiB – 1 GiB |
| `quic_socket_buffer` | 1 MiB | 64 KiB – 16 MiB |
| `reload_grace_secs` | 300 | ≤ 86400 |

"Unlimited" is the absence of the key. The form never writes `0`, which shoes refuses: "omit it for unlimited". `reload_grace_secs` is how long old TCP connections may drain after a reload; QUIC connections drop at once (`listener_tasks.rs:107-110`, `cli.rs:26-28`). The process budgets apply on every reload (`process.rs:289`, `resources.rs:16-23`). Whether the QUIC windows reach endpoints that a reload keeps is not checked (below).

**Selection cache** (`{cache_file_path: <path>}`): a switch, "Remember selector picks across restarts". Off is no entry. On writes `<data dir>/selections.json`, and the path can be edited. The cache holds only selector picks, `{"version":1,"selected":{…}}` (`control/store.rs:8-16`), with an owner-only `<file>.lock` beside it (`store.rs:61-67`). Fake IP keeps its own `state_file`. Field rules: a non-empty file name that doesn't end in `.lock` (`types/clash_api.rs:158`), and no overlap with a fake IP `state_file` or its lock (`control/validation.rs:8-27`). shoes makes the path absolute by canonicalizing its parent directory (`control/store.rs:47-59`), and `shoes check` does too, so a relative path such as `state/picks.json` is refused, "No such file or directory", until `<config dir>/state/` exists. The panel can't see the hub's disk; the check reports it in the review. Any change, turning it on or off included, needs a restart: shoes refuses the reload with "controller listeners, credentials, origins, and cache_file_path require a restart" (`control/runtime.rs:195-200`, `process.rs:80-86`). The hub's impact check counts it as restart-only from this stage.

### The hub

- **Entries routes, check, Adopt and Edit as YAML** take `rule_group`, `dns_group`, `certificate_source`, `pem`, `global_limits` and `cache_file_path` entries. Default revision messages: "Add rule group ads", "Edit DNS group cf", "Add certificate example", "Delete PEM ca", "Edit global limits", "Add selection cache" (a singleton is named by its kind alone).
- **The name check** refuses a second `global_limits` or `cache_file_path` from any source, as it refuses a duplicate name.
- **Impact:** a change to `cache_file_path` (added, changed or removed) is a restart, keyed like the fake IP keys.
- **The supervisor runs shoes in the config dir**, as `shoes check` already does (`check.rs`). Today the child inherits shoes-admin's working directory, so a relative PEM `path` or `cache_file_path` would pass the check against one directory and be read from another at runtime. Rule-set paths are anchored to their file and aren't affected.
- **`/status`** adds `forms-routing`, `forms-certificates` and `forms-global`, plus `dirs: { config, data }` for the forms' defaults and resolved paths. These are signed-in admin routes, and the paths are the hub's own.
- **`POST config/reload`** (with `If-Match` on the live revision) runs `shoes check` on the live file, sends SIGHUP and confirms, as an apply does, but records no revision, only an audit entry. It's for files shoes reads that the hub doesn't write: rule sets, and PEM paths. A drifted file is a 423, as for an apply.
- **`POST generate/acme-terms` `{ directory_url }`** fetches the ACME directory (HTTPS only, 5 s timeout, at most 64 KiB, no redirects) and returns `meta.termsOfService`, or a 502 with the reason (also when `termsOfService` isn't an absolute `https:` URL, since the panel shows it as a link). It uses rustls with `ring` and Mozilla's roots (`webpki-roots`). It's the hub's first outbound HTTPS request, which is why it is the only one and it takes a URL from a signed-in admin.

### Not checked in stage 4

- Whether QUIC window and buffer limits reach QUIC listeners that a reload keeps, or only new ones.
- A real ACME issuance on the test VPS. `shoes check` accepts every fixture, and the staging directory is the one to try first.
- Whether a multi-certificate PEM works as `client_ca_certs`. It works as a chain.

### Not in stage 4

- Uploading files: rule sets, certificates, PEM files. The forms take paths on the hub's machine, which the operator fills by other means. An upload route is a later item.
- Structured editors for `all`/`not` masks (they stay a YAML block per card) and for `override_rules` (it stays in the targets' "Other fields").
- Remote rule sources (`url`, `update_interval`), `rule_source_group`, `global_settings` with `default_dns`, and NTP: all shoes master only.
- Live certificate status (expiry, last issuance): the controller has none, and reading shoes' `state.json` would tie the hub to shoes' private format.
- The `clash_api` entry, which stays in `main.yaml` (non-goals).

## Stage 5

Polish across every page and form, from stages 1 to 4. Besides the design pass, the Russian copy review and the full coverage test (Stages, above), it fixes what a UI/UX test found on 2026-11-07. That test drove master f28d3b9 through Playwright and Chromium against the real hub running the pinned shoes 0.3.6. It ran at 375 and 1280 px, one full pass in each language, with spot checks in dark mode. It found no blocker. Every stage 4 flow applied and shoes confirmed it, and the pages had no horizontal overflow, unlabelled input or target under 44 × 44 px. Its screenshots and logs stayed on the test machine; each item below says how to reproduce it.

### Review and apply

- **A stale save names the row.** When a 412 comes back and the row being edited changed in the newer revision, every page says so before the operator saves over it. Today only the Listeners page does (`ListenersView.vue`, `listeners.form.staleRow`). Routing, Certificates, Global and Exits show only the generic "Someone applied revision N", although `useEntriesReview` already computes `rowChanged`. The text moves to a shared key that doesn't say "listener". To reproduce: open one DNS group in two tabs, apply a change in one, then save the other. *Done: every page shows `EntryStaleBanner` (`components/config/`, keys `config.entryStale.*` in the static `config` area), which adds "This entry was changed in that revision too" when `rowChanged` is set. Checked by a stale-row test in each page's view spec (`expectStaleSave` in `views/__tests__/review-focus.ts`).*
- **Focus comes back after the review dialog.** When the review dialog opened from a form's Save closes with Escape or Cancel, focus returns to Save. Today it falls to `<body>`, likely because Save is disabled while the review opens, so the dialog records no opener. The Add, Delete, Disable and Reload dialogs already return focus. *Done: Save disabled itself while the hub checked the entry, so it lost focus and the native dialog restored focus to `<body>`. `useEntriesReview` now records the opener before Save disables (and for every other review when it opens), and `useEntriesPage` returns focus there once the dialog closes, falling back to the form's Save (`ref="formSave"`), then the list's or the page's heading; when Apply closes the form, focus goes to what opened the form. Checked on every page by `expectSaveFocusReturn` (Save then Escape, Cancel and Apply), and on Listeners for a row action's Escape and a deleted row's Apply.*
- **The diff opens on the change.** The review dialog scrolls its diff to the first changed hunk, or folds unchanged context, so the change and Apply are in view on a phone. Today it shows the rendered file from line 1 in a box about 350 px tall, and with six or more entries the change sits below it. The diff's heading names what it shows: it reads "Custom entries" («Свои записи») even for panel rows. *Done: unchanged context folds to three lines around each hunk (`collapseUnchanged` in `DiffView.vue`), with a "Show all lines" toggle under the diff for the keyboard; a fold needs no layout, keeps every hunk in view at once and makes the box only as tall as the change, where a scroll would leave a tall box. The box is at most `min(22rem, 45vh)`. On the entries pages (`ReviewDialog` `file="panel"`) the heading reads "Changes to panel.shoes.yaml" («Изменения в panel.shoes.yaml»), the file the hub renders from the managed rows and the custom text; the Config page and History keep "Custom entries", which is what they diff. Checked by `DiffView.spec.ts` (real CodeMirror: the fold, the toggle, no toggle when nothing folds) and the heading tests in `ReviewDialog.spec.ts` and `CertificatesView.spec.ts`.*
- **Secrets are hidden in the diff.** The review diff masks every value the forms treat as secret: a PEM's `data`, passwords, private keys and pre-shared keys. One rule covers them all, so the diff matches the forms, View YAML and the list summaries. A reveal control is allowed, but the default is hidden. Today the diff prints them in full, even on a phone, which exposes them to anyone looking at the screen. *Done: `forms/secrets.ts` holds the rule, by key name at any depth: a registry field with the `secret` widget or a `generate` widget whose generator makes a secret (passwords, pre-shared keys, private keys, the ML-DSA-65 seed, the Shadowsocks 2022 password, `user_id`/`uuid`, which authenticate VLESS, VMess and TUIC clients, and VLESS `decryption`), plus the controller `secret`, a PEM entry's `data` and any string holding a PEM private key (an inline `key`). Public keys, short IDs and VLESS `encryption` stay visible. `maskSecrets` replaces each secret scalar in both sides' rendered YAML with "[hidden N]", one number per distinct value, so an unchanged secret's line matches and a changed one shows as changed; a PEM folds to one line, comments stay, and text the parser refuses is masked line by line. One "Show secrets" toggle (`aria-pressed`) reveals both sides and resets each time the dialog opens. Only the entries pages mask: the Config page's editor shows the same custom text in full beside its diff. Checked by `secrets.spec.ts` (a walk of every registry field list, the PEM, password and WireGuard key cases), `ReviewDialog.spec.ts` (nothing secret in the dialog's text until Show, a changed secret's line changed, an unchanged one the same, hidden again on reopen) and `CertificatesView.spec.ts` (a PEM's text in a real save's review).*
- **An apply says it worked.** After a form apply the page shows the revision and that shoes confirmed it, as the Config page does ("Applied revision 17. shoes confirmed it."). Today the dialog closes after about half a second, and only a screen-reader live region changes. *Done: every entries page shows `EntryApplyStatus` (`components/config/`) under its header after a form apply, a row action or Adopt: the Config page's sentence (`lib/apply-outcome.ts`, shared with `ReviewDialog`) with the revision, unconfirmed as a warning, a refusal as a failure. It is an always-mounted live region that never takes focus, and it clears on Dismiss, when the next review or form opens, or when the page is left. Checked by `EntryApplyStatus.spec.ts` and the apply-result tests in `ListenersView.spec.ts` and `RoutingView.spec.ts`.*
- **Apply waits for a delete in use.** Deleting a group that's in use keeps the warning, and Apply asks for a second, explicit confirmation. Today Apply stays a single click, and shoes then refuses the delete. The refusal view keeps the "used by" list, and long absolute temp paths in shoes' message are shortened or wrapped. *Done: a delete or Disable of an entry in use (Exits, Routing, Certificates) shows the warning and a checkbox, "I understand N entries use X." (`config.review.inUseAck`, `ReviewDialog` `acknowledge`, unticked on each open), and Apply stays off until it's ticked. A refusal keeps the `notes` slot, so the used-by list stays beside shoes' message, which wraps (`overflow-wrap: anywhere`) rather than overflowing at 375 px. Checked in `ReviewDialog.spec.ts` and `RoutingView.spec.ts`.*
- **The Disable review shows the impact** (reload or restart), as Add and Save do. *Done: Disable, Enable and Delete ask the hub's check first, as Save does: `POST entries/check` with the row's `id` and `enabled` (`false` for Disable and Delete, which render the same file), the one field the hub gains besides the name check's messages. No answer opens the review without an impact. Checked in `GlobalView.spec.ts`, the mock's `hub-entries.spec.ts` and the sidecar's `check_reports_a_clash_and_passes_a_good_entry`.*

### Certificates

- **ACME asks for the terms before saving.** An ACME source whose directory names terms of service can't be saved until they're accepted. If the terms are unknown because the fetch failed and nothing is pasted, the source saves with a warning that issuance will fail until the terms are set. A terms URL that is pasted but not accepted is never dropped silently. Changing the directory still clears the acceptance, and the form now says it did. *Done: `AcmeTerms` reports its own problem on `terms_of_service` (`useProblems().report`), so the form's Save refuses it: fetched https terms not ticked ("Accept the CA's terms to save."), fetched terms other than the stored ones (shoes refuses to issue on a mismatch), stored terms where the directory now names none (with a Remove button), and a pasted URL not ticked, https or not ("Accept the pasted terms, or clear the field, to save."). A paste blocks rather than being dropped because the operator typed it to have it saved: silently saving without it would leave a source shoes can't issue for, with nothing on screen to say so. A failed fetch with nothing pasted or accepted shows a warning and saves; terms that aren't an https URL, which the hub already refuses, show as text and don't block. When a directory change takes accepted terms out, a polite live region under the field (`data-acme-terms-cleared`, always mounted) says so until terms are accepted again. Checked by `AcmeTerms.spec.ts` (the gate in a form context, case by case) and `CertificatesView.spec.ts` (Save refused, then the review; an unreachable directory saves without terms).*
- **Terms are fetched once.** Opening an existing ACME source shows its stored `terms_of_service` and fetches only when the directory changes or the operator asks. Today it fetches on every open, and with an unreachable directory the form opens on a red error over an empty field. *Done: a source that opens with terms shows "Accepted terms: <link>", ticked, and asks the hub nothing; a source without terms still fetches on open, since only the directory knows whether it names some. "Check again" (a full-size `ui-btn`, 44 px on phones) and a directory change fetch. Fetched terms that differ from the stored ones say which were accepted and block Save until the new ones are ticked; a failed Check again keeps the stored terms as the ticked paste. Checked by `AcmeTerms.spec.ts` and `CertificatesView.spec.ts` (the generate route not called on open, called once by Check again).*
- **Staging first.** A new ACME source defaults to the Let's Encrypt staging directory, as its help text advises, and switching to production is one choice. *Done: `ACME_DEFAULT_DIRECTORY` (`forms/registry/certificates.ts`) is staging, used by the Add dialog's ACME start and by a Files source switched to ACME; the directory picker keeps the schema's order, Let's Encrypt first. The help says staging certificates aren't trusted by browsers and to switch once one is issued. Checked by `AddCertificateDialog.spec.ts` and `CertificatesView.spec.ts`.*
- **The help speaks the panel's language**, not config keys ("certificate_source entry"). *Done: in `forms.json` (en, ru) the certificate, key, client certificate and certificate source help say "a PEM's name, a file path or the PEM text" and "a source from the Certificates page"; the contacts problem asks for email addresses, not `mailto:` ones; a files source's PEM-name problem says "a PEM". `certificates.json` had no config keys. Checked by reading both files; the routing pages' "rule_group entry" lines are Routing's (Task 6).*

### Global

- **Limit errors read as the panel's.**
  - A value that isn't a number gets the panel's message, not ajv's "Expected a value of type integer,null." It is in both languages, with the space after the comma fixed.
  - 0 shows one message, not two ("0 isn't allowed…" and "The value is too small.").
  - A size range is given in the unit the operator is typing, KiB or MiB, not in bytes.

  *Done: `forms/validate.ts` turns a `type` error into what to enter, from the types the schema accepts there with `null` set aside: "Enter a whole number." («Введите целое число.») for `integer,null`, "Enter a number.", "Enter text.", "Enter a list.", "Enter a mapping of keys and values.", "Use true or false.", and one message per set of types the pinned schema mixes ("Enter text or a list.", `forms.problem.schema.types.*`). This is for every form, `anyOf` included; no message names a JSON type. `minimum` and `maximum` name the bound ("Use 65535 or less."), and `maxItems`, `minLength`, `minProperties` and `maxProperties`, silent before, have messages too. When a field rule and the schema flag the same path, the field rule wins and the schema's problem there is dropped (`withSchema` in `forms/rules.ts`, used for every kind in `EntryForm.vue`), so 0 shows only "0 isn't allowed: leave it empty for unlimited.". `LimitField` gives a size's range in the selected unit ("Use 16 to 65536 KiB.", "Use 0.015625 to 64 MiB.", `forms.problem.global.rangeIn`), and for a size, where decimals are allowed, text that isn't a number gets "Enter a number.". Checked by `validate.spec.ts` (the messages in English and Russian, plus a sweep of bad entries of every kind where no message has a type name or an unfilled placeholder), `rules.spec.ts` (`withSchema`, and every key the validator emits exists in both languages) and the limit-problems test in `GlobalView.spec.ts`.*
- **The cache card's More options** has the same chevron as every other disclosure. *Done: FieldGroup's disclosure is now `components/forms/MoreOptions.vue`, and the cache card uses it too, so the chevron, the 44 px target and the focus ring are the same. Checked in `GlobalView.spec.ts`.*

### Routing

- **Copy:**
  - The Reload note doesn't build a possessive from the name: "lists's among them". Rephrase it in `routing.json` and `certificates.json`, en and ru.
  - The rule action help names the actions the form offers (Direct, Through an exit, Block), not "allow".
  - The rule-set files help doesn't send the operator to the Routing page while they're on it.
  - The Russian DNS summary translates "fake IP" by the glossary.
- **Each section adds its own kind.** The DNS groups card gets its own Add button. Today the one "Add group" sits in the rule groups header.
- **Edit Match as YAML starts clean.** Switching an empty or new Match to YAML doesn't show `domain_suffix: [""]` flagged "This field is required." as soon as it opens.

### Listeners and the rest

- **Trojan + TLS** doesn't offer the Vision switch, whose help says the inner protocol must be VLESS. Show the switch only where shoes takes it (check `vision` at v0.3.6).
- **Unnamed listeners in "used by"** show a name the operator can recognise, such as the bind address and protocol, not the internal `inbound-19`.
- **The Config page's duplicate check names entries** the way the pages do ("global limits", the entry's name), not "panel entry 10".
- **The Config page's manage links** cover every page that can adopt its rows (Exits, Routing, Certificates, Global), not only Listeners.
- **An edited row's draft shows in the list** after a reload, as a new entry's draft does with its Resume / Discard banner. Today it appears only when the operator opens the row.

### Focus and the console

- **Text inputs get a visible focus ring**, matching the buttons, not only a 1 px accent border. The review diff is either not a tab stop or shows focus when it is one. *Done for the diff: it stays one labelled tab stop, since its box scrolls, with a 2 px accent outline when focused (`DiffView.vue`, over CodeMirror's dotted default).*
- **The sign-in page** doesn't log the expected 401 from `/auth/me` as a console error.

### Not checked in the UI/UX test

These carry into stage 5's checks:
- a real ACME issuance;
- TLS-ALPN-01;
- the Reality and QUIC identity pickers on the real hub;
- the hub over HTTPS;
- the Exits page;
- a 768 px viewport;
- a screen reader;
- real traffic through the rules.

## Acceptance criteria

Ticked boxes are met by stages 1 to 4 and say how they are checked.

- [ ] Stage 1's presets each produce a listener that `shoes check` accepts and real clients connect to on the test VPS: VLESS + Reality + Vision, Hysteria2, TUIC, Trojan + TLS, Shadowsocks 2022, AnyTLS. *`shoes check` half is met: `presets_pass_shoes_check` (`sidecar/tests/e2e_config.rs`, against the pinned shoes, with a throwaway certificate filled into the presets that come without one) runs all eight fixtures that `frontend/src/forms/__tests__/presets.spec.ts` writes. Real clients on the VPS haven't been tried; that check happens on the test VPS after merge.*
- [x] A form save, an Adopt and an Edit as YAML each record one revision; restoring the revision before it brings back both the managed rows and the custom text. *`add_edit_disable_delete` and `adopt_then_to_yaml_records_two_revisions` (`sidecar/tests/entries.rs`), `restore_brings_back_managed` (`sidecar/tests/config_managed.rs`).*
- [x] Adopting an entry keeps every other line of the custom text byte-identical, and the adopted entry's fields round-trip: Adopt then Edit as YAML yields an equivalent entry. *`adopt_keeps_neighbours_comments`, `adopt_then_to_yaml_round_trips` and `adopt_then_to_yaml_keeps_shoes_values` in `sidecar/src/panel_config/adopt.rs`.*
- [x] An unknown field on an adopted entry survives a form save. *`keeps an unknown key untouched when another field changes` and `keeps unknown keys on a target and on the protocol inside it` (`EntryForm.spec.ts`).*
- [x] An unchanged form save is a no-op (no revision, no reload). *`unchanged_save_is_a_no_op` (`sidecar/tests/entries.rs`), `same_desired_state_is_unchanged` (`sidecar/tests/config_managed.rs`).*
- [x] A name defined twice within one kind (or twice among control names) across managed, custom and `main.yaml` is refused with the panel's own message; the same name in different kinds is accepted, as in shoes. *Unit tests in `sidecar/src/panel_config/names.rs`, `apply_refuses_duplicate_name` and `check_reports_a_name_clash_without_running_shoes_check` (`sidecar/tests/config_managed.rs`), `check_reports_a_clash_and_passes_a_good_entry` (`sidecar/tests/entries.rs`).*
- [x] Every form is usable at 375 px in both languages, meets the accessibility floor, and the coverage test passes for the stage's kinds. *The coverage test (`forms/registry/__tests__/coverage.spec.ts`) and the English and Russian key checks pass. In the design pass, every stage-1 form (the eight presets and the nine empty protocol forms) was opened in Chromium at 375 px, with every "More options" open, in English and Russian and in both themes: no horizontal overflow, every focusable control at least 44 × 44 px, every input labelled, every SVG `aria-hidden`, and no console errors. The page itself (list, Add dialog, review, Adopt, the 412 and draft-conflict banners, disabled rows, long names) was looked at in screenshots at 375 and 1280 px, in both languages and both themes. By hand with the keyboard: the Add dialog and four forms (Reality, Hysteria2, AnyTLS, Shadowsocks 2022) tabbed through, every stop showing a focus ring or the accent border; the phone menus' Tab, Escape and focus return. By test: labels tied to inputs, focus return after a save or close, the menus' keyboard handling. Not checked: a screen reader, and reduced motion in a browser (read from the CSS only). Stage 2's forms got the same check in Chromium at 375 and 1280 px, in English and Russian and both themes, scripted: VMess, Snell, NaiveProxy, WireGuard (with a peer added), Port forward, WebSocket (with targets), XHTTP, TUN, and TLS with TLS, Reality and ShadowTLS targets added, every "More options" open. No horizontal overflow, no control under 44 × 44 px (the TUN docs link reaches 44 px through `.touch-target`), every input labelled, every SVG `aria-hidden`, no console errors. One fix came out of it: the protocol picker kept squeezing "TLS, Reality и ShadowTLS" next to its docs link at 375 px, so the picker now keeps room for the name and the link wraps below. The same caveats apply (no screen reader, reduced motion read from the CSS). Stage 3 got the same scripted check in Chromium against the mock hub, at 375 and 1280 px, in English and Russian and both themes: the Exits page (panel, YAML editor and long-named rows, live picks, "used by"), the Add dialog in both modes, one-server exits for VLESS, Reality, Trojan, Shadowsocks, WireGuard, XHTTP and SOCKS, selector, URL test and fallback groups with two members and a new inline server added, every "More options" open, and the Listeners form in exit mode and in chain mode with a three-exit pool; the phone top bar at 360 px still holds the mark and seven 44 px items with its Configure menu listing Listeners, Exits and Config. No horizontal overflow, no control under 44 × 44 px, every input labelled, every SVG `aria-hidden`, no console errors, and `impeccable detect` finds nothing in the changed components. Two fixes came out of it: the chain editor's selects sat outside a field frame and rendered as bare 19 px browser selects, so they now take the form's control style and full height (and a hop's problem describes its selects, `a hop's problem describes the hop's selects` in `RouteChoice.spec.ts`); and the "used by" line put a gap before each comma, so each user and its comma are one item now, and the commas are read out (`ExitRow.spec.ts`). Stage 4 got the same scripted check in Chromium against the mock hub, at 375 and 1280 px, in English and Russian and both themes: the Routing, Certificates and Global pages with rows from the panel, the YAML editor and `main.yaml` (a long-named group, users, Reload shoes, Adopt); a policy group with five rules (a two-hop chain, a block, an exit, two new ones) with one Match as YAML; a rule-set group with three files; a DNS group with five servers (HTTPS and TLS with bootstraps, HTTP/3, system, a new blank one); the Add dialogs on both pages; the ACME form (existing and new, with the terms fetched), the files form and a PEM in text mode; the limits form after Adopt with every field; the cache switch on, with its review; and the Listeners form with a TLS target by certificate and key, by certificate source, and a QUIC listener by source; every "More options" open. No horizontal overflow, no control under 44 × 44 px, every input labelled, every SVG `aria-hidden`, no console errors, and `impeccable detect` finds nothing in the changed components. Four fixes came out of it: two selects side by side in a form row (a rule's action and its exit, a DNS bootstrap and its URL, a listener's routing mode and its group) cut their text short under the arrow at 375 px, so a select in a row now takes its own width and wraps to its own line when it doesn't fit; the Match as YAML help said "uses all, not or a nested any" on a Match the operator had switched to YAML, so that case has its own help (`says why a Match is YAML` in `stage4-rules.spec.ts`); a new DNS server (`https:///dns-query`) was read as the host `dns-query`, so it warned "a hostname needs another resolver" over an empty Host field and saved without one, and it is now a missing host (`a blank server is a missing host`, `routing-rules.spec.ts`); and three notes (the ACME state note, the review dialog's restart impact, the Config page's note) drew a one-sided accent stripe, which `impeccable detect` flags, so they take a full border instead.*
- [x] Generated private keys never appear in logs, the audit log or revision summaries. *`keys_never_logged`, `errors_are_no_store_too`, `reality_public_key_422s_never_echo_the_key` and `wireguard_public_key_route` (`sidecar/tests/generate.rs`); a default revision message names only the listener. A WireGuard peer's private key is shown once in the form and never stored (`stage2.spec.ts`).*
- [x] Stage 2: the coverage test places every property of every server protocol, wrapper target, WireGuard peer and TUN entry in the 0.3.6 schema, in both languages, and the picker offers only legal combinations. *`coverage.spec.ts`. The new field rules are in `rules.spec.ts`; each refused case and a sound entry per new protocol were also run through the pinned `shoes check` by hand while building (VMess over WebSocket in TLS, Snell, NaiveProxy, Port forward, WireGuard, XHTTP in TLS and on QUIC, ShadowTLS with WebSocket inside, TUN).*
- [x] Stage 2: TUN entries are added, edited and adopted on the Listeners page, and the hub takes them in its forms routes. *`tun_entries_have_forms_too` (`sidecar/tests/entries.rs`), `adds a TUN device through its own form` (`ListenersView.spec.ts`), `AddListenerDialog.spec.ts`.*
- [x] Each stage: `cd frontend && npm run lint && npm test && npm run build && npm run check:bundle`, and `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` (with `SHOES_BIN` for the e2e) pass. *All passed on cb70307: 790 panel tests, 349 sidecar tests with the pinned shoes 0.3.6 (both e2e tests ran), bundle check, shellcheck. After the design-pass follow-ups the frontend checks were re-run on 6895d27: lint, 792 panel tests, build and bundle check pass (the sidecar is unchanged since cb70307). Stage 3, on the branch's docs commit: lint, 1013 panel tests, build and bundle check (initial JS +5.3 KB gzip over the baseline, within the 10 KB budget), 369 sidecar tests with the pinned shoes 0.3.6 (the e2e tests ran, the exits fixtures among them), fmt, clippy and shellcheck pass. Stage 4, on the branch's docs commit: lint, 1329 panel tests, build and bundle check (initial JS 5.4 KB gzip under the baseline), 400 sidecar tests with the pinned shoes 0.3.6 (the e2e tests ran, the stage 4 fixtures among them), fmt and clippy pass, and `cargo tree -i` finds no `aws-lc-rs` or `aws-lc-sys`. shellcheck wasn't on the build machine; no file it checks (`deploy/*.sh`, `tools/*.sh`) changed in stage 4.*
- [x] Stage 3: the coverage test places every property of `$defs/client`, every client protocol branch, `clientQuicSettings` and `clientGroupEntry` in the 0.3.6 schema, in both languages, and the client picker offers only legal nesting. *"client registry coverage against the shoes 0.3.6 schema" in `coverage.spec.ts` (`<type> (client) places every schema property`, `client picker offers only legal nesting`, `wrappers carry one inner protocol on the client side`); `client picker inside TLS has no direct or WireGuard` (`stage3.spec.ts`).*
- [x] Stage 3: each group type saves an entry `shoes check` accepts (sidecar e2e fixtures written by the panel's tests, as the presets are), and each refused case in "Stage 3" (selector inline member without a name, duplicate fallback members, a cycle, an unknown reference, direct, WireGuard or XHTTP over H3 past hop 0, a name clash with an inline client, a reserved controller name, a group named `direct`) is flagged by the form and refused by the pinned `shoes check` for the same reason. *`exit-fixtures.spec.ts` writes an accepted fixture per group type, routing mode and client protocol (`sidecar/tests/fixtures/exits/`, each passing the schema and the panel's rules) and one per refused case (`exits-refused/`, each flagged by the panel for shoes' reason and only that); `exits_pass_shoes_check` and `exit_refusals_match_shoes` (`sidecar/tests/e2e_config.rs`) run them through the pinned shoes 0.3.6, the refusals matched on the substring of shoes' error. The rules themselves: `clientRules`, `clientGroupRules` and `chainRules` in `exit-rules.spec.ts`, each test citing its shoes source.*
- [x] Stage 3: a listener routed through an exit or a chain of exits renders the rule as written in "Stage 3", reopens in the same mode, and an unrecognised `rules` value still opens as custom. *`writes and reopens the exit mode`, `writes and reopens a two-hop chain with a pool`, `a rule with another mask or with block stays custom, unchanged`, `an exit or chain naming an unknown group opens in its own mode, flagged there` and `an empty chain opens in chain mode, flagged` (`RouteChoice.spec.ts`); `Add dialog offers Through exit for each client group` (`AddListenerDialog.spec.ts`); the `route-exit` and `route-chain` fixtures pass the pinned `shoes check`.*
- [x] Stage 3: deleting or renaming a group in use warns with the entries that use it, from every source. *`warns before deleting a group a listener uses, naming it`, `warns before disabling a group in use, as before deleting it`, `warns on renaming a group in use in the form pane, beside the refusal the hub check gives` and `shows a passing rename warning in the form pane and in the review dialog` (`ExitsView.spec.ts`, with the mock hub refusing an unknown group reference as shoes does: `refuses a reference to a client group no rendered entry defines, in check and apply, as shoes does` in `hub-entries.spec.ts`); `finds the entries that use a group, from every source, not the group itself` (`exit-info.spec.ts`) and `collects names in chain and member positions` (`exit-rules.spec.ts`) for the references.*
- [x] Stage 3: client groups are added, edited, adopted and moved back to YAML; the hub takes them in its entries routes and its name check covers inline client names. *`client_group_entries_have_forms` (`sidecar/tests/entries.rs`: add, edit, adopt, to-yaml, the "Add exit"/"Edit exit" messages); the inline-name tests in `sidecar/src/panel_config/names.rs` (`inline_member_clashes_with_server_name`, `inline_rule_client_clashes_with_group`, `pool_and_wireguard_chain_clients_are_named`, `inline_name_clashes_with_its_own_item`, …) and `check_reports_a_nested_client_name_clash` (`sidecar/tests/config_managed.rs`); on the panel, `adds a one-server exit named <group>-1 and saves through the review dialog`, `adds a URL test group of existing exits` and `adopts a client group from the YAML editor and moves it back` (`ExitsView.spec.ts`), and the mock hub's `accepts client groups and names their revisions` (`hub-entries.spec.ts`).*
- [x] Stage 4: the coverage test places every property of `ruleGroupEntry`, `rule`, `maskPredicate`, `ruleSource`, `dnsGroupEntry`, `dnsServerSpec`, `fakeIp`, `certificateSourceEntry`, `pemEntry`, `globalLimitsEntry` and `cacheFileEntry` in the 0.3.6 schema, in both languages. *"stage 4 registry coverage against the shoes 0.3.6 schema" in `coverage.spec.ts` (`places every <def> property`, `the stage 4 unions lead only to covered defs`, `has every stage 4 label, help text and title in English and Russian`, and the rule-set formats, DNS protocols and limit ranges against the schema); the field rules, each citing its shoes source, in `routing-rules.spec.ts`, `certificate-rules.spec.ts`, `global-rules.spec.ts` and `masks.spec.ts`.*
- [x] Stage 4: a policy group, a rule-set group, a DNS group of each protocol (with composition, a bootstrap and fake IP), a files and an ACME certificate source, a PEM, limits and the selection cache each save an entry `shoes check` accepts (sidecar e2e fixtures written by the panel's tests). Each refused case in "Stage 4" is flagged by the form, and the pinned `shoes check` refuses it with the reason cited. *`stage4-fixtures.spec.ts` writes 23 accepted fixtures (`sidecar/tests/fixtures/stage4/`: policy groups through an exit and a chain, a rule-set group with an `srs` and a `geosite_dat` file, a DNS group per protocol, composition, bootstraps by IP and by group, custom fake IP, the four presets, a files source, an ACME source per challenge, PEMs by `path` and by `data`, every limit, the cache), each passing the schema and the panel's rules, and 67 refused ones (`stage4-refused/`), each flagged by the panel's field rules for shoes' reason and only that (schema problems on the same value aside), or, for duplicate names and singletons, by the hub's name check (the fixture's `hub`, checked against `name_clashes`), or, for a missing file or directory, only by the check itself. `stage4_passes_shoes_check` and `stage4_refusals_match_shoes` (`sidecar/tests/e2e_config.rs`) run them through the pinned shoes 0.3.6 in a directory holding the rule-set files (`stage4/files/`, written byte for byte by `make-files.mjs` there) and a throwaway certificate, with relative paths; the ACME fixtures pass without contacting a CA or creating `state_dir`. No panel rule disagreed with shoes. Not run as fixtures: a `state.json` that differs from the source, a chain out of order, a certificate not valid now and a key that doesn't match (each needs crafted files), MRS `classical` (needs a zstd file; a declared behavior that differs from the file's is reported as "MRS behavior disagrees with config"), and an empty `dns_servers`, which `shoes check` accepts (it fails only when the resolver is built).*
- [x] Stage 4: a rule whose mask the conditions can't express keeps it byte-for-byte as a YAML block, and the rest of its card stays a form. A rule group saved without changes is a no-op. *`all and not open as Match as YAML and survive a save of another field` and `a policy group with legacy masks opens as conditions and saves unchanged` (the `mask` alias, a single predicate, legacy strings and a mixed list come back as the same value, `stage4-rules.spec.ts`); `masks.spec.ts` for `readMasks`/`writeMasks`; `block drops the chain and override_address and restores them`. The save itself: the unchanged form value is the entry it opened with, which the hub treats as a no-op (`unchanged_save_is_a_no_op`, `same_desired_state_is_unchanged`).*
- [x] Stage 4: a TLS target and a QUIC listener take a certificate source or a certificate and key, with PEM names offered from every source; the two can't be combined. *`identity switch never writes source and cert together`, `an adopted target with both is flagged, not rewritten`, `PEM names are offered in cert and key` and `the default TLS target is a card with the identity, as a named target is` (`IdentityChoice.spec.ts`); the `cert-files`, `cert-acme-*` and `pem-path` fixtures pass the pinned `shoes check`.*
- [x] Stage 4: a second `global_limits` or `cache_file_path` from any source is refused by the hub before `shoes check`. A `cache_file_path` change is reviewed and applied as a restart. *`second_global_limits_is_refused`, `cache_file_in_main_yaml_blocks_a_managed_one` and `one_of_each_singleton_is_fine` (`sidecar/src/panel_config/names.rs`), `apply_refuses_a_second_global_limits` (`sidecar/tests/config_managed.rs`); `cache_file_path_change_is_restart`, `…_added_…`, `…_removed_…` and `global_limits_change_is_reload` (`impact.rs`). On the panel: `a custom global_limits is shown with Adopt and no second form` and `turning on the cache is reviewed as a restart` (`GlobalView.spec.ts`), and the mock hub's `refuses a second global_limits` and `cache path change is a restart` (`hub-entries.spec.ts`).*
- [x] Stage 4: shoes runs in the config dir, so a relative PEM path resolves the same in `shoes check` and at runtime (sidecar test). *`child_runs_in_the_given_dir` (`sidecar/tests/supervisor.rs`, the fake shoes' `pwd` mode); `stage4_passes_shoes_check` runs the relative `pem-path`, rule-set and cache fixtures through the pinned shoes in that directory.*
- [x] Stage 4: `POST config/reload` reloads an unchanged config and records no revision. `generate/acme-terms` refuses a non-HTTPS URL and a redirect, and times out (sidecar tests against a local server). *`reload_confirms_and_records_no_revision`, `reload_with_stale_if_match_is_412`, `reload_without_if_match_is_428`, `reload_over_drift_is_423` and `reload_rejected_keeps_servers` (`sidecar/tests/http_config.rs`); `acme_terms_refuses_http_url`, `acme_terms_does_not_follow_redirects`, `acme_terms_caps_body`, `acme_terms_times_out`, `acme_terms_refuses_an_untrusted_certificate` and `acme_terms_needs_a_session` (`sidecar/tests/acme_terms.rs`, against a local TLS server); on the panel, `reload shoes confirms and shows the outcome` (`RoutingView.spec.ts`) and `terms are written only after accepting, and a failed fetch offers paste` (`CertificatesView.spec.ts`).*
- [x] Stage 4: deleting, disabling or renaming a rule group, DNS group, certificate source or PEM in use warns with the entries that use it, from every source. *`warns before deleting a rule group a listener uses` (delete, and disabling a rule-set group a mask names), `warns before deleting a DNS group a listener uses` and `warns on renaming a group in use, in the form pane` (`RoutingView.spec.ts`); `lists sources and PEMs from every source with their users` (deleting a source in use) and `warns before turning off a PEM in use, and on renaming a source in use` (`CertificatesView.spec.ts`); the references by shape, from every source, in `routing-info.spec.ts` and `certificate-info.spec.ts`.*
- [ ] Stage 5: every item in "Stage 5" is fixed, or the spec records why it was dropped, each with a test where one fits.
- [ ] Stage 5: a stale save on every entries page names a changed row, and focus returns to the opener after every review dialog (component tests on each page).
- [x] Stage 5: the review diff hides every secret the forms hide, and opens on the first change (tests with a PEM `data`, a password and a private key). *`never shows a PEM data, a password or a WireGuard private key until Show`, `keeps a changed secret changed and an unchanged one the same` and `hides them again each time it opens` (`ReviewDialog.spec.ts`); the walk of every registry field list in `secrets.spec.ts`; `opens on the change: unchanged context folds to three lines around it` (`DiffView.spec.ts`, real CodeMirror).*
- [ ] Stage 5: the UI/UX test runs again against the real hub with the pinned shoes, at 375, 768 and 1280 px, in both languages and themes, and includes the Exits page. It finds no major item.

## Implementation steps (stage 4)

1. Sidecar: the six kinds in the entries routes, check, Adopt and Edit as YAML; the singleton check; `cache_file_path` in the impact check; the supervisor's working directory; `POST config/reload`; `generate/acme-terms` (with `webpki-roots`, `ring` only); the new flags and `dirs` in `/status`; revision messages.
2. Panel: the registry overlay and coverage test for the stage 4 defs; the field rules with citations.
3. Panel: the Routing page: the rules form (condition list, Match as YAML, the action with stage 3's chain editor), the rule-set files form, the DNS form (server cards, composition, fake IP), the DNS presets, uses and warnings.
4. Panel: the Certificates page (files, ACME with the terms fetch and `state_dir`, PEMs) and the certificate picker in TLS targets and `quic_settings`; the PEM-aware `CertificateField`.
5. Panel: the Global page (limits, selection cache); the nav items and the mock hub.
6. Fixtures through the pinned `shoes check` for every kind; the design pass at 375 px in both languages (done).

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
- Stage 4: the rules form edits the one-level conditions a rule usually has. `all` and `not` stay YAML on that card rather than in a tree editor.
- Stage 4: no file uploads. Rule sets, certificate files and PEM paths are typed as paths on the hub's machine.
- Stage 4: the hub fetches the ACME terms URL, its one outbound request, so the form can show the exact URL being accepted. Otherwise a wrong value fails only at issuance.
- Stage 4: a selection cache path and an ACME `state_dir` default to the hub's data dir, the one place the service user can always write.

**Left to the builder:**

- The overlay's exact format and file layout.
- Which JSON-schema validator the panel uses for inline checks (it must stay out of the main bundle, like the editor). Settled in stage 1: ajv, loaded only with the lazy forms (`check:bundle` fails if it reaches the entry chunk). The validator is compiled ahead of time (`tools/gen-entry-validator.mjs`, ajv's standalone code), because the hub's CSP refuses the `new Function` that ajv's runtime compile needs.
- How problems from `shoes check` map to form fields when shoes names a nested path. Stage 1 lists them as text above the form, unmapped.

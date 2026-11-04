# Spec 22 — Inbounds, users and sharing

**Status:** superseded by [24](24-deep-integration.md) milestones 3–5 (backend); the wizard and sharing UI designs here still apply · **Priority:** P2 · **Difficulty:** XL (panel + shoes engine + shoes-admin) · **Depends on:** [21-config-editor.md](21-config-editor.md), the shoes-admin sidecar, and the Phase 3 users decision in [23-upstream-shoes.md](23-upstream-shoes.md)

> Upstream shoes inbounds take one credential each (AnyTLS and VMess accept user lists). Until multi-user lands upstream, a "user" is one named inbound on its own port; per-user traffic is `/connections` summed by `inboundName`.

## Goal

Run a shoes server the way people run 3x-ui or Marzban, but on shoes:

- create a listener from a wizard;
- add and remove users on it;
- hand each user a QR code, a share link or a subscription URL;
- see each user's traffic.

This is the phase that makes the panel a server-management tool rather than a monitor.

## Prerequisites in shoes

From the shoes specs:

| Capability | Where | Panel behaviour if missing |
|---|---|---|
| Multi-user listeners (vless, vmess, trojan, ss-2022, hysteria2, tuic; anytls/naiveproxy already) | engine | Single-credential protocols only allow one "user" |
| `user` on connections plus per-user counters and metrics | engine, `control-users` feature | Per-user traffic hidden; Connections has no user column |
| Per-listener reload | engine | Apply warns that every connection drops |
| Structured inbound/user CRUD over `panel.shoes.yaml` | shoes-admin | Wizard unavailable; raw editor only |
| Share-link and subscription generation | shoes-admin | QR and links hidden |

The panel feature-detects through `GET /api/v1/status` (`engine.features`, which comes from shoes' `/version` `features` array) and never guesses from version numbers. The routes it uses are `/api/v1/inbounds`, `…/users`, `…/users/{uid}/link`, `…/users/{uid}/subscription` and `/api/v1/generate/*`, as listed in the shoes-admin spec.

## UX (outline; expand when the shoes specs settle)

### Inbounds (`/inbounds`)

- Lists the listeners from `panel.shoes.yaml` (editable) and those from other files (read-only, marked "defined in main.yaml").
- Each listener shows:
  - protocol, bind, transport, and TLS/Reality/ShadowTLS layers;
  - user count, live connections, traffic (summed from `/connections` by `inboundName`).
- **New inbound wizard:**
  1. Pick a protocol. Presets: VLESS + Reality + Vision, Hysteria2, TUIC v5, Trojan + TLS, Shadowsocks 2022, AnyTLS.
  2. Bind address and port, with a conflict check against existing listeners.
  3. Protocol-specific fields, with generators (Reality keypair, short ids, ss-2022 PSK, UUIDs) from shoes-admin.
  4. Routing: reuse an existing `rule_group`, or "everything direct".
  5. Public address for links (host and port clients should dial, plus an SNI hint).
  6. Review the YAML diff, then apply (spec 21 pipeline).

### Users

On an inbound's detail page:

- A table of name, credential (masked), live connections, ↓/↑ today and lifetime, and last seen.
- **Add user:** name, then a generated credential. **Remove** and **rotate credential** each confirm.
- **Share:** QR (reuse the QR-rendering approach from the AWG peer page; generate client-side, lazy-loaded), a copyable link, and a per-user subscription URL.
- The subscription URL comes from shoes-admin, on a **separate unauthenticated path with an unguessable token per user**, so client apps can fetch it.

### Per-user traffic

- An inbound's detail page has a chart per user. Charts stay in-memory only until P3 history.
- Connections gets a User column and filter.
- The dashboard flow gets an optional "by user" left column.

## Out of scope here (later specs)

- Quotas, expiry dates and traffic limits. They need engine enforcement that upstream shoes doesn't have.
- Bulk import of users from 3x-ui or Marzban exports.
- Clash or sing-box subscription formats beyond base64 URI lists.

## Acceptance criteria (high level)

- [ ] VLESS-Reality inbound with two users: created from the wizard, both users connect from real clients (v2rayN / Streisand / sing-box) using the panel's QR codes.
- [ ] Removing a user cuts their connections after apply and doesn't touch the other user's connections, given per-listener reload.
- [ ] Each user's traffic matches what the client app reports, within 5%.
- [ ] Every write is visible in config history and can be rolled back.

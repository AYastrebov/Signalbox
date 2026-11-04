# sing-box panels: what to borrow for shoes-panel

Clones (read-only): `refs/sui/s-ui` (backend, Go), `refs/suif/f` (s-ui-frontend, git submodule, Vue 3 + Vuetify), `refs/hid/hm` (Hiddify-Manager; the panel lives in a separate HiddifyPanel repo, so the Hiddify notes below are partly from that repo's known design, not verified in this clone).

## 1. Config model and forms (s-ui)
- **A hybrid layout: separate tables, each holding a JSON blob.** `database/model/inbounds.go`: `Inbound{Id, Type, Tag(unique), Enable, TlsId -> Tls, Addrs json, OutJson json, Options json}`. Custom Un/MarshalJSON pulls out the fixed columns and keeps *every other field* in `Options`. The same pattern applies to `outbounds.go`, `endpoints.go` and `services.go`. TLS is its own table, `model.go: Tls{Name, Server json, Client json}`: a reusable named profile with server and client halves, which inbounds reference by `tls_id`. DNS, route rules and the rest of the global config are one JSON stored in the settings table (`service/setting.go` SaveConfig, `obj == "config"`).
  - `Addrs` holds the public addresses advertised in links (server, port, sni, insecure, remark), kept apart from the listen address. `OutJson` holds client-side extras that the server config lacks, such as TUIC `udp_relay_mode` (`util/genLink.go:449`).
- **Forms: one shell modal plus a component per protocol, with wrapper components shared.** `frontend src/layouts/modals/Inbound.vue` has a type select and tag, then a `v-if` chain of `components/protocols/*.vue` (Vless, Hysteria2, Tuic, ShadowTls, AnyTls, Naive, ...). Each takes `:data="inbound"` and `direction="in"|"out"`, so **the same component serves inbound and outbound**. Cross-cutting pieces are their own components: `Listen.vue`, `Dial.vue`, `Transport.vue` (+ `transports/WebSocket|gRPC|Http|HttpUpgrade.vue`), `Multiplex.vue`, `tls/InTLS.vue` / `OutTLS.vue` / `Acme.vue` / `Ech.vue`, `QuicFields.vue`, `UoT.vue`, `Users.vue`. Each wrapper renders only when the field exists (`v-if="Object.hasOwn(inbound,'transport')"`), and the protocol factory decides which fields exist.
  - Types: `src/types/inbounds.ts` has an `InTypes` const map, per-protocol interfaces extending `InboundBasics extends Listen`, and `createInbound(type, json?)` (line 287) as the factory with defaults plus `generateSecrets` (line 274). There are also `factories.test.ts` and `components/model-contract.test.ts`. Changing the type calls `changeType`, which rebuilds the object through the factory.
  - Tabs for "server side / client side" (`in.sSide`/`in.cSide`) separate listen config from the advertised `Addrs`/`OutJson`.
  - `DocLink.vue` links each form to the upstream docs section for that type.
  - `Editor.vue`/`OutJson.vue` give a raw-JSON escape hatch.

## 2. Core integration (s-ui)
- sing-box is **embedded as a Go library**, as a fork of the box lifecycle: `core/box.go`, `core/main.go` (`Core.Start(sbConfig []byte)`/`Stop`), and custom managers in `core/manager/inbound.go` etc. Protocols are patched under `core/protocol/*` to support hot user updates.
- Applying changes (`service/config.go:374 Save`) works in five steps: (1) save inside a DB transaction, (2) write a `Changes` audit row (actor, key, action, obj), (3) commit, (4) hot-apply. Inbound edits call `corePtr.RemoveInbound/AddInbound` (`service/inbounds.go:130-157`). User changes call `UpdateInboundUsers` and close removed users' sessions (`:413-424`), falling back to remove+add. Global config changes restart the core in a detached goroutine *after* commit (`restartCoreWithConfig`). (5) `cronjob/checkCoreJob.go` is a watchdog with a cooldown, and there is a maintenance mode.
- Errors: a restart failure is only logged (`logger.Error`), so the HTTP save has already returned success. This is a known weakness. **Do better: run `shoes check` synchronously before SIGHUP and return its stderr.**
- The frontend polls `CheckChanges(lastUpdate)` (`service/config.go:485`) to learn when another admin or a cron job changed data.

## 3. Clients
- `model.go Client`: `Name` (also the subscription id), `Config json` (**per-protocol credentials map**, e.g. `{vless:{name,uuid,flow}, hysteria2:{name,password}, shadowsocks:{name,password}, ...}`), `Inbounds json []id` (many-to-many as an id array), `Links json` (pre-rendered `{type: local|external|sub, remark, uri}`), `Volume` (quota bytes, 0 = unlimited), `Expiry` (unix, 0 = never), `Up/Down`, `Group`, `Desc`, `DelayStart` (expiry counts from first use), `AutoReset/ResetDays/NextReset`, `TotalUp/TotalDown`, `OnlineAt`.
- Credentials are generated once for all protocols (`randomUtil`), so attaching an inbound only requires the user to be on that inbound. `updateConfigs`/`setConfigIdentity` keep `name`/`username` in sync when a client is renamed.
- When a client or inbound changes, `UpdateInboundsUsers` regenerates the users array on affected inbounds, and links are re-rendered (`UpdateLinksByInboundChange`).
- Enforcement: `cronjob/depleteJob.go` → `ClientService.DepleteClients` (`service/client.go:484`). A SQL `volume>0 AND up+down>volume OR expiry<now` sets `enable=false`, writes a Changes row and hot-updates the inbounds. `resetTrafficJob` handles periodic resets.
- Stats: an in-process tracker (`core/tracker_session.go`) counts per user/inbound/outbound. `statsJob` → `service/stats.go SaveStats` buckets them into the `Stats(resource, tag, direction, date_time)` table, with retention in `delStatsJob`. `GetOnlines` and `GetSessions` list live sessions and support kicking a user's sessions.
  - **shoes caveat:** shoes' Clash API exposes connections but no per-user counters. Per-user traffic would have to be inferred from connection metadata (if shoes tags user/inbound) or added upstream. Check this early.

## 4. Subscriptions (s-ui `sub/`)
- A separate HTTP server/port (`sub/sub.go`), with route `GET|HEAD /<subPath>/:subid` (`sub/subHandler.go:27-80`). `subid` = client name.
- The format comes from the query string, `?format=json` (sing-box client JSON, `jsonService.go`) or `?format=clash` (`clashService.go`), and defaults to a newline-joined link list, optionally base64 (`subService.go`, setting `subEncode`). **There is no User-Agent sniffing.**
- Headers: `Subscription-Userinfo` (upload/download/total/expire), `Profile-Update-Interval`, `Profile-Title`, plus admin-defined custom headers validated with httpguts (`sub/sub.go:54-108`). `HEAD` returns the headers only.
- Templates/extensions: `SubJsonExt.vue` and `SubClashExt.vue` merge admin JSON/YAML (rules, DNS) into the generated client config. External links and "sub" links (other subscriptions) can also be attached per client and are merged into the output.
- Hardening: `anti_probing_test.go`/`hardening_test.go` (unknown ids return a bland 404, timeouts are set). Links of disabled inbounds are dropped at serve time but kept in the DB (`dropDisabledLinks`).

## 5. Share links (`util/genLink.go`)
- `LinkGenerator(clientConfig, inbound, hostname, remark)` dispatches per type. Each `Addrs` entry produces one link (multi-address/CDN fronting). Shared helpers: `getTlsParams` (sni, alpn, fp, `insecure`, Reality `pbk`/`sid`/`spx`, line 761), `getTransportParams` (type/path/host/serviceName, line 700), and `linkURL`/`addParams` for a consistent encoding.
- hysteria2 (`:374`): `hysteria2://pass@host:port?sni=&obfs=salamander&obfs-password=&insecure=1&mport=<hop range>` (`portHoppingParam`, `:307`). tuic (`:439`): `tuic://uuid:pass@host:port?congestion_control=&alpn=&sni=&udp_relay_mode=` (from OutJson). vless: `flow`, `security=reality`, `pbk`, `sid`, `fp`. vmess: base64 JSON (`:527`). The reverse direction, link→outbound JSON, lives in `util/linkToJson.go`. **Write golden tests per protocol like `genlink_test.go`.**
- QR: `layouts/modals/QrCode.vue` shows the sub URL plus each link with QR and copy. WireGuard gets its own `WgQrCode.vue`.

## 6. Auth/API
- Session cookie login with rate limiting (`service/login_limit.go`). `Tokens{Desc, Token, Expiry, UserId}`. API v2 (`api/apiV2Handler.go`) authenticates with a `Token:` header against tokens cached in memory and reloaded on add/delete. v1 is the panel's own cookie API. Every write is audited in `Changes` and visible in `modals/Changes.vue`.

## 7. Hiddify (brief)
- It is multi-core: xray + hiddify-core (sing-box) behind haproxy SNI/path routing on 443. The panel renders `generated/*.json` from DB templates, and `services/*/reload.sh` reloads. Note `services/xray/reload.sh`: when only users changed, it skips the restart because users were pushed via the xray gRPC API. That is the same "users hot, structure reload" split as s-ui.
- User model: one user (UUID) with a package (traffic GB, days, start-on-first-connect, reset mode). Every enabled protocol×domain combination is derived automatically, so admins never attach users to inbounds. Protocols are global toggles.
- User page (`/<proxy_path>/<uuid>/`): a per-user web page with usage, expiry, and a list of client apps by detected OS. Each app gets an "Import" deep link (`hiddify://import/<sub>`, `sing-box://import-remote-profile?url=...#name`, `clash://install-config?url=`, `v2rayng://install-sub?url=`, `streisand://import/`) and a download link. Several sub formats are served (`/sub`, `/sub64`, `/clash`, `/singbox`, auto by UA), and admins share one URL and QR.

## 8. UX to copy / pitfalls
Copy:
- A wrapper component per cross-cutting concern (TLS, Reality, Transport, Mux, Listen/Dial, QUIC). Protocol components only declare their own fields, and a typed factory decides which wrappers appear.
- One component per protocol with `direction` prop for in/out reuse.
- Named reusable TLS/Reality profiles, separate from inbounds (cert rotation in one place).
- Separate "advertised addresses" (Addrs) from listen. Generate N links per client per inbound.
- Per-client credential map generated once for all protocols, plus an inbound id list for attachment. Bulk add/edit modals (`ClientAddBulk.vue`, `ClientEditBulk.vue`).
- Audit log of every change, with actor. Docs link per form. Raw-JSON/YAML editor escape hatch.
- Subscription headers (`Subscription-Userinfo`, etc.) and HEAD support, plus Hiddify-style per-user landing page with app deep links.
Avoid:
- Don't save and then restart asynchronously in a way that hides failures (s-ui logs only). Validate with `shoes check` before swapping the file, keep the previous YAML for rollback, and return errors to the UI.
- JSON blobs with ad-hoc map[string]interface{} link code are untyped and fragile (s-ui's genLink is full of type assertions). In Rust, use serde enums per protocol.
- `Client.Name` doubles as the subscription id, so renaming breaks links and the code comments admit it (`model.go`). Use a random sub token that can be rotated.
- `Inbounds` stored as a JSON id array in the client row has no FK integrity. Use a join table in SQLite.
- The long `v-if` chain in Inbound.vue scales poorly. Use a registry map `type → component` instead.
- Stats only from the embedded tracker do not translate: plan shoes per-user accounting explicitly.

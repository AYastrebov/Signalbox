# Spec 24 — Deep integration with shoes (design)

**Status:** approved; milestone 1 shipped in v0.1.0 ([25](25-sidecar-foundation.md)), milestone 2 in v0.3.0 ([26](26-apply-pipeline.md)), milestone 3 ([27](27-protocol-forms.md), moved to shoes 0.3.7 by [28](28-shoes-0.3.7.md)) and the first slice of milestone 5 ([29](29-share-links.md)) in v0.4.0, the panel API and MCP ([30](30-panel-api.md), ROADMAP's M7) in v0.4.1 · **Priority:** P1 · **Difficulty:** XL (panel + new Rust sidecar) · **Supersedes:** the Phase 2/3 parts of [21](21-config-editor.md) and [22](22-inbounds-and-users.md), and the sidecar notes in [23](23-upstream-shoes.md). The Phase 1 specs (16–20) still stand.

Research this design rests on, all in [research/](research/):

- **What shoes can do:**
  - [shoes-protocols.md](research/shoes-protocols.md): every protocol, with field-level tables;
  - [shoes-config-model.md](research/shoes-config-model.md): entry kinds, routing, security, cross-file rules;
  - [shoes-runtime.md](research/shoes-runtime.md): global settings, DNS, TUN, CLI, reload, distribution.
- **Prior art:**
  - [ref-3x-ui.md](research/ref-3x-ui.md);
  - [ref-s-ui-hiddify.md](research/ref-s-ui-hiddify.md);
  - [ref-multinode-panels.md](research/ref-multinode-panels.md) (Marzban, Marzneshin, Remnawave);
  - sing-box-dashboard, summarised in §11.

All shoes facts were checked against upstream `cfal/shoes` at `79cfce6a` (version 0.3.6).

## 1. Intent

shoes-panel becomes the way to run shoes: watch it, steer it and configure it, across one or many hosts, using everything upstream shoes offers.

A host's config decides which tools the panel shows:

- **Proxy server:** listeners, users, certificates, share links and subscriptions.
- **Client or router:** outbound chains, groups, rules, DNS and TUN.
- **Both,** when the config has both.

Every protocol shoes supports gets a typed form, in both directions where shoes supports both. A validated YAML editor is the escape hatch for anything the forms don't cover.

**Why:** shoes has no management UI. Today it is configured by editing YAML over SSH. The existing panels people compare it to (3x-ui, s-ui, Marzban, Remnawave) are tied to Xray or sing-box.

## 2. Goals, non-goals, anti-goals

### Goals

1. **Typed forms for every protocol and wrapper.** That's 21 YAML `type:` values plus the Vision, H2mux and XUDP modifiers. Each form covers the server and client sides as shoes defines them, generates keys and UUIDs, and validates its fields before shoes ever sees them.
2. **Config writes through a Rust sidecar,** `shoes-admin`:
   - validate with `shoes check`;
   - write atomically;
   - reload with SIGHUP;
   - confirm by watching shoes' output;
   - roll back on failure;
   - keep a revision history.
3. **Users with limits** (quota, expiry, reset cycle) and per-user traffic, on stock shoes (§6).
4. **Sharing in four formats:**
   - standard URIs with QR codes;
   - sing-box JSON;
   - Clash Meta / mihomo YAML;
   - shoes client YAML.

   Plus subscription URLs and a per-user landing page.
5. **Many hosts from one panel:** a hub plus agents, one sign-in, from any browser.
6. **Client and router features:** chains, groups, rules and remote rule sources, DNS (including fake DNS), TUN, certificates (files, named PEMs, ACME), global settings and NTP.

### Non-goals (for now)

- **Changes to shoes.** Upstream contributions happen only when a goal cannot be met otherwise (§10).
- **Xray or sing-box backends.**
- **IP and device limits.** shoes gives no reliable source for them, and the log-parsing approaches in the reference panels are fragile.
- **Billing, resellers, Telegram bot.** Phase 4 at the earliest.
- **Windows hosts.** Upstream publishes no Windows builds.

### Anti-goals (failures even if it "works")

- **Rewriting hand-written config without asking.** The panel never touches an operator's file except through a confirmed Adopt (§4).
- **Reporting success on a failed apply.** s-ui saves first and restarts in the background, so a failed restart only reaches a log. We must never do that.
- **Insecure by default:**
  - no default credentials;
  - no plain-HTTP hub on a public address without an explicit opt-out;
  - no TLS-off switch between hub and agents;
  - no credentials inside subscription URLs.
- **Several share-link builders that drift apart.** This is 3x-ui's biggest bug source. There is one builder, and it has golden tests.
- **A user's name used as their identity or subscription token.**

## 3. Architecture

```
 browser ──HTTPS──▶  shoes-admin (hub)  ◀── mTLS 1.3, dialled by the agent ──  shoes-admin (agent)
   SPA served         · SQLite: accounts, fleet, desired state                 · SQLite: cache of desired state,
   by the hub         · proxies REST + WS to agents and controllers              applied revisions, traffic history
                      · public subscription endpoint                           · writes panel.shoes.yaml, shoes check,
                      · is also the agent for its own host                       SIGHUP, watches stdout/stderr
                                                                               · polls its shoes controller
                                                                                       │
                                                                                   shoes (stock)
```

**One binary, two roles.** Every host runs the same `shoes-admin`. Exactly one is enrolled as the hub, and the hub is also the agent for its own host. A single-host setup is a hub with no remote agents.

**The hub serves the SPA** (the built `frontend/dist`, embedded in the binary), so the panel and its API share one origin. That means no CORS and no `cors_origins` editing. The browser talks only to the hub. Controller secrets and agent tokens never reach the browser.

**Direct mode stays, as a separate deployment.** The mode is fixed per deployment, and the two never mix in one browser, so no vault migration is needed:

- **Served by a hub,** the SPA always runs in hub mode: cookie sign-in, a hub-owned fleet, and no browser vault, welcome flow or unlock flow.
- **The standalone panel image** (today's nginx image) keeps direct mode: the browser vault, read-only, Phase 1 views only, against a bare controller.

The build reads the mode from `/config.json` (`mode: "hub" | "direct"`), and the router and stores branch on it at startup.

**Controller access.** Each agent talks to its local shoes controller over loopback or a Unix socket (`clash_api_path`). The hub proxies the Phase 1 streams through the agent.

- The hub turns shoes' full `/connections` snapshots into change events for the browser (`new`, `update` with byte deltas, `closed`, and a `reset` flag), as sing-box-dashboard does. That cuts bandwidth and gives a "recently closed" list that shoes itself can't provide.

**Connection direction: the agent always dials the hub.** It holds one persistent mTLS 1.3 connection, an HTTP/2 or WebSocket stream multiplexing RPCs in both directions, and reconnects with backoff. The hub never needs inbound access to an agent, so home routers and desktops behind NAT can be agents. Stream proxying, desired-state pushes and usage pulls all run over this one connection.

**Enrollment (adapted from Remnawave):**

1. The hub issues a one-time enrollment blob: its CA certificate, a client certificate and key for the agent, and the hub's token-signing public key.
2. The operator pastes the blob into the agent, as an env var or with `shoes-admin enroll <blob>`. The blob also carries the hub's URL.
3. The agent dials the hub with that client certificate. The hub pins it to the enrolled agent id, and every message also carries a short-lived token signed by the hub.
4. An unenrolled agent exposes no network API at all.

**Desired state and convergence:**

- **The hub owns the desired state:** users, listener templates, groups, limits, tokens.
- **Each agent keeps:**
  - a cached copy of the desired state;
  - the last rendered config with its hash;
  - its own traffic history.
- **An agent keeps working while the hub is down.** It keeps serving and enforcing expiry and quota with its cached state.
- **The hub pushes the full desired state when an agent reconnects** (Marzneshin's resync).
- **Unchanged config means no SIGHUP.** If the rendered config's hash hasn't changed, the agent doesn't reload (Remnawave's hash check).
- **Usage is pulled, never reset.** The hub fetches usage with a cursor and acknowledges what it received, so a hub outage loses nothing.
- **Quotas are global per user,** with allowance leases (§6).

**Capabilities.** `GET /api/v1/status` reports the agent's version, the shoes version and a feature list. The panel gates features with `supports(x)`, so a newer panel degrades cleanly against an older agent (sing-box-dashboard pattern).

## 4. Config ownership and the apply pipeline

**Files.** shoes runs as `shoes main.yaml panel.shoes.yaml [other operator files…]`.

On a fresh install, `main.yaml` is an installer-written stub holding only the controller entry: loopback or a Unix socket, with a random secret. It's restart-only and the agent depends on it, so it stays out of the panel's reach. Everything else, `global_settings` and `cache_file_path` included, lives in `panel.shoes.yaml` and is editable. Entry kinds that must be unique (one `global_settings`, one `cache_file_path`) can live in only one file. If an operator file already defines one, the form for it is read-only until it's adopted. Adopt only matters for configs that existed before the panel.

- **`panel.shoes.yaml` belongs to the agent.** It's rendered from the database and never hand-edited.
- **Operator files are read but never written,** except by Adopt.
- **One namespace across all files.** shoes merges every file into one list before checking names, so entries in one file can reference groups, rule groups, PEMs, DNS groups and certificate sources defined in another (config/mod.rs:89-128). The agent must reject any name that's already defined in another file.
- **Relative rule-source paths resolve against their own file's directory,** so the UI shows each entry's source file.

**Read-only operator entries.** The agent parses all files and shows operator entries in the panel, labelled with their source file and read-only. Panel entries can still reference them.

**Adopt.** Moves one operator entry into `panel.shoes.yaml`:

1. Show the diff for both files.
2. Warn that the source file will be re-serialized and lose its comments.
3. Back up the source file.
4. Write both files.
5. Run `shoes check`, then apply.

If any step fails, both files are restored.

**Apply pipeline (agent):**

1. Render the candidate `panel.shoes.yaml` from the desired state. If its hash equals the last applied hash, stop here.
2. Write the candidate to a temp file. Run `shoes check` on the full file set, with the candidate in place of the panel file.
   - On exit 1, return its stderr (`shoes: …`, naming the file and `config[N]`) to the UI and stop.
3. Atomically rename the candidate over `panel.shoes.yaml`, keeping the previous file as `panel.shoes.yaml.prev`.
4. Send SIGHUP. shoes runs with `--no-reload`, so its own file watcher can't race the agent; SIGHUP still works with that flag.
5. Watch shoes' stdout/stderr, which the agent captures because it supervises shoes (see below):
   - `Servers ready` means success.
   - `Reload rejected; current servers retained: …` or `Reload rejected; previous servers restored: …` means failure. Restore `.prev`, record the revision as failed with that text, and show it.
   - `shoes: Reload activation failed: …; rollback failed: …` means shoes exited. Restore `.prev` and restart shoes.
   - No line within 30 s means "unconfirmed". Report that honestly; don't report success.
6. Record the revision: who, when, a summary, the hash, and the outcome.

**Batching.** Edits mark the desired state dirty. The agent applies at most once per short window (default 3 s, configurable), so ten user additions cost one reload.

**Reload impact warning.** (The fork the hub runs now keeps a WireGuard listener running when only its peers or rules, or other entries, change: [32](32-amneziawg.md), stage 3.) Every reload stops and restarts all QUIC (Hysteria2, TUIC), WireGuard and TUN services, and their sessions drop. TCP listeners on unchanged addresses keep their sockets and drain for `reload_grace_secs`. Some changes need a full process restart rather than a reload: fake-DNS pool, capacity or `state_file` changes, and managed-TUN topology. Before applying, the UI states which applies to the pending change. It also offers "apply now" or "apply at <time>" for changes that would drop QUIC or WireGuard users.

**Supervision: the agent always launches shoes as its child process,** in both supported install modes. That way it can send signals, capture output, restart shoes, and act as the watchdog (3x-ui's restart-if-dead). Never supervising an externally started shoes keeps one code path; see §8a.

## 5. Protocol coverage and forms

**One schema, three consumers.** A typed registry in the panel describes every shoes entry kind, protocol and wrapper: fields, types, defaults, constraints, which sides it applies to, and what it can wrap. A test generates a **JSON Schema** from the registry, and the schema is checked into the repo. It drives:

- the forms;
- the YAML editor's autocomplete and pre-validation (CodeMirror 6 with JSON-schema completion, as sing-box-dashboard does);
- the agent's field-name check.

That last check exists because several nested shoes structs (TLS, Reality and WebSocket targets, the WebSocket client, `quic_settings`) don't use `deny_unknown_fields`, so shoes silently ignores typos in them.

The authoritative validator is still `shoes check`. The registry exists to catch mistakes earlier and explain them better.

> **Revised in [27](27-protocol-forms.md):** the generated JSON Schema (`tools/gen-shoes-schema.mjs`, from M2) is the field authority and the registry is a UI overlay on it, not its source. The hub-side field-name check is dropped; the panel checks fields before sending.

**Components, following s-ui:**

- **One component per protocol, with a `direction: 'server' | 'client'` prop.** Components are picked from the registry by `type`, not through an `if` chain.
- **Wrappers are their own components and nest the way shoes nests them:** TLS (with `tls_targets`, `reality_targets` and `shadowtls_targets` on the server side), WebSocket, XHTTP and the Sudoku mask.
  - The wrap rules are enforced in the picker. For example, Hysteria2, TUIC and WireGuard must be outermost at the first hop. Direct, WireGuard and XHTTP-H3 clients can only be the first hop of a chain.
- **Cross-cutting components:**
  - Address: single, list, port ranges, Unix path.
  - Rules editor.
  - Certificate picker: file paths, named PEM, certificate source or ACME, never a mix of `certificate_source` with `cert`/`key`.
  - Users list, for protocols that take user lists.
  - Modifier toggles for Vision, H2mux and XUDP.
- **Every form has a docs link** to the matching shoes-rs.github.io page **and a "view YAML" toggle.**

**Generate buttons.** The agent runs the generator and parses its fixed output format (recorded in research/shoes-runtime.md §5):

- `shoes generate-reality-keypair` and `generate-reality-mldsa65-keypair`;
- `shoes generate-shadowsocks-2022-password <cipher>`;
- `shoes generate-vless-user-id`, also used for VMess and TUIC;
- `shoes generate-vless-encryption`.

WireGuard keys have no shoes command, so the agent generates X25519 keys itself.

**Known constraints the forms must show, not hide:**

- The Hysteria2 server has no Salamander `obfs` and no port hopping, so the server form doesn't offer them, and links never include them.
- shoes can't relay UDP through a Trojan or SOCKS outbound.
- The TUIC type name is reversed between sides; the forms always write `tuic`.
- `vision: true` directly on VLESS, without native encryption, is a migration error.
- Validation rules that must be enforced up front are listed with source citations in research/shoes-config-model.md §8.

**Entry kinds covered by forms:**

- `global_settings`, including the admission caps and QUIC sizes;
- `clash_api_address` and `clash_api_path`;
- `cache_file_path`;
- `certificate_source` (files and ACME);
- `pem`;
- `client_group`: round-robin, selector and url-test;
- `rule_group` and `rule_source_group`, including remote downloads with `bootstrap_url`;
- `dns_group`, including fake DNS;
- TUN (`device_name`; `device_fd` is mobile-only and out of scope);
- server entries.

The panel's own controller entry is created by the installer and shown read-only.

## 6. Users, limits and traffic on stock shoes

**What shoes gives us.**

- shoes has no per-user counters, and `/connections` metadata has no user field.
- Most protocols take one credential per listener. The exceptions are AnyTLS and NaiveProxy users, which take user lists.

What we can do: attribute each connection to a user by **where it arrived**.

- `metadata.inboundName` is the server entry's `name:`.
- `rulePayload` carries the rule's scope, for example:
  - `root/tls/<sni>`;
  - `root/reality/<sni>`;
  - `root/tls/<sni>/websocket/<index>` (rules.rs:103-166).

**Listener templates and placement.** An admin defines a listener template: a protocol stack plus public addresses (§7). Each template uses one placement mode. The agent renders each user's credentials and endpoint from it:

| Placement | How | Per-user traffic & quotas | Notes |
|---|---|---|---|
| **Dedicated** | One server entry per user, named `<template>.<user-slug>`, on a port from the template's port pool | Yes, via `inboundName` | Works for every protocol. Costs one open port per user, and adding a user means a reload. |
| **Shared, per-user path** | One TLS (or plain) listener with one WebSocket target per user, each on its own `matching_path`, all on one port | Yes, via rule scope `…/websocket/<index>`, mapped to the user at render time | Works for VLESS, VMess, Trojan, Shadowsocks over WebSocket, and behind a CDN. **Must pass the spike first (below).** |
| **Shared, per-user SNI** | One TLS listener with one `tls_targets` entry per user subdomain (wildcard certificate) | Yes, via rule scope `…/tls/<sni>` | Not usable with Reality, whose SNI is a camouflage site. **Must pass the spike first.** |
| **Peer** (added 2026-12-07) | One WireGuard or AmneziaWG listener with one peer per user, all on one port | Yes, per peer, with a change to the fork ([32](32-amneziawg.md), F2) | A change leaves the other peers alone (32, F1). Spec 31 builds this placement first. |
| **Shared, user list** | AnyTLS or NaiveProxy `users:` | **No**: total traffic only | The UI says quotas aren't available in this mode. |

**User model (hub):**

- **Identity:** a stable random id, a display name, and a random **per-user secret**. Each template's credentials are derived from it as `HMAC(user_secret, template_id)`, formatted as the protocol needs (a UUID, a password, an SS-2022 key of the right length). Rotating the secret rotates every credential the user has.
- **Placement:** templates attach to the user directly or through **listener groups** that span hosts (Marzneshin's "Services", Remnawave's "Squads").
- **Limits:** a quota in bytes that is **global**, counting the user's traffic on every host, plus an expiry date, expiry counted from first use, and a reset cycle (none, daily, weekly, monthly).
- **State:** enabled, plus a disabled reason (`quota`, `expiry` or `admin`). A reset re-enables only users disabled for quota (3x-ui).
- **Extras:** notes and tags.
- **Bulk actions:** add users, add days or GB, delete depleted users, rotate secrets.

**Traffic accounting (agent):**

- The agent subscribes to `/connections` (`interval=1000`) and accumulates each connection's byte deltas into per-user buckets.
- Rollups: 1-minute buckets kept for 7 days, hourly buckets for 1 year.
- **A known error source:** bytes sent between the last snapshot and a connection's close are lost, and a connection shorter than the interval may never be seen at all. The spike measures how large this error is.

**Enforcement: hub-led, with agent-held allowance leases.**

- **Hub online:** the hub sums each user's usage across agents from its pulled rollups. On each sync it gives every agent the user's **remaining allowance**: the global quota minus all usage the hub has acknowledged, together with the expiry.
- **Agents enforce against their lease.** Each agent counts its own usage since the lease was issued. A periodic check (default every 60 s) disables the user locally once local usage since the lease exceeds the remaining allowance, or once the expiry passes, by removing the user's entries or targets from the desired state. It then applies through the normal pipeline, batched.
- **During a hub outage,** each agent enforces against its last lease alone. A user active on several hosts can therefore overshoot by up to (number of hosts − 1) × the remaining allowance. That's accepted, and the UI documents it.
- **On reconnect,** the hub recomputes the totals. It disables a user everywhere if the combined usage exceeded the quota, and issues fresh leases.
- **Expiry is exact everywhere,** since it doesn't depend on counting.

**Spike (first task of the users milestone; throwaway).** Using a real shoes:

1. Confirm that WebSocket-target and TLS-SNI scopes show up distinctly in `rulePayload` for each user, including inherited rules.
2. Measure under-counting for each placement against a known traffic volume (bulk downloads and many short requests).
3. Measure reload time and session loss with 50 dedicated listeners.

The results decide which placements ship. They also decide whether upstream contribution U1 (§10) is necessary.

**Run on 2026-11-24** against shoes 0.3.8: [research/users-on-stock-shoes.md](research/users-on-stock-shoes.md). In short: a listener per user, a per-user WebSocket path and a per-user SNI all tell users apart, but a shared target must carry its own `override_rules` (an inheriting target reports the listener's scope); long connections are counted in full and connections shorter than the sampling interval mostly aren't, so U1 is worth proposing; a reload takes under 100 ms with 500 listeners, and cancels every older TCP connection when `reload_grace_secs` runs out. [Spec 31](31-users.md) builds on these. Since the pin moved to the fork (2026-12-07), usage comes from its exact totals, not from sampling; spec 31 says how.

## 7. Sharing and subscriptions

**One link builder.** It lives in the agent (Rust), with serde enums per protocol. It's built from the rendered config plus the template's **public address overrides**: host, port, SNI, path and a label, possibly several per template, one link each. This is for CDN and NAT setups. Each protocol × format combination has golden tests.

**Formats:**

- **Standard URI and QR:** `vless://`, `vmess://` (base64 JSON), `trojan://`, `ss://`, `hy2://`, `tuic://`, `anytls://`, `socks://`, `http(s)://`, `naive+https://`.
- **sing-box outbound JSON.**
- **Clash Meta / mihomo proxy YAML.**
- **shoes client YAML:** a chain plus a local SOCKS listener, or TUN.

A matrix in the builder records which protocols each format supports. Sudoku, Snell, ShadowTLS, WireGuard, Mixed and Direct have no URI form. WireGuard and AmneziaWG get a `.conf` file and its QR code instead ([32](32-amneziawg.md)). The export UI names the formats that work and says why the others don't.

**Subscriptions.** The hub serves `GET|HEAD /<sub-path>/<token>`:

- `<sub-path>` is random per installation. `<token>` is a random, rotatable token that's separate from the user id and contains no credentials.
- **Format selection:** by a client-detection **rules table** in the database (user-agent pattern → format), or by `?format=`.
- **Response headers:** `Subscription-Userinfo: upload=; download=; total=; expire=`, `Profile-Update-Interval`, `Profile-Title: base64:…`, and optionally `Support-Url` and `Announce`.
- **Browsers** (`Accept: text/html`) get a landing page instead: usage and expiry, QR codes, and one-tap import buttons per app (`sing-box://import-remote-profile`, `clash://install-config`, `v2rayng://install-sub`, `hiddify://`). The landing page shows the per-user subscription only.

## 8. Accounts and security

**Panel accounts** live in the hub's SQLite:

- passwords hashed with argon2id;
- optional TOTP;
- sessions in HttpOnly, Secure, SameSite=Strict cookies;
- login rate limiting;
- an audit log of every write (who, what, before/after summary).

v1 has one role, admin. The schema leaves room for roles (Marzban-style admins scoped to listener groups) without implementing them.

**API tokens** are for automation: scoped `read` or `admin`, hashed at rest, sent in an `Authorization: Bearer` header.

**Secrets at rest** (controller secrets, agent client keys, per-user secrets) are encrypted in SQLite with a key from `SHOES_ADMIN_KEY` or a key file, never stored in the database itself.

**Installer defaults:**

- a random admin password, shown once;
- a random panel path and subscription path;
- the hub listens on HTTPS. It uses ACME when a domain is given, otherwise a self-signed certificate whose fingerprint is printed.

A plain-HTTP listener exists only for `127.0.0.1`, or with an explicit `--insecure-http` flag behind a reverse proxy.

**Hub ↔ agent:**

- mTLS 1.3 only;
- request bodies capped at 1 MiB;
- no endpoint that stops shoes without an admin token.

## 8a. Install modes and platforms (v1)

**Two supported install modes.** In both, `shoes-admin` launches shoes as its child process.

1. **Docker Compose.**
   - Our image (`ghcr.io/<owner>/shoes-admin`) contains `shoes-admin` and the pinned `shoes` binary (`deploy/shoes-pins.env`). The panel SPA is embedded in `shoes-admin`.
   - **Networking:** the Compose file uses `network_mode: host`, so per-user ports and UDP work without port mapping.
   - **Privileges:** it adds `NET_BIND_SERVICE`, plus `NET_ADMIN` and `/dev/net/tun` only when TUN is enabled. The process runs as a non-root user with those capabilities.
2. **Bare install script** (`install.sh`, for Linux with systemd):
   - Detects the architecture and downloads both binaries. shoes comes from the releases of the repository in `SHOES_REPO`, verified against pinned sha256 values in `deploy/shoes-pins.env`, taken from the release API asset digests, because v0.3.6 publishes no `SHA256SUMS`.
   - Creates a `shoes` system user and the directories (`/etc/shoes`, `/var/lib/shoes-admin`, `/run/shoes`).
   - Installs `shoes-admin.service`, with `AmbientCapabilities=CAP_NET_BIND_SERVICE` (plus `CAP_NET_ADMIN` when TUN is enabled) and `ExecStopPost=shoes cleanup-tun`.
   - Runs `shoes-admin init`, which writes `main.yaml`, generates the admin password and paths, and prints the enrollment blob or the hub URL.
   - The script also supports upgrade and uninstall.

**Platforms:** Linux x86_64 and aarch64 (musl); armv7 once upstream ships it. macOS is supported for development only. Windows isn't supported, since upstream ships no Windows builds.

**Version pinning.** Each `shoes-admin` release declares the range of shoes versions it supports, and checks `shoes version` at startup. The installer and the image ship a shoes version inside that range.

## 9. Storage

- **SQLite via `rusqlite`** with bundled SQLite, in WAL mode, accessed synchronously from a dedicated thread or pool.
- **Numbered migrations,** each with a test.
- **Backups:** a `shoes-admin backup` command and an in-UI export and import. The export is encrypted, because it contains secrets.

**Hub tables (indicative):**

- `accounts`, `sessions`, `api_tokens`, `audit_log`;
- `agents`: endpoint, certificate fingerprint, last seen;
- `templates`, `public_addresses`, `listener_groups`, `group_templates`;
- `users`, `user_groups`, `user_limits`, `subscription_tokens`, `client_rules`;
- `usage_rollups`: an aggregate pulled from agents.

**Agent tables (indicative):**

- `desired_state`: a versioned blob from the hub, plus local edits made through the hub;
- `revisions`: rendered YAML, hash, outcome, error text;
- `usage_minute`, `usage_hour`;
- `usage_cursor`: what the hub has acknowledged.

Client-side config (chains, groups, rules, DNS, TUN) is per host. It's part of that host's desired state, edited through forms, and stored in the agent's `desired_state`, with the hub keeping a copy.

## 10. Upstream contribution candidates (only if necessary)

| # | Gap | Workaround on stock shoes | Becomes necessary when |
|---|---|---|---|
| U1 | No per-user (or per-scope) byte counters, including closed connections | Snapshot deltas, attributed by inbound name or scope (§6) | The spike shows quota under-counting large enough to matter, or shared-port attribution doesn't work |
| U2 | No reload-status API | The agent supervises shoes as its child and reads its `Servers ready` / `Reload rejected` lines | We need to manage a shoes process the agent didn't start |
| U3 | Every reload restarts all QUIC, WireGuard and TUN services (the fork's WireGuard listeners excepted, 32's F1) | Batching plus scheduled applies | User churn on Hysteria2, TUIC or WireGuard listeners causes visible disruption |
| U4 | No Hysteria2 server obfuscation or port hopping | Not offered | Users demand it |

Each one needs a written case in this repo before anyone opens an upstream PR.

U1 is cfal/shoes#294 (open), and the shoes the hub pins has it. U3's WireGuard part is planned for the fork in [32](32-amneziawg.md) (F1): users who come and go make the disruption visible. ROADMAP's "Changes to shoes" has the rules and the list.

## 11. Borrowed from prior art (summary)

- **3x-ui:**
  - batched applies and a watchdog;
  - disabled-reason semantics;
  - subscription headers and an HTML page;
  - expiry counted from first use and reset cycles;
  - public address overrides;
  - randomized installer defaults;
  - numbered migrations.
- **s-ui / Hiddify:**
  - per-protocol components with a direction prop and wrapper sub-components;
  - a typed factory with tests;
  - reusable TLS profiles (here, named PEMs and certificate sources);
  - one link per public address;
  - app deep links on the landing page;
  - an audit table.
- **Marzneshin / Remnawave:**
  - hub-owned desired state, resync on reconnect, a no-op when the config hash is unchanged;
  - mTLS enrollment;
  - listener groups across hosts;
  - client detection from a database table.
- **sing-box-dashboard** (GPL-3.0, so ideas only, no code):
  - connection change events;
  - JSON-schema autocomplete in the editor;
  - capability gating by version;
  - customizable dashboard cards;
  - stream health indicators.

## 12. Milestones (order decided; contents for the plan)

**Slicing:** each milestone gets its own numbered spec, tracking issue and `feat/<spec>` PR, following the repo's workflow. Master stays shippable after each one. Spec 24 remains the umbrella.

1. **Sidecar foundation:**
   - the `shoes-admin` crate in this repo (`sidecar/`);
   - SQLite and migrations; accounts and login;
   - the hub serving the SPA; proxying the controller for Phase 1 views;
   - the supervised shoes child process;
   - both install modes (§8a): the Docker Compose bundle and `install.sh`.
2. **Apply pipeline and revisions:** render, check, swap, SIGHUP, confirm, roll back, batching; the YAML editor with schema autocomplete. This replaces spec 21.
3. **Schema registry and forms,** done protocol by protocol: server sides first, then client sides, then entry kinds (groups, rules, DNS, TUN, certificates, global settings), with Adopt.
4. **Users:**
   - the spike first;
   - then templates and placements;
   - limits and enforcement;
   - traffic history.
5. **Sharing:** the link builder with golden tests, all four formats, subscriptions, the landing page.
6. **Fleet:** enrollment, hub and agent sync, listener groups across hosts, usage pull.

Phase 1 specs 16–20 continue alongside, reading through the hub when one is present.

## 13. Decisions made, and left to the builder

**Decided with the user:**

- **Roles:** each host can be a server, a client/router, or both.
- **Protocols:** forms for every protocol, plus a YAML escape hatch.
- **Sidecar:** a Rust sidecar, with SQLite via `rusqlite`.
- **Sharing:** all four export formats.
- **Quotas:** global per user, enforced through hub-issued allowance leases (§6).
- **Install modes:** Docker Compose plus a bare `install.sh` for systemd (§8a).
- **Config ownership:** the panel owns `panel.shoes.yaml`, with Adopt for operator entries.
- **Accounts:** the database backs panel accounts and the server list, with sign-in from any browser.
- **Fleet:** the hub-and-agents model.
- **shoes:** stock shoes, with upstream contributions only when necessary. *Since 2026-12-07 the hub pins the owner's fork (`deploy/shoes-pins.env`): upstream master plus AmneziaWG, Phobos and U1.*

**My calls (open to challenge):**

- Direct mode is kept as a separate deployment and never mixed with hub mode.
- The agent always dials the hub, so agents work behind NAT.
- A fresh `main.yaml` holds only the controller entry; everything else lives in `panel.shoes.yaml`.
- Each milestone gets its own spec, issue and PR.
- `network_mode: host` in Docker; capabilities instead of root.
- The hub serves the SPA.
- The agent always launches shoes as its child process, and shoes runs with `--no-reload`.
- Agents are stateful and enforce limits locally.
- Pull-based usage with a cursor.
- One admin role in v1.
- The sidecar lives in this repo under `sidecar/`.
- Default intervals: a 3 s batch window, 60 s enforcement, 1 s connection sampling.

**Left to the builder:**

- **Web stack:** the HTTP framework (axum is the natural fit) and the async runtime layout around the synchronous SQLite thread.
- **The shoes crate:** whether to depend on it (`pub mod config` exists, pinned by git rev) to parse operator files, or to parse them with our own serde types. Either way, `shoes check` stays authoritative.
- **Registry and schema:** the exact registry format and how the JSON Schema is generated.
- **Hub ↔ agent wire format,** within the constraints of §3.
- **Formatting rules:** the exact port-pool allocation and naming slugs.

# Spec 31 — Users

**Status:** all four stages built, released in 0.4.3 (issue [#155](https://github.com/AYastrebov/signalbox/issues/155)) · **Priority:** P1 · **Difficulty:** XL · **Depends on:** [27](27-protocol-forms.md), [29](29-share-links.md), [30](30-panel-api.md) (all merged), [32](32-amneziawg.md) stages 1 to 3 · **Part of:** milestone 4 (Users) of [24](24-deep-integration.md)

The design is 24 §6. The facts are from the spike, [research/users-on-stock-shoes.md](research/users-on-stock-shoes.md), run against shoes 0.3.8; where the two differ, the spike wins and this spec says so.

**Revised 2026-12-07** for the shoes the hub runs now (the owner's fork, since panel-0.3.8-1). It counts traffic exactly, so usage and quotas no longer read low and the sampler is gone. It has AmneziaWG, so a user can be a client of one shared listener.

**Revised 2026-12-08** with the owner's go-ahead for stage 1: a user's AmneziaWG keys are kept, not derived, so a client that exists already can become a user and keep its config; users stay out of History; and stage 1 is two PRs, AmneziaWG first, released together.

## Goal

An operator who shares a server with other people can give each of them their own access: add a person, hand them a link or a config, see how much they use, set an expiry and a quota, and cut them off, without editing a listener by hand.

**Why now:** the forms (27), share links (29) and the API (30) all work on listeners, and most listeners have one credential. Today a second person means a second listener made by hand, and nothing says who used what.

## Non-goals

- **More than one host.** Listener groups across hosts, usage pulled from agents and allowance leases are milestone 6. This spec's limits are per hub.
- **Subscription URLs and the landing page:** milestone 5. A user gets the links and configs that specs 29 and 32 build.
- **Users signing in to the panel.** A user here is a proxy client, not an account.
- **User lists** (AnyTLS and NaiveProxy `users:`) as a placement with usage. shoes can't tell their connections apart (spike §1).
- **The per-user SNI placement.** It works (spike §1) but needs a wildcard certificate and DNS; build it when someone asks.
- **Usage on upstream shoes.** A hub pointed at a shoes without the fork's counts has users and expiry, and no usage or quotas.

## Anti-goals

- **A user's name as their credential or their identity** (24 §2). Names can change; ids and secrets are random.
- **A user change that disturbs other users more than it must.** Changes are batched, the hub sets a long reload grace (spike §3), and AmneziaWG clients stay up (32, stage 3).
- **Credentials in logs, the audit log, MCP answers or a read token's view.** Spec 30's mask covers user secrets and everything derived from them.

## What the spike and the fork decided

| 24 §6 said | What we know now | This spec |
|---|---|---|
| Usage is sampled from `/connections` and reads low | The fork's `shoesScopeTotals` counts every connection, closed ones included, per listener and scope | The hub reads totals; no sampling |
| A user is a listener, a WebSocket path or an SNI | Also a peer of one AmneziaWG listener, on one port | The peer placement, first |
| Scopes tell users apart on a shared port, "including inherited rules" | Only when each target has its own `override_rules`; an inheriting target reports `root` | A shared placement writes the listener's rules on every target |
| A WebSocket target's scope names the user | The scope is the target's position, which shifts when a user is removed, while the totals under it carry on | A removed user's position is kept as a blocked target and never given to someone else while shoes runs |
| Credentials are `HMAC(user_secret, template_id)` formatted as a UUID | shoes refuses a UUID that isn't version 4 | The derivation sets the version and variant bits |
| Disable a user by removing their entry and applying | Their open TCP connections keep running, for up to `reload_grace_secs` | Disabling also ends their connections through the controller |
| Every reload restarts QUIC services | Also: every reload cancels all older TCP connections once the grace runs out, 300 s by default | The hub sets `reload_grace_secs` to 24 hours unless the operator set it. Hysteria2 and TUIC users still drop on each change, and the panel says so |

## Model

- **User:** a random id, a name (unique, changeable), a random 32-byte secret, a note, `enabled`, a disabled reason (`admin`, `expired`, `quota`), an optional expiry, an optional quota in bytes with a reset cycle (none, daily, weekly, monthly), and when the current cycle began.
- **Template:** a listener the operator made with the forms, marked as shared with users. A template names its placement:
  - **Peer:** a WireGuard or AmneziaWG listener. The hub adds one peer per enabled user, beside any clients made by hand (spec 32). One port for everyone. shoes refuses such a listener with no peer at all, so it isn't rendered while it has none.
  - **Dedicated:** any other listener. The hub renders one copy per enabled user, on a port from the template's range, with the user's credentials in place of the listener's. It is named `<listener>.<user id>.<tag>`, where the tag comes from the user's secret, so new credentials are a new name. The listener itself doesn't run while it is shared. Which listeners can be shared this way: those Share makes links for and whose every way in (each TLS, Reality or WebSocket target) has a credential in the table below. Not one that lets anyone in, nor one with a named exit of its own inside its rules, which every copy would repeat.
  - **Per-user path** (stage 4): a listener whose only way in is one WebSocket with one target, inside TLS or Reality or not. The hub renders it with a target per enabled user, each with the user's credentials, a secret path below the template's, and its own `override_rules`. One port, and it works behind a CDN. It runs as `<listener>.<mark>.<tag>`, not under its own name, so what it accepted before it was shared isn't taken for a user's. The template's own path and credentials let nobody in while it is shared.
- **The mark** is in the managed row: `users`, a random template id. So a revision says which listeners are shared, a listener added later can't take over a deleted one's id and its users, and what a user has on a template is kept under that id. A dedicated template's port range is in the row too (`user_ports`); a template that has none, and isn't WireGuard, is shared by paths. Which of the ports is whose is not: that is a slot, kept per user and template, so moving the range or restoring a revision keeps everyone's place in it. For a path template the slot is the position of the user's target.
- **Access:** which templates a user has: every one, later ones too, or a list.
- **AmneziaWG keys** are made once per user and template and kept, with the peer as shoes reads it. An existing client becomes a user with the peer and the private key it has, if the hub has it.
- **Other credentials:** `HMAC-SHA256(user secret, template id ‖ field)`, shaped for the field: a version 4 UUID, a password, or a Shadowsocks 2022 key of the cipher's length. Which fields of which protocol are credentials is one table in the hub (`user_listeners.rs`), tested against every preset. They are never stored. A template's own secrets that aren't per user (a Reality private key, a certificate, the WireGuard server key) are used as written.
- **Tunnel addresses** (peer placement) are given out once per user and template and stored, so a user's config stays valid.
- **Rotation:** a new secret for a user changes every credential they have, in one apply.

## Hub

- **Storage:** migration 7 (32 takes 6) adds `users`, `user_access` (user, template, keys, peer) and `revoked_keys`; migration 8 adds each user's secret and access, and `user_slots`. Migration 9 adds `usage_minutes` and `usage_hours` (user, template, bucket, upload, download), and migration 10 each user's quota, how often it starts again, what is used of it and since when. Migration 11 adds `retired_slots`, the slots that were someone's.
- **Rendering:** the pipeline renders user listeners after the managed rows, each under its template's `# managed: <id>`, and user peers and path targets inside their template's row. They go through the same `shoes check`, swap, reload and rollback as any change. A dedicated template's own row is not rendered while it is a template.
- **Revisions** keep recording the custom text and the managed rows. Users are not in a revision: restoring one doesn't bring back a deleted user or undo a quota. The History panel says so. A user change makes no revision; it rewrites the live one's rendered text. Three rules keep History from reaching people:
  - A key that is or was a user's only gets in through the user. Restoring a revision from when it was a client drops that peer, and is refused if the key is in the YAML editor's text, which the hub doesn't rewrite. `revoked_keys` remembers the keys of deleted users, and the old keys of rotated ones, for as long as a kept revision mentions them.
  - Restoring doesn't start or stop sharing a listener that is there now: its mark stays as it is. A deleted listener comes back with its mark.
  - A hand edit of `panel.shoes.yaml` can't be imported while a listener is shared: the file holds the users' access, which would become the operator's text. It can be overwritten.
- **Batching:** user changes mark the config dirty and apply once after a quiet 3 s (24 §4), so adding ten users is one reload.
- **Reload grace:** when the first template is made, the hub offers to set `global_settings.reload_grace_secs` to 86400 and says why; it never overrides a value the operator wrote.
- **Cutting off** (disable, delete, expiry, quota): render without the user, apply, then `DELETE /inbounds/<name>/connections` for every copy whose name's end no running copy has (`cutoff.rs`). That ends everything shoes accepted under that name, tunnels that carry many connections (AnyTLS, h2mux) included. The hub remembers a copy's former names for as long as shoes can keep a tunnel of theirs, since renaming the listener cuts nobody off. A path's connections end by its target's scope (stage 4), and a peer's connections with the peer. It isn't batched.
- **When a user change can't be applied** (a hand edit, shoes refuses the file), the change stands and the page says it isn't running yet. The next apply of any kind carries it, and the minute's check tries again, but not a file shoes has just refused.
- **Usage:** the hub reads the controller's totals every 10 s and credits the growth to the user behind each listener, scope or peer (32's F2). shoes' totals start again at zero when it restarts, which the hub takes as a new start. Minutes are kept 7 days and hours 1 year. Deleting a user deletes their usage.
- **Limits:** a check every 60 s disables a user whose expiry has passed or whose usage in the current cycle reached the quota, and re-enables at a cycle's start only users disabled for `quota` (24 §6). Quotas are also looked at every 10 s.
- **Routes** (session or admin token; read tokens see users with secrets masked): list, add, change, delete, rotate, a user's links and configs (`POST /entries/{id}/share` with `user`), several users at once (add days, add to the quota, start the quota again, delete), and usage per user and per template. Each but the links is in the OpenAPI document and has an MCP tool, with the same no-credentials rule as spec 30. Sharing a listener has no tool: it is a decision for the panel.
- **Feature flags:** `users`, `user-usage`, `user-limits`, `user-paths`, one per stage, in `/status`. Usage and quotas need a shoes that reports the totals: `counted` in `/usage` says whether it does.

## Panel

- **Users** page under Configure: a row per user with their state, expiry, usage in the current cycle against the quota, and the More menu (Share, Start the quota again, Disable or Enable, Rotate secret, Delete), in the entries pages' patterns. **Select** turns the list into one to pick from, for the bulk actions (add days, add quota, start quotas again, delete).
- **Add user** asks for a name and, optionally, an expiry and a quota; the result offers Share at once.
- **A template** is made on the Listeners page: a listener's More menu gets "Share with users…", which asks for the port range when the placement needs one and shows what will be rendered. A template's row shows how many users it serves. The same dialog offers to turn the listener's clients into users, and a shared listener's Clients dialog offers it for one client: that is how a server imported from docker-amneziawg becomes a list of people.
- **Usage** is a number and a small chart per user.
- English and Russian; phone-first, as every page.

## Stages

1. **Users,** in two PRs released together. No byte counts.
   - **1a, as AmneziaWG peers:** the model, rendering, batching, the reload grace, cutting off, expiry, turning clients into users, the Users page, per-user Share.
   - **1b, on dedicated listeners:** the credential table, port ranges, narrowed access.
2. **Usage.** Reading the totals, the buckets, the usage views.
3. **Quotas.** The quota, reset cycles, the limit check, bulk actions.
4. **The per-user path placement.**

Each stage is its own PR and can ship alone.

## Acceptance criteria

- [x] A user added in the panel gets working access through every template, each `shoes check` accepts, and a real client connects with what Share gives: an AmneziaWG config and a link.
- [x] Two users on one template never share a credential, and each credential comes back the same after a restart of the hub.
- [x] Adding ten users in a row causes one reload.
- [x] Disabling a user ends their open connections within 5 s and refuses new ones; other users' TCP and AmneziaWG connections are untouched.
- [x] An expired user is disabled within 60 s of the expiry, with the reason shown.
- [x] Usage is within 2% of the bytes moved and credited to the right user when two users download at once, for one long download and for a thousand short requests, in each placement (the spike's lab, run by hand for each stage; the tests have a smaller one).
- [x] Usage survives a restart of shoes and of the hub, losing at most 10 s.
- [x] A user over quota is disabled within 75 s, and enabled again at the next cycle; a user disabled by the operator stays disabled.
- [x] No user secret or derived credential appears in a log line, an audit row, a read token's answer or an MCP result.
- [x] Panel and sidecar checks pass, and the e2e runs the rendered users of every preset through `shoes check`.

## Implementation steps

### Stage 1a

1. **Storage** (`sidecar/src/users.rs`, migration 7): users, what each has on each template, revoked keys. `grant` gives every user keys and an address on every shared listener; `with_users` puts their peers in the rows.
2. **Pipeline:** every apply and check renders the rows through `with_users`. `sync_users` applies a user change with no revision, batched or at once.
3. **Service and routes** (`service/users.rs`, `http/users.rs`): `/users`, `/users/{id}`, `/users/{id}/rotate`, `/entries/{id}/users` (share, stop sharing, turn clients into users), `user` in `/entries/{id}/share`. Restore, Import and Edit as YAML follow the rules above. The minute's check runs from `serve`.
4. **MCP:** `list_users`, `add_user`, `update_user`, `rotate_user`, `delete_user`.
5. **Panel:** the Users page, "Share with users…", "Make a user" in the Clients dialog, the mock hub, English and Russian.

**Checked** (2026-12-08) with the pinned shoes and two AmneziaWG clients, one downloading throughout: that download never paused while the other person was added, disabled, enabled, expired, given new keys and deleted. Disabling ended the other's traffic 1.3 s later. The expiry took effect at the next minute's check. A client made a user kept its session and its config, restoring the revision before that left it a user, and no change of users made a revision.

### Stage 1b

1. **Copies** (`sidecar/src/user_listeners.rs`, migration 8): `placement` says how an entry is shared or why it can't be; the credential table; `copies` renders a row's; slots and their ports. An apply in which a copy would take another listener's port is refused, in the panel's words.
2. **Cutting off** (`sidecar/src/cutoff.rs`): the pipeline publishes the names of the copies that run; whoever leaves that set has their connections ended.
3. **Service and routes:** `ports` in `POST /entries/{id}/users`; `access` in `/users`; a user's link from `POST /entries/{id}/share` with `user`. A shared listener can't be edited into one that isn't shared the same way, and has no link of its own. `/users` says how many people a listener has no port or address for.
4. **MCP:** `access` in `add_user` and `update_user`.
5. **Panel:** "Share with users…" on every listener that can be, asking for the ports and saying that the links given out before stop working; changing the ports; access in the user dialog; links on the Users page. Connections, Rules and the dashboard show the copies as the one listener they are copies of.

**Checked** (2026-12-08) with real shoes and two people on shared SOCKS, AnyTLS over TLS, Hysteria2 and Shadowsocks 2022 listeners, all downloading: everyone connected with the link Share gave. Disabling one ended their downloads and refused new connections on all four, with the same links working again when they were enabled, while the other's TCP downloads went on. Narrowing, new credentials, moving the ports, stopping and deleting did what they say. The other's Hysteria2 download dropped, as expected.

**Ending tunnels** (shoes panel-0.3.8-3, the fork's branch `feat/close-inbound-connections`): at first the hub closed the open connections by their IDs, over and over. That left a tunnel up, so someone cut off who kept an AnyTLS or h2mux one could make short requests on it until `reload_grace_secs` ran out: in the check above, such a request went through. shoes now ends all that a listener accepted, by the listener's name, and the hub asks for that once the copy is gone, then again after 1, 3, 7 seconds and so on, in case shoes was slow to reload. Checked the same way on 2026-12-08: the request on the old AnyTLS tunnel is refused, and the rest is as it was.

### Stage 2

1. **Counting** (`sidecar/src/usage.rs`, migration 9): `Meter` reads the totals every 10 s, and once more as the hub stops. A copy's name holds the user's id; a WireGuard peer is told by its key and its listener's name. What a listener or a key was called before still counts for its user, since shoes goes on counting under the old name. A peer's bytes are also in its listener's scope, so scopes count for copies alone. A shoes with another process id counts from zero; a total that shrank otherwise counts for nothing. Traffic from before a client became a user isn't theirs.
2. **Service and route** (`service/usage.rs`): `GET /usage` takes a start, a step and a number of points, for every user or one, and answers each user's total, points and listeners. Listeners that aren't shared any more are one entry.
3. **MCP:** `get_usage`, the totals of the last hours.
4. **Panel:** 30 days on each user's row, as numbers and a small chart; a dialog with a day, a week, a month or a year, a chart to step through, and the listeners. Days are the browser's.

**Checked** (2026-12-08) with real shoes and two people at once on shared SOCKS, AnyTLS over TLS, Hysteria2, Shadowsocks 2022 and AmneziaWG listeners: one made a 50 MB download through each, the other a thousand 20 KB ones. Every count was the bytes moved, HTTP headers included, to the byte. Stopping the hub right after a download lost nothing, and neither did killing shoes 11 s after one. The e2e test does the same with two copies of a SOCKS listener.

### Stage 3

1. **Counting** (`sidecar/src/users.rs`, migration 10): what is used of a quota is a number of its own, added to in the transaction that records the traffic, so it doesn't depend on how long usage is kept. A day, week or month that is over zeroes it there too. `users::limit` is the check: expiry first, so someone who is both stays off as expired, then who is back, then who is over.
2. **Service and routes:** `quota` in `/users`, with what is used and when it starts again; `POST /users/bulk`. Changing a quota keeps what is used of it, and lets in or cuts off at once. `enabled: true` in a change means that the operator doesn't keep them out, so someone over quota stays off with it; `enabled: false` makes it the operator's doing, and no cycle brings them back.
3. **MCP:** `quota_bytes` and `quota_reset` in `add_user` and `update_user`; `change_users`.
4. **Panel:** the quota in the user dialog, in GiB or in GB as Settings has sizes; a bar on the row; "Over quota"; selecting users.

**Checked** (2026-12-08) with real shoes and two people on shared SOCKS, AnyTLS over TLS, Hysteria2, Shadowsocks 2022 and AmneziaWG listeners, one of them with 60 MB a day. Downloading 20 MB a second through all five, they were off within 20 s, having got about 400 MB: every download ended and new connections were refused, while the other's TCP and AmneziaWG downloads went on. Enabling them did nothing. Starting the quota again let them back in with the same links, and so did a new day, at the next check; disabled by the operator, a new day changed nothing.

### Stage 4

1. **Rendering** (`sidecar/src/user_listeners.rs`): `way` says how a shared row lets its users in, and `takes_paths` whether it can by paths. Each target has the rules that applied to the template's (its own, else those of the TLS target around it, else the listener's), because shoes counts a target by itself only with rules of its own. The end of the path is derived from the user's secret, like a credential, and is kept out of every answer but Share's.
2. **Positions** (migration 11): shoes knows a target by its position, so a user keeps theirs, and one that was someone's is nobody else's until shoes starts again, when the hub does. An empty position below the last holds a target that no request can match and that blocks everything. New credentials mean a new position, so ending what came by the old one can't reach the new one.
3. **Cutting off** (`cutoff.rs`): the pipeline publishes the users' doors, a listener or a target each. For a target the hub calls `DELETE /inbounds/<name>/scopes/<scope>/connections`, which is new in shoes panel-0.3.8-4.
4. **Usage:** the listener's name and the position in the scope say whose bytes they are.
5. **Service and routes:** `POST /entries/{id}/users` without `ports` shares a listener that can be by paths, and `paths` in `/users` says that one is. To change between paths and ports, stop sharing and share again. A listener shared by paths can't be edited into one that can't be, and has no link of its own.
6. **Panel:** "Share with users…" asks whether users get one port and a path each, or a port each, for a listener that can do both. Connections and Rules show the listener as if it ran itself.
7. **Whose each connection is** (2026-12-15): Connections names the user, filters by them (`?user=<id>`) and is linked from each person on the Users page. The panel tells them apart by what the hub's `/users` says: the id in a copy's name; the position in a path's scope, which `/users` now gives as `position` (it isn't a secret, the path is); and, for a WireGuard user, the tunnel address the connection comes from. What can't be told has no name: a WireGuard client who isn't a user, a path or WireGuard connection from before its listener was renamed, or one from an address that users of two WireGuard listeners without names both have. Direct mode has no users to ask for. Checked the same day with real shoes: two people each downloading through a SOCKS listener with a port each, a VLESS WebSocket with a path each and a WireGuard listener; every connection had the right name.

**The change to shoes** (panel-0.3.8-4, the fork's branch `feat/close-scope-connections`): closing a path's connections by their IDs had the same hole as with copies. In the lab, 20 of 20 short requests got through a cut-off user's h2mux tunnel while the hub closed their connections every 100 ms. `DELETE /inbounds/NAME/connections` would have ended everyone's. The new route ends all that one scope accepted. It is a route of its own and not a parameter of the old one, because a shoes that didn't know the parameter would have ignored it and ended everyone's.

**Checked** (2026-12-11) with real shoes and sing-box, on a plain VLESS WebSocket and a Trojan one over TLS, each with and without an h2mux tunnel. Sharing kept the ports and ended the listener's own links, while a download already on one went on. Another person's path, or a path without its password, let nobody in. Someone cut off had no connection left in shoes, and none of five requests on each of their open tunnels went through, while the other person's downloads on the same port never stopped. New credentials ended the old link and took a new position, and a person added after a deletion took none that was used, until the hub started again. Two people's 1,000 short requests at once, and downloads of 10 and 20 MB, were counted to whoever made them. A quota ended a fast download. Renaming the listener cut nobody off, and no longer sharing it brought its own link back. Not checked: a real CDN, and a WebSocket inside Reality.

## Decisions

**The owner's (2026-12-11):** the fork gets the route that ends one scope's connections, rather than the hub ending everyone's or leaving a cut-off user's tunnel up.

**The owner's (2026-12-08):** users stay out of History: undoing a deletion means adding the person again, with a new config. An AmneziaWG client can become a user and keep its config. Stage 1 starts with AmneziaWG.

**The owner's (2026-12-07):** AmneziaWG peers and dedicated listeners come first, together, and the shared path after. The first draft's other three questions, about counts that read low, no longer apply.

**Mine, open to challenge:**

- A template is an existing listener shared with users, so the forms, presets and Share work on it unchanged, instead of a new template editor.
- A user has every template unless narrowed, and groups of templates wait for milestone 6.
- Turning a listener's sharing off and on again gives its users new keys and passwords.
- A dedicated listener stops running while it is shared, so the links already given out for it stop working, and the panel says so first. Running it beside its copies would leave a way in that belongs to no one.
- A listener that can take paths is shared that way unless the operator asks for ports: one port is less to open, and the link keeps the port and the address people know.
- Up to 10,000 positions for paths on one listener, counting those that were someone's since the hub started: shoes counts 16,384 scopes, and each position is written to its config.
- Upload and download count together toward a quota. It starts again at midnight UTC, weekly on Mondays and monthly on the 1st: the hub doesn't know the operator's time zone, and a server's is often not theirs.
- A quota is checked against what shoes has counted, every 10 s or so, so someone fast goes over it by what they move in about 20 s.
- Adding to a quota that starts again raises it for good, not for the cycle.
- The hub proposes the 24-hour reload grace once and never forces it.

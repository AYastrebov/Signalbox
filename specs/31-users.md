# Spec 31 — Users

**Status:** draft for review; nothing built · **Priority:** P1 · **Difficulty:** XL · **Depends on:** [27](27-protocol-forms.md), [29](29-share-links.md), [30](30-panel-api.md) (all merged) · **Part of:** milestone 4 (Users) of [24](24-deep-integration.md)

The design is 24 §6. The facts are from the spike, [research/users-on-stock-shoes.md](research/users-on-stock-shoes.md), run against shoes 0.3.8; where the two differ, the spike wins and this spec says so.

> **To revise before stage 1 (2026-12-07).** The shoes the hub pins (panel-0.3.8-1) reports `shoesScopeTotals`: exact bytes per listener and scope, closed connections included. Stage 2 can read it, so usage and quotas needn't read low, stage 5 folds into stage 2, and owner decisions 1, 2 and 4 below no longer need an answer. Decision 3 still does. What follows was written for stock shoes.

## Goal

An operator who shares a server with other people can give each of them their own access: add a person, hand them a link, see how much they use, set an expiry and a quota, and cut them off, without editing a listener by hand.

**Why now:** the forms (27), share links (29) and the API (30) all work on listeners, and a listener has one credential. Today a second person means a second listener made by hand, and nothing says who used what.

## Non-goals

- **More than one host.** Listener groups across hosts, usage pulled from agents and allowance leases are milestone 6. This spec's limits are per hub.
- **Subscription URLs and the landing page:** milestone 5. A user gets the links spec 29 builds.
- **Users signing in to the panel.** A user here is a proxy client, not an account.
- **User lists** (AnyTLS and NaiveProxy `users:`) as a placement with usage. shoes can't tell their connections apart (spike §1).
- **The per-user SNI placement.** It works (spike §1) but needs a wildcard certificate and DNS; build it when someone asks.

## Anti-goals

- **A quota presented as exact.** Short connections are under-counted on stock shoes (spike §2). Every usage number says how it was measured.
- **A user's name as their credential or their identity** (24 §2). Names can change; ids and secrets are random.
- **A user change that disturbs other users more than it must.** Changes are batched, and the hub sets a long reload grace (spike §3).
- **Credentials in logs, the audit log, MCP answers or a read token's view.** Spec 30's mask covers user secrets and everything derived from them.

## What the spike decided

| 24 §6 said | The spike found | This spec |
|---|---|---|
| Scopes tell users apart on a shared port, "including inherited rules" | Only when each target has its own `override_rules`; an inheriting target reports `root` | A shared placement writes the listener's rules on every target |
| A WebSocket target's scope names the user | The scope is the target's position, which shifts when a user is removed | The hub records each generation's positions and reads a connection's `shoesGeneration` |
| Credentials are `HMAC(user_secret, template_id)` formatted as a UUID | shoes refuses a UUID that isn't version 4 | The derivation sets the version and variant bits |
| Under-counting is to be measured | Long connections are right; connections shorter than the interval are mostly missed; the host's total is exact | Usage is shown with the share the hub couldn't attribute; quotas are "about"; upstream U1 is proposed |
| Disable a user by removing their entry and applying | Their open connections keep running, for up to `reload_grace_secs` | Disabling also closes their connections through the controller |
| Every reload restarts QUIC services | Also: every reload cancels all older TCP connections once the grace runs out, 300 s by default | The hub sets `reload_grace_secs` to 24 hours unless the operator set it |

## Model

- **User:** a random id, a name (unique, changeable), a random 32-byte secret, a note, `enabled`, a disabled reason (`admin`, `expired`, `quota`), an optional expiry, an optional quota in bytes with a reset cycle (none, daily, weekly, monthly), and when the current cycle began.
- **Template:** a listener the operator made with the forms, marked "one per user". A template names its placement:
  - **Dedicated:** the hub renders one copy of the listener per enabled user, named `<listener>.<user id>`, on a port from the template's range, with the user's credentials in place of the listener's.
  - **Per-user path** (stage 4): a `ws` listener whose targets the hub writes, one per enabled user, each with its own `matching_path` and `override_rules`.
- **Access:** which templates a user has. Every template, unless the operator narrows it.
- **Credentials:** `HMAC-SHA256(user secret, template id ‖ field)`, shaped for the field: a version 4 UUID, a password, or a Shadowsocks 2022 key of the cipher's length. Which fields of which protocol are credentials is one table in the hub, shared with the share builder and tested against every stage 1 preset. A template's own secrets that aren't per user (a Reality private key, a certificate) are used as written.
- **Rotation:** a new secret for a user changes every credential they have, in one apply.

## Hub

- **Storage:** migration 6 adds `users`, `user_templates` (a managed entry's id, its placement, its port range), `user_access`, and `usage_minutes` and `usage_hours` (user, template, bucket, upload, download).
- **Rendering:** the pipeline renders user listeners after the managed rows, each under `# user: <template>/<user id>`. They go through the same `shoes check`, swap, reload and rollback as any change. A template's own row is not rendered while it is a template.
- **Revisions** keep recording the custom text and the managed rows. Users are not in a revision: restoring one doesn't bring back a deleted user or undo a quota. The History panel says so.
- **Batching:** user changes mark the config dirty and apply once after a quiet 3 s (24 §4), so adding ten users is one reload.
- **Reload grace:** when the first template is made, the hub offers to set `global_settings.reload_grace_secs` to 86400 and says why; it never overrides a value the operator wrote.
- **Cutting off** (disable, delete, expiry, quota): render without the user, apply, then `DELETE /connections/<id>` for every open connection whose `inboundName` and scope are theirs.
- **Usage:** one background reader of the controller's `/connections` stream at 250 ms, the fastest shoes allows. For each connection it adds the growth in bytes to the user that the listener name (or scope and generation) maps to. Each minute it writes the buckets, and with them how much of the host's exact total it could not attribute. Minutes are kept 7 days and hours 1 year.
- **Limits:** a check every 60 s disables a user whose expiry has passed or whose usage in the current cycle reached the quota, and re-enables at a cycle's start only users disabled for `quota` (24 §6).
- **Routes** (session or admin token; read tokens see users with secrets masked): list, add, change, delete, rotate, a user's links (spec 29's builder over their rendered listeners), and usage per user and per template. Each is in the OpenAPI document and has an MCP tool, with the same no-credentials rule as spec 30.
- **Feature flags:** `users`, `user-usage`, `user-limits`, one per stage, in `/status`.

## Panel

- **Users** page under Configure: a row per user with their state, expiry, usage in the current cycle against the quota, and the More menu (Share, Disable or Enable, Rotate secret, Delete), in the entries pages' patterns. Bulk actions (add days, add quota, delete expired) come after the single ones work.
- **Add user** asks for a name and, optionally, an expiry and a quota; the result offers Share at once.
- **A template** is made on the Listeners page: a listener's More menu gets "One per user…", which asks for the port range and shows what will be rendered. A template's row shows how many users it serves.
- **Usage** is a number and a small chart per user. Beside every usage number: "Short connections are counted low" with the share of this host's traffic not attributed in that period. A quota reads "about 50 GB".
- English and Russian; phone-first, as every page.

## Stages

1. **Users on dedicated listeners.** The model, the credential table, rendering, batching, the reload grace, cutting off, expiry, the Users page, per-user Share. No byte counts.
2. **Usage.** The stream reader, the buckets, the unattributed share, the usage views.
3. **Quotas.** The quota, reset cycles, the limit check, bulk actions.
4. **The per-user path placement.**
5. **Exact counts,** if the owner agrees to the upstream work: the case for per-scope totals (spike §5), a PR to cfal/shoes, and the hub reading them when the running shoes has them.

Each stage is its own PR and can ship alone.

## Acceptance criteria

- [ ] A user added in the panel gets a working listener per template, each `shoes check` accepts, and their link from Share connects with a real client.
- [ ] Two users on one template never share a credential, and each credential comes back the same after a restart of the hub.
- [ ] Adding ten users in a row causes one reload.
- [ ] Disabling a user ends their open connections within 5 s and refuses new ones; other users' connections are untouched.
- [ ] An expired user is disabled within 60 s of the expiry, with the reason shown.
- [ ] Usage for a single long download is within 2% of the bytes moved, and is attributed to the right user when two users download at once (the spike's lab, as a test).
- [ ] Every usage view shows the unattributed share, and no text calls a quota exact.
- [ ] A user over quota is disabled within 60 s of the sampler seeing it, and enabled again at the next cycle; a user disabled by the operator stays disabled.
- [ ] No user secret or derived credential appears in a log line, an audit row, a read token's answer or an MCP result.
- [ ] Panel and sidecar checks pass, and the e2e runs the rendered user listeners of every stage 1 preset through `shoes check`.

## Implementation steps

To be written per stage when the draft is agreed, as spec 30 did.

## Decisions to make

**For the owner:**

1. **Is a quota that reads low acceptable until shoes counts closed connections?** The alternative is to hold stage 3 until stage 5 lands upstream.
2. **May a PR for per-scope totals be opened on cfal/shoes?** 24 §10 asks for a written case first; spike §5 is that case.
3. **Dedicated listeners first** (one port per user, every protocol), with the shared path placement after. The other order suits a server behind a CDN.
4. **Usage at 250 ms.** It halves the under-count of short connections against 1 s and costs four snapshots a second; the alternative is 1 s.

**Mine, open to challenge:**

- A template is an existing listener marked "one per user", so the forms, presets and Share work on it unchanged, instead of a new template editor.
- Users are outside revisions.
- A user has every template unless narrowed, and groups of templates wait for milestone 6.
- The hub proposes the 24-hour reload grace once and never forces it.

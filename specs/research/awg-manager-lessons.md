# Research: what shoes-panel should take from awg-manager

**Status:** research, not a spec · **Date:** 2026-11-08 · **Source:** `~/VibeProjects/awg-manager` at `d1362bc2` (2.19.25), read-only

awg-manager is a Go + SvelteKit manager for AmneziaWG and sing-box on Keenetic routers, with a web UI, a REST API and an MCP server. This note lists what shoes-panel (the Vue panel and the `shoes-admin` hub) should adopt from it, and what it shouldn't. The API and MCP basics (hashed named keys with a read-only scope, swag OpenAPI with Swagger UI, generated TS types with a drift check, a Prism mock, MCP tools on the service layer with readOnly/safeWrite/destructiveWrite annotations, leak tests, sanitised provider text) are already summarised in ROADMAP M7 and aren't repeated here. Idea 8 only adds what M7 doesn't have yet.

Paths that start `awg:` are relative to `~/VibeProjects/awg-manager`. Every other path is in this repo.

**Context that shapes the verdicts.** awg-manager runs as root on a router: it owns kernel modules, iptables and NDMS, and it updates itself through opkg. shoes-admin runs stock shoes as an unprivileged child (the `shoes` user, or a container) and talks to it only through the CLI, SIGHUP, its stdout and the Clash-compatible controller. The controller has no reload status, no certificate state, no history of closed connections, and `/logs` is live only ([27](../27-protocol-forms.md) §Certificates, [20](../20-logs.md)). The hub makes one outbound request (`acme_terms.rs`), and the CSP is `connect-src 'self'`, so the browser can't fetch anything from GitHub either.

## Ranked shortlist

| # | Idea | Group | Fit | Size | Lands in |
|---|---|---|---|---|---|
| 1 | Show the hub's view of shoes: supervisor state, restarts, `last_error` and its output ring | Ops | high | S | Phase 4 health item, pulled forward |
| 2 | Snapshot `admin.db` before migrating, and refuse a database from a newer build | Ops / storage | high | S | fix PR now; then the Ops item |
| 3 | Backup and restore: CLI, UI export and import, restore staging | Ops | high | M | new Ops item ([24](../24-deep-integration.md) §9 promises it) |
| 4 | Diagnostics: streamed checks, an anonymised report, "open an issue" | Ops | high | M–L | new Ops item |
| 5 | Hub journal: the audit log made readable, plus hub events, with transition dedupe | Ops / UX | high | M | new Ops item; M7 needs it for token audit |
| 6 | An open tab notices a hub upgrade or restart (instance id) and offers a reload | UX | high | S | fix PR now |
| 7 | Resource invalidation over one hub event stream | UX | medium–high | M | M7 (MCP writes make tabs stale) |
| 8 | MCP and API details M7 doesn't list yet | API/MCP | high (within M7) | S each | M7 |
| 9 | A cross-format equivalence test for share links, with a ratchet file of known divergences | Engineering | high (within M5) | S | M5 |
| 10 | A pending-changes tray: queue several form saves, review one diff, reload once | UX | medium | M–L | Phase 4, decided in M7's spec |
| 11 | An update notice with the changelog between versions, checked by the hub on opt-in | Release | medium | S–M | Phase 4 |
| 12 | Explain route: which listener rule and exit a host would take, and what couldn't be evaluated | UX / MCP | medium | M–L | Phase 4, plus an M7 tool |
| 13 | Source-scan guard tests that turn a fixed bug class into a test | Engineering | medium | S | conventions in `frontend/AGENTS.md` |
| 14 | Import an exit from a share link or a subscription, reusing M5's codec | UX | low–medium | M | Phase 4, after M5 |

---

## Operations and reliability

### 1. Show the hub's view of shoes (state, restarts, last error, output) · high · S

**awg-manager.** Every daemon has a status card, and a five-second health poller (`awg:frontend/src/lib/stores/health.ts`) drives a full-screen "backend offline" overlay that doesn't depend on the SSE connection. The diagnostics report carries a `BootHealth` section, "enabled tunnels that didn't start after boot" (`awg:internal/diagnostics/diagnostics.go`, `collectBootHealth`).

**The problem.** When the managed process is down, the UI has to say why, and the reason lives only in the manager.

**shoes-panel today. A gap, and an odd one, because the data is already there.** `supervisor.rs` keeps `ShoesStatus { state, pid, restarts, version, last_error }`, which `/api/v1/status` returns. It also keeps a 200-line ring of shoes' stdout (`RING_CAPACITY`, `recent_lines()`), and no route serves it. The panel reads `/status` once at sign-in (`stores/session.ts`) for its feature flags and dirs, and never shows `shoes.state` or `last_error`. A crash-looping shoes therefore looks like a dead controller: the views reconnect forever, and the one place that holds the reason (shoes' last lines before it exited) is out of reach. That's the very case where the controller's `/logs` can't help, since it dies with shoes.

**Fit: high.** It's the hub's job, the data exists, and it answers PRODUCT.md's "is it working?" honestly.

**Proposal.**
- `GET /api/v1/shoes/output?since=<seq>`: the ring with sequence numbers, so pages don't overlap. It's scrubbed like supervisor log lines.
- `/status` is polled while the app is visible, every 10 s and on focus, the way awg-manager's polling store pauses for hidden tabs (`awg:frontend/src/lib/stores/polling.ts`).
- A banner in the app shell for `crashed`/`restarting`/`stopped`, with the restart count, `last_error` and a link to "shoes output". The Logs page gains a "shoes output (hub)" source next to the live controller stream.
- This is the hub half of Phase 4's "Health badge"; browser notifications can stay in Phase 4.

### 2. Snapshot the database before migrating; refuse a newer one · high · S

**awg-manager.** `settings.json` carries `SchemaVersion` (41 migrations, each with its own test: `awg:internal/storage/settings_migrate3x_test.go`). Writes are atomic with fsync (`awg:internal/storage/atomic.go`). A corrupt file is quarantined to `.corrupt[.N]` and the store falls back to `.bak`, with a notice queued for the journal (`notices.go`). Pre-update snapshots go into the data dir (`awg:internal/backup/snapshot.go`: keep 3, a 7-day TTL, skipped when space is short). And the MCP README's "Persisted formats" section records a downgrade bug: an older build rewrote `mcp_keys.json` without the new field and turned a read-only key into a full one.

**The problem.** An upgrade that migrates state can't be undone, and a downgrade silently mishandles a newer file.

**shoes-panel today. Partly covered.** SQLite with numbered migrations under `PRAGMA user_version` (`sidecar/src/db.rs`) is already better than awg-manager's JSON. There are two gaps:
1. `migrate()` filters `v > current` and carries on when `current` is higher than the binary knows. A downgraded shoes-admin (`install.sh --upgrade` with an older tarball, or an older image tag) then runs against a schema it doesn't understand.
2. Nothing copies `admin.db` before a migration. Revisions, managed rows and accounts all live there.

**Fit: high.** It's cheap, and M4–M7 will add migrations quickly: tokens with scopes, users, usage.

**Proposal.**
- On open, with `user_version` below the latest, write `admin.db.pre-v<N>` with SQLite's online backup API (rusqlite `backup`) before migrating. Keep the last 3.
- With `user_version` above the latest, refuse to start, and name both versions and the backup file.
- This works the same in both install modes, because the hub migrates at start rather than in `install.sh`.
- A test per migration already exists. Add one for "a newer DB refuses" and one for "a snapshot is written once".

### 3. Backup and restore · high · M

**awg-manager** (`awg:internal/backup/`, `awg:internal/api/backup.go`, `awg:frontend/src/lib/components/settings/BackupRestoreCard.svelte`):
- **Export.** A tar.gz of the data dir with a manifest (`type`, `version`, `appVersion`, `exportedAt`), streamed. The data dir is checked *before* the headers go out, so an error is still a proper error response.
- **What's excluded.** Hardware-bound files (`hardwareBound`: kernel modules, the sing-box binary) and runtime caches.
- **Restore.** Extract to a staging dir, validate, then move into place under a lock that export shares. A restore that broke off midway blocks startup until it's repeated (2.19.24). A `post-restore` marker makes the next start a cold boot rather than a reattach (`marker.go`). Updates are refused during a restore (`ErrRestoreInProgress`).
- **The UI.** It says in plain words that the archive holds secrets in clear text. Restoring asks for confirmation with the file name, then waits for the restart by instance id (`awg:frontend/src/lib/restartRecovery.ts`).

**The problem.** Moving to a new VPS, or recovering from a bad host, without hand-copying `/etc/shoes` and `/var/lib/shoes-admin`.

**shoes-panel today. A gap that's already promised.** [24](../24-deep-integration.md) §9 promises "a `shoes-admin backup` command and an in-UI export and import. The export is encrypted, because it contains secrets." ROADMAP doesn't track it anywhere.

**Fit: high.** A VPS move is the typical operator job, and the hub owns every file involved: `admin.db`, `shoes-admin.toml`, `main.yaml`, `panel.shoes.yaml`, PEM and rule-set files under the config dir, and the hub's TLS cert.

**Proposal.**
- `shoes-admin backup <file>` and `restore <file>` (CLI first, since restore is easiest offline), then Settings → Backup.
- Use the SQLite backup API rather than copying a live file.
- Encrypt with a passphrase (age, or the vault's scheme), as spec 24 says. awg-manager ships plain text with a warning, and we can do better.
- Leave shoes' ACME state dir out by default. It's shoes' private format, and a new host re-issues.
- On restore, keep the target's TLS cert and `listen` unless the operator asks otherwise, and keep the panel path. The point is that the URL keeps working.
- Restore writes through the pipeline: stage it, `shoes check` the restored config, then swap and restart. It never puts unchecked files in place.

### 4. Diagnostics: checks, an anonymised report, an issue link · high · M–L

**awg-manager** (`awg:internal/diagnostics/`, `awg:frontend/src/routes/diagnostics/ChecksTab.svelte`):
- **The run.** A runner streams `phase` and `test` events over SSE. Each test is `pass | fail | warn | skip | error` with a `detail`. Only one run at a time, and a second caller joins the running one (`Runner.Start`, `begin`). There are global checks (WAN, NDMS, clock skew, direct connectivity) and per-tunnel checks (DNS resolve, endpoint reachable, handshake fresh, MTU, DNS leak, rp_filter). A disruptive check (`restart_cycle`) runs only when asked for (`RunOptions.IncludeRestart`).
- **The report.** JSON with the system, the journal's warnings with `total`/`included`/`truncated`, the merged config sanitised, and `privacy.rules`.
- **Anonymising** (`anonymize.go`, `privacy.go`). Deterministic aliases per report: the same host gets the same alias, so the report stays correlated. MACs, WG keys and public hostnames are matched by regex, with technical dotted names (`.service`, `.yaml`) allowlisted. Labels are masked.
- **"Create a GitHub incident."** It downloads the report, copies the issue text and opens GitHub, warning that the issue will be public and that there's no SLA (`messages/en.json`, `diag_checks_incident_*`).

**The problem.** "It doesn't work" reports with no data, and users pasting configs full of secrets.

**shoes-panel today. A gap.** Direct mode has "Test connection" diagnostics ([16](../16-clash-api-client.md)). The hub has nothing comparable.

**Fit: high.** The panel is published for any shoes operator, and the hub can check things the browser can't:
- the shoes binary and its version against the pin;
- whether `shoes check` passes on the live files;
- whether the controller is reachable from the hub;
- whether each listener's port is bound (`/proc/net` or a connect to localhost);
- disk space in the data and config dirs;
- **clock skew**, which matters for Reality and ACME;
- the expiry of **file and PEM certificates**, read from the files the hub already references. That's X.509, not shoes' private state. ACME stays "see Logs", as in spec 27.

The report reuses `forms/secrets.ts`'s rule (ported to the hub for M7 anyway) together with awg-manager's alias approach.

**Size.** M for the checks and the report. The GitHub link is S on top, and it needs no network from the hub: it's a plain link the browser opens.

### 5. Hub journal (activity) · high · M

**awg-manager** (`awg:internal/logging/`):
- **Entries.** Structured: `level, group, subgroup, action, target, message`. Groups are a closed set (`types.go`), held in ring buffers per bucket (`logbuf`).
- **The UI.** It filters by group, subgroup and level, and a "Profiling" filter shows slow requests.
- **Transitions** (`transitions.go`). A repeating check logs only `NowFailing` (warn) and `Recovered` (info). `StillFailing` goes to debug, so a dead target doesn't flood the buffer.
- **Scrubbing.** Secrets are scrubbed once, where the line is written (`AppLog`, `redact.go`, `RedactURLs`).
- **MCP lines.** Writes made through MCP log `(MCP)` in the same group as web writes.

**The problem.** "What changed, and who changed it?" and "what did the hub do at 3 am?"

**shoes-panel today. A gap.** `audit_log` is written for logins, password changes and every apply (`accounts.rs` `audit`, `apply_response.rs`), but no route reads it. Supervisor restarts, unprompted reloads (0.3.7 remote rule refresh) and drift detections go to stdout or journald only.

**Fit: high.** M7 promises "audit entries that name the token", which is pointless unless someone can read them. Revisions cover config changes only.

**Proposal.**
- `GET /api/v1/journal?before=&limit=&kind=`, merging `audit_log` with a new `hub_events` table: supervisor transitions (started, crashed, restarted with backoff N), unprompted reloads, drift found and resolved, backup and restore, token created, used for the first time, and revoked.
- Use transition dedupe for anything repeating.
- A Settings → Activity list, phone-first, linking each apply to its revision in History.

## UX patterns

### 6. Notice a hub upgrade or restart in an open tab · high · S

**awg-manager.** `/api/health` and `/api/boot-status` return an `instanceId`, and the health poller reloads the page when it changes (`shouldReloadForInstanceSwitch` in `health.ts`). After a restore or an update, `waitForBackendRestart` (`restartRecovery.ts`) waits for `instance-changed | offline-online | stable-online | timeout`.

**The problem.** A tab opened before an upgrade keeps running old code against a new backend.

**shoes-panel today. A likely bug.** The router lazy-loads 15 views (`frontend/src/router/index.ts`). `ui.rs` serves `index.html` `no-store` and the assets as `immutable`, and the binary embeds only the new build's chunks. After `install.sh --upgrade` or an image update, an open tab that navigates to a view it hasn't loaded yet requests a hashed chunk that no longer exists, and gets a 404. Nothing handles `vite:preloadError`.

**Fit: high.** It's a correctness fix, so it doesn't need a spec.

**Proposal.**
- Add `instance_id` (random per process start) and `admin_version` to the cheap poll from idea 1.
- When either changes, show "shoes-admin was updated; reload" (or reload at once if no draft is open, since drafts already survive a reload).
- Also handle `vite:preloadError` with the same prompt.

### 7. Resource invalidation over one hub event stream · medium–high · M

**awg-manager.** A closed set of resource keys (`awg:internal/events/resources.go`) is published as `resource:invalidated` over one SSE stream. Polling stores register under a key (`awg:frontend/src/lib/stores/storeRegistry.ts`), and a store whose resource is published can stop polling altogether (`pollInterval: 0`). A Go test reads the TS union and fails when the backend publishes a key the frontend doesn't know (`TestResourceKeys_KnownToFrontend`). `Bus.ClientCount` separates "someone is watching" from in-process subscribers, so background probes can idle when nobody is.

**The problem.** A write from elsewhere (another tab, an API script, an MCP agent) leaves an open page stale.

**shoes-panel today. Partly covered.** `If-Match` revisions make a stale write safe (412), so the panel never overwrites unseen changes. It only finds out when it tries to write, though. That's acceptable with one admin in one tab. It isn't once M7 lets an agent edit while the operator watches the Listeners page.

**Fit: medium–high, and it lands with M7.**

**Proposal.**
- One authenticated SSE route, `/api/v1/events`, carrying `{ resource: "entries:listeners" | "config" | "status" | "journal" | … }`, published by the pipeline worker after each run.
- The panel refetches the matching `useHubEntries` page.
- Copy the cross-language key test: a Rust test that reads a TS union, like the fixtures the forms already share with the hub.
- Shoes' own data stays on the controller's streams. This covers hub resources only.

### 10. A pending-changes tray (staging) · medium · M–L

**awg-manager.** sing-box router edits land in a server-side draft, shared by the UI and MCP, that has a `draftedAt` and a cross-slot validation preview (`awg:internal/api/singbox_router_staging.go`). Nothing takes effect until "Apply", and MCP results say "staged" in text.

**The problem.** Several related edits should cost one disruptive reload, and the operator should review them together.

**shoes-panel today. Deliberately not done.** Spec 27 decided that "one click applies one change; the batch window from M2 isn't used for form saves", and the pipeline's batching ([26](../26-apply-pipeline.md), 3 s window) is kept for automated changes. That decision is right for single edits. Its cost: every reload restarts all QUIC, WireGuard and TUN services (spec 24 §10, U3), so five edits to Hysteria2 listeners mean five drops for their clients.

**Fit: medium.**

**Proposal.** Don't copy awg-manager's always-staged model, because our review-before-apply is better for the one-edit case. Instead:
- add an opt-in "Add to pending changes" next to Apply in the review dialog;
- give the tray one combined diff, one reload impact and one Apply, all through the existing pipeline with each row's `If-Match`;
- have M7's spec decide whether MCP writes apply at once or go to this tray. awg-manager's experience says that if they're staged, the text result must say so (M7 already notes this).

### 12. Explain route · medium · M–L

**awg-manager** (`awg:internal/mcp/tools_explain.go`, `localdeps/singbox_explain.go`). Given a domain or an IP, and optionally a client IP, it lists every list and rule that matches, with the exact entry that matched (`matchedEntry`), the ones that matched and then excluded it, and the ones it **couldn't evaluate**, with a reason (`explainUnevaluated`: geosite tags, unreadable lists). That way an empty answer never reads as "no rule covers this".

**The problem.** "Why does youtube.com go direct?" without generating test traffic.

**shoes-panel today. Partly covered.** The live answer exists: Connections shows each connection's listener → rule → group → exit ([18](../18-connections.md)), and Rules shows live hits. Nothing answers the question for a host that isn't connected right now.

**Fit: medium.** The hub has the rendered config, and shoes' masks are simple (CIDR, hostname patterns, rule-set files). But it means reimplementing shoes' matching order, which can drift from upstream. Remote rule sources (0.3.7) and files the hub can't read must come back as "not evaluated", never as no match.

**Proposal.** Phase 4, behind a golden test set checked against real shoes. Run each case through a throwaway shoes with a `direct`/`reject` split, and assert that the evaluator agrees, the same way the e2e already runs `shoes check` on fixtures. It's worth more as an M7 MCP tool than as a page.

### 14. Import an exit from a share link or subscription · low–medium · M

**awg-manager.** `awg:internal/singbox/vlink/` parses vless, trojan, hysteria2, shadowsocks, socks, naive, mieru, Clash YAML, Xray JSON and Amnezia `vpn://` into sing-box outbounds. Subscriptions refresh on a schedule.

**shoes-panel.** The Exits page has inline clients and chains ([27](../27-protocol-forms.md)), and building them by hand is the slow part when an operator chains through a provider. M5 builds the encoder, and a decoder can reuse M5's golden fixtures in the other direction.

**Fit: low–medium.** Most users run shoes as a server, and scheduled subscription refresh would need hub-side outbound fetching (a second outbound path). Paste-a-link only, after M5.

## Engineering practices

### 9. A cross-format equivalence test with a ratchet · high within M5 · S

**awg-manager** (`awg:internal/singbox/vlink/equivalence_test.go`, `testdata/equivalence_known.txt`). Each scenario is one server written in every format that can express it (link, Clash, Xray, sing-box JSON, Amnezia), and every path must produce the same canonical outbound, with only `tag` ignored. Known divergences go into a file that **can only shrink**: a new diff fails, and so does a listed diff that disappeared. A line must carry the differing values, so it can't hide a later change in the same field. They started with 24 and got to 0. `schema_test.go` checks the output against the pinned binary's schema (regenerated by `awg:scripts/regen-singbox-schema.sh`).

**shoes-panel.** M5 already plans "share links in all four formats with golden tests". Golden tests pin each format on its own. The equivalence test pins them *against each other*, which is where format bugs hide, such as a field dropped in only the Clash path. We already have the second half: the forms' fixtures pass the pinned `shoes check` (`tests/e2e_config.rs`).

**Proposal.** Write the M5 spec's testing section around one canonical listener per scenario, rendered to every format and parsed back by a reference decoder (or a real client config where one exists), with a ratchet file.

### 13. Source-scan guard tests for bug classes · medium · S

**awg-manager.** Vitest tests scan the source for a class of bug that has happened before:
- `errorTextGuard.test.ts`: an `.error-text` without `.visible` is invisible.
- `skeletonClassGuard.test.ts`: a scoped class named like a framework utility inherits its styles.
- `catalog.test.ts`: user text frozen into state at the wrong locale.
- `wiring_guards_test.go`: services left unwired.

Each one first proves its detector on inline samples, then runs over every file. The comment names the finding it came from (`F688`, `F443`).

**shoes-panel.** The i18n lint and tests are this pattern already ([08](../08-i18n.md)).

**Proposal.** Make it a stated convention in `frontend/AGENTS.md` and `sidecar/AGENTS.md`: when a review finds a bug class rather than a single bug, add a guard test that names the finding. Candidates we've already hit: an embed path written with `$CARGO_MANIFEST_DIR` (sidecar AGENTS), `println!` in the supervisor, and `unwrap()` in handlers (clippy can cover part of that with `clippy::unwrap_used` scoped to `http/`).

## API and MCP extras beyond M7's list

### 8. What M7 should add · high within M7 · S each

These come from `awg:internal/mcp/README.md` ("Adding an MCP tool"), `scope.go` and `server.go`. None is in ROADMAP M7 yet.

- **Read-only tools that return credentials are still refused on a read-only key.** awg-manager keeps a `credentialTools` list (`export_tunnel_config`, peer configs) beside `readOnlyTools`. For us that's any tool that returns PEM text, private keys, user passwords or (M5) share links. M7 already gates secrets per token. This makes it a named list with a test.
- **Annotation ↔ scope drift test.** `TestScope_ReadOnlySetMatchesTheAnnotations` fails when a tool is annotated read-only and missing from the scope list, or the reverse. `TestServer_ListsToolsWithAnnotations` pins the whole catalogue.
- **Read back after a write, and say when the state is unknown.** Return the record read back, not the input echoed. If the read-back fails, return `stateKnown: false` rather than a zero struct that reads as "disabled". For us: return the entry as `GET entries/{id}` sees it, plus the apply outcome (`unconfirmed` stays a distinct word).
- **Explicit values, never toggles.** `enabled: true|false`, not "flip", so a retry after a timeout can't undo itself. Our routes already take explicit bodies, and the MCP tool shapes should too.
- **Errors cross as a closed vocabulary.** A stored error is a flag plus a kind (`lastFetchFailed`, `lastErrorKind`), not free text: paths, URLs and parser input leak through error strings. shoes' `shoes check` messages are an exception worth stating. They're useful and contain the config line, so return them only to a token that may read secrets, and give other tokens a fixed sentence pointing at `get_revision`.
- **Unknown ids are errors, and a refusal says why.** "Not found" for an id the agent was just given sends it hunting for a typo. For example: "entry 12 is custom YAML; use the config tools" for a row that isn't form-managed.
- **Free text is a config-injection risk.** A name or description that ends up in `panel.shoes.yaml`, or in a link a client imports, takes a closed grammar, enforced in the route *and* the tool. Managed rows render through JSON → YAML, so we're mostly safe, but any MCP tool that edits **custom YAML** is arbitrary config and should be `destructiveWrite`, admin scope only.
- **MCP writes publish the same invalidation and journal entries** as the route they mirror (see ideas 5 and 7). Otherwise an open tab keeps showing pre-MCP state.
- **Server `Instructions` and tool descriptions say what a result does *not* mean** and which tool to call next. For us: "a reload outcome `unconfirmed` is not a failure; read `get_status`".
- **A dev MCP server on fake data** (`awg:cmd/mcp-dev`, `internal/mcp/mcptest`), cross-built in CI so it keeps building. Our equivalent would be `shoes-admin serve` against `fake-shoes.sh` and a temp data dir, documented in `sidecar/AGENTS.md`. That's probably enough without a separate binary.
- **Settings → MCP shows ready-made client snippets** (`claude mcp add --transport http … --header "Authorization: Bearer …"`) at the moment the key is shown once (`awg:frontend/src/lib/components/settings/McpCard.svelte`). It's a small thing, and it's what makes the feature usable.

## Release and distribution

### 11. An update notice with the changelog between versions · medium · S–M

**awg-manager** (`awg:internal/updater/`):
- **Checks.** Every 24 h, against the repo's package index, with the expected SHA-256 taken from it.
- **The changelog.** `CHANGELOG.md` is fetched and parsed with a Keep a Changelog parser (`changelog.go`), and the UI shows every section between the current and the latest version (`ChangelogModal.svelte`).
- **Installing.** Self-update through opkg, with a pre-update snapshot. Optional scheduled auto-install at HH:MM every N days, which won't fire while the clock reads before 2024, before NTP (`autoinstall.go`).
- **Channels.** Stable and develop. The develop changelog is generated from commit subjects (`awg:cmd/changelog-gen`).

**The problem.** Operators running old versions don't know a fix exists.

**shoes-panel today. A gap.** Upgrading is `install.sh --upgrade` or a new image tag, and nothing tells the operator one exists.

**Fit: medium.**
- Self-install is out: the hub runs as `shoes` or in a container and can't replace its own binary, and Docker users upgrade by tag.
- A notice fits, but the hub would have to make it (CSP is `connect-src 'self'`), as a second outbound request. So it's opt-in in Settings, off by default, and goes only to `api.github.com/repos/<owner>/shoes-panel/releases/latest` with the same caps as `acme_terms.rs`.
- The changelog needs no network at all: embed `CHANGELOG.md` at build. Show "what's new since you last saw this panel" after an upgrade (this pairs with idea 6), and show the sections up to the latest version only when the opt-in check found one.
- The notice gives the exact command for the install mode the hub detects (`install.sh --upgrade`, or `docker compose pull && up -d`).

---

## Seen, but not worth it for us

| awg-manager has | Where | Why not |
|---|---|---|
| Self-update and scheduled auto-install | `awg:internal/updater/autoinstall.go` | The hub is unprivileged or containerised, and replacing itself would need root or the Docker socket. Our upgrades go through a signed tag, a checksum and cosign; an in-process updater would bypass that chain. |
| Anonymous install statistics in update-check headers | `awg:internal/updater/stats.go` | It goes against the privacy positioning, and nobody needs the numbers. |
| A develop channel, gated by a quiz | `DevelopChannelGateModal.svelte`, `awg:cmd/changelog-gen` | One maintainer, one test VPS. Signed releases with a short cadence work, and `master` images can be pulled by hand. |
| An exposure guard that turns auth on when the port is exposed | `awg:internal/api/exposure_guard.go` | Our auth is always on, with a random path, HTTPS and a rate limit. It solves an auth-off-by-default problem we don't have. |
| Usage levels (Basic, Advanced, Expert) gating features | `UsageLevelCard.svelte` | Our split is already forms for most things and the YAML editor for experts. A global mode switch doubles the test matrix. |
| A web terminal | `awg:internal/terminal`, `routes/terminal` | It turns a proxy panel into a remote shell. That's out of scope and a security liability. |
| A ping-check watchdog that restarts tunnels, and a monitoring matrix | `awg:internal/pingcheck`, `awg:internal/monitoring` | shoes' URL-test groups already do failover, and restarting shoes on a dead exit would drop every listener. Delay history fits better under Phase 4's metrics export, from shoes' own `/proxies` history. |
| goleak `TestMain` in every package | `awg:internal/testutil/leak.go` | That's Go's goroutine-leak problem. Tokio tasks in the hub are owned by the supervisor and the pipeline; if a leak shows up, a test on `tokio::runtime::Handle::metrics` is the fix, not a blanket rule. |
| JSON stores with `.bak`, quarantine and 41 hand-written migrations | `awg:internal/storage/` | SQLite in transactions does this. We take only the snapshot and newer-version refusal (idea 2). |
| A login throttle that survives restarts | CHANGELOG 2.19.24 | Nobody can restart our hub remotely to reset it, and the per-IP in-memory limiter is enough. M7 already plans the separate MCP throttle. |
| pprof and slow-request logging | `awg:profiling.md`, `-slow-request-ms` | Nobody has reported a performance problem. If one comes, `tower-http`'s `TraceLayer` with a latency threshold is a few lines, and it can become a journal kind then. |
| A persistent notification centre with 7-day retention | `awg:frontend/src/lib/stores/notificationCenter.ts` | The hub journal (idea 5) is the durable record. A second browser-side store would disagree with it. |
| A changelog style with bold areas and consequences | `awg:CHANGELOG.md` | Ours is already as specific, in English, under Keep a Changelog. |
| A full-screen "backend offline" overlay | `health.ts` | Our controller streams already show stream health ([16](../16-clash-api-client.md)). Idea 1's banner covers the hub, and a modal overlay is wrong on a flaky phone link, where the cached view is still useful. |

---

## Top 5

**1. Show the hub's view of shoes (idea 1).** It costs the least and fixes the most. The hub already knows when shoes has crashed, how many times it has restarted, the last error, and the last 200 lines shoes printed. The panel shows none of it, so a crash-looping shoes looks like a dead controller with spinning reconnects. That's exactly the moment the controller's own `/logs` can't help, because it died with shoes. One route for the ring, a poll of `/status` that pauses in hidden tabs, and a shell banner turn "is it working?" into a sentence with a reason. It's also the hub half of Phase 4's health badge, so nothing is wasted.

**2. Snapshot the database before migrating, and refuse a newer one (idea 2).** M4, M5 and M7 will each add migrations (tokens and scopes, users, usage), and `admin.db` holds every revision, managed row and account. Today `migrate()` silently runs a downgraded binary against a newer schema, and nothing keeps a copy of the pre-migration state. awg-manager learned the downgrade lesson when a read-only MCP key became full-access after a downgrade. SQLite's backup API makes the snapshot a few lines, and refusing `user_version > latest` is one comparison. It should land before M7 adds the token table.

**3. Backup and restore (idea 3).** Spec 24 §9 promised it and ROADMAP lost it. Moving to a new VPS is the operator's most likely disaster-recovery job, and the hub owns every file involved. awg-manager's details are the useful part: stage, validate, then move, under a lock that export shares; a marker so the next start is a cold boot; keep the target host's own files; and say plainly that the archive holds secrets. Our version should be encrypted, as spec 24 says. It should leave shoes' ACME state out, and push the restored config through `shoes check` and the pipeline rather than dropping files into place.

**4. Diagnostics with an anonymised report (idea 4).** The panel is published for operators the maintainer will never see, and their bug reports will need data. The hub can check what the browser can't: the binary against the pin, `shoes check` on the live files, controller reachability, ports bound, disk, clock skew (Reality and ACME care), and the expiry of file and PEM certificates. The controller can't tell us the last one, but X.509 on disk can. awg-manager's anonymiser, with deterministic aliases per report, keeps the report useful without leaking hosts. Its "open an issue" flow needs no outbound request from the hub.

**5. The hub journal (idea 5).** The audit log is already written for every login, password change and apply, and nothing reads it. M7 promises audit entries that name the token, which only matters if someone can read them. Merging the audit log with hub events (supervisor transitions, unprompted reloads from 0.3.7's remote rules, drift, token use) and deduping them by transition, as `logging/transitions.go` does, answers "what changed, who changed it, and what happened at 3 am" in one phone-friendly list that links to History.

---

## Suggested ROADMAP.md edits

**1. A new item in "Phase 2 and 3 — Manage with shoes-admin (P1)", between M3.1 and M4:**

```markdown
#### Ops. Backups, diagnostics and hub health · **L** · spec to write
What an operator needs to run the hub without SSH (research: [awg-manager-lessons](specs/research/awg-manager-lessons.md)). None of it depends on M4.
- **Hub health in the panel:** shoes' state, restarts and last error from `/status` in a banner, and the supervisor's output ring (the last lines shoes printed, crashes included) beside the controller's live Logs.
- **Safe migrations:** `admin.db` is copied with SQLite's backup API before a migration (the last three kept), and a database newer than the binary refuses to start, naming both versions.
- **Backup and restore:** `shoes-admin backup` and `restore`, then Settings → Backup. The archive is encrypted with a passphrase ([24](specs/24-deep-integration.md) §9). It holds the database, `shoes-admin.toml` and shoes' config dir, without shoes' ACME state. A restore is staged, checked with `shoes check` and applied through the pipeline, and it keeps the target's TLS certificate and listen address.
- **Diagnostics:** checks streamed as they run (the shoes binary against the pin, `shoes check` on the live files, the controller, bound ports, disk, clock skew, the expiry of file and PEM certificates), and a report with secrets removed and hosts replaced by stable aliases, ready to attach to an issue.
- **Hub journal:** the audit log made readable, plus hub events (supervisor restarts, reloads shoes did on its own, drift, backups, token use), deduplicated by state change. Every apply links to its revision.
```

**2. Phase 4, replace the "Health badge and browser notifications" bullet with:**

```markdown
- **Browser notifications:** server unreachable, reload failed, URL-test group dead. The hub-side health banner is part of Ops.
- **Update notice:** opt-in in Settings, off by default: the hub checks the latest GitHub release (its second outbound request, capped like the ACME terms fetch) and shows the changelog sections in between, embedded in the build, with the upgrade command for the install mode.
- **Pending changes:** an opt-in tray for form saves, with one combined diff and reload impact and one reload, so several edits to QUIC, WireGuard or TUN listeners drop their clients once.
- **Explain route:** which listener rule and exit a host or IP would take, with the entry that matched, and the rule sets it couldn't evaluate listed rather than read as no match. Checked against real shoes in the e2e. Also an M7 tool.
```

**3. M7, add to "awg-manager's lessons to carry over":**

```markdown
  - a read-only tool that returns credentials (PEMs, keys, passwords, share links) is still refused on a read-only token, through a named list that a test checks against the annotations;
  - a write returns the record read back, and says `stateKnown: false` when it can't read it; writes take explicit values (`enabled: false`), never toggles;
  - errors cross as a closed vocabulary; shoes' `check` text goes only to a token that may read secrets;
  - an unknown id is an error, and a refusal says why (for example, a custom YAML entry that has to be edited with the config tools);
  - a tool that edits custom YAML is a destructive write, admin only;
  - MCP writes publish the same invalidation event and journal entry as the route they mirror;
  - Settings shows client snippets (`claude mcp add …`) next to the key, while it's shown that one time.
```

And, under M7's **The HTTP API** bullet, add: "An authenticated event stream (`/api/v1/events`) tells open tabs which hub resource changed. A test keeps the Rust and TypeScript key sets equal."

**4. M5, change the first line to:**

```markdown
Share links in all four formats with golden tests, plus a cross-format equivalence test (one listener per scenario, every format, one canonical result) whose file of known divergences can only shrink. QR codes, subscriptions and a landing page (UI from [22](specs/22-inbounds-and-users.md)).
```

**5. Not roadmap items; fix PRs now:**
- `fix(panel)`: notice a hub upgrade in an open tab (`instance_id` and `admin_version` on the poll, plus `vite:preloadError`) and offer a reload. Today a lazy view requested after an upgrade 404s on a chunk that's gone.
- `fix(sidecar)`: refuse a newer `user_version`. The snapshot half can go in the same PR or wait for Ops.
- `docs`: add to `frontend/AGENTS.md` and `sidecar/AGENTS.md`: "When a review finds a bug class, not one bug, add a source-scan guard test that names the finding."

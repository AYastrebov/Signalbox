# Spec 36 — Server health: certificates, stops and the log

**Status:** all three stages built, released in 0.4.4 · **Issue:** #214 · **Priority:** P1 · **Difficulty:** L, in three stages · **Depends on:** [25](25-sidecar-foundation.md), [26](26-apply-pipeline.md), [31](31-users.md) (all merged), and #212, which shows the lines above every page

"Measured" below means: on 2026-12-15, with the hub at 85ca3e7 and shoes `panel-0.3.8-4` (a macOS build; the log level on the release's own Linux binary). Paths in shoes are under `src/` at that tag.

## Goal

The panel says what is about to go wrong on the server, what went wrong, and what shoes wrote about it, so the operator doesn't need a shell. One expired certificate takes down its own listener and nothing else.

## Where it stands

| # | Problem | How it was found |
|---|---|---|
| 1 | **One expired certificate blocks every change.** shoes takes a certificate file that isn't currently valid for an invalid config (`certificates/mod.rs`, `Material::parse`), so `shoes check` refuses any change to any listener, even when nothing uses that certificate. | Measured: adding an unrelated SOCKS listener is a 409, "certificate is not currently valid" |
| 2 | **And access can't be taken back.** Turning a user off is an apply too. The Users page says the change failed; the person stays connected and can connect again. A quota or a last day of access cuts nobody off either. | Measured: a disabled user still got through 8 s later. Quotas and last days go through the same apply (`sync_users`) |
| 3 | **And shoes doesn't start again.** A shoes that is running keeps its other listeners. After a crash, a reboot or an upgrade it refuses the same file, and every listener is down. | Measured: after a kill, `exited` with a growing restart count |
| 4 | **Nothing warns of it.** The panel shows no expiry anywhere. With ACME, renewal can fail for weeks; the only sign is an error in the log. | `CertificatesView.vue` |
| 5 | **Certificates can look empty while one is in use.** A listener that names its files by path has no row there. | UX review, 2026-12-15 |
| 6 | **Why shoes stopped is gone once it runs again.** The supervisor clears `last_error` on `Servers ready`, and the line says so for a minute only. | #212 |
| 7 | **Logs is usually empty.** shoes writes errors only unless `RUST_LOG` says otherwise, which means editing a unit or compose file and restarting the hub, and with it every connection. Nothing written before the page was opened is shown, though the hub keeps the last 200 lines. | `LogsView.vue`, `supervisor.rs` |
| 8 | **Two of the five levels can't work.** The released shoes is built with `release_max_level_info`, upstream's too. `debug` and `trace` lines aren't in the binary, and the page tells people to set `RUST_LOG=debug` for them. | Measured: `RUST_LOG=debug` on the release binary reports `info` and prints no debug line |
| 9 | **`GET /status` gives a read-only token shoes' raw error.** shoes quotes some values: a mistyped VLESS ID comes back as `Invalid uuid: <what was typed>`. MCP's `get_status` scrubs the secrets it knows; the route scrubs nothing. | `http/status.rs`; the message was measured |

ACME sources don't have problem 1: with no usable certificate they log an error, refuse handshakes and go on (`certificates/acme.rs`, `load_cached`).

## Non-goals

- **Issuing or renewing certificates in the hub.** shoes does ACME; certbot and others write files. The hub reads and tells.
- **Notifications** (Telegram, email, the browser). They're in the [roadmap](../ROADMAP.md)'s "Later" and can use what this spec collects.
- **An access log.** At `info` shoes doesn't log each connection or where it goes. The Connections page shows those live, and the hub keeps no history of them on purpose.
- **Log storage or search across days.** The service log (journald, Docker) has that.
- **Direct mode.** The panel can't read the server's files there. It keeps what it has.

## Anti-goals

- **No private key is read, kept or sent.** The hub opens certificate files, never key files. ACME keeps both in one file (`state.json`): the hub takes the certificate, the domains and the retry time from it and drops the rest at once. A parse error never quotes the file.
- **No false alarm.** A certificate ACME will renew on its own isn't warned about until its renewal is late.
- **No guess shown as a fact.** Where the hub can't tell (a file it can't read, a message it doesn't know), it says that.
- **Changing the log level drops no connection.** People turn it up while something is wrong; a restart would end what they're looking at.

## Stage 1: certificates

Hub and panel only. It ships without waiting for shoes.

### What the hub reads

A task, `certificates.rs`, looks at every certificate the live config serves: once at start, after each apply and every hour. It also looks when shoes logs a failed renewal, and every minute while something is wrong, so a warning goes soon after the cause does. It finds them where shoes would, in the live revision's entries and `main.yaml`. Those are what the files are rendered from, so each certificate can link to its row, and a listener's copies for users don't count as more listeners:

| Where | What is read |
|---|---|
| `certificate_source`, `type: files` | its `cert` file |
| `certificate_source`, `type: acme` | `state.json` in its `state_dir` |
| `cert` of a TLS target or of a server's `quic_settings` | the file, the inline PEM, or the `pem` entry it names |

A `pem` entry no listener uses as its `cert` isn't read: it may hold a key. Nor is anything that's turned off.

Relative paths resolve against the config dir, as for shoes. The hub runs as the user shoes runs as, under systemd and in the image, so it can read what shoes can. A source nothing uses is read too, since it blocks changes all the same (problem 1). A certificate blocks when it or its key is a file; with both as text shoes doesn't look at the dates (measured), and ACME never blocks.

Like shoes, it takes the latest start and the earliest end over the whole chain. It also keeps the DNS names, the issuer, and whether the certificate signs itself. X.509 parsing is `x509-parser` 0.18 with default features: no second TLS provider comes with it.

**States:**

| State | When |
|---|---|
| `ok` | valid, and not `soon` |
| `soon` | less than 14 days left, or less than a quarter of its lifetime if that's shorter |
| `expired`, `not_yet` | outside its dates |
| `waiting` | ACME, and no certificate issued yet |
| `missing`, `unreadable`, `invalid` | the file isn't there, can't be opened, or isn't a certificate |

One rule for `soon` fits both kinds: shoes renews an ACME certificate with a third of its lifetime left or earlier (`acme.rs`, `renewal_time`), so by the last quarter its renewal is late. For a 90-day certificate that's 30 days against 14; for a 6-day one, 48 hours against 36.

**Why a renewal failed** is only in shoes' log, at `error`, so it's there at every level. `parse_line` learns two lines: `Certificate source <name> ACME attempt failed (…): <reason>; retry in <n> seconds; …` and `Certificate source <name> update failed: <error>; …`. The last one for each source is kept with its time until a newer certificate is seen. For files, shoes repeats the line every minute while it's true, so one older than 90 seconds is over. That's also how a new certificate with the wrong key shows, which the hub can't see for itself. A source shoes made up for a path is called `@files-<n>`, so its line is matched by the paths in it. A line in another shape is ignored.

### API

- **`GET certificates`**, for any token: the list, each with its state, dates, names, issuer, where it comes from, the listeners that use it, and the last failed renewal with the time of the next. File paths are in it; contents never are. Feature flag `certificate-status`.
- **`GET status`** gains `certificates`: how many are `expired` and `soon`, and the name and end of the worst. It's answered from memory.
- **`GET status` for a read-only token** gives `last_error` as `null` (problem 9). Scrubbing known secrets isn't enough: a value typed wrong into the file by hand isn't a known secret.

### The panel

**The line above every page** (`HubHealth`), with a link to Certificates:

- `soon`, as a warning: "The certificate for proxy.example.com expires in 6 days." With a failed renewal, its reason.
- `expired`, as a danger: "The certificate for proxy.example.com has expired." Until stage 2 ships, the hint says what that blocks and the way out: "Put a renewed one in its place. Until then no change can be applied, people can't be cut off, and shoes won't start again if it stops." Turning it off isn't a way out: the source and its listener are two entries, and shoes refuses either change while the other is there (measured). For ACME and for text, which block nothing, the hint says only that its listeners can't be used.

Several certificates make one line, with the worst first and the count of the others.

**The Certificates page:**

- Every row says until when the certificate is valid, with the days left once it's `soon`. An ACME row says when it renews, or why it couldn't and when it tries next.
- A section **Named in a listener** lists certificates that have no entry of their own, by path or as text, each with a link to its listener (problem 5). They're read-only there.
- The listener form's certificate picker shows the same date beside each choice.

## Stage 2: what shoes has to change

Two small changes, each on its own branch of the fork and fit to propose upstream, in one release, `panel-0.3.8-5`.

### F1: an expired certificate file isn't an invalid config

Today `Source::new` fails for a files source that's outside its dates. Instead it logs an error and starts with no certificate, as an ACME source without one does. Handshakes that need it fail, the file is still watched, and a renewed file goes live without a reload. The rest of shoes already treats it this way: a certificate that expires while shoes runs isn't served, and everything else goes on.

Only the dates get this. A missing file, a broken PEM or a key that doesn't match stays an error.

The hub makes up for the check it loses: when an apply would add or change a listener whose certificate is already expired, the review says so. It also says so for a certificate source or PEM the change adds or alters, for a certificate that isn't valid yet, and in the YAML editor: a check's answer lists them in `certificates`.

Stage 1's `blocks` (an expired certificate that stops every change) goes again: it was never released, and with this shoes nothing does.

### F2: the log level without a restart

`PATCH /configs` with `{"log-level": "info"}`, as mihomo has it, answers 204. It changes the default level (`logging.rs` already keeps that in an atomic) and the global maximum. Targets named in `RUST_LOG` keep their own level. A level the build doesn't have, or any other key, is a 400. Upstream shoes answers 501 to this today.

### The switch

- **`GET` and `PUT settings/log-level`**, with `{ "level": "error" | "warning" | "info" }`. `PUT` takes a session or an admin token and is audited. `GET` also says where the level comes from: set here, `RUST_LOG`, or shoes' default. Feature flag `log-level`.
- The level is stored in `hub_settings`. The hub sends it to the running shoes, and starts every later shoes with it as `RUST_LOG`. Until someone sets a level here, `RUST_LOG` from the environment works as it does now.
- With a shoes that answers 501 (an operator's own `--shoes-bin`), the level is stored and the answer's `pending` says it takes effect when shoes next starts. The hub doesn't restart shoes for it.

**On the Logs page** the level buttons stay what they are, a filter. Under them, one line says what shoes writes, with the button that changes it: "shoes writes errors only. **Write info too**", and later "shoes writes info and above. **Errors only**". It replaces the `RUST_LOG` instructions in hub mode.

In hub mode `debug` and `trace` go from the filter (problem 8). Direct mode keeps them, for a shoes someone built themselves, and its note says that released builds don't have them.

The page doesn't promise much for `info`: certificates issued and rotated, WireGuard endpoints, DNS servers failing and recovering, rule sets updating. Failed connections, with the client's address, are already in `error`.

## Stage 3: why it stopped, and what came before

- **The last stop is kept.** `shoes.last_exit` in `GET status`: when, the exit code or the signal, the message, and how many times in the last 24 hours. Only stops nobody asked for count, and only of a shoes that had been running: a start that fails isn't a stop, so a port something else took doesn't add one each try. It stays in memory until the hub restarts. The message is the last line that says something: after a Rust panic the last line is only a hint about `RUST_BACKTRACE`. There is none for exit 0 or a signal that tells a process to go (9 and 15 among them): the last line is then about something else. A read-only token gets `last_exit` without it.
- **The line above the pages** keeps "shoes stopped by itself and is running again" for a day or until it's dismissed in that browser, with when and why. For signal 9 it adds that the system killed it, often because memory ran out. With several stops in a day it says how many.
- **Logs opens with what the hub has.** `GET logs/recent` gives the lines the hub keeps, each with the time it came in, for a session or an admin token: raw lines can hold what shoes quotes. A line is `{ at, kind, level, message }`, and a start is one of `kind` `started`. The page shows them above the live ones, with a mark where shoes started, and each line once though both have it. While shoes' own stream is away the page asks every 5 s, so it also says why shoes can't start. The hub keeps 1,000 lines or 1 MB instead of 200 lines. Feature flag `recent-logs`.

## Stages

| Stage | What | Needs |
|---|---|---|
| 1 (built) | Certificates: expiry in the API, on the page and above every page | – |
| 2 (built) | An expired certificate takes down only its listener; the log level switch | `panel-0.3.8-5` |
| 3 (built) | The last stop kept, and recent lines on Logs | – |

Each is a PR of its own (stage 2 also one in the fork for each change).

## Acceptance criteria

- [x] A certificate with 13 days left shows a warning above every page and its date on Certificates. One with 15 days left shows only the date.
- [x] An ACME certificate inside its normal renewal time shows no warning. One whose renewals fail shows the reason shoes gave and when it tries next.
- [x] A listener that names its certificate by path appears on Certificates and links to the listener.
- [x] With an expired certificate on one listener: adding another listener applies, disabling a user cuts them off, and shoes starts after a kill. Checked with real shoes.
- [x] A renewed file goes live within a minute, without an apply, and the warning goes after the next look.
- [x] No key material is in any answer, log line or error, with an ACME `state.json` and a file holding a certificate and its key as fixtures.
- [x] A read-only token gets no text of shoes' from `GET status`, and gets no `logs/recent`.
- [x] Changing the log level keeps open connections open, and the level survives a restart of shoes and of the hub.
- [x] After a crash, the line says when and why shoes stopped, an hour later too. An apply that restarts shoes adds no stop.
- [x] Logs shows what shoes wrote before the page was opened.
- [x] Direct mode still works with upstream shoes (checked with 0.3.8), and an older hub shows none of this.
- [x] Everything works at 375 px in English and Russian, with 44 px targets.

## Implementation steps

### Stage 1

1. `sidecar/src/certificates.rs`: finding the certificates in the rendered entries, reading and judging one (a pure function of the bytes and the time), the hourly task. `x509-parser` in `Cargo.toml`.
2. `supervisor.rs`: the two log lines, each with a test that holds the text from the pinned tag.
3. `http/certificates.rs` and `http/status.rs`; the API document and the panel's types.
4. Panel: `lib/hub-health.ts` and `HubHealth.vue`, the Certificates page, the picker; the mock hub with a certificate in each state.
5. `docs/guide.md`, CHANGELOG, the skill's references.

### Stage 2

1. The fork: F1 and F2, each with tests and its own branch; then `panel-0.3.8-5`.
2. The pin, with the schema and fixtures checked, and the rows in ROADMAP's "Changes to shoes".
3. `settings.rs`, `http/settings.rs`, the supervisor's environment; the review's warning about an expired certificate.
4. Panel: the line on Logs, the levels; `clash-api.md`.
5. The e2e tests: an expired certificate beside a listener and a user; the level under an open connection.

### Stage 3

1. `supervisor.rs`: the last stop, its message, the count, the bigger ring with times.
2. `http/status.rs` and `http/logs.rs`.
3. Panel: the line and its dismissal, recent lines on Logs.

## Decisions

As recommended, on 2026-12-15.

| # | Question | Decision |
|---|---|---|
| 1 | How does an expired certificate stop blocking everything | **F1, in shoes.** It's where the rule is, and shoes already lives with an expired certificate while it runs. The hub could leave such listeners out of the file instead, but then it has to notice every renewal and put them back, and a shoes that starts before the hub has looked is still down |
| 2 | How is the log level changed | **F2, without a restart.** Restarting shoes with another `RUST_LOG` needs no change there, but drops every connection each time |
| 3 | Which comes first | **Stage 1.** It warns two weeks ahead and can ship now. If problem 2 worries you more, F1 can go first on its own: it's the smaller change |
| 4 | Who wins when `RUST_LOG` is set on the server and a level is set in the panel | The panel, from the moment it's used. `GET` says which one is in effect |
| 5 | Does `GET status` hide shoes' error from read-only tokens | Yes, though a script that reads it loses it. An admin token still gets it |

## Later, not in this spec

- **The panel's own certificate.** The one `init` makes doesn't expire in practice. One the operator puts in its place is read once, at start, so a renewed file needs a restart of the hub. Reloading it belongs with HTTPS in [33](33-docker-compose.md).
- **Client certificates of exits**, which expire too but break only their exit.
- **Certificates over MCP.**
